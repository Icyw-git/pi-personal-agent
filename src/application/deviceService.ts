/**
 * R4-b 合成设备配对。
 *
 * 配对只在本机已解锁工作台发起：先生成短时单次配对码，再由设备提交配对码与
 * 合成节点标识完成注册。配对码只保存摘要；明文只在本机响应中出现一次。
 * 冻结/吊销只由飞书降权命令触发（见 controlPlane），配对/解冻不在手机开放。
 */

import { randomBytes } from "node:crypto";
import type {
  DevicePairingCompletion,
  DevicePairingTicket,
  DevicePairing,
  DeviceCredential,
  StoredWebAuthnCredential,
  WebAuthnRegistrationCompletion,
  WebAuthnRegistrationTicket,
} from "../contracts/device.js";
import {
  PAIRED_DEVICE_ORIGIN,
  PAIRED_DEVICE_RP_ID,
  PAIRING_CODE_TTL_MS,
  PAIRING_MAX_ATTEMPTS,
  WEBAUTHN_REGISTRATION_CHALLENGE_TTL_MS,
} from "../contracts/device.js";
import type { DeviceRegistration } from "../contracts/entities.js";
import { AppError } from "../contracts/errors.js";
import {
  makeApprovalChallengeId,
  makeDeviceId,
  makePairingId,
} from "../contracts/ids.js";
import {
  devicePairingBeginInputSchema,
  devicePairingCompleteInputSchema,
  deviceRegisterInputSchema,
  deviceWebAuthnRegistrationBeginInputSchema,
  deviceWebAuthnRegistrationCompleteInputSchema,
  parseInput,
} from "../contracts/schemas.js";
import {
  activatePairedDevice,
  pairingCodeDigest,
  pairingCodeMatches,
  pairingProblem,
} from "../domain/device.js";
import { advanceRevision } from "../domain/invariants.js";
import type { PasskeyAuthenticator } from "../ports/passkey.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import type { WebAuthnVerifier } from "../ports/webauthnVerifier.js";
import { tailscalePeerSchema, type StoredTailscaleCredential } from "./tailscaleDeviceCredential.js";
import {
  appendActivity,
  insertCredentialObject,
  requireActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

export interface DeviceServiceOptions {
  /** 缺省时真实 WebAuthn 注册不可用；合成配对路径不受影响。 */
  readonly webauthnVerifier?: WebAuthnVerifier | undefined;
  readonly webauthnOrigin?: string | undefined;
  readonly webauthnRpId?: string | undefined;
  readonly webauthnRegistrationTtlMs?: number | undefined;
}

type CompletePairingResult =
  | { readonly kind: "paired"; readonly completion: DevicePairingCompletion }
  | { readonly kind: "expired" }
  | { readonly kind: "invalid" };

export class DeviceService {
  private readonly webauthnVerifier: WebAuthnVerifier | undefined;
  private readonly webauthnOrigin: string;
  private readonly webauthnRpId: string;
  private readonly webauthnRegistrationTtlMs: number;

  constructor(
    private readonly deps: ApplicationDeps,
    private readonly authenticator: PasskeyAuthenticator,
    options: DeviceServiceOptions = {},
  ) {
    this.webauthnVerifier = options.webauthnVerifier;
    this.webauthnOrigin = options.webauthnOrigin ?? PAIRED_DEVICE_ORIGIN;
    this.webauthnRpId = options.webauthnRpId ?? PAIRED_DEVICE_RP_ID;
    this.webauthnRegistrationTtlMs =
      options.webauthnRegistrationTtlMs ?? WEBAUTHN_REGISTRATION_CHALLENGE_TTL_MS;
  }

  register(actor: unknown, input: unknown): DeviceRegistration {
    requireActor(actor);
    const parsed = parseInput(deviceRegisterInputSchema, input);
    return runCommand(this.deps, "registerDevice", () => {
      const now = this.deps.clock.now();
      return this.deps.store.transaction((tx) => {
        const device: DeviceRegistration = {
          device_id: makeDeviceId(this.deps.ids.next("device")),
          revision: 1,
          state: "active",
          label: parsed.label,
          paired_by: "local_workbench",
          paired_at: now,
          created_at: now,
          updated_at: now,
        };
        tx.insertDevice(device);
        appendActivity(
          this.deps,
          tx,
          now,
          "device.registered",
          "device",
          device.device_id,
          device.revision,
          1,
        );
        this.deps.logger.info("device.registered", {
          entity_kind: "device",
          device_id: device.device_id,
          state: device.state,
          revision: device.revision,
        });
        return device;
      });
    });
  }

  beginPairing(actor: unknown, input: unknown): DevicePairingTicket {
    requireActor(actor);
    const parsed = parseInput(devicePairingBeginInputSchema, input);
    return runCommand(this.deps, "beginDevicePairing", () => {
      const now = this.deps.clock.now();
      return this.deps.store.transaction((tx) => {
        const device: DeviceRegistration = {
          device_id: makeDeviceId(this.deps.ids.next("device")),
          revision: 1,
          state: "pairing",
          label: parsed.label,
          paired_by: "local_workbench",
          paired_at: now,
          created_at: now,
          updated_at: now,
        };
        tx.insertDevice(device);

        const pairingId = makePairingId(this.deps.ids.next("pairing"));
        const pairingCode = randomBytes(5).toString("hex").toUpperCase();
        const digestRef = insertCredentialObject(
          this.deps,
          tx,
          "pairing_code_digest",
          pairingCodeDigest(pairingId, pairingCode),
          now,
        );
        const expiresAt = new Date(
          Date.parse(now) + PAIRING_CODE_TTL_MS,
        ).toISOString();
        tx.insertPairing({
          pairing_id: pairingId,
          revision: 1,
          device_id: device.device_id,
          code_digest_ref: digestRef,
          code_expires_at: expiresAt,
          attempts: 0,
          max_attempts: PAIRING_MAX_ATTEMPTS,
          state: "issued",
          created_at: now,
          updated_at: now,
        });
        appendActivity(
          this.deps,
          tx,
          now,
          "device.pairing_started",
          "device",
          device.device_id,
          device.revision,
          1,
        );
        this.deps.logger.info("device.pairing_started", {
          entity_kind: "device",
          device_id: device.device_id,
          pairing_id: pairingId,
          state: device.state,
        });
        return {
          pairing_id: pairingId,
          device_id: device.device_id,
          pairing_code: pairingCode,
          expires_at: expiresAt,
          max_attempts: PAIRING_MAX_ATTEMPTS,
        };
      });
    });
  }

  completePairing(actor: unknown, input: unknown): DevicePairingCompletion {
    requireActor(actor);
    const parsed = parseInput(devicePairingCompleteInputSchema, input);
    return this.finishPairing(parsed, (pairing, now) =>
      this.authenticator.registerDevice(pairing.device_id, parsed.node_id, now));
  }

  completeTailscalePairing(actor: unknown, input: unknown, identity: unknown): DevicePairingCompletion {
    requireActor(actor);
    const parsed = parseInput(devicePairingCompleteInputSchema, input);
    const peer = parseInput(tailscalePeerSchema, identity);
    return this.finishPairing({ ...parsed, node_id: peer.node_id }, (pairing, now) => ({
      ...peer,
      algorithm: "tailscale-node-v1",
      credential_id: pairing.pairing_id,
      origin: this.webauthnOrigin,
      created_at: now,
    }));
  }

  private finishPairing(
    parsed: ReturnType<typeof devicePairingCompleteInputSchema.parse>,
    createCredential: (pairing: DevicePairing, now: string) => DeviceCredential | StoredTailscaleCredential,
  ): DevicePairingCompletion {
    return runCommand(this.deps, "completeDevicePairing", () => {
      const now = this.deps.clock.now();
      const result = this.deps.store.transaction(
        (tx): CompletePairingResult => {
          const pairing = tx.findPairing(makePairingId(parsed.pairing_id));
          if (pairing === undefined) {
            throw new AppError("pairing_invalid", "配对票据不存在");
          }
          const device = tx.findDevice(pairing.device_id);
          if (device === undefined) {
            throw new AppError("pairing_invalid", "配对设备不存在");
          }
          if (device.state === "revoked") {
            throw new AppError("device_revoked");
          }
          if (device.state === "active") {
            throw new AppError("pairing_consumed");
          }
          if (device.state !== "pairing") {
            throw new AppError("device_frozen");
          }

          const problem = pairingProblem(pairing, now);
          if (problem === "consumed") {
            throw new AppError("pairing_consumed");
          }
          if (problem === "exhausted") {
            throw new AppError("pairing_invalid", "配对尝试已用尽");
          }
          if (problem === "expired") {
            tx.updatePairing(
              {
                ...pairing,
                revision: advanceRevision(pairing.revision),
                state: "exhausted",
                updated_at: now,
              },
              pairing.revision,
            );
            appendActivity(
              this.deps,
              tx,
              now,
              "device.pairing_rejected",
              "device",
              device.device_id,
              pairing.revision,
              1,
            );
            return { kind: "expired" };
          }

          const expectedDigest = tx.getObject(pairing.code_digest_ref).content;
          if (
            !pairingCodeMatches(expectedDigest, pairing.pairing_id, parsed.code)
          ) {
            const attempts = pairing.attempts + 1;
            const exhausted = attempts >= pairing.max_attempts;
            tx.updatePairing(
              {
                ...pairing,
                revision: advanceRevision(pairing.revision),
                attempts,
                state: exhausted ? "exhausted" : "issued",
                updated_at: now,
              },
              pairing.revision,
            );
            appendActivity(
              this.deps,
              tx,
              now,
              "device.pairing_rejected",
              "device",
              device.device_id,
              pairing.revision,
              1,
            );
            return { kind: "invalid" };
          }

          const nodeConflict = tx
            .listDevices()
            .some(
              (candidate) =>
                candidate.device_id !== device.device_id &&
                candidate.node_id === parsed.node_id,
            );
          if (nodeConflict) {
            throw new AppError(
              "precondition_failed",
              "节点已绑定其他设备",
            );
          }

          const credential = createCredential(pairing, now);
          const credentialRef = insertCredentialObject(
            this.deps,
            tx,
            "device_credential",
            JSON.stringify(credential),
            now,
          );
          const paired = activatePairedDevice(
            device,
            device.revision,
            credentialRef,
            parsed.node_id,
            now,
          );
          tx.updateDevice(paired, device.revision);
          tx.updatePairing(
            {
              ...pairing,
              revision: advanceRevision(pairing.revision),
              state: "consumed",
              consumed_at: now,
              updated_at: now,
            },
            pairing.revision,
          );
          appendActivity(
            this.deps,
            tx,
            now,
            "device.paired",
            "device",
            paired.device_id,
            paired.revision,
            1,
          );
          this.deps.logger.info("device.paired", {
            entity_kind: "device",
            device_id: paired.device_id,
            pairing_id: pairing.pairing_id,
            state: paired.state,
            revision: paired.revision,
          });
          return {
            kind: "paired",
            completion: {
              device_id: paired.device_id,
              revision: paired.revision,
              node_id: parsed.node_id,
              credential_id: credential.credential_id,
              origin: credential.origin,
              paired_at: now,
            },
          };
        },
      );

      if (result.kind === "expired") {
        this.deps.logger.warn("device.pairing_rejected", {
          code: "pairing_expired",
          count: 1,
        });
        throw new AppError("pairing_expired");
      }
      if (result.kind === "invalid") {
        this.deps.logger.warn("device.pairing_rejected", {
          code: "pairing_invalid",
          count: 1,
        });
        throw new AppError("pairing_invalid", "配对码不匹配");
      }
      return result.completion;
    });
  }

  /**
   * 本机为已有设备签发一次性 WebAuthn 注册挑战。
   *
   * 旧注册挑战立即过期；挑战只在本机已解锁的 actor 下签发，不通过手机开放。
   */
  beginWebAuthnRegistration(
    actor: unknown,
    input: unknown,
  ): WebAuthnRegistrationTicket {
    requireActor(actor);
    const parsed = parseInput(deviceWebAuthnRegistrationBeginInputSchema, input);
    return runCommand(this.deps, "beginWebAuthnRegistration", () => {
      const now = this.deps.clock.now();
      return this.deps.store.transaction((tx) => {
        const device = this.requireActiveDevice(tx, makeDeviceId(parsed.device_id));
        if (this.webauthnVerifier === undefined) {
          throw new AppError("connector_unavailable", "WebAuthn 验证器未配置");
        }
        let invalidated = 0;
        for (const previous of tx.listWebAuthnRegistrationChallengesForDevice(
          device.device_id,
        )) {
          if (previous.state !== "issued") {
            continue;
          }
          tx.updateWebAuthnRegistrationChallenge(
            {
              ...previous,
              state: "expired",
              revision: advanceRevision(previous.revision),
            },
            previous.revision,
          );
          invalidated += 1;
        }
        const challenge = randomBytes(32).toString("base64url");
        const challengeId = makeApprovalChallengeId(
          this.deps.ids.next("challenge"),
        );
        const expiresAt = new Date(
          Date.parse(now) + this.webauthnRegistrationTtlMs,
        ).toISOString();
        tx.insertWebAuthnRegistrationChallenge({
          challenge_id: challengeId,
          revision: 1,
          device_id: device.device_id,
          challenge,
          origin: this.webauthnOrigin,
          rp_id: this.webauthnRpId,
          state: "issued",
          issued_at: now,
          expires_at: expiresAt,
        });
        appendActivity(
          this.deps,
          tx,
          now,
          "device.webauthn_registration_started",
          "device",
          device.device_id,
          device.revision,
          1,
        );
        this.deps.logger.info("device.webauthn_registration_started", {
          entity_kind: "device",
          device_id: device.device_id,
          challenge_id: challengeId,
          count: invalidated,
        });
        return {
          challenge_id: challengeId,
          challenge,
          expires_at: expiresAt,
          origin: this.webauthnOrigin,
          rp_id: this.webauthnRpId,
        };
      });
    });
  }

  /** 验证注册响应并替换设备台账中的公开凭据；私钥不进入本地存储。 */
  completeWebAuthnRegistration(
    actor: unknown,
    input: unknown,
  ): WebAuthnRegistrationCompletion {
    requireActor(actor);
    const parsed = parseInput(
      deviceWebAuthnRegistrationCompleteInputSchema,
      input,
    );
    return runCommand(this.deps, "completeWebAuthnRegistration", () => {
      const now = this.deps.clock.now();
      const result = this.deps.store.transaction((tx) => {
        const challenge = tx.findWebAuthnRegistrationChallenge(
          makeApprovalChallengeId(parsed.challenge_id),
        );
        if (challenge === undefined) {
          throw new AppError("precondition_failed", "WebAuthn 注册挑战不存在");
        }
        if (challenge.state === "consumed") {
          throw new AppError("challenge_consumed");
        }
        if (challenge.state === "expired") {
          throw new AppError("challenge_expired");
        }
        if (Date.parse(now) >= Date.parse(challenge.expires_at)) {
          tx.updateWebAuthnRegistrationChallenge(
            {
              ...challenge,
              state: "expired",
              revision: advanceRevision(challenge.revision),
            },
            challenge.revision,
          );
          return { kind: "expired" as const };
        }
        const device = this.requireActiveDevice(tx, challenge.device_id);
        if (this.webauthnVerifier === undefined) {
          throw new AppError("connector_unavailable", "WebAuthn 验证器未配置");
        }
        const record = this.webauthnVerifier.verifyRegistration({
          response: {
            credential_id: parsed.credential_id,
            client_data_json: parsed.client_data_json,
            attestation_object: parsed.attestation_object,
          },
          expected_challenge: challenge.challenge,
          expected_origin: challenge.origin,
          expected_rp_id: challenge.rp_id,
        });
        const stored: StoredWebAuthnCredential = {
          algorithm: "webauthn-es256",
          credential_id: record.credential_id,
          rp_id: record.rp_id,
          origin: record.origin,
          public_key_jwk: record.public_key_jwk,
          sign_count: record.sign_count,
          created_at: now,
        };
        // 会话绑定凭据对象标识。注册换钥签发新标识，签名计数更新沿用旧标识。
        if (device.credential_ref !== undefined) {
          tx.deleteObject(device.credential_ref);
        }
        const credentialRef = insertCredentialObject(
          this.deps,
          tx,
          "device_credential",
          JSON.stringify(stored),
          now,
        );
        const updated: DeviceRegistration = {
          ...device,
          revision: advanceRevision(device.revision),
          credential_ref: credentialRef,
          last_verified_at: now,
          updated_at: now,
        };
        tx.updateDevice(updated, device.revision);
        tx.updateWebAuthnRegistrationChallenge(
          {
            ...challenge,
            state: "consumed",
            consumed_at: now,
            revision: advanceRevision(challenge.revision),
          },
          challenge.revision,
        );
        appendActivity(
          this.deps,
          tx,
          now,
          "device.webauthn_registered",
          "device",
          updated.device_id,
          updated.revision,
          1,
        );
        this.deps.logger.info("device.webauthn_registered", {
          entity_kind: "device",
          device_id: updated.device_id,
          revision: updated.revision,
        });
        return {
          kind: "registered" as const,
          completion: {
            device_id: updated.device_id,
            revision: updated.revision,
            credential_id: record.credential_id,
            sign_count: record.sign_count,
            registered_at: now,
          },
        };
      });
      if (result.kind === "expired") {
        this.deps.logger.warn("device.webauthn_registration_rejected", {
          code: "challenge_expired",
          count: 1,
        });
        throw new AppError("challenge_expired");
      }
      return result.completion;
    });
  }

  private requireActiveDevice(
    tx: DomainTransaction,
    deviceId: DeviceRegistration["device_id"],
  ): DeviceRegistration {
    const device = tx.findDevice(deviceId);
    if (device === undefined || device.state === "pairing") {
      throw new AppError("device_unpaired");
    }
    switch (device.state) {
      case "frozen":
        throw new AppError("device_frozen");
      case "revoked":
        throw new AppError("device_revoked");
      case "active":
        return device;
    }
  }
}
