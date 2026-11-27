/** 标准 WebAuthn assertion 验证端口；实现不得接受客户端自报的验证结果。 */
import type {
  WebAuthnCredentialRecord,
  WebAuthnRegistrationRequest,
  WebAuthnVerificationRequest,
  WebAuthnVerificationResult,
} from "../contracts/webauthn.js";

export interface WebAuthnVerifier {
  /** 失败抛出稳定 AppError；成功返回新的签名计数。 */
  verify(request: WebAuthnVerificationRequest): WebAuthnVerificationResult;
  /**
   * 验证浏览器注册响应并返回公开凭据。
   *
   * 本版本只接受 fmt=none，不验证厂商 attestation 信任链；调用方必须在
   * 已授权的本机配对会话中调用，不能把公开响应本身当成设备身份证明。
   */
  verifyRegistration(
    request: WebAuthnRegistrationRequest,
  ): WebAuthnCredentialRecord;
}
