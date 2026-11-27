/**
 * E1-e 入站观察契约。
 *
 * 这里只描述宿主已认证来源的受理事实：来源种类、账户/租户范围、
 * 上游事件标识与对象版本、私密正文引用和去重摘要。正文是数据，
 * 不具备授权能力；受理只形成 Inbox 收集项，不创建事务、批准或派发。
 *
 * 进程外入口（邮件轮询、课程轮询、飞书长连接/回调）必须在认证后
 * 选择本文件登记的 binding，不能用正文或请求字段自报连接器与范围。
 */

import type {
  ObjectRef,
  Sensitivity,
  SourceTrust,
} from "./common.js";
import type { QuietHoursSpec } from "./entities.js";
import type { ErrorCode } from "./errors.js";
import type { InboxItemId } from "./ids.js";

/** 第一切片只覆盖有明确连接器能力的只读来源。 */
export const OBSERVATION_SOURCE_KINDS = ["email", "course", "message"] as const;
export type ObservationSourceKind = (typeof OBSERVATION_SOURCE_KINDS)[number];

export const OBSERVATION_SCOPE_KINDS = ["account", "tenant"] as const;
export type ObservationScopeKind = (typeof OBSERVATION_SCOPE_KINDS)[number];

/**
 * 宿主登记的来源绑定。
 *
 * `connector_id` 必须已在 `ConnectorRegistry` 中登记并声明对应 `*.read`
 * 能力；`event_types` 是该来源允许的显式事件类型白名单。绑定在构造后冻结，
 * 受理入口只能按 `binding_id` 选择，不能新增范围。
 */
export interface ObservationSourceBinding {
  readonly binding_id: string;
  readonly connector_id: string;
  readonly source_kind: ObservationSourceKind;
  readonly scope_kind: ObservationScopeKind;
  readonly scope_id: string;
  readonly event_types: readonly string[];
}

/**
 * 单条入站观察。
 *
 * `event_id` 是上游持久幂等键；`object_id`/`object_revision` 描述来源对象
 * 及版本；`body` 只作为私密正文落为对象。没有连接器、账户、租户、
 * 敏感性或授权字段，这些只能来自宿主绑定。
 */
export interface ObservationEnvelope {
  readonly event_id: string;
  readonly event_type: string;
  readonly object_id: string;
  readonly object_revision: number;
  readonly observed_at: string;
  readonly body: string;
}

/**
 * 持久受理回执。
 *
 * `payload_digest` 覆盖事件类型、对象 id、对象版本与正文，不含轮询时间，
 * 因此同一事件重投可稳定重放；同键异摘要必须冲突。`body_ref` 指向该次
 * 受理时收集项的正文对象；后续更新版本会替换同一对象的内容，原摘要仍是
 * 该次受理的核验依据。
 */
export interface ObservationReceipt {
  readonly connector_id: string;
  readonly source_kind: ObservationSourceKind;
  readonly scope_kind: ObservationScopeKind;
  readonly scope_id: string;
  readonly event_id: string;
  readonly event_type: string;
  readonly object_id: string;
  readonly object_revision: number;
  readonly observed_at: string;
  readonly payload_digest: string;
  readonly body_ref: ObjectRef;
  readonly inbox_item_id: InboxItemId;
  readonly sensitivity: Sensitivity;
  readonly source_trust: SourceTrust;
  readonly received_at: string;
}

/**
 * 远端确认视图：只含不透明引用与摘要，不含正文。
 *
 * `duplicate=true` 表示本次是重投或 ack 丢失后的重放；收集项与回执均未新增。
 */
export interface ObservationIngestAck {
  readonly connector_id: string;
  readonly source_kind: ObservationSourceKind;
  readonly scope_kind: ObservationScopeKind;
  readonly scope_id: string;
  readonly event_id: string;
  readonly object_id: string;
  readonly object_revision: number;
  readonly inbox_item_id: InboxItemId;
  readonly payload_digest: string;
  readonly duplicate: boolean;
  readonly received_at: string;
}

/**
 * 轮询器返回的一页未信任结果。
 *
 * `envelopes` 必须逐条通过来源绑定、事件白名单与正文大小校验后才写入；
 * 任一条失败都不会先写出前一条。`next_cursor` 是不透明字符串，只在
 * 本进程内保存，重启后从开头重读并由持久回执去重。
 */
export interface ObservationPollBatch {
  readonly envelopes: readonly ObservationEnvelope[];
  readonly next_cursor?: string | undefined;
}

/**
 * 单次有界轮询的结果。
 *
 * 只含计数、稳定错误码与事件标识；`event_id` 来自已通过 schema 校验的
 * 信封，不含正文、来源地址或远端响应。`failed` 表示在第一条失败处停止，
 * 该批游标不推进，后续事件本次不处理；一次调用内不自动重试。
 *
 * `skipped_dead_letter` 只在该批实际跳过死信条目时出现。`failure_record`
 * 是失败台账的写入结果；容量不足等原因导致未记录时省略，原始 `failure`
 * 仍然保留，且游标不推进，避免静默丢失。
 */
export interface ObservationPollSummary {
  readonly binding_id: string;
  readonly polled: number;
  readonly accepted: number;
  readonly duplicates: number;
  readonly stop_reason: "completed" | "failed";
  readonly failure?: ObservationPollFailure | undefined;
  readonly skipped_dead_letter?: number | undefined;
  readonly failure_record?: ObservationFailureResult | undefined;
}

export interface ObservationPollFailure {
  readonly index: number;
  readonly event_id: string;
  readonly code: ErrorCode;
}

