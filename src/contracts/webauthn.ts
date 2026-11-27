/**
 * 标准 WebAuthn 断言契约（M1-b-1）。
 *
 * 这里只定义验证所需字段，不包含浏览器注册 ceremony、attestation 解析或
 * HTTP 会话。验证器不保存私钥，也不把 assertion 原文写入日志。
 */

export const WEBAUTHN_ALGORITHMS = ["ES256"] as const;
export type WebAuthnAlgorithm = (typeof WEBAUTHN_ALGORITHMS)[number];

/** 宿主保存的公开凭据材料；不包含 offer/私钥/用户验证结果。 */
export interface WebAuthnCredentialRecord {
  readonly credential_id: string;
  readonly rp_id: string;
  readonly origin: string;
  readonly algorithm: WebAuthnAlgorithm;
  /** P-256 公钥 JWK；只含 kty/crv/x/y。 */
  readonly public_key_jwk: Readonly<Record<string, string>>;
  /** 上次已接受断言的签名计数；0 表示认证器不递增。 */
  readonly sign_count: number;
}

/** 浏览器 `navigator.credentials.get()` 返回的最小字段集合。 */
export interface WebAuthnAssertion {
  readonly credential_id: string;
  readonly client_data_json: string;
  readonly authenticator_data: string;
  readonly signature: string;
}

/** 浏览器 `navigator.credentials.create()` 返回的最小字段集合。 */
export interface WebAuthnRegistrationResponse {
  /** `rawId` 的 base64url；必须与 attestation authData 中的 credentialId 一致。 */
  readonly credential_id: string;
  readonly client_data_json: string;
  /** base64url(CBOR attestationObject)。本版本只接受 fmt=none。 */
  readonly attestation_object: string;
}

export interface WebAuthnRegistrationRequest {
  readonly response: WebAuthnRegistrationResponse;
  readonly expected_challenge: string;
  readonly expected_origin: string;
  readonly expected_rp_id: string;
}

export interface WebAuthnVerificationRequest {
  readonly credential: WebAuthnCredentialRecord;
  readonly assertion: WebAuthnAssertion;
  /** 服务端生成的一次性 challenge；比较的是 clientDataJSON 中的原文。 */
  readonly expected_challenge: string;
  readonly expected_origin: string;
  readonly expected_rp_id: string;
}

export interface WebAuthnVerificationResult {
  readonly verified: true;
  readonly user_verified: true;
  readonly new_sign_count: number;
}
