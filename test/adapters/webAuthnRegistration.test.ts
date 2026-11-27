/**
 * M1-b-2 WebAuthn 注册验证 L0。
 *
 * 使用真实 P-256 密钥、真实 COSE 公钥和最小 CBOR 编码构造 fmt=none 注册响应；
 * 不启动浏览器、不读取证书、不联网。注册结果会再用于一次标准断言验证。
 */
import {
  createHash,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from "node:crypto";
import { describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import type { WebAuthnCredentialRecord } from "../../src/contracts/webauthn.js";
import { Es256WebAuthnVerifier } from "../../src/adapters/webauthn/webAuthnVerifier.js";

const RP_ID = "workbench.pi.local";
const ORIGIN = `https://${RP_ID}`;
const CHALLENGE = "synthetic-registration-challenge-9c1f";
const CREDENTIAL_ID = Buffer.from("synthetic-registration-id-0001");

interface Fixture {
  readonly privateKey: KeyObject;
  readonly x: Buffer;
  readonly y: Buffer;
}

function fixture(): Fixture {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const jwk = publicKey.export({ format: "jwk" }) as unknown as Record<
    string,
    string
  >;
  return {
    privateKey,
    x: Buffer.from(jwk.x ?? "", "base64url"),
    y: Buffer.from(jwk.y ?? "", "base64url"),
  };
}

function cborHead(major: number, value: number): Buffer {
  if (value < 24) {
    return Buffer.from([(major << 5) | value]);
  }
  if (value < 256) {
    return Buffer.from([(major << 5) | 24, value]);
  }
  if (value < 65_536) {
    const bytes = Buffer.alloc(3);
    bytes[0] = (major << 5) | 25;
    bytes.writeUInt16BE(value, 1);
    return bytes;
  }
  if (value < 4_294_967_296) {
    const bytes = Buffer.alloc(5);
    bytes[0] = (major << 5) | 26;
    bytes.writeUInt32BE(value, 1);
    return bytes;
  }
  throw new Error("test cbor value too large");
}

function encodeCbor(value: unknown): Buffer {
  if (typeof value === "number") {
    return value >= 0
      ? cborHead(0, value)
      : cborHead(1, -1 - value);
  }
  if (typeof value === "string") {
    const bytes = Buffer.from(value, "utf8");
    return Buffer.concat([cborHead(3, bytes.length), bytes]);
  }
  if (Buffer.isBuffer(value)) {
    return Buffer.concat([cborHead(2, value.length), value]);
  }
  if (typeof value === "boolean") {
    return Buffer.from([value ? 0xf5 : 0xf4]);
  }
  if (value === null) {
    return Buffer.from([0xf6]);
  }
  if (Array.isArray(value)) {
    return Buffer.concat([
      cborHead(4, value.length),
      ...value.map((item) => encodeCbor(item)),
    ]);
  }
  if (value instanceof Map) {
    const entries = [...value.entries()].map(([key, item]) =>
      Buffer.concat([encodeCbor(key), encodeCbor(item)]),
    );
    return Buffer.concat([cborHead(5, entries.length), ...entries]);
  }
  throw new Error("unsupported test cbor value");
}

function defaultCose(fixtureValue: Fixture): Map<unknown, unknown> {
  return new Map<unknown, unknown>([
    [1, 2],
    [3, -7],
    [-1, 1],
    [-2, fixtureValue.x],
    [-3, fixtureValue.y],
  ]);
}

function authDataFor(
  fixtureValue: Fixture,
  options: {
    readonly flags?: number | undefined;
    readonly rp_id?: string | undefined;
    readonly credential_id?: Buffer | undefined;
    readonly cose?: Map<unknown, unknown> | undefined;
    readonly sign_count?: number | undefined;
  } = {},
): Buffer {
  const credentialId = options.credential_id ?? CREDENTIAL_ID;
  const counter = Buffer.alloc(4);
  counter.writeUInt32BE(options.sign_count ?? 0);
  return Buffer.concat([
    createHash("sha256")
      .update(options.rp_id ?? RP_ID, "utf8")
      .digest(),
    Buffer.from([options.flags ?? 0x45]),
    counter,
    Buffer.alloc(16),
    Buffer.from([(credentialId.length >> 8) & 0xff, credentialId.length & 0xff]),
    credentialId,
    encodeCbor(options.cose ?? defaultCose(fixtureValue)),
  ]);
}

interface RegistrationOptions {
  readonly challenge?: string | undefined;
  readonly origin?: string | undefined;
  readonly rp_id?: string | undefined;
  readonly flags?: number | undefined;
  readonly credential_id?: Buffer | undefined;
  readonly cose?: Map<unknown, unknown> | undefined;
  readonly fmt?: string | undefined;
  readonly att_stmt?: Map<unknown, unknown> | undefined;
  readonly trailing_bytes?: boolean | undefined;
  readonly client_data_json?: string | undefined;
}

function registrationFor(
  fixtureValue: Fixture,
  options: RegistrationOptions = {},
) {
  const credentialId = options.credential_id ?? CREDENTIAL_ID;
  const authData = authDataFor(fixtureValue, {
    ...(options.flags === undefined ? {} : { flags: options.flags }),
    ...(options.rp_id === undefined ? {} : { rp_id: options.rp_id }),
    credential_id: credentialId,
    ...(options.cose === undefined ? {} : { cose: options.cose }),
  });
  const attestation = new Map<unknown, unknown>([
    ["fmt", options.fmt ?? "none"],
    ["attStmt", options.att_stmt ?? new Map<unknown, unknown>()],
    ["authData", authData],
  ]);
  const attestationBytes = encodeCbor(attestation);
  return {
    response: {
      credential_id: credentialId.toString("base64url"),
      client_data_json:
        options.client_data_json ??
        JSON.stringify({
          type: "webauthn.create",
          challenge: options.challenge ?? CHALLENGE,
          origin: options.origin ?? ORIGIN,
          crossOrigin: false,
        }),
      attestation_object: Buffer.concat([
        attestationBytes,
        ...(options.trailing_bytes === true ? [Buffer.from([0x00])] : []),
      ]).toString("base64url"),
    },
    expected_challenge: CHALLENGE,
    expected_origin: ORIGIN,
    expected_rp_id: RP_ID,
  };
}

const verifier = new Es256WebAuthnVerifier();

function expectCode(action: () => unknown, code: string): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

function assertionFor(
  fixtureValue: Fixture,
  credential: WebAuthnCredentialRecord,
) {
  const clientDataJSON = JSON.stringify({
    type: "webauthn.get",
    challenge: "assertion-challenge",
    origin: ORIGIN,
    crossOrigin: false,
  });
  const counter = Buffer.alloc(4);
  counter.writeUInt32BE(1);
  const authData = Buffer.concat([
    createHash("sha256").update(RP_ID, "utf8").digest(),
    Buffer.from([0x05]),
    counter,
  ]);
  const signed = Buffer.concat([
    authData,
    createHash("sha256").update(clientDataJSON, "utf8").digest(),
  ]);
  const signature = sign("sha256", signed, {
    key: fixtureValue.privateKey,
    dsaEncoding: "der",
  });
  return {
    credential,
    assertion: {
      credential_id: credential.credential_id,
      client_data_json: clientDataJSON,
      authenticator_data: authData.toString("base64url"),
      signature: signature.toString("base64url"),
    },
    expected_challenge: "assertion-challenge",
    expected_origin: ORIGIN,
    expected_rp_id: RP_ID,
  };
}

describe("WebAuthn registration verifier", () => {
  it("accepts fmt=none registration and returns a usable ES256 credential", () => {
    const key = fixture();
    const record = verifier.verifyRegistration(registrationFor(key));
    expect(record).toMatchObject({
      credential_id: CREDENTIAL_ID.toString("base64url"),
      rp_id: RP_ID,
      origin: ORIGIN,
      algorithm: "ES256",
      sign_count: 0,
    });
    expect(record.public_key_jwk).toMatchObject({
      kty: "EC",
      crv: "P-256",
      x: key.x.toString("base64url"),
      y: key.y.toString("base64url"),
    });
    expect(verifier.verify(assertionFor(key, record)).verified).toBe(true);
  });

  it("rejects non-none attestation and non-empty attStmt", () => {
    expectCode(
      () => verifier.verifyRegistration(registrationFor(fixture(), { fmt: "packed" })),
      "assertion_invalid",
    );
    expectCode(
      () =>
        verifier.verifyRegistration(
          registrationFor(fixture(), {
            att_stmt: new Map<unknown, unknown>([["alg", -7]]),
          }),
        ),
      "assertion_invalid",
    );
  });

  it("rejects wrong challenge, origin and RP ID", () => {
    expectCode(
      () =>
        verifier.verifyRegistration(
          registrationFor(fixture(), { challenge: "other-challenge" }),
        ),
      "assertion_invalid",
    );
    expectCode(
      () =>
        verifier.verifyRegistration(
          registrationFor(fixture(), { origin: "https://attacker.example" }),
        ),
      "origin_mismatch",
    );
    expectCode(
      () =>
        verifier.verifyRegistration(
          registrationFor(fixture(), { rp_id: "other.example" }),
        ),
      "relying_party_mismatch",
    );
  });

  it("rejects missing UP/UV/AT flags and extension data", () => {
    expectCode(
      () => verifier.verifyRegistration(registrationFor(fixture(), { flags: 0x41 })),
      "assertion_invalid",
    );
    expectCode(
      () => verifier.verifyRegistration(registrationFor(fixture(), { flags: 0x05 })),
      "assertion_invalid",
    );
    expectCode(
      () => verifier.verifyRegistration(registrationFor(fixture(), { flags: 0xc5 })),
      "assertion_invalid",
    );
  });

  it("rejects credential ID mismatch between response and authData", () => {
    const key = fixture();
    const request = registrationFor(key);
    expectCode(
      () =>
        verifier.verifyRegistration({
          ...request,
          response: {
            ...request.response,
            credential_id: Buffer.from("other-credential").toString("base64url"),
          },
        }),
      "assertion_invalid",
    );
  });

  it("rejects unsupported COSE kty, alg and curve", () => {
    const key = fixture();
    const wrongKty = defaultCose(key);
    wrongKty.set(1, 1);
    expectCode(
      () => verifier.verifyRegistration(registrationFor(key, { cose: wrongKty })),
      "assertion_invalid",
    );
    const wrongAlg = defaultCose(key);
    wrongAlg.set(3, -257);
    expectCode(
      () => verifier.verifyRegistration(registrationFor(key, { cose: wrongAlg })),
      "assertion_invalid",
    );
    const wrongCurve = defaultCose(key);
    wrongCurve.set(-1, 2);
    expectCode(
      () => verifier.verifyRegistration(registrationFor(key, { cose: wrongCurve })),
      "assertion_invalid",
    );
  });

  it("rejects malformed CBOR, trailing bytes and invalid clientData type", () => {
    const key = fixture();
    expectCode(
      () =>
        verifier.verifyRegistration({
          ...registrationFor(key),
          response: {
            ...registrationFor(key).response,
            attestation_object: "AAAA",
          },
        }),
      "invalid_request",
    );
    expectCode(
      () =>
        verifier.verifyRegistration(
          registrationFor(key, { trailing_bytes: true }),
        ),
      "invalid_request",
    );
    const createClientData = JSON.stringify({
      type: "webauthn.get",
      challenge: CHALLENGE,
      origin: ORIGIN,
      crossOrigin: false,
    });
    expectCode(
      () =>
        verifier.verifyRegistration(
          registrationFor(key, { client_data_json: createClientData }),
        ),
      "assertion_invalid",
    );
  });

  it("rejects non-canonical base64url registration fields", () => {
    const request = registrationFor(fixture());
    expectCode(
      () =>
        verifier.verifyRegistration({
          ...request,
          response: {
            ...request.response,
            credential_id: `${request.response.credential_id}=`,
          },
        }),
      "invalid_request",
    );
  });

  it("does not accept a packed attestation as a trusted registration", () => {
    const key = fixture();
    expectCode(
      () =>
        verifier.verifyRegistration(
          registrationFor(key, {
            fmt: "packed",
            att_stmt: new Map<unknown, unknown>([["alg", -7]]),
          }),
        ),
      "assertion_invalid",
    );
  });
});
