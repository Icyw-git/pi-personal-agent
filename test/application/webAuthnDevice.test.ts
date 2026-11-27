/**
 * M1-b-3：WebAuthn 注册与批准接入设备台账（L0）。
 *
 * 使用真实 P-256 密钥、CBOR 注册响应、临时私有库和 fake 邮件连接器；
 * 不启动浏览器、不接 HTTP/证书，不调用任何真实外部服务。
 */
import {
  createHash,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type {
  DevicePairingCompletion,
  WebAuthnRegistrationCompletion,
  WebAuthnRegistrationTicket,
} from "../../src/contracts/device.js";
import {
  DEFAULT_STORE_LIMITS,
  DOMAIN_DB_SCHEMA_VERSION,
} from "../../src/contracts/common.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  makeApprovalChallengeId,
  makeDeviceId,
  makePlanId,
} from "../../src/contracts/ids.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import { Es256WebAuthnVerifier } from "../../src/adapters/webauthn/webAuthnVerifier.js";
import { openPrivateDomainStore } from "../../src/infrastructure/sqlite/domainStore.js";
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

const ACCOUNT_ID = "synthetic_webauthn";
const CREDENTIAL_ID = Buffer.from("webauthn-device-credential-0001");
const BODY_CANARY = "CANARY-M1B3-BODY-77a1";

interface KeyFixture {
  readonly privateKey: KeyObject;
  readonly x: Buffer;
  readonly y: Buffer;
}

function keyFixture(): KeyFixture {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const jwk = publicKey.export({ format: "jwk" }) as unknown as Record<
    string,
    string
  >;
  return {
    privateKey,
    x: Buffer.from(jwk.x ?? "", "base64url"),
    y: Buffer.from(jwk.y ?? "", "base64url"),
  };
}

function cborHead(major: number, value: number): Buffer {
  if (value < 24) return Buffer.from([(major << 5) | value]);
  if (value < 256) return Buffer.from([(major << 5) | 24, value]);
  if (value < 65_536) {
    const bytes = Buffer.alloc(3);
    bytes[0] = (major << 5) | 25;
    bytes.writeUInt16BE(value, 1);
    return bytes;
  }
  const bytes = Buffer.alloc(5);
  bytes[0] = (major << 5) | 26;
  bytes.writeUInt32BE(value, 1);
  return bytes;
}

function encodeCbor(value: unknown): Buffer {
  if (typeof value === "number") {
    return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
  }
  if (typeof value === "string") {
    const bytes = Buffer.from(value, "utf8");
    return Buffer.concat([cborHead(3, bytes.length), bytes]);
  }
  if (Buffer.isBuffer(value)) {
    return Buffer.concat([cborHead(2, value.length), value]);
  }
  if (Array.isArray(value)) {
    return Buffer.concat([
      cborHead(4, value.length),
      ...value.map((item) => encodeCbor(item)),
    ]);
  }
  if (value instanceof Map) {
    const entries = [...value.entries()].map(([key, item]) =>
      Buffer.concat([encodeCbor(key), encodeCbor(item)]),
    );
    return Buffer.concat([cborHead(5, entries.length), ...entries]);
  }
  throw new Error("unsupported test cbor value");
}

function registrationResponse(
  fixture: KeyFixture,
  ticket: WebAuthnRegistrationTicket,
  options: {
    readonly challenge?: string | undefined;
    readonly origin?: string | undefined;
    readonly rpId?: string | undefined;
    readonly flags?: number | undefined;
    readonly cose?: Map<unknown, unknown> | undefined;
  } = {},
) {
  const credentialId = CREDENTIAL_ID;
  const counter = Buffer.alloc(4);
  const authData = Buffer.concat([
    createHash("sha256")
      .update(options.rpId ?? ticket.rp_id, "utf8")
      .digest(),
    Buffer.from([options.flags ?? 0x45]),
    counter,
    Buffer.alloc(16),
    Buffer.from([(credentialId.length >> 8) & 0xff, credentialId.length & 0xff]),
    credentialId,
    encodeCbor(
      options.cose ??
        new Map<unknown, unknown>([
          [1, 2],
          [3, -7],
          [-1, 1],
          [-2, fixture.x],
          [-3, fixture.y],
        ]),
    ),
  ]);
  const attestation = new Map<unknown, unknown>([
    ["fmt", "none"],
    ["attStmt", new Map()],
    ["authData", authData],
  ]);
  return {
    credential_id: credentialId.toString("base64url"),
    client_data_json: JSON.stringify({
      type: "webauthn.create",
      challenge: options.challenge ?? ticket.challenge,
      origin: options.origin ?? ticket.origin,
      crossOrigin: false,
    }),
    attestation_object: encodeCbor(attestation).toString("base64url"),
  };
}

