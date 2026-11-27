/**
 * M1-c L0：飞书 v2 回调纯解析器。
 *
 * 覆盖 URL 校验、加密信封、应用/租户/token 绑定、发送者/会话白名单、
 * 文本不落结果、卡片打开/批准拒绝、未知事件与字节上限。
 */

import { describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import { MAX_FEISHU_CALLBACK_BYTES } from "../../src/contracts/feishuEvent.js";
import { FeishuEventParser } from "../../src/adapters/feishu/feishuEventParser.js";
import {
  FEISHU_CHAT_ID,
  FEISHU_SENDER_OPEN_ID,
  FEISHU_TEST_CONFIG,
  FEISHU_TEXT_CANARY,
  FEISHU_VERIFICATION_TOKEN,
  cardActionEvent,
  encryptedEnvelope,
  openWorkbenchValue,
  textEvent,
} from "../support/feishuEventKit.js";

function parser(): FeishuEventParser {
  return new FeishuEventParser(FEISHU_TEST_CONFIG);
}

function expectCode(action: () => unknown, code: string): AppError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    return appError;
  }
  throw new Error(`expected ${code}`);
}

function withHeader(
  event: Record<string, unknown>,
  header: Record<string, unknown>,
): Record<string, unknown> {
  return { ...event, header: { ...(event.header as object), ...header } };
}

