/** 平台包 L0：静态登记、版本兼容、上限冻结与工厂隔离。 */
import { describe, expect, it, vi } from "vitest";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { definePlatformPack, PlatformPackRegistry } from "../../src/application/platformPackRegistry.js";

const manifest = {
  connector_id: "fake-course",
  service: "course",
  display_name: "合成课程",
  auth_kind: "personal_access_token",
  capabilities: ["course.read"],
  allowed_hosts: ["courses.example.test"],
  receipt_query: false,
};
const descriptor = {
  pack_id: "fake-course-pack",
  version: "1.0.0",
  host_api_version: 1,
  credential_storage: "vault",
  connectors: [manifest],
};

function pack(overrides: Record<string, unknown> = {}) {
  const create = vi.fn((context: { readonly marker: string }) => ({
    read: { connector_id: "fake-course", marker: context.marker },
  }));
  return { defined: definePlatformPack({ ...descriptor, ...overrides }, create), create };
}

describe("platform pack registry", () => {
  it("registers without calling factories and preserves typed dependency injection", () => {
    const { defined, create } = pack();
    const registry = new PlatformPackRegistry([defined]);
    expect(create).not.toHaveBeenCalled();
    expect(registry.require(descriptor.pack_id)).toEqual(descriptor);
    expect(registry.connectors.list()).toEqual([manifest]);
    const first = registry.bind(defined, { marker: "account-a" });
    const second = registry.bind(defined, { marker: "account-b" });
    expect(first.read.marker).toBe("account-a");
    expect(second.read.marker).toBe("account-b");
    expect(first.read).not.toBe(second.read);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it.each([
    { host_api_version: 2 },
    { version: "latest" },
    { version: "01.0.0" },
    { pack_id: "../external-module" },
    { credential_storage: "environment" },
    { connectors: [] },
    { connectors: [{ ...manifest, capabilities: ["email.send"] }] },
    { connectors: [{ ...manifest, allowed_hosts: ["*.example.test"] }] },
    { shell: "untrusted command" },
  ])("rejects invalid descriptor %# before invoking code", (overrides) => {
    expect(() => pack(overrides)).toThrow(expect.objectContaining({ code: "invalid_request" }));
  });

  it("rejects duplicate pack ids, even with different versions", () => {
    const one = pack().defined;
    const two = pack({ version: "2.0.0" }).defined;
    expect(() => new PlatformPackRegistry([one, two]))
      .toThrow(expect.objectContaining({ code: "precondition_failed" }));
  });

  it("rejects duplicate connector ids across distinct packs", () => {
    expect(() => new PlatformPackRegistry([
      pack().defined,
      pack({ pack_id: "other-pack" }).defined,
    ])).toThrow(expect.objectContaining({ code: "precondition_failed" }));
  });

  it("rejects unknown and substituted packs with zero factory calls", () => {
    const original = pack();
    const replacement = pack();
    const registry = new PlatformPackRegistry([original.defined]);
    expect(() => registry.require("missing"))
      .toThrow(expect.objectContaining({ code: "connector_unavailable" }));
    expect(() => registry.bind(replacement.defined, { marker: "untrusted" }))
      .toThrow(expect.objectContaining({ code: "connector_unavailable" }));
    expect(replacement.create).not.toHaveBeenCalled();
    expect(() => new PlatformPackRegistry([]).bind(original.defined, { marker: "a" }))
      .toThrow(expect.objectContaining({ code: "connector_unavailable" }));
    expect(original.create).not.toHaveBeenCalled();
  });

  it("rejects factories returning foreign connector ids or an empty bundle", () => {
    const wrong = definePlatformPack(descriptor, () => ({
      read: { connector_id: "different-connector" },
    }));
    const empty = definePlatformPack(descriptor, () => ({}));
    expect(() => new PlatformPackRegistry([wrong]).bind(wrong, undefined))
      .toThrow(expect.objectContaining({ code: "precondition_failed" }));
    expect(() => new PlatformPackRegistry([empty]).bind(empty, undefined))
      .toThrow(expect.objectContaining({ code: "precondition_failed" }));
  });

  it("snapshots and freezes all capability and host declarations", () => {
    const source = { ...manifest, capabilities: ["course.read"], allowed_hosts: ["courses.example.test"] };
    const defined = definePlatformPack({ ...descriptor, connectors: [source] }, () => ({
      read: { connector_id: "fake-course" },
    }));
    source.capabilities.push("course.submit");
    source.allowed_hosts.push("evil.example.test");
    const registry = new PlatformPackRegistry([defined]);
    const stored = registry.require(descriptor.pack_id);
    expect(Object.isFrozen(stored)).toBe(true);
    expect(Object.isFrozen(stored.connectors)).toBe(true);
    expect(() => (stored.connectors[0]?.capabilities as string[]).push("course.submit"))
      .toThrow(TypeError);
    expect(() => (registry.connectors.require("fake-course").allowed_hosts as string[]).push("evil.example.test"))
      .toThrow(TypeError);
    expect(() => registry.connectors.assertCapability("fake-course", "course.submit"))
      .toThrow(expect.objectContaining({ code: "forbidden" }));
    expect(() => registry.connectors.assertHost("fake-course", "evil.example.test"))
      .toThrow(expect.objectContaining({ code: "forbidden" }));
  });

  it("also freezes legacy ConnectorRegistry declarations", () => {
    const registry = new ConnectorRegistry([manifest]);
    const stored = registry.list()[0];
    expect(() => Object.assign(stored!, { receipt_query: true })).toThrow(TypeError);
    expect(() => (stored!.capabilities as string[]).push("course.submit")).toThrow(TypeError);
  });
});
