import { createHash, randomBytes as nodeRandomBytes } from "node:crypto";

export interface PkcePair {
  readonly verifier: string;
  readonly challenge: string;
}

export function createPkce(
  random: (size: number) => Buffer = nodeRandomBytes,
): PkcePair {
  const verifier = random(32).toString("base64url");
  const challenge = createHash("sha256")
    .update(verifier, "ascii")
    .digest("base64url");
  return { verifier, challenge };
}
