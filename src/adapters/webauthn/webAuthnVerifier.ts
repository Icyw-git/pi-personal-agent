/**
 * 标准 WebAuthn ES256 注册与断言验证（M1-b-1 / M1-b-2）。
 *
 * 只验证浏览器返回值，不管理会话/证书，也不保存私钥。注册仅接受
 * `fmt=none`（无厂商 attestation 信任链），调用方必须把它放在已授权的
 * 本机配对流程中，不能把公开注册响应本身当作设备身份证明。
 */

import {
  createHash,
  createPublicKey,
  timingSafeEqual,
  verify,
} from "node:crypto";
import { z } from "zod";
import { AppError } from "../../contracts/errors.js";
import type {
  WebAuthnAssertion,
  WebAuthnCredentialRecord,
  WebAuthnRegistrationRequest,
  WebAuthnVerificationRequest,
  WebAuthnVerificationResult,
} from "../../contracts/webauthn.js";
import type { WebAuthnVerifier } from "../../ports/webauthnVerifier.js";

const MAX_CLIENT_DATA_CHARS = 8_192;
const MAX_AUTH_DATA_BYTES = 64 * 1024;
const MAX_SIGNATURE_BYTES = 72;
const MAX_ATTESTATION_BYTES = 128 * 1024;
const MAX_CBOR_DEPTH = 16;
const MAX_CBOR_ITEMS = 256;
const MAX_CREDENTIAL_ID_BYTES = 1_024;
const BASE64URL = /^[A-Za-z0-9_-]+$/u;
const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;
const FLAG_ATTESTED_CREDENTIAL_DATA = 0x40;
const FLAG_EXTENSION_DATA = 0x80;

const getClientDataSchema = z.object({
  type: z.literal("webauthn.get"),
  challenge: z.string().min(1).max(2_048),
  origin: z.string().min(1).max(2_048),
  crossOrigin: z.boolean().optional(),
});

const createClientDataSchema = z.object({
  type: z.literal("webauthn.create"),
  challenge: z.string().min(1).max(2_048),
  origin: z.string().min(1).max(2_048),
  crossOrigin: z.boolean().optional(),
});

const publicJwkSchema = z.object({
  kty: z.literal("EC"),
  crv: z.literal("P-256"),
  x: z.string().min(1).max(256),
  y: z.string().min(1).max(256),
});

type CborValue =
  | number
  | string
  | boolean
  | null
  | Buffer
  | readonly CborValue[]
  | ReadonlyMap<CborValue, CborValue>;

function invalid(message = "WebAuthn 断言无效"): AppError {
  return new AppError("assertion_invalid", message);
}

function invalidCbor(): AppError {
  return new AppError("invalid_request", "attestationObject CBOR 无效");
}

function decodeBase64Url(value: string, maxBytes: number): Buffer {
  if (!BASE64URL.test(value)) {
    throw new AppError("invalid_request", "WebAuthn 字段不是合法 base64url");
  }
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length === 0 || bytes.length > maxBytes) {
    throw new AppError("invalid_request", "WebAuthn 字段长度无效");
  }
  // 拒绝带填充或非规范字符的同一字节序列的另一种字符串表示。
  if (bytes.toString("base64url") !== value) {
    throw new AppError("invalid_request", "WebAuthn 字段不是规范 base64url");
  }
  return bytes;
}

function constantTimeStringEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  return (
    leftBytes.length === rightBytes.length &&
    timingSafeEqual(leftBytes, rightBytes)
  );
}

function assertCredentialMatches(
  credential: WebAuthnCredentialRecord,
  expectedOrigin: string,
  expectedRpId: string,
): void {
  if (credential.algorithm !== "ES256") {
    throw invalid("仅支持 ES256 设备凭据");
  }
  if (credential.rp_id !== expectedRpId) {
    throw new AppError("relying_party_mismatch");
  }
  if (credential.origin !== expectedOrigin) {
    throw new AppError("origin_mismatch");
  }
}

function assertCredentialId(
  assertion: WebAuthnAssertion,
  credential: WebAuthnCredentialRecord,
): void {
  const presented = decodeBase64Url(assertion.credential_id, 1_024);
  const stored = decodeBase64Url(credential.credential_id, 1_024);
  if (
    presented.length !== stored.length ||
    !timingSafeEqual(presented, stored)
  ) {
    throw invalid("设备凭据不匹配");
  }
}

