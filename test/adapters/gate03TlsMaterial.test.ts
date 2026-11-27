import { generateKeyPairSync, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { preflightGate03Tls } from "../../src/adapters/http/gate03Https.js";

// Intentionally public test fixtures for a reserved .test hostname. Never install or trust them.
const config = {
  origin: "https://workbench.example.test:8443",
  rp_id: "workbench.example.test",
  bind_host: "127.0.0.1",
  port: 8443,
  cert_path: fileURLToPath(new URL("../fixtures/gate03/synthetic-cert.pem", import.meta.url)),
  key_path: fileURLToPath(new URL("../fixtures/gate03/synthetic-key.pem", import.meta.url)),
};
const leaf = new X509Certificate(readFileSync(config.cert_path));
const validAt = leaf.validFromDate.getTime() + 60_000;

describe("GATE-03 local TLS material", () => {
  it("loads a matching PEM pair into a TLS context without binding a port", () => {
    expect(() => preflightGate03Tls(config, validAt)).not.toThrow();
  });

  it("uses the certificate's DNS names and rejects certificates outside their validity period", () => {
    expect(() => preflightGate03Tls({
      ...config, origin: "https://synthetic.example.test:8443", rp_id: "synthetic.example.test",
    }, validAt)).toThrow("certificate_hostname_mismatch");
    expect(() => preflightGate03Tls(config, leaf.validFromDate.getTime() - 1)).toThrow("certificate_not_yet_valid");
    expect(() => preflightGate03Tls(config, leaf.validToDate.getTime())).toThrow("certificate_expired");
  });

  it("reports only stable codes for missing, malformed or mismatched material", () => {
    const root = mkdtempSync(join(tmpdir(), "gate03-tls-"));
    try {
      const other = join(root, "private-fixture.pem");
      expect(() => preflightGate03Tls({ ...config, key_path: other }, validAt)).toThrow(/^private_key_unreadable$/u);
      writeFileSync(other, "GATE03-SYNTHETIC-KEY-CANARY");
      expect(() => preflightGate03Tls({ ...config, key_path: other }, validAt)).toThrow(/^private_key_invalid$/u);
      expect(() => preflightGate03Tls({ ...config, cert_path: other }, validAt)).toThrow(/^certificate_invalid$/u);
      const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      writeFileSync(other, privateKey.export({ type: "pkcs8", format: "pem" }));
      expect(() => preflightGate03Tls({ ...config, key_path: other }, validAt)).toThrow(/^private_key_mismatch$/u);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects network shares before opening TLS files", () => {
    expect(() => preflightGate03Tls({
      ...config, cert_path: String.raw`\\synthetic.example.test\share\cert.pem`,
    }, validAt)).toThrow(/^local_tls_paths_required$/u);
  });
});
