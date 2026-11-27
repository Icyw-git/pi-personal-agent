/**
 * 宿主连接器注册表 L0：manifest 静态校验与能力/主机闸门。
 */

import { describe, expect, it } from "vitest";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { AppError } from "../../src/contracts/errors.js";

const valid = {
  connector_id: "fake-course",
  service: "course",
  display_name: "合成课程平台",
  auth_kind: "personal_access_token",
  capabilities: ["course.read"],
  allowed_hosts: ["courses.example.test"],
  receipt_query: false,
};

function expectCode(action: () => unknown, code: string): AppError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return error as AppError;
  }
  throw new Error(`expected ${code}`);
}

describe("connector registry", () => {
  it("accepts a validated manifest and exposes it by id", () => {
    const registry = new ConnectorRegistry([valid]);
    expect(registry.list()).toHaveLength(1);
    expect(registry.require("fake-course").display_name).toBe("合成课程平台");
  });

  it("rejects duplicate connector ids", () => {
    expectCode(() => new ConnectorRegistry([valid, valid]), "precondition_failed");
  });

  it("rejects unknown connectors and undeclared capabilities", () => {
    const registry = new ConnectorRegistry([valid]);
    expectCode(() => registry.require("missing"), "connector_unavailable");
    expectCode(
      () => registry.assertCapability("fake-course", "course.submit"),
      "forbidden",
    );
    expect(
      registry.assertCapability("fake-course", "course.read").connector_id,
    ).toBe("fake-course");
  });

  it("rejects hosts outside the manifest", () => {
    const registry = new ConnectorRegistry([valid]);
    expectCode(
      () => registry.assertHost("fake-course", "evil.example.test"),
      "forbidden",
    );
    expect(registry.assertHost("fake-course", "courses.example.test").service).toBe(
      "course",
    );
  });

  it("rejects capability/service mismatches and wildcard hosts", () => {
    expectCode(
      () =>
        new ConnectorRegistry([
          { ...valid, capabilities: ["email.send"] },
        ]),
      "invalid_request",
    );
    expectCode(
      () =>
        new ConnectorRegistry([
          { ...valid, allowed_hosts: ["*.example.test"] },
        ]),
      "invalid_request",
    );
  });

  it("rejects unknown fields and empty capabilities", () => {
    expectCode(
      () => new ConnectorRegistry([{ ...valid, extra: true }]),
      "invalid_request",
    );
    expectCode(
      () => new ConnectorRegistry([{ ...valid, capabilities: [] }]),
      "invalid_request",
    );
  });
});
