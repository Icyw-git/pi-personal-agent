import { afterEach, describe, expect, it, vi } from "vitest";
import { MobilePublicModelCatalog } from "../../src/application/mobilePublicModels.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import { AppError } from "../../src/contracts/errors.js";
import { makeDeviceId } from "../../src/contracts/ids.js";
import type { MobileAgentModelOption } from "../../src/contracts/mobile.js";
import type { PublicProviderQuotaSource } from "../../src/ports/publicProviderQuota.js";
import {
  createHarness,
  TEST_ACTOR,
  type Harness,
} from "../support/harness.js";

const OPTION: MobileAgentModelOption = {
  id: "public_default",
  label: "公开均衡",
  available_thinking_levels: ["off", "low", "medium", "high"],
  default_thinking_level: "medium",
};

const harnesses: Harness[] = [];

function harness(): Harness {
  const created = createHarness();
  harnesses.push(created);
  return created;
}

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

describe("MobilePublicModelCatalog", () => {
  it("projects one public option with only a safe quota summary", () => {
    const h = harness();
    const quotaSource: PublicProviderQuotaSource = {
      statusFor: vi.fn(() => ({
        status: "limited" as const,
        updated_at: "2026-11-24T10:00:00.000Z",
      })),
      refresh: vi.fn(async () => undefined),
    };
    const service = new MobilePublicModelCatalog(h.deps, {
      provider: "public-route",
      option: OPTION,
      quotaSource,
    });

    expect(service.inspect(pairedDeviceActor(
      makeDeviceId("device_public_models"),
    ))).toMatchObject({
      source: "host_registered",
      private_tools: "none",
      private_data: "none",
      default_model_settings: {
        model_id: "public_default",
        thinking_level: "medium",
      },
      models: [{
        id: "public_default",
        label: "公开均衡",
        quota: {
          status: "limited",
          updated_at: "2026-11-24T10:00:00.000Z",
        },
      }],
    });
    expect(quotaSource.statusFor).toHaveBeenCalledWith("public-route");
    expect(JSON.stringify(service.inspect(pairedDeviceActor(
      makeDeviceId("device_public_models"),
    )))).not.toContain("public-route");
  });

  it("requires a paired-device actor", () => {
    const service = new MobilePublicModelCatalog(harness().deps, {
      option: OPTION,
    });
    try {
      service.inspect(TEST_ACTOR);
      throw new Error("unexpected_success");
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe("forbidden");
    }
  });

  it("changes the revision when the hidden public route changes", () => {
    const deps = harness().deps;
    const first = new MobilePublicModelCatalog(deps, {
      option: OPTION,
      provider: "public-route-a",
      model_id: "model-a",
    });
    const second = new MobilePublicModelCatalog(deps, {
      option: OPTION,
      provider: "public-route-b",
      model_id: "model-b",
    });
    expect(first.modelConfigRevision()).not.toBe(second.modelConfigRevision());
  });
});