function parseClientData(
  raw: string,
  type: "webauthn.get" | "webauthn.create",
  expectedChallenge: string,
  expectedOrigin: string,
): { readonly crossOrigin?: boolean | undefined } {
  if (raw.length > MAX_CLIENT_DATA_CHARS) {
    throw new AppError("payload_too_large", "WebAuthn clientData 过大");
  }
  let rawValue: unknown;
  try {
    rawValue = JSON.parse(raw);
  } catch {
    throw invalid("clientDataJSON 不是合法 JSON");
  }
  const schema =
    type === "webauthn.get" ? getClientDataSchema : createClientDataSchema;
  const clientData = schema.safeParse(rawValue);
  if (!clientData.success) {
    throw invalid("clientDataJSON 字段无效");
  }
  if (clientData.data.crossOrigin === true) {
    throw new AppError("origin_mismatch");
  }
  if (clientData.data.origin !== expectedOrigin) {
    throw new AppError("origin_mismatch");
  }
  if (
    !constantTimeStringEqual(
      clientData.data.challenge,
      expectedChallenge,
    )
  ) {
    throw invalid("WebAuthn challenge 不匹配");
  }
  return clientData.data;
}

function assertRpIdHash(authData: Buffer, expectedRpId: string): void {
  if (authData.length < 37) {
    throw invalid("authenticatorData 过短");
  }
  const rpIdHash = createHash("sha256")
    .update(expectedRpId, "utf8")
    .digest();
  const presented = authData.subarray(0, 32);
  if (
    presented.length !== rpIdHash.length ||
    !timingSafeEqual(presented, rpIdHash)
  ) {
    throw new AppError("relying_party_mismatch");
  }
}

function assertUserPresenceAndVerification(flags: number): void {
  if (
    (flags & FLAG_USER_PRESENT) === 0 ||
    (flags & FLAG_USER_VERIFIED) === 0
  ) {
    throw invalid("缺少用户在场或用户验证");
  }
}

class CborReader {
  private offset = 0;
  private items = 0;

  constructor(private readonly bytes: Buffer) {}

  readRoot(): CborValue {
    const value = this.readItem(0);
    if (this.offset !== this.bytes.length) {
      throw invalidCbor();
    }
    return value;
  }

  private readByte(): number {
    if (this.offset >= this.bytes.length) {
      throw invalidCbor();
    }
    const value = this.bytes.readUInt8(this.offset);
    this.offset += 1;
    return value;
  }

  private readArgument(additional: number): number {
    if (additional < 24) {
      return additional;
    }
    const sizes: Readonly<Record<number, number>> = {
      24: 1,
      25: 2,
      26: 4,
      27: 8,
    };
    const size = sizes[additional];
    if (size === undefined) {
      throw invalidCbor();
    }
    if (this.offset + size > this.bytes.length) {
      throw invalidCbor();
    }
    let value = 0;
    for (let index = 0; index < size; index += 1) {
      value = value * 256 + this.bytes.readUInt8(this.offset + index);
    }
    this.offset += size;
    if (!Number.isSafeInteger(value)) {
      throw invalidCbor();
    }
    return value;
  }

