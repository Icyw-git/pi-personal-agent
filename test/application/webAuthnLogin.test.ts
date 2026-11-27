/**
 * M1-b-5：WebAuthn 登录 ceremony 与会话建立（L0）。
 *
 * 使用真实 P-256 密钥、合成 CBOR 注册、临时私有库和内存 HTTP 会话；
 * 不启动监听、不配证书、不访问真实手机或网络。
 */
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { DevicePairingCompletion } from "../../src/contracts/device.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  DEFAULT_STORE_LIMITS,
  DOMAIN_DB_SCHEMA_VERSION,
} from "../../src/contracts/common.js";
import { MOBILE_SESSION_COOKIE } from "../../src/contracts/mobileHttp.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import { createMobileServices } from "../../src/application/services.js";
import { openPrivateDomainStore } from "../../src/infrastructure/sqlite/domainStore.js";
import { Es256WebAuthnVerifier } from "../../src/adapters/webauthn/webAuthnVerifier.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";
import {
  downgradeApprovalChallengesToV24,
  downgradeEmailDraftsToV26,
} from "../support/migration.js";
import {
  assertionForChallenge,
  createKeyFixture,
  registrationResponse,
  TEST_CREDENTIAL_ID,
} from "../support/webAuthnTestKit.js";

const ORIGIN = "https://workbench.pi.local";
const RP_ID = "workbench.pi.local";

const harnesses: Harness[] = [];
afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function harness(): Harness {
  const created = createHarness({
    webauthnVerifier: new Es256WebAuthnVerifier(),
  });
  harnesses.push(created);
  return created;
}

function pairDevice(h: Harness): DevicePairingCompletion {
  h.workbench.workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
  const ticket = h.workbench.workbench.beginDevicePairing(TEST_ACTOR, {
    label: "登录测试设备",
  });
  return h.workbench.workbench.completeDevicePairing(TEST_ACTOR, {
    pairing_id: ticket.pairing_id,
    code: ticket.pairing_code,
    node_id: "node-login",
  });
}

function registerDevice(h: Harness, deviceId: string) {
  const fixture = createKeyFixture();
  const ticket = h.workbench.workbench.beginWebAuthnRegistration(TEST_ACTOR, {
    device_id: deviceId,
  });
  h.workbench.workbench.completeWebAuthnRegistration(TEST_ACTOR, {
    challenge_id: ticket.challenge_id,
    ...registrationResponse(fixture, {
      challenge: ticket.challenge,
      origin: ticket.origin,
      rpId: ticket.rp_id,
    }),
  });
  return fixture;
}

function mobile(
  h: Harness,
  options: { readonly maxSessions?: number | undefined } = {},
) {
  return createMobileServices({
    deps: h.deps,
    verifier: new Es256WebAuthnVerifier(),
    origin: ORIGIN,
    rpId: RP_ID,
    ...(options.maxSessions === undefined
      ? {}
      : { maxSessions: options.maxSessions }),
  });
}

function cookieOf(setCookie: string): string {
  return setCookie.split(";")[0] ?? "";
}

function expectCode(action: () => unknown, code: string): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

