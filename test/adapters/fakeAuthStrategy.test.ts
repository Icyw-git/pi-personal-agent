/** 合成认证策略：能力子集、确定性期限与失败注入。 */
import { describe, expect, it } from "vitest";
import { FakeAuthStrategy } from "../../src/adapters/fake/fakeAuthStrategy.js";

const NOW = "2026-11-15T00:00:00.000Z";

describe("fake auth strategy", () => {
  it("declares a capability subset and derives expiry from the injected clock", () => {
    const password = new FakeAuthStrategy({ auth_kind: "password" });
    expect(password.descriptor.capabilities).toEqual([
      "begin",
      "complete",
      "revoke",
      "verify_subject",
    ]);
    expect(password.descriptor.refresh_margin_ms).toBe(0);

    const oauth = new FakeAuthStrategy({ auth_kind: "oauth2" });
    expect(oauth.descriptor.capabilities).toContain("refresh");
    const challenge = oauth.begin(
      { account_id: "synthetic_account", purpose: "read" },
      NOW,
    );
    expect(challenge.expires_at).toBe("2026-11-15T00:02:00.000Z");
    const material = oauth.complete(challenge.challenge_token, NOW);
    expect(material.expires_at).toBe("2026-11-15T00:15:00.000Z");
    expect(material.refresh_token).toContain("synthetic-secret-refresh");
  });

  it("rotates tokens and observed subjects deterministically", () => {
    const oauth = new FakeAuthStrategy({
      auth_kind: "oauth2",
      subject: "synthetic-one@example.test",
    });
    const challenge = oauth.begin(
      { account_id: "synthetic_account", purpose: "write" },
      NOW,
    );
    const first = oauth.complete(challenge.challenge_token, NOW);
    const refreshed = oauth.refresh(first, "2026-11-15T00:10:00.000Z");
    expect(refreshed.access_token).not.toBe(first.access_token);
    expect(refreshed.refresh_token).toBe(first.refresh_token);
    expect(refreshed.expires_at).toBe("2026-11-15T00:25:00.000Z");

    oauth.rotateSubject("synthetic-two@example.test");
    expect(oauth.verifySubject(refreshed)).toBe("synthetic-two@example.test");
    oauth.revoke(refreshed);
    expect(oauth.counters).toEqual({
      begin: 1,
      complete: 1,
      refresh: 1,
      revoke: 1,
      verify_subject: 1,
    });
  });

  it("injects one-shot failures without leaking material", () => {
    const strategy = new FakeAuthStrategy({
      auth_kind: "oauth2",
      complete_failures: 1,
      refresh_failures: 1,
      verify_failures: 1,
      revoke_failures: 1,
    });
    const challenge = strategy.begin(
      { account_id: "synthetic_account", purpose: "read" },
      NOW,
    );
    expect(() =>
      strategy.complete(challenge.challenge_token, NOW),
    ).toThrow(expect.objectContaining({ code: "connector_unavailable" }));
    const material = strategy.complete(challenge.challenge_token, NOW);
    expect(() => strategy.refresh(material, NOW)).toThrow(
      expect.objectContaining({ code: "connector_unavailable" }),
    );
    expect(() => strategy.verifySubject(material)).toThrow(
      expect.objectContaining({ code: "connector_unavailable" }),
    );
    expect(() => strategy.revoke(material)).toThrow(
      expect.objectContaining({ code: "connector_unavailable" }),
    );
    expect(strategy.counters).toEqual({
      begin: 1,
      complete: 2,
      refresh: 1,
      revoke: 1,
      verify_subject: 1,
    });
  });
});
