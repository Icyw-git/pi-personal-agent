/**
 * 飞书 v2 事件合成夹具：固定应用/租户/会话/发送者与加密助手。
 *
 * 只使用合成标识；正文 canary 用于证明解析结果、回执和日志都不包含它。
 */

import { createCipheriv, createHash, randomBytes } from "node:crypto";
import type { FeishuChannelConfig } from "../../src/contracts/feishuEvent.js";

export const FEISHU_APP_ID = "cli_synthetic_app_0001";
export const FEISHU_TENANT_KEY = "tenant_synthetic_0001";
export const FEISHU_VERIFICATION_TOKEN = "verify_synthetic_0001";
export const FEISHU_ENCRYPT_KEY = "encrypt_synthetic_0001";
export const FEISHU_CHAT_ID = "oc_synthetic_chat_0001";
export const FEISHU_SENDER_OPEN_ID = "ou_synthetic_sender_0001";
export const FEISHU_TEXT_CANARY = "CANARY-FEISHU-EVENT-TEXT-4a91";

export const FEISHU_TEST_CONFIG: FeishuChannelConfig = {
  app_id: FEISHU_APP_ID,
  tenant_key: FEISHU_TENANT_KEY,
  verification_token: FEISHU_VERIFICATION_TOKEN,
  encrypt_key: FEISHU_ENCRYPT_KEY,
  allowed_chat_ids: [FEISHU_CHAT_ID],
  allowed_sender_open_ids: [FEISHU_SENDER_OPEN_ID],
};

interface HeaderOverrides {
  readonly event_id?: string;
  readonly event_type?: string;
  readonly token?: string;
  readonly app_id?: string;
  readonly tenant_key?: string;
}

function header(overrides: HeaderOverrides = {}): Record<string, unknown> {
  return {
    event_id: overrides.event_id ?? "evt_synthetic_0001",
    event_type: overrides.event_type ?? "im.message.receive_v1",
    create_time: "1763200000000",
    token: overrides.token ?? FEISHU_VERIFICATION_TOKEN,
    app_id: overrides.app_id ?? FEISHU_APP_ID,
    tenant_key: overrides.tenant_key ?? FEISHU_TENANT_KEY,
  };
}

export function textEvent(
  overrides: {
    readonly header?: HeaderOverrides | undefined;
    readonly chat_id?: string | undefined;
    readonly open_id?: string | undefined;
    readonly sender_type?: string | undefined;
    readonly message_type?: string | undefined;
    readonly message_id?: string | undefined;
    readonly content?: string | undefined;
  } = {},
): Record<string, unknown> {
  return {
    schema: "2.0",
    header: header(overrides.header),
    event: {
      sender: {
        sender_id: {
          open_id: overrides.open_id ?? FEISHU_SENDER_OPEN_ID,
          union_id: "on_synthetic_union_0001",
          user_id: "user_synthetic_0001",
        },
        sender_type: overrides.sender_type ?? "user",
        tenant_key: FEISHU_TENANT_KEY,
      },
      message: {
        message_id: overrides.message_id ?? "om_synthetic_message_0001",
        create_time: "1763200000000",
        chat_id: overrides.chat_id ?? FEISHU_CHAT_ID,
        chat_type: "p2p",
        message_type: overrides.message_type ?? "text",
        content:
          overrides.content ?? JSON.stringify({ text: FEISHU_TEXT_CANARY }),
      },
    },
  };
}

export function cardActionEvent(
  overrides: {
    readonly header?: HeaderOverrides | undefined;
    readonly chat_id?: string | undefined;
    readonly open_id?: string | undefined;
    readonly value?: Record<string, unknown> | undefined;
    readonly raw_value?: unknown;
    readonly message_id?: string | undefined;
  } = {},
): Record<string, unknown> {
  return {
    schema: "2.0",
    header: header({
      event_id: "evt_synthetic_card_0001",
      ...overrides.header,
      event_type: overrides.header?.event_type ?? "card.action.trigger",
    }),
    event: {
      operator: {
        tenant_key: FEISHU_TENANT_KEY,
        user_id: "user_synthetic_0001",
        open_id: overrides.open_id ?? FEISHU_SENDER_OPEN_ID,
        union_id: "on_synthetic_union_0001",
      },
      token: FEISHU_VERIFICATION_TOKEN,
      action: {
        tag: "button",
        value:
          overrides.raw_value ??
          overrides.value ?? {
            action: "private_workbench.open",
            target_kind: "action_plan",
            target_id: "action_ref_synthetic_0001",
          },
      },
      context: {
        open_message_id: overrides.message_id ?? "om_synthetic_card_0001",
        open_chat_id: overrides.chat_id ?? FEISHU_CHAT_ID,
      },
    },
  };
}

export function openWorkbenchValue(targetId: string): Record<string, unknown> {
  return {
    action: "private_workbench.open",
    target_kind: "action_plan",
    target_id: targetId,
  };
}

/** 与飞书加密信封一致的 AES-256-CBC：key=SHA256(Encrypt Key)，IV 为密文前 16 字节。 */
export function encryptFeishuBody(
  value: unknown,
  encryptKey = FEISHU_ENCRYPT_KEY,
): string {
  const key = createHash("sha256").update(encryptKey, "utf8").digest();
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-cbc", key, iv);
  const plain = Buffer.from(JSON.stringify(value), "utf8");
  return Buffer.concat([iv, cipher.update(plain), cipher.final()]).toString(
    "base64",
  );
}

export function encryptedEnvelope(
  value: unknown,
  encryptKey = FEISHU_ENCRYPT_KEY,
): string {
  return JSON.stringify({ encrypt: encryptFeishuBody(value, encryptKey) });
}

/**
 * 与飞书签名算法一致的请求头：SHA-256(timestamp + nonce + Encrypt Key + body)，
 * 时间戳为 Unix 秒。只用于合成测试，不接触真实应用凭据。
 */
export function feishuSigningHeaders(
  body: string,
  options: {
    readonly timestamp?: number | string | undefined;
    readonly nonce?: string | undefined;
    readonly encryptKey?: string | undefined;
  } = {},
): Record<string, string> {
  const timestamp = options.timestamp ?? 1794624000;
  const nonce = options.nonce ?? "nonce_synthetic_0001";
  const encryptKey = options.encryptKey ?? FEISHU_ENCRYPT_KEY;
  const signature = createHash("sha256")
    .update(`${timestamp}${nonce}${encryptKey}${body}`, "utf8")
    .digest("hex");
  return {
    "content-type": "application/json",
    "x-lark-request-timestamp": String(timestamp),
    "x-lark-request-nonce": nonce,
    "x-lark-signature": signature,
  };
}

/** URL verification 回调正文；challenge 为合成值。 */
export function urlVerificationBody(
  challenge = "challenge_synthetic_0001",
): Record<string, unknown> {
  return {
    type: "url_verification",
    challenge,
    token: FEISHU_VERIFICATION_TOKEN,
  };
}
