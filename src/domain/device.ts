/**
 * 合成设备与配对/挑战状态机。
 *
 * R4-a 只允许本机登记 active 设备，并由飞书发起 freeze/revoke 降权；
 * R4-b 增加短时配对码与一次性批准挑战，但仍是合成 passkey，不是真实 WebAuthn。
 */

import { createHash, timingSafeEqual } from "node:crypto";
import type { ObjectRef } from "../contracts/common.js";
import type {
  ApprovalChallenge,
  ApprovalSubjectKind,
  DevicePairing,
} from "../contracts/device.js";
import { AppError } from "../contracts/errors.js";
import type { DeviceRegistration, DeviceState } from "../contracts/entities.js";
import type { DeviceId } from "../contracts/ids.js";
import { advanceRevision, expectRevision } from "./invariants.js";

const DEVICE_TRANSITIONS: Readonly<Record<DeviceState, readonly DeviceState[]>> = {
  pairing: ["active", "revoked"],
  active: ["frozen", "revoked"],
  frozen: ["active", "revoked"],
  revoked: [],
};

export function assertDeviceTransition(from: DeviceState, to: DeviceState): void {
  if (!DEVICE_TRANSITIONS[from].includes(to)) {
    throw new AppError("precondition_failed", `设备不能从 ${from} 变为 ${to}`);
  }
}

export function requireActivePairedDevice(
  device: DeviceRegistration | undefined,
): DeviceRegistration {
  if (device === undefined || device.state === "pairing") {
    throw new AppError("device_unpaired");
  }
  if (device.state === "frozen") throw new AppError("device_frozen");
  if (device.state === "revoked") throw new AppError("device_revoked");
  if (device.credential_ref === undefined || device.node_id === undefined) {
    throw new AppError("device_key_missing");
  }
  return device;
}

function transition(
  device: DeviceRegistration,
  expectedRevision: number,
  to: DeviceState,
  now: string,
): DeviceRegistration {
  expectRevision(device.revision, expectedRevision);
  assertDeviceTransition(device.state, to);
  return {
    ...device,
    state: to,
    revision: advanceRevision(device.revision),
    ...(to === "frozen" ? { frozen_at: now } : {}),
    ...(to === "revoked" ? { revoked_at: now } : {}),
    updated_at: now,
  };
}

export function freezeDevice(
  device: DeviceRegistration,
  expectedRevision: number,
  now: string,
): DeviceRegistration {
  return transition(device, expectedRevision, "frozen", now);
}

export function revokeDevice(
  device: DeviceRegistration,
  expectedRevision: number,
  now: string,
): DeviceRegistration {
  return transition(device, expectedRevision, "revoked", now);
}

export function activatePairedDevice(
  device: DeviceRegistration,
  expectedRevision: number,
  credentialRef: ObjectRef,
  nodeId: string,
  now: string,
): DeviceRegistration {
  expectRevision(device.revision, expectedRevision);
  assertDeviceTransition(device.state, "active");
  return {
    ...device,
    state: "active",
    revision: advanceRevision(device.revision),
    credential_ref: credentialRef,
    node_id: nodeId,
    paired_at: now,
    last_verified_at: now,
    updated_at: now,
  };
}

export function touchDeviceVerification(
  device: DeviceRegistration,
  now: string,
): DeviceRegistration {
  return {
    ...device,
    revision: advanceRevision(device.revision),
    last_verified_at: now,
    updated_at: now,
  };
}

/** 配对码摘要绑定 pairing_id，避免相同短码在不同票据之间复用。 */
export function pairingCodeDigest(pairingId: string, code: string): string {
  return createHash("sha256")
    .update(`pairing.v1\n${pairingId}\n${code}`, "utf8")
    .digest("hex");
}

export function pairingCodeMatches(
  expectedDigest: string,
  pairingId: string,
  code: string,
): boolean {
  const actual = Buffer.from(pairingCodeDigest(pairingId, code), "utf8");
  const expected = Buffer.from(expectedDigest, "utf8");
  return (
    actual.length === expected.length && timingSafeEqual(actual, expected)
  );
}

export type PairingProblem = "consumed" | "exhausted" | "expired" | undefined;

export function pairingProblem(
  pairing: DevicePairing,
  now: string,
): PairingProblem {
  if (pairing.state === "consumed") {
    return "consumed";
  }
  if (pairing.state === "exhausted") {
    return "exhausted";
  }
  if (Date.parse(now) >= Date.parse(pairing.code_expires_at)) {
    return "expired";
  }
  return undefined;
}

export const APPROVAL_CHALLENGE_VERSION = "approval.challenge.v2";

export interface ApprovalChallengeBinding {
  readonly subject_kind: ApprovalSubjectKind;
  readonly device_id: DeviceId;
  readonly plan_id: string;
  readonly plan_revision: number;
  readonly account_subject_ref: ObjectRef;
  readonly payload_digest: string;
  readonly nonce: string;
  readonly expires_at: string;
  readonly origin: string;
}

/**
 * 挑战摘要固定版本、台账类型、设备、计划、revision、账户主体、载荷摘要、
 * nonce、期限和来源。任一绑定变化都会让设备签名不再匹配；加入台账类型
 * 后，同一挑战不能跨台账复用。
 */
export function approvalChallengeDigest(
  binding: ApprovalChallengeBinding,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        APPROVAL_CHALLENGE_VERSION,
        binding.subject_kind,
        binding.device_id,
        binding.plan_id,
        String(binding.plan_revision),
        binding.account_subject_ref.object_id,
        String(binding.account_subject_ref.generation),
        String(binding.account_subject_ref.object_revision),
        binding.payload_digest,
        binding.nonce,
        binding.expires_at,
        binding.origin,
      ]),
      "utf8",
    )
    .digest("hex");
}

export type ChallengeProblem = "consumed" | "invalidated" | "expired" | undefined;

export function approvalChallengeProblem(
  challenge: ApprovalChallenge,
  now: string,
): ChallengeProblem {
  if (challenge.state === "consumed") {
    return "consumed";
  }
  if (challenge.state === "invalidated") {
    return "invalidated";
  }
  if (
    challenge.state === "expired" ||
    Date.parse(now) >= Date.parse(challenge.expires_at)
  ) {
    return "expired";
  }
  return undefined;
}
