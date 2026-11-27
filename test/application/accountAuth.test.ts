/**
 * E1-c-1 合成账户认证：临时库、进程内策略，无真实账户、凭据或网络。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeAuthStrategy, type FakeAuthStrategyOptions } from "../../src/adapters/fake/fakeAuthStrategy.js";
import { AccountAuthService } from "../../src/application/accountAuthService.js";
import type { AuthSessionStatus } from "../../src/contracts/auth.js";
import { makeCredentialId } from "../../src/contracts/ids.js";
import type { AuthStrategy } from "../../src/ports/authStrategy.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_CONTROL_ACTOR,
  type Harness,
} from "../support/harness.js";

const ACCOUNT_ID = "synthetic_auth";
const SUBJECT = "synthetic-auth-subject@example.test";
const PASSWORD = "synthetic-password-v1";
const OAUTH = "synthetic-oauth-v1";

const harnesses: Harness[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  while (harnesses.length > 0) harnesses.pop()?.cleanup();
});

function setup(options: { readonly oauth?: FakeAuthStrategyOptions } = {}) {
  const h = createHarness({ start: "2026-11-15T00:00:00.000Z" });
  harnesses.push(h);
  h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    connector_id: h.connector.connector_id,
    subject: SUBJECT,
  });
  const password = new FakeAuthStrategy({
    strategy_id: PASSWORD,
    auth_kind: "password",
    subject: SUBJECT,
  });
  const oauth = new FakeAuthStrategy({
    strategy_id: OAUTH,
    auth_kind: "oauth2",
    subject: SUBJECT,
    ...(options.oauth ?? {}),
  });
  const service = new AccountAuthService({
    deps: h.deps,
    strategies: [password, oauth],
  });
  return { h, password, oauth, service };
}

function beginFor(
  service: AccountAuthService,
  strategyId: string,
  purpose: "read" | "write",
) {
  return service.begin(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    strategy_id: strategyId,
    purpose,
  });
}

function completeFor(
  service: AccountAuthService,
  challenge: ReturnType<typeof beginFor>,
) {
  return service.complete(TEST_ACTOR, {
    session_id: challenge.session_id,
    challenge_id: challenge.challenge_id,
  });
}

function readyFor(
  service: AccountAuthService,
  strategyId: string,
  purpose: "read" | "write",
): AuthSessionStatus {
  const challenge = beginFor(service, strategyId, purpose);
  completeFor(service, challenge);
  return service.verifySubject(TEST_ACTOR, {
    session_id: challenge.session_id,
  });
}

describe("account auth sessions", () => {
  it("completes password steps without exposing the synthetic token", () => {
    const { h, password, service } = setup();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("network forbidden"),
    );
    const before = h.store.read((tx) => ({
      objects: tx.countObjects(),
      activities: tx.listActivity(100).length,
    }));

    const challenge = beginFor(service, PASSWORD, "read");
    expect(challenge.user_action).toBe("enter_secret");
    expect(
      service.getStatus(TEST_ACTOR, { session_id: challenge.session_id }),
    ).toMatchObject({
      state: "needs_user_action",
      subject_state: "not_checked",
      read_authorized: false,
      write_authorized: false,
      needs_human_action: true,
      challenge_expires_at: "2026-11-15T00:05:00.000Z",
    });

    expect(completeFor(service, challenge)).toMatchObject({
      state: "pending_verification",
      subject_state: "not_checked",
      read_authorized: false,
      write_authorized: false,
    });

    const ready = service.verifySubject(TEST_ACTOR, {
      session_id: challenge.session_id,
    });
    expect(ready).toMatchObject({
      state: "ready",
      subject_state: "verified",
      read_authorized: true,
      write_authorized: false,
      needs_human_action: false,
      token_expires_at: "2026-11-15T04:00:00.000Z",
    });
    expect(password.counters).toEqual({
      begin: 1,
      complete: 1,
      refresh: 0,
      revoke: 0,
      verify_subject: 1,
    });
    expect(JSON.stringify(ready)).not.toContain("synthetic-secret");
    expect(h.logLines.join("\n")).not.toContain("synthetic-secret");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(
      h.store.read((tx) => ({
        objects: tx.countObjects(),
        activities: tx.listActivity(100).length,
      })),
    ).toEqual(before);
  });

  it("refreshes only after the strategy-specific safety margin", () => {
    const { h, oauth, service } = setup();
    const ready = readyFor(service, OAUTH, "read");
    expect(ready.refresh_due_at).toBe("2026-11-15T00:12:00.000Z");

    h.clock.advanceMs(11 * 60 * 1000);
    const notDue = service.refresh(TEST_ACTOR, { session_id: ready.session_id });
    expect(notDue.state).toBe("ready");
    expect(oauth.counters.refresh).toBe(0);
    expect(oauth.counters.verify_subject).toBe(1);
    expect(notDue.revision).toBe(ready.revision);

    // fake 的核验默认忽略材料，额外钉住传入的是本次刷新的新令牌。
    const refreshSpy = vi.spyOn(oauth, "refresh");
    const verifySpy = vi.spyOn(oauth, "verifySubject");
    const publicVerifySpy = vi.spyOn(service, "verifySubject");
    const logStart = h.logLines.length;
    h.clock.advanceMs(60 * 1000);
    const refreshed = service.refresh(TEST_ACTOR, {
      session_id: ready.session_id,
    });
    expect(oauth.counters.refresh).toBe(1);
    expect(oauth.counters.verify_subject).toBe(2);
    expect(verifySpy).toHaveBeenCalledExactlyOnceWith(
      refreshSpy.mock.results[0]?.value,
      h.clock.now(),
    );
    expect(publicVerifySpy).not.toHaveBeenCalled();
    expect(refreshed).toMatchObject({
      state: "ready",
      subject_state: "verified",
      read_authorized: true,
      write_authorized: false,
      authenticated_at: h.clock.now(),
      revision: ready.revision + 1,
      diagnostics: [],
    });
    expect(refreshed.token_expires_at).toBe("2026-11-15T00:27:00.000Z");
    expect(
      h.logLines.slice(logStart).map((line) => JSON.parse(line))
        .filter((record) => record.event === "command.succeeded")
        .map((record) => record.command),
    ).toEqual(["refreshAccountAuth"]);
    const exposed = JSON.stringify([refreshed, service.listMaintenance(TEST_ACTOR), h.logLines]);
    expect(exposed).not.toContain(SUBJECT);
    expect(exposed).not.toContain("synthetic-secret");
  });

  it("rejects a different subject in refreshed material", () => {
    const { h, oauth, service } = setup();
    const ready = readyFor(service, OAUTH, "write");
    const otherSubject = "synthetic-refresh-other@example.test";
    oauth.rotateSubject(otherSubject);
    h.clock.advanceMs(12 * 60 * 1000);

    const changed = service.refresh(TEST_ACTOR, { session_id: ready.session_id });
    expect(changed).toMatchObject({
      state: "reauth_required",
      subject_state: "changed",
      read_authorized: false,
      write_authorized: false,
      token_expires_at: undefined,
      revision: ready.revision + 1,
      diagnostics: ["subject_changed"],
    });
    expect(oauth.counters.verify_subject).toBe(2);
    expect(() => service.refresh(TEST_ACTOR, { session_id: ready.session_id }))
      .toThrow(expect.objectContaining({ code: "reauth_required" }));
    const maintenance = service.listMaintenance(TEST_ACTOR);
    expect(maintenance.entries[0]?.subject_verified).toBe(false);
    const exposed = JSON.stringify([changed, maintenance, h.logLines]);
    for (const canary of [SUBJECT, otherSubject, "synthetic-secret"]) {
      expect(exposed).not.toContain(canary);
    }
  });

  it.each(["throw", "empty", "whitespace", "null", "undefined"] as const)(
    "fails closed when refreshed subject verification returns %s",
    (failure) => {
      const { h, oauth, service } = setup();
      const ready = readyFor(service, OAUTH, "write");
      const errorCanary = "synthetic-secret-subject-check-error";
      const verifySpy = vi.spyOn(oauth, "verifySubject").mockImplementation(() => {
        if (failure === "throw") throw new Error(errorCanary);
        // 模拟策略违反端口类型的空返回；宿主仍须失败关闭。
        if (failure === "null") return null as unknown as string;
        if (failure === "undefined") return undefined as unknown as string;
        return failure === "empty" ? "" : " \t ";
      });
      h.clock.advanceMs(12 * 60 * 1000);

      const failed = service.refresh(TEST_ACTOR, { session_id: ready.session_id });
      expect(failed).toMatchObject({
        state: "reauth_required",
        subject_state: "check_failed",
        read_authorized: false,
        write_authorized: false,
        token_expires_at: undefined,
        revision: ready.revision + 1,
        diagnostics: ["subject_check_failed"],
      });
      expect(verifySpy).toHaveBeenCalledTimes(1);
      expect(() => service.refresh(TEST_ACTOR, { session_id: ready.session_id }))
        .toThrow(expect.objectContaining({ code: "reauth_required" }));
      expect(oauth.counters.refresh).toBe(1);
      expect(verifySpy).toHaveBeenCalledTimes(1);
      const maintenance = service.listMaintenance(TEST_ACTOR);
      expect(maintenance.entries[0]?.subject_verified).toBe(false);
      const exposed = JSON.stringify([failed, maintenance, h.logLines]);
      for (const canary of [SUBJECT, errorCanary, "synthetic-secret"]) {
        expect(exposed).not.toContain(canary);
      }
    },
  );

  it("keeps reauth_required when refresh fails and never retries implicitly", () => {
    const { h, oauth, service } = setup({ oauth: { refresh_failures: 1 } });
    const ready = readyFor(service, OAUTH, "read");
    h.clock.advanceMs(12 * 60 * 1000);

    const failed = service.refresh(TEST_ACTOR, {
      session_id: ready.session_id,
    });
    expect(failed).toMatchObject({
      state: "reauth_required",
      read_authorized: false,
      write_authorized: false,
      subject_state: "verified",
    });
    expect(failed.diagnostics).toContain("refresh_failed");
    expect(() =>
      service.refresh(TEST_ACTOR, { session_id: ready.session_id }),
    ).toThrow(expect.objectContaining({ code: "reauth_required" }));
    expect(oauth.counters.refresh).toBe(1);
  });

  it("expires at the strategy deadline and drops authorization", () => {
    const { h, service } = setup();
    const ready = readyFor(service, OAUTH, "read");

    h.clock.advanceMs(15 * 60 * 1000);
    const expired = service.getStatus(TEST_ACTOR, {
      session_id: ready.session_id,
    });
    // AUDIT-42：OAuth 策略带刷新能力，过期令牌只关闭授权，不要求重新登录。
    expect(expired).toMatchObject({
      state: "refresh_required",
      read_authorized: false,
      write_authorized: false,
    });
    expect(expired.diagnostics).toContain("token_expired");
    expect(
      service.refresh(TEST_ACTOR, { session_id: ready.session_id }),
    ).toMatchObject({
      state: "ready",
      read_authorized: true,
      diagnostics: [],
    });
  });

  it("AUDIT-42：无刷新能力的过期会话才要求重新认证", () => {
    const { h, service } = setup();
    // 密码策略默认不带 refresh 能力。
    const ready = readyFor(service, PASSWORD, "read");

    h.clock.advanceMs(4 * 60 * 60 * 1000);
    const expired = service.getStatus(TEST_ACTOR, {
      session_id: ready.session_id,
    });
    expect(expired).toMatchObject({
      state: "reauth_required",
      read_authorized: false,
      write_authorized: false,
    });
    expect(expired.diagnostics).toContain("token_expired");
    expect(() =>
      service.refresh(TEST_ACTOR, { session_id: ready.session_id }),
    ).toThrow(expect.objectContaining({ code: "reauth_required" }));
  });

  it("AUDIT-42：先查询再刷新与直接刷新结果一致", () => {
    const first = setup();
    const readyA = readyFor(first.service, OAUTH, "read");
    first.h.clock.advanceMs(15 * 60 * 1000);
    // 先查询：旧实现会把会话打成 `reauth_required`，随后刷新必然失败。
    const statusA = first.service.getStatus(TEST_ACTOR, {
      session_id: readyA.session_id,
    });
    const refreshedA = first.service.refresh(TEST_ACTOR, {
      session_id: readyA.session_id,
    });

    const second = setup();
    const readyB = readyFor(second.service, OAUTH, "read");
    second.h.clock.advanceMs(15 * 60 * 1000);
    const refreshedB = second.service.refresh(TEST_ACTOR, {
      session_id: readyB.session_id,
    });

    expect(statusA).toMatchObject({
      state: "refresh_required",
      read_authorized: false,
      write_authorized: false,
    });
    expect(refreshedA).toMatchObject({
      state: "ready",
      subject_state: "verified",
      read_authorized: true,
      diagnostics: [],
    });
    expect(refreshedB).toMatchObject({
      state: refreshedA.state,
      subject_state: refreshedA.subject_state,
      read_authorized: refreshedA.read_authorized,
      write_authorized: refreshedA.write_authorized,
      diagnostics: refreshedA.diagnostics,
    });
    expect(second.oauth.counters.refresh).toBe(first.oauth.counters.refresh);
  });

  it("turns a changed subject into reauth_required without keeping the token", () => {
    const { h, password, service } = setup();
    const ready = readyFor(service, PASSWORD, "read");

    password.rotateSubject("synthetic-other-subject@example.test");
    const changed = service.verifySubject(TEST_ACTOR, {
      session_id: ready.session_id,
    });
    expect(changed).toMatchObject({
      state: "reauth_required",
      subject_state: "changed",
      read_authorized: false,
      write_authorized: false,
    });
    expect(changed.diagnostics).toContain("subject_changed");
    expect(() =>
      service.verifySubject(TEST_ACTOR, { session_id: ready.session_id }),
    ).toThrow(expect.objectContaining({ code: "reauth_required" }));
    expect(h.logLines.join("\n")).not.toContain(
      "synthetic-other-subject@example.test",
    );
  });

  it("keeps read and write purposes separate on the same account", () => {
    const { service } = setup();
    const read = readyFor(service, PASSWORD, "read");
    const write = readyFor(service, OAUTH, "write");

    expect(read).toMatchObject({ read_authorized: true, write_authorized: false });
    expect(write).toMatchObject({ read_authorized: false, write_authorized: true });

    const view = service.listMaintenance(TEST_ACTOR);
    const entry = view.entries.find((item) => item.account_id === ACCOUNT_ID);
    expect(view.token_storage).toBe("process_memory");
    expect(entry).toMatchObject({
      authentication: "synthetic_strategy",
      subject_verified: true,
      needs_human_action: false,
    });
    expect(entry?.sessions).toHaveLength(2);
    expect(JSON.stringify(view)).not.toContain(SUBJECT);
    expect(JSON.stringify(view)).not.toContain("synthetic-secret");

    service.revoke(TEST_ACTOR, { session_id: read.session_id });
    const writeAfterRevoke = service.getStatus(TEST_ACTOR, {
      session_id: write.session_id,
    });
    expect(writeAfterRevoke.write_authorized).toBe(true);
    expect(() =>
      service.getStatus(TEST_ACTOR, { session_id: read.session_id }),
    ).not.toThrow();
  });

  it("blocks new auth and existing sessions while the account is paused or revoked", () => {
    const { h, service } = setup();
    const ready = readyFor(service, OAUTH, "read");

    h.actionCenter.accounts.pause(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      expected_revision: 1,
    });
    const paused = service.getStatus(TEST_ACTOR, {
      session_id: ready.session_id,
    });
    expect(paused).toMatchObject({
      blocked_by_account: true,
      read_authorized: false,
    });
    expect(paused.diagnostics).toContain("account_paused");
    expect(() => beginFor(service, PASSWORD, "read")).toThrow(
      expect.objectContaining({ code: "account_paused" }),
    );
    expect(() =>
      service.refresh(TEST_ACTOR, { session_id: ready.session_id }),
    ).toThrow(expect.objectContaining({ code: "account_paused" }));

    h.actionCenter.accounts.resume(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      expected_revision: 2,
    });
    expect(
      service.getStatus(TEST_ACTOR, { session_id: ready.session_id })
        .read_authorized,
    ).toBe(true);

    h.actionCenter.accounts.revoke(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      expected_revision: 3,
    });
    const revoked = service.getStatus(TEST_ACTOR, {
      session_id: ready.session_id,
    });
    expect(revoked).toMatchObject({
      blocked_by_account: true,
      read_authorized: false,
    });
    expect(revoked.diagnostics).toContain("account_revoked");
    expect(() => beginFor(service, PASSWORD, "read")).toThrow(
      expect.objectContaining({ code: "account_revoked" }),
    );
  });

  it("enforces actors, single-use challenges and capability subsets", () => {
    const { password, service } = setup();
    expect(() =>
      service.begin(TEST_CONTROL_ACTOR, {
        account_id: ACCOUNT_ID,
        strategy_id: PASSWORD,
        purpose: "read",
      }),
    ).toThrow(expect.objectContaining({ code: "forbidden" }));

    const challenge = beginFor(service, PASSWORD, "read");
    expect(() =>
      service.complete(TEST_ACTOR, {
        session_id: challenge.session_id,
        challenge_id: "challenge_999999",
      }),
    ).toThrow(expect.objectContaining({ code: "challenge_invalidated" }));

    const completed = completeFor(service, challenge);
    expect(completed.state).toBe("pending_verification");
    expect(() => completeFor(service, challenge)).toThrow(
      expect.objectContaining({ code: "precondition_failed" }),
    );

    const ready = service.verifySubject(TEST_ACTOR, {
      session_id: challenge.session_id,
    });
    expect(() =>
      service.refresh(TEST_ACTOR, { session_id: ready.session_id }),
    ).toThrow(expect.objectContaining({ code: "precondition_failed" }));
    expect(password.counters.refresh).toBe(0);

    const revoked = service.revoke(TEST_ACTOR, { session_id: ready.session_id });
    expect(revoked.state).toBe("revoked");
    expect(
      service.revoke(TEST_ACTOR, { session_id: ready.session_id }).revision,
    ).toBe(revoked.revision);
    expect(() =>
      service.getStatus(TEST_ACTOR, { session_id: "auth_session_999999" }),
    ).toThrow(expect.objectContaining({ code: "precondition_failed" }));
  });

  it("expires an unused challenge and requires a fresh session", () => {
    const { h, service } = setup();
    const challenge = beginFor(service, PASSWORD, "read");
    h.clock.advanceMs(5 * 60 * 1000);

    expect(() => completeFor(service, challenge)).toThrow(
      expect.objectContaining({ code: "challenge_expired" }),
    );
    const expired = service.getStatus(TEST_ACTOR, {
      session_id: challenge.session_id,
    });
    expect(expired.state).toBe("reauth_required");
    expect(expired.diagnostics).toContain("challenge_expired");

    const replacement = beginFor(service, PASSWORD, "read");
    expect(replacement.session_id).not.toBe(challenge.session_id);
  });

  it("projects credential metadata without ids, scopes or subject text", () => {
    const { h, service } = setup();
    const credential = {
      credential_id: makeCredentialId(h.ids.next("credential")),
      account_id: ACCOUNT_ID,
      connector_id: h.connector.connector_id,
      kind: "personal_access_token" as const,
      scopes: ["read", "write", "synthetic-private-scope-canary"],
      created_at: h.clock.now(),
      updated_at: h.clock.now(),
      expires_at: new Date(Date.parse(h.clock.now()) + 60_000).toISOString(),
    };
    h.store.transaction((tx) => tx.insertCredential(credential));

    const first = service.listMaintenance(TEST_ACTOR).entries[0];
    expect(first).toMatchObject({
      credential_kinds: ["personal_access_token"],
      credential_metadata_expired: false,
      authentication: "not_checked",
      subject_verified: false,
    });
    expect(JSON.stringify(first)).not.toContain(credential.credential_id);
    expect(JSON.stringify(first)).not.toContain("synthetic-private-scope-canary");
    expect(JSON.stringify(first)).not.toContain(SUBJECT);

    h.clock.advanceMs(60_000);
    expect(
      service.listMaintenance(TEST_ACTOR).entries[0]?.credential_metadata_expired,
    ).toBe(true);
  });

  it("rejects duplicate strategies and capabilities without implementations", () => {
    const { h, password } = setup();
    expect(
      () =>
        new AccountAuthService({
          deps: h.deps,
          strategies: [password, password],
        }),
    ).toThrow(expect.objectContaining({ code: "invalid_request" }));

    const incomplete: AuthStrategy = {
      descriptor: {
        strategy_id: "synthetic-incomplete-v1",
        auth_kind: "password",
        transport: "synthetic",
        capabilities: ["begin", "refresh"],
        challenge_ttl_ms: 60_000,
        session_ttl_ms: 120_000,
        refresh_margin_ms: 30_000,
      },
      begin: () => ({
        challenge_token: "synthetic-secret-challenge",
        user_action: "enter_secret",
        expires_at: "2026-11-15T00:01:00.000Z",
      }),
    };
    expect(
      () =>
        new AccountAuthService({
          deps: h.deps,
          strategies: [incomplete],
        }),
    ).toThrow(expect.objectContaining({ code: "invalid_request" }));
  });

  it("未登记适用范围的策略不能用于其他服务或用途", () => {
    const h = createHarness({ start: "2026-11-15T00:00:00.000Z" });
    harnesses.push(h);
    h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
      account_id: ACCOUNT_ID,
      connector_id: h.connector.connector_id,
      subject: SUBJECT,
    });
    const password = new FakeAuthStrategy({
      strategy_id: PASSWORD,
      auth_kind: "password",
      subject: SUBJECT,
    });
    // 只登记为 email 服务、write 用途。
    const service = new AccountAuthService({
      deps: h.deps,
      strategies: [password],
      strategyScopes: [
        {
          strategy_id: PASSWORD,
          services: ["email"],
          connector_ids: [h.connector.connector_id],
          purposes: ["write"],
        },
      ],
    });

    // 登记的用途可用。
    expect(
      beginFor(service, PASSWORD, "write"),
    ).toMatchObject({ strategy_id: PASSWORD });

    // 未登记的用途被拒绝，即使 auth_kind 相同。
    expect(() => beginFor(service, PASSWORD, "read")).toThrow(
      expect.objectContaining({ code: "precondition_failed" }),
    );

    // 未登记的服务同样拒绝。
    const other = new AccountAuthService({
      deps: h.deps,
      strategies: [password],
      strategyScopes: [
        {
          strategy_id: PASSWORD,
          services: ["course"],
          purposes: ["read", "write"],
        },
      ],
    });
    expect(() => beginFor(other, PASSWORD, "read")).toThrow(
      expect.objectContaining({ code: "precondition_failed" }),
    );

    // 未登记连接器同样拒绝。
    const wrongConnector = new AccountAuthService({
      deps: h.deps,
      strategies: [password],
      strategyScopes: [
        {
          strategy_id: PASSWORD,
          services: ["email"],
          connector_ids: ["synthetic-other-connector"],
          purposes: ["read", "write"],
        },
      ],
    });
    expect(() => beginFor(wrongConnector, PASSWORD, "read")).toThrow(
      expect.objectContaining({ code: "precondition_failed" }),
    );
  });

  it("核验后账户主体变化会阻断读写", () => {
    const { h, service } = setup();
    const ready = readyFor(service, PASSWORD, "write");
    expect(ready).toMatchObject({
      state: "ready",
      subject_state: "verified",
      write_authorized: true,
    });

    // 直接改写账户主体指纹，模拟核验后主体漂移（不经过认证策略）。
    const account = h.store.read((tx) => tx.findAccount(ACCOUNT_ID));
    if (account === undefined) {
      throw new Error("expected account");
    }
    h.store.transaction((tx) =>
      tx.replaceObject(
        account.subject_fingerprint_ref,
        "drifted-subject-fingerprint",
        h.clock.now(),
      ),
    );

    const drifted = service.getStatus(TEST_ACTOR, {
      session_id: ready.session_id,
    });
    expect(drifted).toMatchObject({
      subject_state: "changed",
      read_authorized: false,
      write_authorized: false,
    });
  });
});
