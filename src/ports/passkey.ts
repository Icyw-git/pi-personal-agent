/**
 * 设备 passkey 验证端口。
 *
 * broker 只保存验证器的公开材料并复查 assertion；私钥、签名原文和用户验证过程
 * 留在设备侧。当前实现是合成的 HMAC 适配器，用于验证绑定逻辑，不是 WebAuthn。
 */

import type { DeviceCredential } from "../contracts/device.js";
import type { DeviceId } from "../contracts/ids.js";

export interface PasskeyAssertionVerification {
  readonly credential: DeviceCredential;
  readonly challenge_digest: string;
  readonly origin: string;
  readonly node_id: string;
  readonly user_verification: boolean;
  readonly signature: string;
}

export interface PasskeyAuthenticator {
  readonly kind: "synthetic_passkey";
  /** 设备侧注册新凭据；返回材料可公开保存，私钥不进入 broker。 */
  registerDevice(
    deviceId: DeviceId,
    nodeId: string,
    now: string,
  ): DeviceCredential;
  /** 只做密码学校验；来源/节点/设备状态由 application 层另行复查。 */
  verifyAssertion(input: PasskeyAssertionVerification): boolean;
}
