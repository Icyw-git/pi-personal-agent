import { expect, it, vi } from "vitest";
import { PublicProviderReadinessService } from "../../src/application/publicProviderReadiness.js";
import type { LocalWorkbenchActor } from "../../src/contracts/common.js";
import type { PublicProviderQuotaSource } from "../../src/ports/publicProviderQuota.js";
import { createHarness } from "../support/harness.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "public-quota-test",
  surface: "local_workbench",
  verified: true,
};

function declaration(provider = "public-route", profileId = "public") {
  return {
    profile_id: profileId,
    provider,
    model_id: "synthetic-model",
    auth_path: "C:/synthetic/auth.json",
    models_path: "C:/synthetic/models.json",
    tool_profile: "chat-only" as const,
  };
}

it("adds only the safe quota projection to matching public providers", async () => {
  const h = createHarness();
  const refresh = vi.fn(async () => {});
  const quota: PublicProviderQuotaSource = {
    statusFor: (provider) => provider === "public-route"
      ? {
          status: "limited",
          updated_at: "2026-11-24T09:59:00.000Z",
        }
      : undefined,
    refresh,
  };
  try {
    const service = new PublicProviderReadinessService(
      h.deps,
      [declaration(), declaration("other-route", "other")],
      quota,
    );
    const view = service.inspect(ACTOR);
    expect(view.quota_source).toBe("configured");
    expect(view.profiles.find(({ provider }) => provider === "other-route")
      ?.quota).toBeUndefined();
    expect(view.profiles.find(({ provider }) => provider === "public-route")
      ?.quota).toEqual({
        status: "limited",
        updated_at: "2026-11-24T09:59:00.000Z",
      });
    expect(JSON.stringify(view)).not.toContain("auth.json");
    expect(JSON.stringify(view)).not.toContain("models.json");
    await service.refreshQuota();
    expect(refresh).toHaveBeenCalledTimes(1);
  } finally {
    h.cleanup();
  }
});

it("shows the quota state on the local readiness page", () => {
  const h = createHarness();
  const quota: PublicProviderQuotaSource = {
    statusFor: () => ({
      status: "exhausted",
      updated_at: "2026-11-24T09:59:00.000Z",
    }),
    refresh: async () => {},
  };
  try {
    h.applyPublicProviders(new PublicProviderReadinessService(
      h.deps,
      [declaration()],
      quota,
    ));
    h.workbench.workbench.openSession(h.actor, {
      code: h.workbenchOptions.unlockCode,
    });
    const page = h.workbench.workbench.getPublicProviderReadinessPage(h.actor);
    expect(page.body).toContain("额度 已用尽");
    expect(page.body).toContain("2026-11-24T09:59:00.000Z");
    expect(page.body).not.toContain("synthetic-key");
    expect(page.body).not.toContain("account");
  } finally {
    h.cleanup();
  }
});