/** 失败台账状态；死信是终态，不会被后续批次自动恢复。 */
export const OBSERVATION_FAILURE_STATES = ["retrying", "dead_letter"] as const;
export type ObservationFailureState =
  (typeof OBSERVATION_FAILURE_STATES)[number];

/**
 * 入站处理失败的持久事实。
 *
 * 键是上游事件身份 `(connector_id, scope_kind, scope_id, event_id)`，与受理
 * 回执一致；`binding_id` 只记录最近一次观察到该事件的宿主绑定。记录不含
 * 正文、收件人或远端响应，只含稳定错误码、尝试次数和时间。
 */
export interface ObservationFailureRecord {
  readonly binding_id: string;
  readonly connector_id: string;
  readonly source_kind: ObservationSourceKind;
  readonly scope_kind: ObservationScopeKind;
  readonly scope_id: string;
  readonly event_id: string;
  readonly event_type: string;
  readonly object_id: string;
  readonly code: ErrorCode;
  readonly attempts: number;
  readonly state: ObservationFailureState;
  readonly first_failed_at: string;
  readonly last_failed_at: string;
  readonly dead_lettered_at?: string | undefined;
}

/** 轮询摘要内的失败台账结果；不含事件正文或来源地址。 */
export interface ObservationFailureResult {
  readonly attempts: number;
  readonly state: ObservationFailureState;
}

/**
 * 手动恢复死信的严格输入：失败台账的完整事件键。
 *
 * 单条恢复不能按 `binding_id`、来源或前缀批量执行；按来源的有界批量恢复
 * 使用独立的 `ObservationFailureSourceRef`。两者都不含正文、收件人或远端标识。
 */
export interface ObservationFailureRef {
  readonly connector_id: string;
  readonly scope_kind: ObservationScopeKind;
  readonly scope_id: string;
  readonly event_id: string;
}

/** 按来源批量恢复死信的硬上限；实际单次条数由调用方显式传入。 */
export const INBOUND_FAILURE_BULK_RECOVERY_LIMIT = 50;

/**
 * NEXT-07 切片 6：按来源恢复死信的严格输入。
 *
 * 只标识一个已登记的上游来源范围（连接器 + 范围种类 + 范围标识），不接受
 * `binding_id`、事件列表、前缀或通配符；`limit` 显式限定单次删除条数，
 * 且只删除 `dead_letter` 行，可重试记录保持原样。
 */
export interface ObservationFailureSourceRef {
  readonly connector_id: string;
  readonly scope_kind: ObservationScopeKind;
  readonly scope_id: string;
  /** 单次最多恢复的死信条数（1–50）。 */
  readonly limit: number;
}

/**
 * 工作台只读失败台账投影。
 *
 * `configured=false` 表示宿主未装配轮询/失败服务，此时计数为 0 且列表为空。
 * `total` 与分状态计数覆盖整张台账；`limit` 只限制本次返回的列表条数。
 */
export interface InboundFailureProjection {
  readonly configured: boolean;
  readonly total: number;
  readonly dead_letter: number;
  readonly retrying: number;
  readonly limit: number;
  readonly failures: readonly ObservationFailureRecord[];
}

/**
 * 单条死信恢复结果。
 *
 * 只清除本地死信标记：下一次轮询按原事件身份重新处理，尝试次数从 0 重新
 * 累计；不立即受理、不重放正文、不重发、不调用连接器。确定性冲突若未在
 * 上游修复，会在下一次轮询时立即再次转死信。
 */
export interface InboundFailureRecoveryResult {
  readonly connector_id: string;
  readonly scope_kind: ObservationScopeKind;
  readonly scope_id: string;
  readonly event_id: string;
  readonly previous_state: ObservationFailureState;
  readonly previous_attempts: number;
  readonly retry: "next_poll";
  readonly connector_calls: 0;
  readonly remote_effects: "none";
  readonly recovered_at: string;
}

/**
 * NEXT-07 切片 6：按来源批量恢复死信的结果。
 *
 * 只清除本次选中的本地死信行（最旧优先，最多 `limit` 条）：下一次轮询按原
 * 事件身份重新处理；不立即受理、不重放正文、不重发、不调用连接器。
 * `remaining_dead_letter` 是该来源在本次删除后仍留存的死信数，
 * `source_drained` 表示该来源当前没有死信；空来源重复调用是幂等的。
 */
export interface InboundFailureBulkRecoveryResult {
  readonly connector_id: string;
  readonly scope_kind: ObservationScopeKind;
  readonly scope_id: string;
  readonly recovered: number;
  readonly source_drained: boolean;
  readonly remaining_dead_letter: number;
  readonly retry: "next_poll";
  readonly connector_calls: 0;
  readonly remote_effects: "none";
  readonly recovered_at: string;
}

/**
 * NEXT-07 切片 5：死信提醒的宿主策略。
 *
 * 两项都省略时行为与切片 3 完全一致（立即排队）。策略只决定本地 Delivery
 * 的计划投递时间，不改变死信台账、原始错误、游标或任何外部写权限；命中时
 * 顺延而不是丢弃。静默时段语义与自动化策略一致（本地分钟、支持跨午夜、
 * `start === end` 视为未设置）；每日预算按 UTC 自然日的计划投递日统计。
 */
export interface InboundFailureNotificationPolicy {
  readonly quiet_hours?: QuietHoursSpec | undefined;
  /** 每个 UTC 自然日最多安排投递的提醒条数（1–100）；省略表示不限制。 */
  readonly daily_budget?: number | undefined;
}
