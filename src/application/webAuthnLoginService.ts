/**
 * WebAuthn 登录 ceremony 与手机会话建立（M1-b-5）。
 *
 * 登录挑战只允许一次性消费；验证成功、签名计数更新与挑战消费在同一事务内。
 * 事务提交后才签发内存 HTTP 会话。不创建监听、证书或真实浏览器交互。
 */

import { randomBytes } from "node:crypto";
import type {
  StoredWebAuthnCredential,
  WebAuthnLoginTicket,
} from "../contracts/device.js";
import {
  PAIRED_DEVICE_ORIGIN,
  PAIRED_DEVICE_RP_ID,
  WEBAUTHN_LOGIN_CHALLENGE_TTL_MS,
} from "../contracts/device.js";
import type { DeviceRegistration } from "../contracts/entities.js";
import { AppError } from "../contracts/errors.js";
import { makeApprovalChallengeId, type DeviceId } from "../contracts/ids.js";
import type { MobileSessionTicket } from "../contracts/mobileHttp.js";
import {
  deviceWebAuthnLoginBeginInputSchema,
  deviceWebAuthnLoginCompleteInputSchema,
  parseInput,
} from "../contracts/schemas.js";
import { advanceRevision } from "../domain/invariants.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import type { WebAuthnVerifier } from "../ports/webauthnVerifier.js";
import { parseStoredWebAuthnCredential } from "./deviceCredential.js";
import type { MobileHttpBoundary } from "./mobileHttpBoundary.js";
import {
  appendActivity,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

export interface WebAuthnLoginServiceOptions {
  readonly deps: ApplicationDeps;
  readonly verifier: WebAuthnVerifier;
  readonly sessions: MobileHttpBoundary;
  readonly origin?: string | undefined;
  readonly rpId?: string | undefined;
}

export interface WebAuthnLoginCompletion {
  readonly device_id: DeviceId;
  readonly session: MobileSessionTicket;
}

export class WebAuthnLoginService {
  private readonly deps: ApplicationDeps;
  private readonly verifier: WebAuthnVerifier;
  private readonly sessions: MobileHttpBoundary;
  private readonly origin: string;
  private readonly rpId: string;

  constructor(options: WebAuthnLoginServiceOptions) {
    this.deps = options.deps;
    this.verifier = options.verifier;
    this.sessions = options.sessions;
    this.origin = options.origin ?? PAIRED_DEVICE_ORIGIN;
    this.rpId = options.rpId ?? PAIRED_DEVICE_RP_ID;
  }

  /** 登录是手机未认证入口；只签发随机挑战，不返回账户或私密资料。 */
  begin(input: unknown): WebAuthnLoginTicket {
    const parsed = parseInput(deviceWebAuthnLoginBeginInputSchema, input);
    return runCommand(this.deps, "beginWebAuthnLogin", () => {
      const now = this.deps.clock.now();
      return this.deps.store.transaction((tx) => {
        const device = this.requireActiveDevice(
          tx,
          parsed.device_id as DeviceId,
        );
        let invalidated = 0;
        for (const previous of tx.listWebAuthnLoginChallengesForDevice(
          device.device_id,
        )) {
          if (previous.state !== "issued") {
            continue;
          }
          tx.updateWebAuthnLoginChallenge(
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
          Date.parse(now) + WEBAUTHN_LOGIN_CHALLENGE_TTL_MS,
        ).toISOString();
        tx.insertWebAuthnLoginChallenge({
          challenge_id: challengeId,
          revision: 1,
          device_id: device.device_id,
          challenge,
          origin: this.origin,
          rp_id: this.rpId,
          state: "issued",
          issued_at: now,
          expires_at: expiresAt,
        });
        appendActivity(
          this.deps,
          tx,
          now,
          "device.webauthn_login_started",
          "device",
          device.device_id,
          device.revision,
          1,
        );
        this.deps.logger.info("device.webauthn_login_started", {
          entity_kind: "device",
          device_id: device.device_id,
          challenge_id: challengeId,
          count: invalidated,
        });
        return {
          challenge_id: challengeId,
          challenge,
          expires_at: expiresAt,
          origin: this.origin,
          rp_id: this.rpId,
        };
      });
    });
  }

  /** 验证登录断言、消费挑战并签发内存会话。 */
  complete(input: unknown): WebAuthnLoginCompletion {
    const parsed = parseInput(deviceWebAuthnLoginCompleteInputSchema, input);
    return runCommand(this.deps, "completeWebAuthnLogin", () => {
      const now = this.deps.clock.now();
      if (!this.sessions.canCreateSession) {
        throw new AppError("capacity_exceeded", "手机会话已满");
      }
      const result = this.deps.store.transaction((tx) => {
        const challenge = tx.findWebAuthnLoginChallenge(
          makeApprovalChallengeId(parsed.challenge_id),
        );
        if (challenge === undefined) {
          throw new AppError("precondition_failed", "WebAuthn 登录挑战不存在");
        }
        if (challenge.state === "consumed") {
          throw new AppError("challenge_consumed");
        }
        if (challenge.state === "expired") {
          throw new AppError("challenge_expired");
        }
        if (Date.parse(now) >= Date.parse(challenge.expires_at)) {
          tx.updateWebAuthnLoginChallenge(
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
        const credential = this.loadCredential(tx, device);
        const verification = this.verifier.verify({
          credential: {
            credential_id: credential.credential_id,
            rp_id: credential.rp_id,
            origin: credential.origin,
            algorithm: "ES256",
            public_key_jwk: credential.public_key_jwk,
            sign_count: credential.sign_count,
          },
          assertion: {
            credential_id: parsed.credential_id,
            client_data_json: parsed.client_data_json,
            authenticator_data: parsed.authenticator_data,
            signature: parsed.signature,
          },
          expected_challenge: challenge.challenge,
          expected_origin: challenge.origin,
          expected_rp_id: challenge.rp_id,
        });
        if (device.credential_ref === undefined) {
          throw new AppError("device_key_missing");
        }
        const refreshed = tx.replaceObject(
          device.credential_ref,
          JSON.stringify({
            ...credential,
            sign_count: verification.new_sign_count,
          }),
          now,
        );
        const updated: DeviceRegistration = {
          ...device,
          revision: advanceRevision(device.revision),
          credential_ref: refreshed.ref,
          last_verified_at: now,
          updated_at: now,
        };
        tx.updateDevice(updated, device.revision);
        tx.updateWebAuthnLoginChallenge(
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
          "device.webauthn_logged_in",
          "device",
          updated.device_id,
          updated.revision,
          1,
        );
        this.deps.logger.info("device.webauthn_logged_in", {
          entity_kind: "device",
          device_id: updated.device_id,
          revision: updated.revision,
        });
        return {
          kind: "logged_in" as const,
          device_id: updated.device_id,
          // AUDIT-45：记录本次登录使用的凭据对象标识，供会话鉴权复核。
          credential_ref: updated.credential_ref?.object_id,
        };
      });
      if (result.kind === "expired") {
        this.deps.logger.warn("device.webauthn_login_rejected", {
          code: "challenge_expired",
          count: 1,
        });
        throw new AppError("challenge_expired");
      }
      return {
        device_id: result.device_id,
        session: this.sessions.createSession(
          result.device_id,
          result.credential_ref,
        ),
      };
    });
  }

  private requireActiveDevice(
    tx: DomainTransaction,
    deviceId: DeviceId,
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

  private loadCredential(
    tx: DomainTransaction,
    device: DeviceRegistration,
  ): StoredWebAuthnCredential {
    if (device.credential_ref === undefined) {
      throw new AppError("device_key_missing");
    }
    let text: string;
    try {
      text = tx.getObject(device.credential_ref).content;
    } catch {
      throw new AppError("device_key_missing", "设备凭据已不可用");
    }
    return parseStoredWebAuthnCredential(text);
  }
}