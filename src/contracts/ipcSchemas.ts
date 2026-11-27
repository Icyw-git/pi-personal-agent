/**
 * IPC 信封、方法与安全响应 schema。
 *
 * 请求载荷使用 strict object：`actor`、`lane`、`surface` 等自报身份字段
 * 一律拒绝。响应也重新校验，避免跨边界把畸形对象当作安全状态。
 */

import { z } from "zod";
import {
  ACTION_EXECUTION_STATES,
  ACTION_NOTIFICATION_STATES,
  ACTION_VERIFICATION_STATES,
  DELIVERY_STATES,
  NOTIFICATION_SOURCE_KINDS,
} from "./action.js";
import { ERROR_CODES } from "./errors.js";
import { DEEP_LINK_STATES, FEISHU_COMMANDS, FEISHU_TARGET_KINDS } from "./feishu.js";
import {
  IPC_METHODS,
  IPC_PROTOCOL_VERSION,
} from "./ipc.js";
import { RUN_STATES } from "./lane.js";
import {
  entityIdSchema,
  externalIdentifierSchema,
  instantSchema,
  requestIdSchema,
  revisionSchema,
} from "./schemas.js";

export const ipcRequestEnvelopeSchema = z.strictObject({
  protocol_version: z.number().int(),
  request_id: requestIdSchema,
  method: z.enum(IPC_METHODS),
  deadline_at: instantSchema,
  payload: z.record(z.string(), z.unknown()),
});

export const ipcSuccessEnvelopeSchema = z.strictObject({
  protocol_version: z.literal(IPC_PROTOCOL_VERSION),
  request_id: z.string().min(1).max(128),
  ok: z.literal(true),
  result: z.record(z.string(), z.unknown()),
});

export const ipcFailureEnvelopeSchema = z.strictObject({
  protocol_version: z.literal(IPC_PROTOCOL_VERSION),
  request_id: z.string().min(1).max(128),
  ok: z.literal(false),
  code: z.enum(ERROR_CODES),
  invalid_fields: z.array(z.string().min(1).max(128)).max(10),
});

export const ipcResponseEnvelopeSchema = z.discriminatedUnion("ok", [
  ipcSuccessEnvelopeSchema,
  ipcFailureEnvelopeSchema,
]);

/** 控制通道的降权命令；增权命令由网关明确拒绝，而不是静默失败。 */
export const ipcControlCommandInputSchema = z.strictObject({
  command: z.enum(FEISHU_COMMANDS),
  target: z.strictObject({
    kind: z.enum(FEISHU_TARGET_KINDS),
    id: externalIdentifierSchema,
    expected_revision: revisionSchema.optional(),
  }),
});

/** private runner 方法只接受 request_id；正文与工具参数不走该通道。 */
export const ipcRunnerStatusInputSchema = z.strictObject({
  request_id: requestIdSchema,
});

export const safeActionStatusSchema = z.strictObject({
  action_ref: entityIdSchema("action_ref"),
  execution_state: z.enum(ACTION_EXECUTION_STATES),
  verification: z.enum(ACTION_VERIFICATION_STATES),
  notification: z.enum(ACTION_NOTIFICATION_STATES),
  delivery_id: entityIdSchema("delivery").optional(),
  needs_attention: z.boolean(),
  safe_error_code: z.enum(ERROR_CODES).optional(),
  updated_at: instantSchema,
});

export const safeDeliveryStatusSchema = z.strictObject({
  delivery_id: entityIdSchema("delivery"),
  source_kind: z.enum(NOTIFICATION_SOURCE_KINDS),
  source_id: externalIdentifierSchema,
  template_id: externalIdentifierSchema,
  state: z.enum(DELIVERY_STATES),
  attempts: z.number().int().min(0),
  next_retry_at: instantSchema.optional(),
  updated_at: instantSchema,
});

export const deepLinkStatusSchema = z.strictObject({
  link_ref: externalIdentifierSchema,
  state: z.enum(DEEP_LINK_STATES),
  requires_unlock: z.literal(true),
  checked_at: instantSchema,
});

export const ipcControlCommandOutcomeSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("applied"),
    target_kind: z.enum(FEISHU_TARGET_KINDS),
    target_id: externalIdentifierSchema,
    revision: revisionSchema,
    state: z.string().min(1).max(32),
  }),
  z.strictObject({
    kind: z.literal("rejected"),
    target_kind: z.enum(FEISHU_TARGET_KINDS),
    target_id: externalIdentifierSchema,
    code: z.enum(ERROR_CODES),
  }),
]);

export const privateSemanticSafeStatusSchema = z.strictObject({
  request_id: requestIdSchema,
  state: z.enum(RUN_STATES),
  has_authoritative_text: z.boolean(),
  retry_count: z.number().int().min(0).optional(),
  error_code: z.enum(ERROR_CODES).optional(),
});

export const privateSemanticAbortResultSchema = z.strictObject({
  request_id: requestIdSchema,
  state: z.enum(RUN_STATES),
});