describe("M1-c 飞书回调解析", () => {
  it("文本消息只返回安全处置，正文不进入解析结果", () => {
    const result = parser().parse(JSON.stringify(textEvent()));
    expect(result).toEqual({
      kind: "event",
      event_id: "evt_synthetic_0001",
      event_type: "im.message.receive_v1",
      message_id: "om_synthetic_message_0001",
      decision: { kind: "safe_notice_only" },
    });
    expect(JSON.stringify(result)).not.toContain(FEISHU_TEXT_CANARY);
  });

  it("URL 校验回显 challenge，token 不符明确拒绝", () => {
    const challenge = "challenge_synthetic_0001";
    expect(
      parser().parse(
        JSON.stringify({
          type: "url_verification",
          token: FEISHU_VERIFICATION_TOKEN,
          challenge,
        }),
      ),
    ).toEqual({ kind: "url_verification", challenge });

    expectCode(
      () =>
        parser().parse(
          JSON.stringify({
            type: "url_verification",
            token: "wrong_token",
            challenge,
          }),
        ),
      "forbidden",
    );
  });

  it("应用/租户/token 任一不符都拒绝，且不返回事件 id", () => {
    for (const header of [
      { token: "wrong_token" },
      { app_id: "cli_other_app" },
      { tenant_key: "tenant_other" },
    ]) {
      expectCode(
        () => parser().parse(JSON.stringify(withHeader(textEvent(), header))),
        "forbidden",
      );
    }
  });

  it("允许会话与发送者内的加密回调可解密", () => {
    expect(parser().parse(encryptedEnvelope(textEvent()))).toMatchObject({
      kind: "event",
      decision: { kind: "safe_notice_only" },
    });
    const withoutKey = new FeishuEventParser({
      ...FEISHU_TEST_CONFIG,
      encrypt_key: undefined,
    });
    expectCode(
      () => withoutKey.parse(encryptedEnvelope(textEvent())),
      "forbidden",
    );
    expectCode(
      () => parser().parse(JSON.stringify({ encrypt: "not-base64!!" })),
      "invalid_request",
    );
  });

  it("白名单外的会话或发送者被忽略，不生成回执依据", () => {
    expect(
      parser().parse(
        JSON.stringify(textEvent({ chat_id: "oc_other_chat" })),
      ),
    ).toMatchObject({ kind: "ignored", reason: "scope_mismatch" });
    expect(
      parser().parse(
        JSON.stringify(textEvent({ open_id: "ou_other_sender" })),
      ),
    ).toMatchObject({ kind: "ignored", reason: "scope_mismatch" });
    expect(
      parser().parse(JSON.stringify(textEvent({ sender_type: "bot" }))),
    ).toMatchObject({ kind: "ignored", reason: "unsupported_message" });
    expect(
      parser().parse(JSON.stringify(textEvent({ message_type: "image" }))),
    ).toMatchObject({ kind: "ignored", reason: "unsupported_message" });
  });

  it("卡片打开动作只产出私密工作台引用", () => {
    const result = parser().parse(
      JSON.stringify(
        cardActionEvent({ value: openWorkbenchValue("action_ref_card_0001") }),
      ),
    );
    expect(result).toEqual({
      kind: "event",
      event_id: "evt_synthetic_card_0001",
      event_type: "card.action.trigger",
      message_id: "om_synthetic_card_0001",
      decision: {
        kind: "open_workbench",
        target: { kind: "action_plan", id: "action_ref_card_0001" },
      },
    });
  });

  it("卡片批准、未知动作与畸形值都被拒绝", () => {
    const approve = openWorkbenchValue("action_ref_card_0002");
    approve.action = "action.approve";
    expect(
      parser().parse(JSON.stringify(cardActionEvent({ value: approve }))),
    ).toMatchObject({ decision: { kind: "rejected", code: "forbidden" } });

    const unknown = openWorkbenchValue("action_ref_card_0003");
    unknown.action = "action.dispatch";
    expect(
      parser().parse(JSON.stringify(cardActionEvent({ value: unknown }))),
    ).toMatchObject({ decision: { kind: "rejected", code: "forbidden" } });

    expect(
      parser().parse(
        JSON.stringify(cardActionEvent({ raw_value: { action: "x" } })),
      ),
    ).toMatchObject({ decision: { kind: "rejected", code: "invalid_request" } });

    expect(
      parser().parse(
        JSON.stringify(
          cardActionEvent({ raw_value: { ...openWorkbenchValue("ref"), extra: 1 } }),
        ),
      ),
    ).toMatchObject({ decision: { kind: "rejected", code: "invalid_request" } });

    expect(
      parser().parse(
        JSON.stringify(cardActionEvent({ raw_value: "not-an-object" })),
      ),
    ).toMatchObject({ decision: { kind: "rejected", code: "invalid_request" } });

    expect(
      parser().parse(
        JSON.stringify(cardActionEvent({ open_id: "ou_other_sender" })),
      ),
    ).toMatchObject({ kind: "ignored", reason: "scope_mismatch" });
    expect(
      parser().parse(JSON.stringify(cardActionEvent({ chat_id: "oc_other" }))),
    ).toMatchObject({ kind: "ignored", reason: "scope_mismatch" });
  });

  it("未知事件类型与非法输入被安全处理", () => {
    const unknown = withHeader(textEvent(), {
      event_id: "evt_synthetic_unknown_0001",
      event_type: "im.chat.updated_v1",
    });
    expect(parser().parse(JSON.stringify(unknown))).toEqual({
      kind: "ignored",
      event_id: "evt_synthetic_unknown_0001",
      event_type: "im.chat.updated_v1",
      reason: "unsupported_event",
    });

    expectCode(() => parser().parse("{not-json"), "invalid_request");
    expectCode(() => parser().parse("null"), "invalid_request");
    expectCode(() => parser().parse(42), "invalid_request");
    expectCode(
      () => parser().parse("x".repeat(MAX_FEISHU_CALLBACK_BYTES + 1)),
      "payload_too_large",
    );
  });

  it("空白名单与非法配置在构造时拒绝", () => {
    expectCode(
      () =>
        new FeishuEventParser({
          ...FEISHU_TEST_CONFIG,
          allowed_chat_ids: [],
        }),
      "invalid_request",
    );
    expectCode(
      () =>
        new FeishuEventParser({
          ...FEISHU_TEST_CONFIG,
          allowed_sender_open_ids: [],
        }),
      "invalid_request",
    );
    expectCode(
      () =>
        new FeishuEventParser({
          ...FEISHU_TEST_CONFIG,
          verification_token: "",
        }),
      "invalid_request",
    );
  });

  it("返回结果只含允许字段，不携带发送者显示信息", () => {
    const result = parser().parse(
      JSON.stringify(textEvent({ chat_id: FEISHU_CHAT_ID })),
    );
    expect(JSON.stringify(result)).not.toContain(FEISHU_SENDER_OPEN_ID);
    expect(JSON.stringify(result)).not.toContain(FEISHU_CHAT_ID);
  });
});
