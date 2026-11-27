/**
 * 设备公开凭据解析。
 *
 * 只读取设备台账中的公开材料；私钥、验证器签名和用户验证过程不在这里。
 */
import { AppError } from "../contracts/errors.js";
import type { StoredWebAuthnCredential } from "../contracts/device.js";

export function parseStoredWebAuthnCredential(
  text: string,
): StoredWebAuthnCredential {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new AppError("device_key_missing", "设备凭据已不可用");
  }
  if (typeof value !== "object" || value === null) {
    throw new AppError("device_key_missing", "设备凭据已不可用");
  }
  const record = value as Record<string, unknown>;
  const jwk = record.public_key_jwk;
  if (
    record.algorithm !== "webauthn-es256" ||
    typeof record.credential_id !== "string" ||
    typeof record.rp_id !== "string" ||
    typeof record.origin !== "string" ||
    typeof record.sign_count !== "number" ||
    !Number.isInteger(record.sign_count) ||
    record.sign_count < 0 ||
    typeof record.created_at !== "string" ||
    typeof jwk !== "object" ||
    jwk === null ||
    Array.isArray(jwk)
  ) {
    throw new AppError("device_key_missing", "设备凭据已不可用");
  }
  const publicKey: Record<string, string> = {};
  for (const [key, entry] of Object.entries(jwk)) {
    if (typeof entry !== "string") {
      throw new AppError("device_key_missing", "设备凭据已不可用");
    }
    publicKey[key] = entry;
  }
  return {
    algorithm: "webauthn-es256",
    credential_id: record.credential_id,
    rp_id: record.rp_id,
    origin: record.origin,
    public_key_jwk: publicKey,
    sign_count: record.sign_count,
    created_at: record.created_at,
  };
}