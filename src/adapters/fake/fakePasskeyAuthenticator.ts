/**
 * 合成 passkey 验证器（L0）。
 *
 * 用 HMAC 模拟“设备私钥签名、broker 用登记材料验签”的绑定关系：
 * 签名固定 credential、挑战摘要、来源、节点和用户验证标志。
 * 这不是 WebAuthn，也不生成真实密钥；rootKey 只存在于适配器内，
 * 生产组合根必须替换为真实验证器后才允许接入真实设备。
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type {
  DeviceCredential,
  SyntheticPasskeyAssertionInput,
} from "../../contracts/device.js";
import { PAIRED_DEVICE_ORIGIN } from "../../contracts/device.js";
import type { DeviceId } from "../../contracts/ids.js";
import type {
  PasskeyAssertionVerification,
  PasskeyAuthenticator,
} from "../../ports/passkey.js";

export interface FakePasskeyAuthenticatorOptions {
  /** 仅内存中的合成根密钥；重启后必须显式注入相同值才能验证旧签名。 */
  readonly rootKey?: string | undefined;
}

export class FakePasskeyAuthenticator implements PasskeyAuthenticator {
  readonly kind = "synthetic_passkey";
  private readonly rootKey: string;

  constructor(options: FakePasskeyAuthenticatorOptions = {}) {
    this.rootKey = options.rootKey ?? "synthetic-passkey-root-v1";
  }

  registerDevice(
    deviceId: DeviceId,
    nodeId: string,
    now: string,
  ): DeviceCredential {
    const credentialId = this.credentialId(deviceId);
    return {
      credential_id: credentialId,
      device_id: deviceId,
      verifier: this.verifier(credentialId),
      node_id: nodeId,
      origin: PAIRED_DEVICE_ORIGIN,
      algorithm: "synthetic-hmac-sha256",
      created_at: now,
    };
  }

  verifyAssertion(input: PasskeyAssertionVerification): boolean {
    const { credential } = input;
    if (!input.user_verification) {
      return false;
    }
    if (credential.algorithm !== "synthetic-hmac-sha256") {
      return false;
    }
    const expected = Buffer.from(
      this.signatureFor(
        credential.credential_id,
        input.challenge_digest,
        input.origin,
        input.node_id,
        input.user_verification,
      ),
      "utf8",
    );
    const actual = Buffer.from(input.signature, "utf8");
    return (
      expected.length === actual.length && timingSafeEqual(expected, actual)
    );
  }

  /**
   * 设备侧签名辅助。
   *
   * 只用于合成手机与测试；broker 组合根从不调用它签发批准。
   */
  signAssertion(
    credential: DeviceCredential,
    challengeDigest: string,
    options: {
      readonly origin?: string | undefined;
      readonly node_id?: string | undefined;
      readonly user_verification?: boolean | undefined;
      readonly assertion_id?: string | undefined;
    } = {},
  ): SyntheticPasskeyAssertionInput {
    const userVerification = options.user_verification ?? true;
    const origin = options.origin ?? credential.origin;
    const nodeId = options.node_id ?? credential.node_id;
    return {
      credential_id: credential.credential_id,
      origin,
      node_id: nodeId,
      user_verification: userVerification,
      assertion_id:
        options.assertion_id ?? `assertion_${randomBytes(9).toString("hex")}`,
      signature: this.signatureFor(
        credential.credential_id,
        challengeDigest,
        origin,
        nodeId,
        userVerification,
      ),
    };
  }

  private credentialId(deviceId: DeviceId): string {
    return `credential_${this.mac(`credential|${deviceId}`).slice(0, 32)}`;
  }

  private verifier(credentialId: string): string {
    return this.mac(`verifier|${credentialId}`);
  }

  private signatureFor(
    credentialId: string,
    challengeDigest: string,
    origin: string,
    nodeId: string,
    userVerification: boolean,
  ): string {
    return this.mac(
      `assertion|${credentialId}|${challengeDigest}|${origin}|${nodeId}|${String(userVerification)}`,
    );
  }

  private mac(text: string): string {
    return createHmac("sha256", this.rootKey).update(text, "utf8").digest("hex");
  }
}
