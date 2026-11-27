/** 现有适配器的 pack 接线 L0，不导入真实入口或读取任何配置。 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlatformPackRegistry } from "../../src/application/platformPackRegistry.js";
import { canvasPlatformPack } from "../../src/adapters/canvas/platformPack.js";
import { canvasManifest } from "../../src/adapters/canvas/manifest.js";
import { smtpPlatformPack } from "../../src/adapters/smtp/platformPack.js";
import { SMTP_SJTU_MANIFEST } from "../../src/adapters/smtp/smtpSendConnector.js";
import { fakeEmailPlatformPack } from "../../src/adapters/fake/emailPlatformPack.js";
import { FAKE_EMAIL_MANIFEST } from "../../src/adapters/fake/fakeEmailConnector.js";

const packs = [canvasPlatformPack, smtpPlatformPack, fakeEmailPlatformPack];
afterEach(() => vi.restoreAllMocks());

describe("built-in platform packs", () => {
  it("preserves exact existing manifests and leaves submit/resubmit closed", () => {
    const registry = new PlatformPackRegistry(packs);
    expect(registry.connectors.list()).toEqual([
      canvasManifest, SMTP_SJTU_MANIFEST, FAKE_EMAIL_MANIFEST,
    ]);
    expect(() => registry.connectors.assertCapability("canvas-readonly-v1", "course.submit"))
      .toThrow(expect.objectContaining({ code: "forbidden" }));
    expect(() => registry.connectors.assertCapability("canvas-readonly-v1", "course.resubmit"))
      .toThrow(expect.objectContaining({ code: "forbidden" }));
    expect(registry.connectors.require("smtp-sjtu").receipt_query).toBe(false);
  });

  it("does not fetch, read tokens or authenticate during registration/binding", () => {
    const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network forbidden"));
    const token = vi.fn(() => { throw new Error("secret forbidden during construction"); });
    const sendMail = vi.fn(async () => { throw new Error("SMTP forbidden during construction"); });
    const verify = vi.fn(async () => { throw new Error("auth forbidden during construction"); });
    const registry = new PlatformPackRegistry(packs);
    registry.bind(canvasPlatformPack, { accessToken: token });
    registry.bind(smtpPlatformPack, { from: "synthetic@example.test", transport: { sendMail, verify } });
    registry.bind(fakeEmailPlatformPack, {});
    expect(network).not.toHaveBeenCalled();
    expect(token).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
  });

  it("routes Canvas reads through the supplied fetch and short-lived token callback", async () => {
    const fetchImpl = vi.fn(async () => new Response('{"id":"synthetic-user"}', { status: 200 }));
    const token = vi.fn(() => "synthetic-canary-token");
    const registry = new PlatformPackRegistry([canvasPlatformPack]);
    const { read, upload } = registry.bind(canvasPlatformPack, { accessToken: token, fetchImpl });
    expect(upload.connector_id).toBe(read.connector_id);
    expect(await read.readSubject()).toEqual({ remote_user_id: "synthetic-user" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(token).toHaveBeenCalledTimes(1);
    const args: unknown[] = fetchImpl.mock.calls[0] ?? [];
    expect(args[0]).toBe("https://oc.sjtu.edu.cn/api/v1/users/self");
    expect(args[1]).toMatchObject({ method: "GET", headers: { authorization: "Bearer synthetic-canary-token" } });
  });

  it("does not share mutable fake state between two explicit bindings", () => {
    const registry = new PlatformPackRegistry([fakeEmailPlatformPack]);
    const first = registry.bind(fakeEmailPlatformPack, {});
    const second = registry.bind(fakeEmailPlatformPack, {});
    first.email.queueSend({ kind: "throw" });
    expect(first.email).not.toBe(second.email);
    expect(first.email.sendCount).toBe(0);
    expect(second.email.sendCount).toBe(0);
  });
});
