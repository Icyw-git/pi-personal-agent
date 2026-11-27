/** WebAuthn L0 合成密钥与 CBOR 响应构造器；不含真实账户或网络。 */
import {
  createHash,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from "node:crypto";

export interface KeyFixture {
  readonly privateKey: KeyObject;
  readonly x: Buffer;
  readonly y: Buffer;
}

export const TEST_CREDENTIAL_ID = Buffer.from(
  "synthetic-webauthn-credential-0001",
);

export function createKeyFixture(): KeyFixture {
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
  if (value < 24) return Buffer.from([(major << 5) | value]);
  if (value < 256) return Buffer.from([(major << 5) | 24, value]);
  if (value < 65_536) {
    const bytes = Buffer.alloc(3);
    bytes[0] = (major << 5) | 25;
    bytes.writeUInt16BE(value, 1);
    return bytes;
  }
  const bytes = Buffer.alloc(5);
  bytes[0] = (major << 5) | 26;
  bytes.writeUInt32BE(value, 1);
  return bytes;
}

export function encodeCbor(value: unknown): Buffer {
  if (typeof value === "number") {
    return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
  }
  if (typeof value === "string") {
    const bytes = Buffer.from(value, "utf8");
    return Buffer.concat([cborHead(3, bytes.length), bytes]);
  }
  if (Buffer.isBuffer(value)) {
    return Buffer.concat([cborHead(2, value.length), value]);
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

export function registrationResponse(
  fixture: KeyFixture,
  options: {
    readonly challenge: string;
    readonly origin: string;
    readonly rpId: string;
    readonly credentialId?: Buffer | undefined;
    readonly flags?: number | undefined;
  },
) {
  const credentialId = options.credentialId ?? TEST_CREDENTIAL_ID;
  const authData = Buffer.concat([
    createHash("sha256").update(options.rpId, "utf8").digest(),
    Buffer.from([options.flags ?? 0x45]),
    Buffer.alloc(4),
    Buffer.alloc(16),
    Buffer.from([(credentialId.length >> 8) & 0xff, credentialId.length & 0xff]),
    credentialId,
    encodeCbor(
      new Map<unknown, unknown>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, fixture.x],
        [-3, fixture.y],
      ]),
    ),
  ]);
  return {
    credential_id: credentialId.toString("base64url"),
    client_data_json: JSON.stringify({
      type: "webauthn.create",
      challenge: options.challenge,
      origin: options.origin,
      crossOrigin: false,
    }),
    attestation_object: encodeCbor(
      new Map<unknown, unknown>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", authData],
      ]),
    ).toString("base64url"),
  };
}

export function assertionForChallenge(
  fixture: KeyFixture,
  options: {
    readonly challenge: string;
    readonly origin: string;
    readonly rpId: string;
    readonly signCount: number;
    readonly credentialId?: Buffer | undefined;
    readonly flags?: number | undefined;
  },
) {
  const credentialId = options.credentialId ?? TEST_CREDENTIAL_ID;
  const clientDataJSON = JSON.stringify({
    type: "webauthn.get",
    challenge: options.challenge,
    origin: options.origin,
    crossOrigin: false,
  });
  const counter = Buffer.alloc(4);
  counter.writeUInt32BE(options.signCount);
  const authData = Buffer.concat([
    createHash("sha256").update(options.rpId, "utf8").digest(),
    Buffer.from([options.flags ?? 0x05]),
    counter,
  ]);
  const signed = Buffer.concat([
    authData,
    createHash("sha256").update(clientDataJSON, "utf8").digest(),
  ]);
  const signature = sign("sha256", signed, {
    key: fixture.privateKey,
    dsaEncoding: "der",
  });
  return {
    credential_id: credentialId.toString("base64url"),
    client_data_json: clientDataJSON,
    authenticator_data: authData.toString("base64url"),
    signature: signature.toString("base64url"),
  };
}