  private readItem(depth: number): CborValue {
    if (depth > MAX_CBOR_DEPTH) {
      throw invalidCbor();
    }
    this.items += 1;
    if (this.items > MAX_CBOR_ITEMS) {
      throw invalidCbor();
    }
    const initial = this.readByte();
    const major = initial >> 5;
    const additional = initial & 0x1f;
    switch (major) {
      case 0:
        return this.readArgument(additional);
      case 1: {
        const value = this.readArgument(additional);
        if (value === 0) {
          return -1;
        }
        return -1 - value;
      }
      case 2: {
        const length = this.readArgument(additional);
        if (
          length < 0 ||
          this.offset + length > this.bytes.length ||
          length > MAX_AUTH_DATA_BYTES
        ) {
          throw invalidCbor();
        }
        const value = Buffer.from(
          this.bytes.subarray(this.offset, this.offset + length),
        );
        this.offset += length;
        return value;
      }
      case 3: {
        const length = this.readArgument(additional);
        if (length < 0 || this.offset + length > this.bytes.length) {
          throw invalidCbor();
        }
        const value = this.bytes.subarray(this.offset, this.offset + length);
        this.offset += length;
        try {
          return new TextDecoder("utf-8", { fatal: true }).decode(value);
        } catch {
          throw invalidCbor();
        }
      }
      case 4: {
        const length = this.readArgument(additional);
        if (length < 0 || length > MAX_CBOR_ITEMS) {
          throw invalidCbor();
        }
        const values: CborValue[] = [];
        for (let index = 0; index < length; index += 1) {
          values.push(this.readItem(depth + 1));
        }
        return values;
      }
      case 5: {
        const length = this.readArgument(additional);
        if (length < 0 || length > MAX_CBOR_ITEMS) {
          throw invalidCbor();
        }
        const map = new Map<CborValue, CborValue>();
        for (let index = 0; index < length; index += 1) {
          const key = this.readItem(depth + 1);
          if (
            typeof key !== "string" &&
            typeof key !== "number"
          ) {
            throw invalidCbor();
          }
          map.set(key, this.readItem(depth + 1));
        }
        return map;
      }
      case 7:
        if (additional === 20) {
          return false;
        }
        if (additional === 21) {
          return true;
        }
        if (additional === 22 || additional === 23) {
          return null;
        }
        throw invalidCbor();
      default:
        // tag 与 6 号主类型不在本版本需要的 attestation 结构中使用。
        throw invalidCbor();
    }
  }
}

function mapValue(
  map: ReadonlyMap<CborValue, CborValue>,
  key: string | number,
): CborValue {
  const value = map.get(key);
  if (value === undefined) {
    throw invalidCbor();
  }
  return value;
}

function mapNumber(
  map: ReadonlyMap<CborValue, CborValue>,
  key: string | number,
): number {
  const value = mapValue(map, key);
  if (typeof value !== "number") {
    throw invalidCbor();
  }
  return value;
}

function mapBytes(
  map: ReadonlyMap<CborValue, CborValue>,
  key: string | number,
): Buffer {
  const value = mapValue(map, key);
  if (!Buffer.isBuffer(value)) {
    throw invalidCbor();
  }
  return value;
}

function parseCosePublicKey(
  coseBytes: Buffer,
): Readonly<Record<string, string>> {
  const cose = new CborReader(coseBytes).readRoot();
  if (!(cose instanceof Map)) {
    throw invalid("COSE 公钥结构无效");
  }
  if (mapNumber(cose, 1) !== 2) {
    throw invalid("COSE kty 不是 EC2");
  }
  if (mapNumber(cose, 3) !== -7) {
    throw invalid("COSE alg 不是 ES256");
  }
  if (mapNumber(cose, -1) !== 1) {
    throw invalid("COSE crv 不是 P-256");
  }
  const x = mapBytes(cose, -2);
  const y = mapBytes(cose, -3);
  if (x.length !== 32 || y.length !== 32) {
    throw invalid("COSE 坐标长度无效");
  }
  return {
    kty: "EC",
    crv: "P-256",
    x: x.toString("base64url"),
    y: y.toString("base64url"),
  };
}

export class Es256WebAuthnVerifier implements WebAuthnVerifier {
  verify(
    request: WebAuthnVerificationRequest,
  ): WebAuthnVerificationResult {
    const { credential, assertion } = request;
    assertCredentialMatches(
      credential,
      request.expected_origin,
      request.expected_rp_id,
    );
    assertCredentialId(assertion, credential);
    parseClientData(
      assertion.client_data_json,
      "webauthn.get",
      request.expected_challenge,
      request.expected_origin,
    );

    const authData = decodeBase64Url(
      assertion.authenticator_data,
      MAX_AUTH_DATA_BYTES,
    );
    assertRpIdHash(authData, request.expected_rp_id);
    if (authData.length !== 37) {
      throw invalid("断言 authenticatorData 长度无效");
    }
    const flags = authData.readUInt8(32);
    if ((flags & FLAG_ATTESTED_CREDENTIAL_DATA) !== 0) {
      throw invalid("断言不应包含 attested credential data");
    }
    if ((flags & FLAG_EXTENSION_DATA) !== 0) {
      throw invalid("本版本不接受断言扩展数据");
    }
    assertUserPresenceAndVerification(flags);
    const signCount = authData.readUInt32BE(33);

    const signature = decodeBase64Url(
      assertion.signature,
      MAX_SIGNATURE_BYTES,
    );
    const jwk = publicJwkSchema.safeParse(credential.public_key_jwk);
    if (!jwk.success) {
      throw invalid("设备公钥无效");
    }
    let publicKey;
    try {
      publicKey = createPublicKey({ key: jwk.data, format: "jwk" });
    } catch {
      throw invalid("设备公钥无法解析");
    }
    const signedData = Buffer.concat([
      authData,
      createHash("sha256")
        .update(assertion.client_data_json, "utf8")
        .digest(),
    ]);
    let signatureValid = false;
    try {
      signatureValid = verify(
        "sha256",
        signedData,
        { key: publicKey, dsaEncoding: "der" },
        signature,
      );
    } catch {
      throw invalid("设备签名格式无效");
    }
    if (!signatureValid) {
      throw invalid("设备签名验证失败");
    }

    // 平台认证器可能固定返回 0；只有在双方都为 0 时允许不递增。
    if (
      signCount !== 0 &&
      signCount <= credential.sign_count
    ) {
      throw new AppError("stale_assertion");
    }
    if (signCount === 0 && credential.sign_count !== 0) {
      throw new AppError("stale_assertion");
    }

    return {
      verified: true,
      user_verified: true,
      new_sign_count: signCount,
    };
  }