describe("WebAuthn login ceremony", () => {
  it("verifies a login assertion, consumes the challenge and opens a session", () => {
    const h = harness();
    const completion = pairDevice(h);
    const fixture = registerDevice(h, completion.device_id);
    const services = mobile(h);

    const started = services.login.begin({ device_id: completion.device_id });
    const login = services.login.complete({
      challenge_id: started.challenge_id,
      ...assertionForChallenge(fixture, {
        challenge: started.challenge,
        origin: started.origin,
        rpId: started.rp_id,
        signCount: 1,
      }),
    });
    expect(login.device_id).toBe(completion.device_id);
    expect(login.session.set_cookie).toContain(`${MOBILE_SESSION_COOKIE}=`);
    expect(login.session.set_cookie).toContain("Secure");
    expect(login.session.set_cookie).toContain("HttpOnly");

    const context = services.http.authenticate(
      new Request(`${ORIGIN}/pending`, {
        headers: { cookie: cookieOf(login.session.set_cookie) },
      }),
    );
    expect(context.device_id).toBe(completion.device_id);
    expect(context.csrf_token).toBe(login.session.csrf_token);
    expect(
      h.store.read((tx) => tx.findDevice(completion.device_id))?.last_verified_at,
    ).toBe(h.clock.now());

    // 同一 challenge 不能再次登录。
    expectCode(
      () =>
        services.login.complete({
          challenge_id: started.challenge_id,
          ...assertionForChallenge(fixture, {
            challenge: started.challenge,
            origin: started.origin,
            rpId: started.rp_id,
            signCount: 2,
          }),
        }),
      "challenge_consumed",
    );
  });

  it("rejects wrong challenge/origin/RP and keeps the challenge issued", () => {
    const h = harness();
    const completion = pairDevice(h);
    const fixture = registerDevice(h, completion.device_id);
    const services = mobile(h);
    const started = services.login.begin({ device_id: completion.device_id });

    expectCode(
      () =>
        services.login.complete({
          challenge_id: started.challenge_id,
          ...assertionForChallenge(fixture, {
            challenge: "wrong-challenge",
            origin: started.origin,
            rpId: started.rp_id,
            signCount: 1,
          }),
        }),
      "assertion_invalid",
    );
    expectCode(
      () =>
        services.login.complete({
          challenge_id: started.challenge_id,
          ...assertionForChallenge(fixture, {
            challenge: started.challenge,
            origin: "https://attacker.example",
            rpId: started.rp_id,
            signCount: 1,
          }),
        }),
      "origin_mismatch",
    );
    expectCode(
      () =>
        services.login.complete({
          challenge_id: started.challenge_id,
          ...assertionForChallenge(fixture, {
            challenge: started.challenge,
            origin: started.origin,
            rpId: "other.example",
            signCount: 1,
          }),
        }),
      "relying_party_mismatch",
    );
    const accepted = services.login.complete({
      challenge_id: started.challenge_id,
      ...assertionForChallenge(fixture, {
        challenge: started.challenge,
        origin: started.origin,
        rpId: started.rp_id,
        signCount: 1,
      }),
    });
    expect(accepted.session.device_id).toBe(completion.device_id);
  });

  it("expires old challenges and rejects stale sign counts", () => {
    const h = harness();
    const completion = pairDevice(h);
    const fixture = registerDevice(h, completion.device_id);
    const services = mobile(h);
    const first = services.login.begin({ device_id: completion.device_id });
    const second = services.login.begin({ device_id: completion.device_id });
    expectCode(
      () =>
        services.login.complete({
          challenge_id: first.challenge_id,
          ...assertionForChallenge(fixture, {
            challenge: first.challenge,
            origin: first.origin,
            rpId: first.rp_id,
            signCount: 1,
          }),
        }),
      "challenge_expired",
    );

    services.login.complete({
      challenge_id: second.challenge_id,
      ...assertionForChallenge(fixture, {
        challenge: second.challenge,
        origin: second.origin,
        rpId: second.rp_id,
        signCount: 5,
      }),
    });
    const third = services.login.begin({ device_id: completion.device_id });
    expectCode(
      () =>
        services.login.complete({
          challenge_id: third.challenge_id,
          ...assertionForChallenge(fixture, {
            challenge: third.challenge,
            origin: third.origin,
            rpId: third.rp_id,
            signCount: 5,
          }),
        }),
      "stale_assertion",
    );
    h.clock.advanceMs(2 * 60 * 1000);
    expectCode(
      () =>
        services.login.complete({
          challenge_id: third.challenge_id,
          ...assertionForChallenge(fixture, {
            challenge: third.challenge,
            origin: third.origin,
            rpId: third.rp_id,
            signCount: 6,
          }),
        }),
      "challenge_expired",
    );
  });

  it("rejects frozen/revoked devices and synthetic credentials", () => {
    const h = harness();
    const completion = pairDevice(h);
    registerDevice(h, completion.device_id);
    const services = mobile(h);
    const device = pairedDeviceActor(completion.device_id);
    const current = h.store.read((tx) => tx.findDevice(completion.device_id));
    if (current === undefined) throw new Error("missing device");
    h.workbench.feishu.handleInbound(h.controlActor, {
      message_id: "msg-login-freeze",
      kind: "command",
      command: "device.freeze",
      target: {
        kind: "device",
        id: completion.device_id,
        expected_revision: current.revision,
      },
    });
    expectCode(
      () => services.login.begin({ device_id: completion.device_id }),
      "device_frozen",
    );

    const synthetic = harness();
    const syntheticCompletion = pairDevice(synthetic);
    const syntheticServices = mobile(synthetic);
    const ticket = syntheticServices.login.begin({
      device_id: syntheticCompletion.device_id,
    });
    expectCode(
      () =>
        syntheticServices.login.complete({
          challenge_id: ticket.challenge_id,
          ...assertionForChallenge(createKeyFixture(), {
            challenge: ticket.challenge,
            origin: ticket.origin,
            rpId: ticket.rp_id,
            signCount: 1,
            credentialId: TEST_CREDENTIAL_ID,
          }),
        }),
      "device_key_missing",
    );
    expect(device.device_id).toBe(completion.device_id);
  });

  it("does not consume a challenge when session capacity is full", () => {
    const h = harness();
    const completion = pairDevice(h);
    const fixture = registerDevice(h, completion.device_id);
    const services = mobile(h, { maxSessions: 1 });
    services.http.createSession("other-device");
    const started = services.login.begin({ device_id: completion.device_id });
    expectCode(
      () =>
        services.login.complete({
          challenge_id: started.challenge_id,
          ...assertionForChallenge(fixture, {
            challenge: started.challenge,
            origin: started.origin,
            rpId: started.rp_id,
            signCount: 1,
          }),
        }),
      "capacity_exceeded",
    );
    // 容量检查在事务前，挑战仍可继续使用；释放旧会话后重试。
    services.http.revokeDevice("other-device");
    expect(
      services.login.complete({
        challenge_id: started.challenge_id,
        ...assertionForChallenge(fixture, {
          challenge: started.challenge,
          origin: started.origin,
          rpId: started.rp_id,
          signCount: 1,
        }),
      }).session.device_id,
    ).toBe(completion.device_id);
  });

  it("反复 begin 后容量压力下回收终态挑战，仍可继续登录", () => {
    // 收紧上限，让终态挑战必然占满。
    const tightHarness = createHarness({
      webauthnVerifier: new Es256WebAuthnVerifier(),
      limits: { ...DEFAULT_STORE_LIMITS, maxWebAuthnLoginChallenges: 4 },
    });
    harnesses.push(tightHarness);
    const h = tightHarness;
    const completion = pairDevice(h);
    const fixture = registerDevice(h, completion.device_id);
    const tight = mobile(h);

    // 连续 begin 会让旧挑战进入 expired 终态。
    const first = tight.login.begin({ device_id: completion.device_id });
    tight.login.begin({ device_id: completion.device_id });
    tight.login.begin({ device_id: completion.device_id });
    tight.login.begin({ device_id: completion.device_id });

    // 已过期挑战仍按原语义报 challenge_expired，而不是被静默删除。
    expectCode(
      () =>
        tight.login.complete({
          challenge_id: first.challenge_id,
          ...assertionForChallenge(fixture, {
            challenge: first.challenge,
            origin: first.origin,
            rpId: first.rp_id,
            signCount: 1,
          }),
        }),
      "challenge_expired",
    );

    // 再 begin 触发容量回收：终态且已过期的行被清理，不报容量错误。
    const latest = tight.login.begin({ device_id: completion.device_id });
    expect(latest.challenge_id).toBeDefined();
  });

  it("upgrades a v17 database with the login challenge and feishu event tables", () => {
    const h = harness();
    h.store.close();
    const dbPath = join(h.root, "private-domain.sqlite");
    const db = new DatabaseSync(dbPath);
    db.prepare("DELETE FROM schema_migrations WHERE version >= 18").run();
    db.exec("DROP TABLE webauthn_login_challenges");
    db.exec("DROP TABLE feishu_inbound_events");
    db.exec("DROP TABLE resource_activations");
    db.exec("DROP TABLE observation_receipts");
    db.exec("DROP TABLE observation_failures");
    db.exec("DROP TABLE message_send_dispatches");
    db.exec("DROP TABLE message_send_plans");
    db.exec("DROP TABLE improvement_workspaces");
    db.exec("DROP TABLE extension_slots");
    db.exec("DROP TABLE extension_acceptances");
    db.exec("DROP TABLE extension_changes");
    db.exec("DROP TABLE workspace_patch_batches");
    db.exec("DROP TABLE suggestion_prompt_runs");
    db.exec("DROP TABLE suggestion_prompts");
    db.exec("DROP TABLE mobile_agent_upload_chunks; DROP TABLE mobile_agent_uploads");
    db.exec("DROP TABLE mobile_agent_upload_drafts");
    db.exec("DROP TABLE cloud_draft_create_plans");
    db.exec("DROP TABLE mobile_agent_artifacts");
    db.exec("DROP TABLE mobile_agent_handoffs");
    db.exec("DROP TABLE agent_delegations");
    db.exec("DROP TABLE mobile_agent_requests");
    db.exec("DROP TABLE mobile_agent_session_checkpoints");
    db.exec("DROP TABLE mobile_agent_work_items");
    // v24 的课程列与 v25 的挑战主体列也要一并回退，才能让 18–39 全部重放。
    db.exec("DROP INDEX course_upload_plans_safe_ref_idx");
    db.exec("DROP INDEX course_submission_plans_safe_ref_idx");
    db.exec("ALTER TABLE course_upload_plans DROP COLUMN safe_ref");
    db.exec("ALTER TABLE course_submission_plans DROP COLUMN safe_ref");
    downgradeApprovalChallengesToV24(db);
    downgradeEmailDraftsToV26(db);
    db.close();

    const reopened = openPrivateDomainStore({
      dataRoot: h.root,
      clock: h.clock,
      logger: h.logger,
      limits: h.limits,
    });
    reopened.close();
    const check = new DatabaseSync(dbPath);
    const version = check
      .prepare("SELECT MAX(version) AS version FROM schema_migrations")
      .get() as { readonly version: number };
    const tables = check
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('webauthn_login_challenges', 'feishu_inbound_events', 'resource_activations') ORDER BY name",
      )
      .all() as unknown as readonly { readonly name: string }[];
    check.close();
    expect(version.version).toBe(DOMAIN_DB_SCHEMA_VERSION);
    expect(tables.map((row) => row.name)).toEqual([
      "feishu_inbound_events",
      "resource_activations",
      "webauthn_login_challenges",
    ]);
  });
});
