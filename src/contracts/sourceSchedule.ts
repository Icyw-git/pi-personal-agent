/**
 * E1-g-2 来源轮询调度结果。
 *
 * 宿主显式登记“哪个已批准只读来源、隔多久轮询一次”；一次运行由宿主触发，
 * 不创建 timer。结果只含绑定标识、计数、稳定错误码与下一次时间，不含正文、
 * 来源地址或远端响应。下一次时间只保存在进程内，重启后立即重新轮询，
 * 由 E1-e-1 的持久回执去重。
 *
 * NEXT-07 切片 4：宿主可为来源显式配置 `retry_backoff_ms`，让可重试的
 * 轮询端口错误（如超时、连接器不可用）在完整间隔之前按指数退避重试；
 * 未配置时保持原有频率。退避只影响下一次宿主触发时间，不创建 timer、
 * 不重放正文；失败台账的死信仍为终态，事件级失败不进入退避。
 */

import type { ErrorCode } from "./errors.js";
import type { ObservationPollSummary } from "./observation.js";

/** 宿主为单个已登记来源配置的轮询频率与可选自动重试退避。 */
export interface SourcePollSchedule {
  readonly binding_id: string;
  readonly poll_interval_ms: number;
  /**
   * NEXT-07 切片 4：轮询端口错误的基础退避。取值 1000 毫秒到
   * `poll_interval_ms`，按连续错误次数指数增长并封顶为间隔；最多自动
   * 重试 3 次，之后回到完整间隔。缺省表示不在间隔之前重试。
   */
  readonly retry_backoff_ms?: number | undefined;
}

/**
 * NEXT-07 切片 4：本次端口错误后的自动重试安排。
 *
 * `attempt` 是当前连续错误链中第几次快速重试（从 1 开始），只保存在
 * 进程内；`delay_ms` 已按轮询间隔封顶。
 */
export interface SourcePollRetry {
  readonly attempt: number;
  readonly delay_ms: number;
  readonly next_retry_at: string;
}

/** 未调用轮询器的原因；均为有界跳过，不是失败。 */
export type SourcePollSkipReason =
  | "not_due"
  | "revoked"
  | "backpressure"
  | "poll_limit";

export type SourcePollOutcome =
  | {
      readonly binding_id: string;
      readonly status: "polled";
      /** 逐项受理摘要；`stop_reason="failed"` 表示该批在失败处停止。 */
      readonly summary: ObservationPollSummary;
      readonly next_poll_at: string;
    }
  | {
      readonly binding_id: string;
      readonly status: "skipped";
      readonly reason: SourcePollSkipReason;
    }
  | {
      readonly binding_id: string;
      readonly status: "error";
      readonly code: ErrorCode;
      readonly next_poll_at: string;
      /** 仅当错误可重试、配置了退避且未达快速重试上限时存在。 */
      readonly retry?: SourcePollRetry | undefined;
    };

/** 容量快照：只读计数与上限，用于 backpressure 与后续健康视图。 */
export interface SourceCapacitySnapshot {
  readonly inbox_items: number;
  readonly inbox_limit: number;
  readonly observation_receipts: number;
  readonly receipt_limit: number;
  readonly backpressure: boolean;
}