  verifyRegistration(
    request: WebAuthnRegistrationRequest,
  ): WebAuthnCredentialRecord {
    const { response } = request;
    parseClientData(
      response.client_data_json,
      "webauthn.create",
      request.expected_challenge,
      request.expected_origin,
    );

    const attestationBytes = decodeBase64Url(
      response.attestation_object,
      MAX_ATTESTATION_BYTES,
    );
    const attestation = new CborReader(attestationBytes).readRoot();
    if (!(attestation instanceof Map)) {
      throw invalid("attestationObject 结构无效");
    }
    if (mapValue(attestation, "fmt") !== "none") {
      throw invalid("本版本只接受 fmt=none 的注册");
    }
    const attStmt = mapValue(attestation, "attStmt");
    if (!(attStmt instanceof Map) || attStmt.size !== 0) {
      throw invalid("fmt=none 的 attStmt 必须为空");
    }
    const authDataValue = mapValue(attestation, "authData");
    if (!Buffer.isBuffer(authDataValue)) {
      throw invalidCbor();
    }
    const authData = authDataValue;
    assertRpIdHash(authData, request.expected_rp_id);
    if (authData.length < 55) {
      throw invalid("注册 authenticatorData 过短");
    }
    const flags = authData.readUInt8(32);
    assertUserPresenceAndVerification(flags);
    if ((flags & FLAG_EXTENSION_DATA) !== 0) {
      throw invalid("本版本不接受注册扩展数据");
    }
    if ((flags & FLAG_ATTESTED_CREDENTIAL_DATA) === 0) {
      throw invalid("注册缺少 attested credential data");
    }
    const signCount = authData.readUInt32BE(33);
    const credentialIdLength = authData.readUInt16BE(53);
    if (
      credentialIdLength === 0 ||
      credentialIdLength > MAX_CREDENTIAL_ID_BYTES
    ) {
      throw invalid("注册凭据 ID 长度无效");
    }
    const credentialIdStart = 55;
    const credentialIdEnd = credentialIdStart + credentialIdLength;
    if (credentialIdEnd > authData.length) {
      throw invalid("注册凭据 ID 越界");
    }
    const credentialId = authData.subarray(
      credentialIdStart,
      credentialIdEnd,
    );
    const coseBytes = authData.subarray(credentialIdEnd);
    if (coseBytes.length === 0) {
      throw invalid("注册缺少 COSE 公钥");
    }
    const publicKeyJwk = parseCosePublicKey(coseBytes);

    const presentedId = decodeBase64Url(
      response.credential_id,
      MAX_CREDENTIAL_ID_BYTES,
    );
    if (
      presentedId.length !== credentialId.length ||
      !timingSafeEqual(presentedId, credentialId)
    ) {
      throw invalid("注册凭据 ID 与 attestation 不一致");
    }

    return {
      credential_id: credentialId.toString("base64url"),
      rp_id: request.expected_rp_id,
      origin: request.expected_origin,
      algorithm: "ES256",
      public_key_jwk: publicKeyJwk,
      sign_count: signCount,
    };
  }
}
