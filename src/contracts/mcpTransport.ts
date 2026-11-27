/**
 * NEXT-09 切片 1：public MCP 传输生命周期与出口准备（离线接缝）。
 *
 * 只定义宿主注入传输的显式 start/stop、逐键环境与只读状态；不启动子进程、
 * 不打开网络、不读取宿主环境。本机启用台账（E1-f-6）不等于传输已启动，
 * 传输状态只存在于当前 host 进程内，重启后回到 stopped。
 */

import { z } from "zod";
import type { ErrorCode } from "./errors.js";
import {
  MCP_ENV_KEY_PATTERN,
  publicMcpToolCallInputSchema,
  resourceIdentifierSchema,
  resourceVersionSchema,
  type PublicMcpToolResult,
  type ResourceActivationState,
} from "./resources.js";

/** 全局同时运行的传输上限；每个资源另有 1 个连接上限。 */
export const MCP_TRANSPORT_MAX_RUNNING = 4;
/** 单个资源同一时间只允许一个版本运行。 */
export const MCP_TRANSPORT_MAX_CONNECTIONS_PER_RESOURCE = 1;
/** 启动超时；超时只表示结果未知，不自动重试。 */
export const MCP_TRANSPORT_START_TIMEOUT_MS = 10_000;
/**
 * AUDIT-34：单个资源的启停排队上限。
 *
 * 底层启动长期不结算时，超出容量的请求直接拒绝，避免无条件追加 Promise 链。
 */
export const MCP_TRANSPORT_MAX_QUEUED = 4;
/**
 * AUDIT-34：排队等待期限，从入队时刻起算。
 *
 * 不能用 N 倍完整期限当作单请求等待上限：排队超期的请求不再在稍后执行。
 */
export const MCP_TRANSPORT_QUEUE_TIMEOUT_MS = 20_000;
/**
 * AUDIT-12：每个运行传输同时允许的在途调用数。
 *
 * 上层等待超时或请求取消都不释放名额；底层调用真正结算后才释放。
 */
export const MCP_TRANSPORT_MAX_INFLIGHT_CALLS = 2;
/** 环境变量值上限；仍是逐键构造，不继承宿主全部环境。 */
export const MCP_TRANSPORT_ENV_MAX_VALUE_BYTES = 4096;
export const MCP_TRANSPORT_ENV_MAX_TOTAL_BYTES = 16 * 1024;
/** 单次工具参数上限；与 E1-f-2 的只读调用使用同一量级。 */
export const MCP_TRANSPORT_MAX_REQUEST_BYTES = 16 * 1024;

export const MCP_TRANSPORT_STATES = [
  "stopped",
  "running",
  "failed",
] as const;
export type McpTransportState = (typeof MCP_TRANSPORT_STATES)[number];

const environmentValueSchema = z
  .string()
  .min(1)
  .max(MCP_TRANSPORT_ENV_MAX_VALUE_BYTES)
  .refine(
    (value) => !/[\u0000\r\n]/u.test(value),
    "invalid_environment_value",
  );

/**
 * 启动输入：环境值由宿主提供，键必须与目录 `env_keys` 完全一致。
 *
 * 目录未声明任何键时只能传空对象；多传、少传或含秘密类名称都拒绝。
 */
export const mcpTransportStartInputSchema = z.strictObject({
  resource_id: resourceIdentifierSchema,
  version: resourceVersionSchema,
  environment: z
    .record(
      z.string().regex(MCP_ENV_KEY_PATTERN, "invalid_environment_key"),
      environmentValueSchema,
    )
    .optional(),
});

export const mcpTransportRefInputSchema = z.strictObject({
  resource_id: resourceIdentifierSchema,
  version: resourceVersionSchema,
});

/** 工具调用输入与 E1-f-2 相同：只允许白名单工具与标量/标量数组参数。 */
export const mcpTransportCallInputSchema = publicMcpToolCallInputSchema;

/** 传输调用结果：只含安全标识、合成文本与实际字节数。 */
export type McpTransportCallResult = PublicMcpToolResult;

export interface McpTransportLimits {
  readonly timeout_ms: number;
  readonly max_response_bytes: number;
  readonly max_connections: number;
  /** 同时在途的调用上限；超时/取消不提前释放名额。 */
  readonly max_inflight_calls: number;
}

/**
 * 只读状态：不含命令、origin、环境值或工具结果。
 *
 * `stale` 表示激活台账或目录摘要已经偏离当前运行绑定；此时必须显式停止
 * 并重新审查，不能继续视为可调用。
 */
export interface McpTransportStatus {
  readonly resource_id: string;
  readonly version: string;
  readonly state: McpTransportState;
  readonly activation: ResourceActivationState | "missing";
  readonly stale: boolean;
  readonly accepting_calls: boolean;
  /** 上层已返回但底层仍未结算的调用数；停止流程会等待其归零或有界失败。 */
  readonly in_flight_calls: number;
  readonly tools: readonly string[];
  readonly env_keys: readonly string[];
  readonly limits: McpTransportLimits;
  readonly started_at?: string | undefined;
  readonly failed_code?: ErrorCode | undefined;
}

export interface McpTransportList {
  readonly running: number;
  readonly max_running: number;
  readonly transports: readonly McpTransportStatus[];
}

export interface McpTransportStopResult {
  readonly outcome: "stopped" | "skipped";
  readonly reason?: "not_running" | "version_mismatch" | undefined;
  readonly resource_id: string;
  readonly version: string;
}
