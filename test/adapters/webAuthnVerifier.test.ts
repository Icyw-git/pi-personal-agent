/**
 * M1-b-1 WebAuthn ES256 断言验证 L0。
 *
 * 使用 Node 生成的真实 P-256 密钥和 ECDSA 签名构造断言；不启动浏览器、
 * 不读取证书、不联网。验证器接受的是标准 clientData/authenticatorData 形状。
 */
import {
  createHash,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from "node:crypto";
import { describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import type {
  WebAuthnAssertion,
  WebAuthnCredentialRecord,
} from "../../src/contracts/webauthn.js";
import { Es256WebAuthnVerifier } from "../../src/adapters/webauthn/webAuthnVerifier.js";

const RP_ID = "workbench.pi.local";
const ORIGIN = `https://${RP_ID}`;
const CHALLENGE = "synthetic-challenge-4f19a27c";
const CREDENTIAL_ID = Buffer.from("synthetic-credential-0001").toString(
  "base64url",
);

interface Fixture {
  readonly credential: WebAuthnCredentialRecord;
  readonly privateKey: KeyObject;
}

function fixture(overrides: Partial<WebAuthnCredentialRecord> = {}): Fixture {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const jwk = publicKey.export({ format: "jwk" }) as unknown as Record<
    string,
    string
  >;
  return {
    privateKey,
    credential: {
      credential_id: CREDENTIAL_ID,
      rp_id: RP_ID,
      origin: ORIGIN,
      algorithm: "ES256",
      public_key_jwk: jwk,
      sign_count: 0,
      ...overrides,
    },
  };
}

interface AssertionOptions {
  readonly challenge?: string | undefined;
  readonly origin?: string | undefined;
  readonly rp_id?: string | undefined;
  readonly sign_count?: number | undefined;
  readonly flags?: number | undefined;
  readonly credential_id?: string | undefined;
  readonly client_data_json?: string | undefined;
  readonly tamper_signature?: boolean | undefined;
  readonly tamper_der_value?: boolean | undefined;
  readonly signing_key?: KeyObject | undefined;
}

function assertionFor(
  fixtureValue: Fixture,
  options: AssertionOptions = {},
): WebAuthnAssertion {
  const challenge = options.challenge ?? CHALLENGE;
  const origin = options.origin ?? ORIGIN;
  const rpId = options.rp_id ?? RP_ID;
  const clientDataJSON =
    options.client_data_json ??
    JSON.stringify({
      type: "webauthn.get",
      challenge,
      origin,
      crossOrigin: false,
    });
  const flags = options.flags ?? 0x05;
  const counter = Buffer.alloc(4);
  counter.writeUInt32BE(options.sign_count ?? 0);
  const authData = Buffer.concat([
    createHash("sha256").update(rpId, "utf8").digest(),
    Buffer.from([flags]),
    counter,
  ]);
  const signed = Buffer.concat([
    authData,
    createHash("sha256").update(clientDataJSON, "utf8").digest(),
  ]);
  const signature = sign("sha256", signed, {
    key: options.signing_key ?? fixtureValue.privateKey,
    dsaEncoding: "der",
  });
  if (options.tamper_signature === true) {
    signature[0] = (signature[0] ?? 0) ^ 0xff;
  }
  if (options.tamper_der_value === true) {
    const index = Math.min(10, signature.length - 1);
    signature[index] = (signature[index] ?? 0) ^ 0xff;
  }
  return {
    credential_id: options.credential_id ?? fixtureValue.credential.credential_id,
    client_data_json: clientDataJSON,
    authenticator_data: authData.toString("base64url"),
    signature: signature.toString("base64url"),
  };
}

const verifier = new Es256WebAuthnVerifier();

function verify(
  fixtureValue: Fixture,
  options: AssertionOptions = {},
  expected = {
    expected_challenge: CHALLENGE,
    expected_origin: ORIGIN,
    expected_rp_id: RP_ID,
  },
) {
  return verifier.verify({
    credential: fixtureValue.credential,
    assertion: assertionFor(fixtureValue, options),
    ...expected,
  });
}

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

describe("WebAuthn ES256 assertion verifier", () => {
  it("accepts a valid UP+UV assertion and returns the new sign count", () => {
    const fixtureValue = fixture({ sign_count: 3 });
    expect(verify(fixtureValue, { sign_count: 4 })).toEqual({
      verified: true,
      user_verified: true,
      new_sign_count: 4,
    });
  });

  it("allows a platform authenticator that keeps sign count at zero", () => {
    const fixtureValue = fixture({ sign_count: 0 });
    expect(verify(fixtureValue, { sign_count: 0 }).verified).toBe(true);
    expectCode(
      () => verify(fixture({ sign_count: 1 }), { sign_count: 0 }),
      "stale_assertion",
    );
  });

  it("rejects challenge mismatch", () => {
    expectCode(
      () => verify(fixture(), { challenge: "another-challenge" }),
      "assertion_invalid",
    );
  });

  it("rejects wrong clientData origin and crossOrigin assertions", () => {
    expectCode(
      () => verify(fixture(), { origin: "https://attacker.example" }),
      "origin_mismatch",
    );
    const crossOrigin = JSON.stringify({
      type: "webauthn.get",
      challenge: CHALLENGE,
      origin: ORIGIN,
      crossOrigin: true,
    });
    expectCode(
      () => verify(fixture(), { client_data_json: crossOrigin }),
      "origin_mismatch",
    );
  });

  it("rejects wrong RP ID in credential, client assertion or authenticatorData", () => {
    expectCode(
      () => verify(fixture({ rp_id: "other.example" })),
      "relying_party_mismatch",
    );
    expectCode(
      () => verify(fixture(), { rp_id: "other.example" }),
      "relying_party_mismatch",
    );
  });

  it("rejects missing user presence or user verification", () => {
    expectCode(
      () => verify(fixture(), { flags: 0x01 }),
      "assertion_invalid",
    );
    expectCode(
      () => verify(fixture(), { flags: 0x04 }),
      "assertion_invalid",
    );
  });

  it("rejects tampered signatures and credential id mismatch", () => {
    expectCode(
      () => verify(fixture(), { tamper_signature: true }),
      "assertion_invalid",
    );
    expectCode(
      () => verify(fixture(), { tamper_der_value: true }),
      "assertion_invalid",
    );
    expectCode(
      () =>
        verify(fixture(), {
          credential_id: Buffer.from("other-credential").toString("base64url"),
        }),
      "assertion_invalid",
    );
  });

  it("binds the signature to the stored public key", () => {
    const owner = fixture();
    const attacker = fixture();
    expectCode(
      () => verify(owner, { signing_key: attacker.privateKey }),
      "assertion_invalid",
    );
  });

  it("rejects creation assertions and invalid credential origin", () => {
    const createClientData = JSON.stringify({
      type: "webauthn.create",
      challenge: CHALLENGE,
      origin: ORIGIN,
      crossOrigin: false,
    });
    expectCode(
      () => verify(fixture(), { client_data_json: createClientData }),
      "assertion_invalid",
    );
    expectCode(
      () => verify(fixture({ origin: "https://other.example" })),
      "origin_mismatch",
    );
  });

  it("rejects assertion authenticatorData carrying AT or extension flags", () => {
    expectCode(
      () => verify(fixture(), { flags: 0x45 }),
      "assertion_invalid",
    );
    expectCode(
      () => verify(fixture(), { flags: 0x85 }),
      "assertion_invalid",
    );
  });

  it("rejects padded/non-canonical base64url and oversized clientData", () => {
    expectCode(
      () => verify(fixture(), { credential_id: `${CREDENTIAL_ID}=` }),
      "invalid_request",
    );
    expectCode(
      () => verify(fixture(), { client_data_json: "x".repeat(9_000) }),
      "payload_too_large",
    );
  });

  it("rejects stale or non-increasing sign counts", () => {
    expectCode(
      () => verify(fixture({ sign_count: 5 }), { sign_count: 5 }),
      "stale_assertion",
    );
    expectCode(
      () => verify(fixture({ sign_count: 5 }), { sign_count: 4 }),
      "stale_assertion",
    );
  });

  it("rejects malformed JSON, base64url and undersized authenticatorData", () => {
    expectCode(
      () => verify(fixture(), { client_data_json: "not-json" }),
      "assertion_invalid",
    );
    const valid = assertionFor(fixture());
    expectCode(
      () =>
        verifier.verify({
          credential: fixture().credential,
          assertion: { ...valid, authenticator_data: "***" },
          expected_challenge: CHALLENGE,
          expected_origin: ORIGIN,
          expected_rp_id: RP_ID,
        }),
      "invalid_request",
    );
    expectCode(
      () =>
        verifier.verify({
          credential: fixture().credential,
          assertion: { ...valid, signature: "AAAA" },
          expected_challenge: CHALLENGE,
          expected_origin: ORIGIN,
          expected_rp_id: RP_ID,
        }),
      "assertion_invalid",
    );
  });

  it("rejects unsupported algorithms and invalid public keys", () => {
    const unsupported = fixture();
    expectCode(
      () =>
        verifier.verify({
          credential: {
            ...unsupported.credential,
            algorithm: "RS256" as never,
          },
          assertion: assertionFor(unsupported),
          expected_challenge: CHALLENGE,
          expected_origin: ORIGIN,
          expected_rp_id: RP_ID,
        }),
      "assertion_invalid",
    );
    expectCode(
      () =>
        verifier.verify({
          credential: {
            ...unsupported.credential,
            public_key_jwk: { kty: "EC", crv: "P-256", x: "AA", y: "AA" },
          },
          assertion: assertionFor(unsupported),
          expected_challenge: CHALLENGE,
          expected_origin: ORIGIN,
          expected_rp_id: RP_ID,
        }),
      "assertion_invalid",
    );
  });

  it("does not mutate the stored credential sign count", () => {
    const fixtureValue = fixture({ sign_count: 2 });
    verify(fixtureValue, { sign_count: 9 });
    expect(fixtureValue.credential.sign_count).toBe(2);
  });
});