function assertionFor(
  fixture: KeyFixture,
  ticket: {
    readonly challenge_digest: string;
    readonly origin: string;
    readonly rp_id: string;
  },
  options: {
    readonly challenge?: string | undefined;
    readonly origin?: string | undefined;
    readonly rpId?: string | undefined;
    readonly signCount?: number | undefined;
  } = {},
) {
  const challenge = Buffer.from(ticket.challenge_digest, "hex").toString(
    "base64url",
  );
  const clientDataJSON = JSON.stringify({
    type: "webauthn.get",
    challenge: options.challenge ?? challenge,
    origin: options.origin ?? ticket.origin,
    crossOrigin: false,
  });
  const counter = Buffer.alloc(4);
  counter.writeUInt32BE(options.signCount ?? 1);
  const authData = Buffer.concat([
    createHash("sha256")
      .update(options.rpId ?? ticket.rp_id, "utf8")
      .digest(),
    Buffer.from([0x05]),
    counter,
  ]);
  const signed = Buffer.concat([
    authData,
    createHash("sha256").update(clientDataJSON, "utf8").digest(),
  ]);
  const signature = sign("sha256", signed, {
    key: fixture.privateKey,
    dsaEncoding: "der",
  });
  return {
    credential_id: CREDENTIAL_ID.toString("base64url"),
    client_data_json: clientDataJSON,
    authenticator_data: authData.toString("base64url"),
    signature: signature.toString("base64url"),
  };
}

const harnesses: Harness[] = [];
afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function harness(limits = DEFAULT_STORE_LIMITS): Harness {
  const created = createHarness({
    webauthnVerifier: new Es256WebAuthnVerifier(),
    limits,
  });
  harnesses.push(created);
  return created;
}

function connectAndPrepare(h: Harness) {
  h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    subject: "synthetic-webauthn@example.test",
    connector_id: "fake-email",
  });
  return h.actionCenter.actions.prepare(TEST_ACTOR, {
    account_id: ACCOUNT_ID,
    to: ["casey@example.test"],
    subject: "WebAuthn 设备批准",
    body: BODY_CANARY,
    visibility: "private",
    expires_in_ms: 3_600_000,
  });
}

function pairDevice(h: Harness, nodeId = "node-webauthn"): DevicePairingCompletion {
  h.workbench.workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });
  const ticket = h.workbench.workbench.beginDevicePairing(TEST_ACTOR, {
    label: "WebAuthn 手机",
  });
  return h.workbench.workbench.completeDevicePairing(TEST_ACTOR, {
    pairing_id: ticket.pairing_id,
    code: ticket.pairing_code,
    node_id: nodeId,
  });
}

function register(
  h: Harness,
  deviceId: string,
  fixture: KeyFixture,
): {
  readonly ticket: WebAuthnRegistrationTicket;
  readonly completion: WebAuthnRegistrationCompletion;
} {
  const ticket = h.workbench.workbench.beginWebAuthnRegistration(TEST_ACTOR, {
    device_id: deviceId,
  });
  const completion = h.workbench.workbench.completeWebAuthnRegistration(
    TEST_ACTOR,
    {
      challenge_id: ticket.challenge_id,
      ...registrationResponse(fixture, ticket),
    },
  );
  return { ticket, completion };
}

function expectCode(action: () => unknown, code: string): AppError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return error as AppError;
  }
  throw new Error(`expected ${code}`);
}

function storedCredential(h: Harness, deviceId: string) {
  return h.store.read((tx) => {
    const device = tx.findDevice(makeDeviceId(deviceId));
    if (device?.credential_ref === undefined) {
      throw new Error("missing device credential");
    }
    return JSON.parse(tx.getObject(device.credential_ref).content) as Record<
      string,
      unknown
    >;
  });
}

