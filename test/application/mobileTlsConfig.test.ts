/** M1-b-6 TLS 配置校验 L0；不读取证书、不启动监听。 */
import { describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import { assertMobileTlsConfig } from "../../src/application/mobileTlsConfig.js";

const valid = {
  origin: "https://workbench.pi.local",
  rp_id: "workbench.pi.local",
  bind_host: "127.0.0.1",
  port: 8443,
  cert_path: "D:\\private\\mobile-cert.pem",
  key_path: "D:\\private\\mobile-key.pem",
};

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

describe("mobile TLS config", () => {
  it("accepts loopback and private bind addresses", () => {
    for (const bind_host of [
      "127.0.0.1",
      "127.0.0.2",
      "::1",
      "0:0:0:0:0:0:0:1",
      "localhost",
      "10.1.2.3",
      "100.64.0.1",
      "100.127.255.254",
      "172.16.0.2",
      "172.31.255.254",
      "192.168.1.5",
      "fc00::1",
      "fd12:3456::1",
      "fdff:ffff::1",
    ]) {
      const parsed = assertMobileTlsConfig({ ...valid, bind_host });
      expect(parsed.bind_host).toBe(bind_host);
      expect(Object.isFrozen(parsed)).toBe(true);
    }
  });

  it("rejects public or wildcard bind addresses", () => {
    for (const bind_host of [
      "0.0.0.0",
      "::",
      "8.8.8.8",
      "100.63.255.255",
      "100.128.0.1",
      "172.32.0.1",
    ]) {
      expectCode(
        () => assertMobileTlsConfig({ ...valid, bind_host }),
        "invalid_request",
      );
    }
  });

  it("rejects address-like hostnames, malformed IPs and non-private ranges", () => {
    for (const bind_host of [
      "10.example.com",
      "192.168.evil.test",
      "172.16.example.com",
      "fc.example.com",
      "fd00.example.test",
      "localhost.example.com",
      "localhost.",
      "010.0.0.1",
      "127.1",
      "127.0.0.1.5",
      "256.1.1.1",
      " 127.0.0.1",
      "127.0.0.1 ",
      "fe80::1",
      "2001:db8::1",
      "::ffff:127.0.0.1",
      "fd00::1%eth0",
    ]) {
      expectCode(
        () => assertMobileTlsConfig({ ...valid, bind_host }),
        "invalid_request",
      );
    }
  });

  it("rejects non-HTTPS origin, RP mismatch, bad port and paths", () => {
    expectCode(
      () => assertMobileTlsConfig({ ...valid, origin: "http://workbench.pi.local" }),
      "invalid_request",
    );
    expectCode(
      () => assertMobileTlsConfig({ ...valid, rp_id: "other.example" }),
      "invalid_request",
    );
    expectCode(
      () => assertMobileTlsConfig({ ...valid, port: 0 }),
      "invalid_request",
    );
    expectCode(
      () => assertMobileTlsConfig({ ...valid, port: 70_000 }),
      "invalid_request",
    );
    expectCode(
      () => assertMobileTlsConfig({ ...valid, cert_path: "relative.pem" }),
      "invalid_request",
    );
    expectCode(
      () => assertMobileTlsConfig({ ...valid, key_path: valid.cert_path }),
      "invalid_request",
    );
  });

  it("rejects malformed input without reading files", () => {
    expectCode(() => assertMobileTlsConfig(null), "invalid_request");
    expectCode(
      () => assertMobileTlsConfig({ ...valid, port: "8443" }),
      "invalid_request",
    );
  });
});
