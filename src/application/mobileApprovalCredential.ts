import type { ObjectRef } from "../contracts/common.js";
import type { DeviceRegistration } from "../contracts/entities.js";
import { AppError } from "../contracts/errors.js";
import { deviceWebAuthnApproveInputSchema, parseInput } from "../contracts/schemas.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import type { WebAuthnVerifier } from "../ports/webauthnVerifier.js";
import { parseStoredWebAuthnCredential } from "./deviceCredential.js";
import { assertTailscaleCredential } from "./tailscaleDeviceCredential.js";
import { tailscaleApprovalSchema, type TailscaleApprovalSession } from "./tailscaleMobileAccess.js";

export function parseMobileApproval(input: unknown, trusted?: TailscaleApprovalSession) {
  return trusted === undefined
    ? parseInput(deviceWebAuthnApproveInputSchema, input)
    : parseInput(tailscaleApprovalSchema, input);
}

/** Preserve WebAuthn's counter update and the already verified session's exact credential binding. */
export function verifyMobileApprovalCredential(
  tx: DomainTransaction,
  device: DeviceRegistration,
  proof: ReturnType<typeof parseMobileApproval>,
  digest: string,
  now: string,
  options: { verifier: WebAuthnVerifier | undefined; origin: string; rpId: string },
  trusted?: TailscaleApprovalSession,
): ObjectRef {
  const ref = device.credential_ref;
  if (ref === undefined) throw new AppError("device_key_missing");
  if ("confirmation" in proof) {
    if (trusted?.device_id !== device.device_id || trusted.credential_ref !== ref.object_id) {
      throw new AppError("actor_mismatch");
    }
    assertTailscaleCredential(tx, device, options.origin, trusted.peer);
    return ref;
  }
  let text: string;
  try {
    text = tx.getObject(ref).content;
  } catch {
    throw new AppError("device_key_missing");
  }
  const credential = parseStoredWebAuthnCredential(text);
  if (credential.credential_id !== proof.credential_id) throw new AppError("assertion_invalid", "设备凭据不匹配");
  if (options.verifier === undefined) throw new AppError("connector_unavailable", "WebAuthn 验证器未配置");
  if (!/^[0-9a-f]{64}$/u.test(digest)) throw new AppError("internal_error", "挑战摘要格式无效");
  const { new_sign_count } = options.verifier.verify({
    credential: { ...credential, algorithm: "ES256" },
    assertion: proof,
    expected_challenge: Buffer.from(digest, "hex").toString("base64url"),
    expected_origin: options.origin,
    expected_rp_id: options.rpId,
  });
  return tx.replaceObject(ref, JSON.stringify({ ...credential, sign_count: new_sign_count }), now).ref;
}