describe("WebAuthn device registration and approval", () => {
  it("registers a WebAuthn credential, approves once, and dispatches once", async () => {
    const h = harness();
    const prepared = connectAndPrepare(h);
    const completion = pairDevice(h);
    const fixture = keyFixture();
    const registered = register(h, completion.device_id, fixture);
    expect(registered.completion.sign_count).toBe(0);
    expect(storedCredential(h, completion.device_id)).toMatchObject({
      algorithm: "webauthn-es256",
      credential_id: CREDENTIAL_ID.toString("base64url"),
      sign_count: 0,
    });

    const device = pairedDeviceActor(completion.device_id);
    const preview = h.workbench.deviceApprovals.requestApprovalChallenge(device, {
      plan_id: prepared.view.plan.plan_id,
    });
    const assertion = assertionFor(fixture, {
      challenge_digest: preview.challenge_digest,
      origin: preview.origin,
      rp_id: "workbench.pi.local",
    });
    const approval = h.workbench.deviceApprovals.approveActionWithWebAuthn(
      device,
      {
        challenge_id: preview.challenge_id,
        expected_revision: preview.plan_revision,
        ...assertion,
      },
    );
    expect(approval.approver.surface).toBe("paired_device");
    expect(
      h.store.read((tx) =>
        tx.findApprovalChallenge(
          makeApprovalChallengeId(preview.challenge_id),
        ),
      )?.state,
    ).toBe("consumed");
    expect(storedCredential(h, completion.device_id).sign_count).toBe(1);
    expect(h.connector.sendCount).toBe(0);

    const approved = h.store.read((tx) =>
      tx.findActionPlan(makePlanId(prepared.view.plan.plan_id)),
    );
    if (approved === undefined) throw new Error("missing approved plan");
    const outcome = await h.workbench.deviceApprovals.dispatchApprovedPlan(
      device,
      {
        plan_id: approved.plan_id,
        expected_revision: approved.revision,
        approval_id: approval.approval_id,
      },
    );
    expect(outcome.receipt.execution_state).toBe("succeeded");
    expect(h.connector.sendCount).toBe(1);

    // 同一批次重放：挑战已消费，不再触发第二次批准或派发。
    expectCode(
      () =>
        h.workbench.deviceApprovals.approveActionWithWebAuthn(device, {
          challenge_id: preview.challenge_id,
          expected_revision: preview.plan_revision,
          ...assertion,
        }),
      "challenge_consumed",
    );
    expect(h.connector.sendCount).toBe(1);
  });

  it("rejects synthetic approval once the device holds a WebAuthn credential", () => {
    const h = harness();
    const prepared = connectAndPrepare(h);
    const completion = pairDevice(h);
    register(h, completion.device_id, keyFixture());
    const device = pairedDeviceActor(completion.device_id);
    const preview = h.workbench.deviceApprovals.requestApprovalChallenge(device, {
      plan_id: prepared.view.plan.plan_id,
    });
    expectCode(
      () =>
        h.workbench.deviceApprovals.approveAction(device, {
          challenge_id: preview.challenge_id,
          expected_revision: preview.plan_revision,
          credential_id: "synthetic",
          origin: preview.origin,
          node_id: "node-webauthn",
          user_verification: true,
          assertion_id: "assertion-1",
          signature: "synthetic",
        }),
      "device_key_missing",
    );
    expect(h.connector.sendCount).toBe(0);
  });

  it("rejects wrong origin/RP/challenge without consuming the approval challenge", () => {
    const h = harness();
    const prepared = connectAndPrepare(h);
    const completion = pairDevice(h);
    const fixture = keyFixture();
    register(h, completion.device_id, fixture);
    const device = pairedDeviceActor(completion.device_id);
    const preview = h.workbench.deviceApprovals.requestApprovalChallenge(device, {
      plan_id: prepared.view.plan.plan_id,
    });
    const base = assertionFor(fixture, {
      challenge_digest: preview.challenge_digest,
      origin: preview.origin,
      rp_id: "workbench.pi.local",
    });
    expectCode(
      () =>
        h.workbench.deviceApprovals.approveActionWithWebAuthn(device, {
          challenge_id: preview.challenge_id,
          expected_revision: preview.plan_revision,
          ...base,
          client_data_json: base.client_data_json.replace(
            "https://workbench.pi.local",
            "https://attacker.example",
          ),
        }),
      "origin_mismatch",
    );
    const wrongRp = assertionFor(fixture, {
      challenge_digest: preview.challenge_digest,
      origin: preview.origin,
      rp_id: "other.example",
    });
    expectCode(
      () =>
        h.workbench.deviceApprovals.approveActionWithWebAuthn(device, {
          challenge_id: preview.challenge_id,
          expected_revision: preview.plan_revision,
          ...wrongRp,
        }),
      "relying_party_mismatch",
    );
    const wrongChallenge = assertionFor(
      fixture,
      {
        challenge_digest: preview.challenge_digest,
        origin: preview.origin,
        rp_id: "workbench.pi.local",
      },
      { challenge: "other-challenge" },
    );
    expectCode(
      () =>
        h.workbench.deviceApprovals.approveActionWithWebAuthn(device, {
          challenge_id: preview.challenge_id,
          expected_revision: preview.plan_revision,
          ...wrongChallenge,
        }),
      "assertion_invalid",
    );
    expect(
      h.store.read((tx) =>
        tx.findApprovalChallenge(
          makeApprovalChallengeId(preview.challenge_id),
        ),
      )?.state,
    ).toBe("issued");
    expect(h.connector.sendCount).toBe(0);
  });

  it("rejects registration replay and expired registration challenge", () => {
    const h = harness();
    const completion = pairDevice(h);
    const fixture = keyFixture();
    const registered = register(h, completion.device_id, fixture);
    const ticket = registered.ticket;
    expectCode(
      () =>
        h.workbench.workbench.completeWebAuthnRegistration(TEST_ACTOR, {
          challenge_id: ticket.challenge_id,
          ...registrationResponse(fixture, ticket),
        }),
      "challenge_consumed",
    );

    const next = h.workbench.workbench.beginWebAuthnRegistration(TEST_ACTOR, {
      device_id: completion.device_id,
    });
    h.clock.advanceMs(2 * 60 * 1000);
    expectCode(
      () =>
        h.workbench.workbench.completeWebAuthnRegistration(TEST_ACTOR, {
          challenge_id: next.challenge_id,
          ...registrationResponse(fixture, next),
        }),
      "challenge_expired",
    );
  });

  it("reclaims consumed and elapsed registration challenges at limit one after reopening", () => {
    const h = harness({ ...DEFAULT_STORE_LIMITS, maxWebAuthnRegistrationChallenges: 1 });
    const first = pairDevice(h);
    const second = pairDevice(h, "node-webauthn-second");
    const consumed = register(h, first.device_id, keyFixture()).ticket;
    register(h, first.device_id, keyFixture());

    const outstanding = h.workbench.workbench.beginWebAuthnRegistration(TEST_ACTOR, {
      device_id: first.device_id,
    });
    expectCode(
      () => h.workbench.workbench.beginWebAuthnRegistration(TEST_ACTOR, {
        device_id: second.device_id,
      }),
      "capacity_exceeded",
    );
    h.clock.advanceMs(Date.parse(outstanding.expires_at) - Date.parse(h.clock.now()));
    h.reopen();
    h.workbench.workbench.openSession(TEST_ACTOR, { code: TEST_UNLOCK_CODE });

    register(h, second.device_id, keyFixture());
    expect(h.store.read((tx) => tx.countWebAuthnRegistrationChallenges())).toBe(1);
    for (const old of [consumed, outstanding]) {
      expectCode(
        () => h.workbench.workbench.completeWebAuthnRegistration(TEST_ACTOR, {
          challenge_id: old.challenge_id,
          ...registrationResponse(keyFixture(), old),
        }),
        "precondition_failed",
      );
    }
  });

  it("requires an unlocked local actor to replace the device credential", () => {
    const h = harness();
    const completion = pairDevice(h);
    expectCode(
      () =>
        h.workbench.workbench.beginWebAuthnRegistration(h.controlActor, {
          device_id: completion.device_id,
        }),
      "forbidden",
    );
    h.workbench.workbench.lockSession(TEST_ACTOR);
    expectCode(
      () =>
        h.workbench.workbench.beginWebAuthnRegistration(TEST_ACTOR, {
          device_id: completion.device_id,
        }),
      "unauthenticated",
    );
  });

  it("upgrades a v16 database with the registration and login challenge tables", () => {
    const h = harness();
    h.store.close();
    const dbPath = join(h.root, "private-domain.sqlite");
    const db = new DatabaseSync(dbPath);
    db.prepare("DELETE FROM schema_migrations WHERE version >= 17").run();
    db.exec("DROP TABLE webauthn_login_challenges");
    db.exec("DROP TABLE webauthn_registration_challenges");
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
    // v24 的课程列、v25 的挑战主体列与 v27 的草稿事务绑定也要一并回退，
    // 才能让 17–39 全部重放。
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
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('webauthn_registration_challenges', 'webauthn_login_challenges', 'resource_activations') ORDER BY name",
      )
      .all() as unknown as readonly { readonly name: string }[];
    check.close();
    expect(version.version).toBe(DOMAIN_DB_SCHEMA_VERSION);
    expect(tables.map((row) => row.name)).toEqual([
      "resource_activations",
      "webauthn_login_challenges",
      "webauthn_registration_challenges",
    ]);
  });
});
