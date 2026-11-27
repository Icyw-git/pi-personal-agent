import { describe, expect, it } from "vitest";
import {
  restoreFeishuReadOnly,
  type FeishuOAuthTokenSnapshot,
} from "../../src/adapters/feishu/feishuOAuth.js";
import { FeishuOAuthVault } from "../../src/adapters/feishu/feishuOAuthVault.js";
import type { SecretStore } from "../../src/ports/secretStore.js";

const CLIENT_ID = "cli_synthetic_vault";
const ACCOUNT_ID = "ou_synthetic_vault";
const CLIENT_SECRET = "synthetic-vault-app-secret";
const SCOPES = ["offline_access", "im:message:readonly"] as const;
const NOW = Date.parse("2026-11-24T00:00:00.000Z");

class MemorySecretStore implements SecretStore {
  readonly values = new Map<string, string>();

  async set(target: string, secret: string): Promise<void> {
    this.values.set(target, secret);
  }

  async get(target: string): Promise<string | null> {
    return this.values.get(target) ?? null;
  }

  async delete(target: string): Promise<boolean> {
    return this.values.delete(target);
  }
}

function snapshot(): FeishuOAuthTokenSnapshot {
  return {
    client_id: CLIENT_ID,
    account_id: ACCOUNT_ID,
    access_token: "synthetic-vault-access-1",
    refresh_token: "synthetic-vault-refresh-1",
    expires_at: new Date(NOW + 60_000).toISOString(),
    refresh_token_expires_at: new Date(NOW + 86_400_000).toISOString(),
    granted_scopes: SCOPES,
  };
}

describe("Feishu OAuth vault", () => {
  it("round-trips the app secret and token snapshot through opaque targets", async () => {
    const secrets = new MemorySecretStore();
    const vault = new FeishuOAuthVault(secrets);
    await vault.saveAppSecret(CLIENT_ID, CLIENT_SECRET);
    await vault.saveSession(snapshot());

    expect(await vault.loadAppSecret(CLIENT_ID)).toBe(CLIENT_SECRET);
    expect(await vault.loadSession(CLIENT_ID, ACCOUNT_ID)).toEqual({
      version: 1,
      ...snapshot(),
    });
    expect([...secrets.values.keys()].every((target) =>
      /^credential:feishu_oauth_(app|session)_[a-f0-9]{32}$/u.test(target)
    )).toBe(true);
    expect([...secrets.values.keys()].join("\n")).not.toContain(CLIENT_ID);
    expect([...secrets.values.keys()].join("\n")).not.toContain(ACCOUNT_ID);
  });

  it("restores and persists the rotated refresh token", async () => {
    const secrets = new MemorySecretStore();
    const vault = new FeishuOAuthVault(secrets);
    const stored = snapshot();
    await vault.saveSession(stored);
    let now = NOW + 61_000;
    const session = await restoreFeishuReadOnly(
      {
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        expected_account_id: ACCOUNT_ID,
        scopes: SCOPES,
      },
      stored,
      {
        nowMs: () => now,
        fetchImpl: async (input) => {
          const url = new URL(input);
          if (url.pathname === "/oauth/v3/token") {
            return Response.json({
              code: 0,
              access_token: "synthetic-vault-access-2",
              expires_in: 3_600,
              refresh_token: "synthetic-vault-refresh-2",
              refresh_token_expires_in: 172_800,
              token_type: "Bearer",
              scope: "im:message:readonly",
            });
          }
          if (url.pathname === "/open-apis/authen/v1/user_info") {
            return Response.json({
              code: 0,
              data: { open_id: ACCOUNT_ID },
            });
          }
          return Response.json({ error: "unexpected" }, { status: 500 });
        },
        onToken: (token) => vault.saveSession(token),
        onTokenInvalid: () => vault.clearSession(CLIENT_ID, ACCOUNT_ID),
      },
    );
    now += 3_600_000;
    expect(await session.accessToken()).toBe("synthetic-vault-access-2");
    expect(await vault.loadSession(CLIENT_ID, ACCOUNT_ID)).toMatchObject({
      access_token: "synthetic-vault-access-2",
      refresh_token: "synthetic-vault-refresh-2",
    });
  });

  it("clears the stored session when refresh can no longer be trusted", async () => {
    const secrets = new MemorySecretStore();
    const vault = new FeishuOAuthVault(secrets);
    await vault.saveSession(snapshot());
    let now = NOW + 61_000;
    const session = await restoreFeishuReadOnly(
      {
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        expected_account_id: ACCOUNT_ID,
        scopes: SCOPES,
      },
      snapshot(),
      {
        nowMs: () => now,
        fetchImpl: async () => Response.json(
          { code: 20024, error: "refresh_token_invalid" },
          { status: 400 },
        ),
        onTokenInvalid: () => vault.clearSession(CLIENT_ID, ACCOUNT_ID),
      },
    );
    now += 1;
    await expect(session.accessToken()).rejects.toMatchObject({
      code: "reauth_required",
    });
    expect(await vault.loadSession(CLIENT_ID, ACCOUNT_ID)).toBeNull();
  });

  it("ignores a malformed stored snapshot", async () => {
    const secrets = new MemorySecretStore();
    const vault = new FeishuOAuthVault(secrets);
    await vault.saveAppSecret(CLIENT_ID, CLIENT_SECRET);
    await vault.saveSession(snapshot());
    const sessionTarget = [...secrets.values.keys()].find((target) =>
      target.includes("_session_")
    );
    if (sessionTarget === undefined) throw new Error("missing session target");
    secrets.values.set(sessionTarget, "{not-json");

    expect(await vault.loadSession(CLIENT_ID, ACCOUNT_ID)).toBeNull();
    expect(await vault.loadAppSecret(CLIENT_ID)).toBe(CLIENT_SECRET);
  });
});
