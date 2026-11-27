/**
 * R9 L0：合成互动连接器的目标状态与故障注入。
 */

import { describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import {
  FAKE_SOCIAL_MANIFEST,
  FakeSocialReactConnector,
} from "../../src/adapters/fake/fakeSocialReactConnector.js";
import type { SocialReactRequest } from "../../src/ports/socialReactConnector.js";

const request: SocialReactRequest = {
  operation_id: "plan_000001",
  account_id: "synthetic_social",
  target: {
    object_kind: "post",
    object_id: "synthetic_post_1",
    object_version: "post.object.v1",
  },
  payload: { kind: "social.react", reaction: "like", desired_state: "present" },
};

describe("FakeSocialReactConnector", () => {
  it("manifest 只声明合成社交能力并允许回执查询", () => {
    expect(FAKE_SOCIAL_MANIFEST.service).toBe("social");
    expect(FAKE_SOCIAL_MANIFEST.capabilities).toEqual([
      "social.read",
      "social.react",
    ]);
    expect(FAKE_SOCIAL_MANIFEST.receipt_query).toBe(true);
    expect(FAKE_SOCIAL_MANIFEST.allowed_hosts).toEqual(["fake-social.test"]);
  });

  it("react 设置目标状态而不是 toggle，重复设置返回 changed=false", async () => {
    const connector = new FakeSocialReactConnector();
    const first = await connector.react(request);
    expect(first).toMatchObject({
      kind: "accepted",
      changed: true,
      state: "present",
      remote_object_version: "post.object.v1",
    });
    const second = await connector.react(request);
    expect(second).toMatchObject({ kind: "accepted", changed: false, state: "present" });
    expect(connector.changed).toEqual([true, false]);
    expect(
      connector.stateOf("synthetic_social", "synthetic_post_1", "like"),
    ).toBe("present");

    const unreact = await connector.react({
      ...request,
      payload: { ...request.payload, desired_state: "absent" },
    });
    expect(unreact).toMatchObject({ kind: "accepted", changed: true, state: "absent" });
  });

  it("react 故障步骤覆盖拒绝、抛错与无效响应", async () => {
    const rejected = new FakeSocialReactConnector({
      reactSteps: [{ kind: "rejected", code: "recipient_revoked" }],
    });
    expect(await rejected.react(request)).toEqual({
      kind: "rejected",
      code: "recipient_revoked",
    });

    const throwing = new FakeSocialReactConnector({
      reactSteps: [{ kind: "throw" }],
    });
    await expect(throwing.react(request)).rejects.toBeInstanceOf(AppError);

    const invalid = new FakeSocialReactConnector({
      reactSteps: [{ kind: "invalid" }],
    });
    expect(await invalid.react(request)).toEqual({ kind: "accepted" });
  });

  it("query 返回当前目标状态，并支持未找到与失败", async () => {
    const connector = new FakeSocialReactConnector();
    const query = {
      operation_id: request.operation_id,
      account_id: request.account_id,
      target: request.target,
      reaction: "like" as const,
    };
    expect(await connector.query(query)).toMatchObject({
      kind: "found",
      state: "absent",
      remote_object_version: "post.object.v1",
    });
    await connector.react(request);
    expect(await connector.query(query)).toMatchObject({
      kind: "found",
      state: "present",
    });

    connector.queueQuery({ kind: "not_found" });
    expect(await connector.query(query)).toEqual({ kind: "not_found" });
    connector.queueQuery({ kind: "failed", code: "verification_unavailable" });
    expect(await connector.query(query)).toEqual({
      kind: "failed",
      code: "verification_unavailable",
    });
  });
});
