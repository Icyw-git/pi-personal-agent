/**
 * R5-a 类型化本机 IPC 契约。
 *
 * 这里只定义协议与白名单，不定义传输实现。身份永远来自传输层认证后的
 * peer，不来自请求载荷；每个通道只允许一条固定的客户端→服务端方向。
 * R5-a 的传输是同进程内存实现，不证明 OS 身份、ACL 或命名管道隔离。
 */

import type { ErrorCode } from "./errors.js";
import type { FeishuTargetKind } from "./feishu.js";
import type { RunState } from "./lane.js";

export const IPC_PROTOCOL_VERSION = 1 as const;

export const IPC_SURFACES = [
  "control_plane",
  "public_pi_runner",
  "private_broker",
  "private_pi_runner",
] as const;
export type IpcSurface = (typeof IPC_SURFACES)[number];

export const IPC_CHANNELS = [
  "control_broker",
  "broker_private_runner",
] as const;
export type IpcChannel = (typeof IPC_CHANNELS)[number];

export interface IpcChannelPolicy {
  readonly client_surfaces: readonly IpcSurface[];
  readonly server_surface: IpcSurface;
}

/** public runner 目前没有 broker 通道；需要时另建独立通道，不复用控制通道。 */
export const IPC_CHANNEL_POLICIES: Readonly<
  Record<IpcChannel, IpcChannelPolicy>
> = Object.freeze({
  control_broker: {
    client_surfaces: ["control_plane"],
    server_surface: "private_broker",
  },
  broker_private_runner: {
    client_surfaces: ["private_broker"],
    server_surface: "private_pi_runner",
  },
});

/** 降权命令方法名与 FeishuDowngradeCommand 一一对应。 */
export const CONTROL_COMMAND_METHODS = [
  "account.pause",
  "account.revoke",
  "device.freeze",
  "device.revoke",
  "automation.pause",
  "action.cancel_before_dispatch",
] as const;
export type ControlCommandMethod = (typeof CONTROL_COMMAND_METHODS)[number];

export function isControlCommandMethod(
  value: unknown,
): value is ControlCommandMethod {
  return (
    typeof value === "string" &&
    (CONTROL_COMMAND_METHODS as readonly string[]).includes(value)
  );
}

/** 控制面只能读安全状态、查询可达性和提交降权命令。 */
export const CONTROL_BROKER_METHODS = [
  "action.get_safe_status",
  "delivery.get_safe_status",
  "workbench.get_deep_link_status",
  ...CONTROL_COMMAND_METHODS,
] as const;

/** private runner 只接受状态与中止；语义正文与工具调用不走该通道。 */
export const PRIVATE_RUNNER_METHODS = [
  "semantic.get_safe_status",
  "semantic.abort",
] as const;

export const IPC_METHODS = [
  ...CONTROL_BROKER_METHODS,
  ...PRIVATE_RUNNER_METHODS,
] as const;
export type IpcMethod = (typeof IPC_METHODS)[number];

export const IPC_METHODS_BY_CHANNEL: Readonly<
  Record<IpcChannel, readonly IpcMethod[]>
> = Object.freeze({
  control_broker: CONTROL_BROKER_METHODS,
  broker_private_runner: PRIVATE_RUNNER_METHODS,
});

export function methodsForChannel(channel: IpcChannel): readonly IpcMethod[] {
  return IPC_METHODS_BY_CHANNEL[channel];
}

export function isIpcMethod(value: unknown): value is IpcMethod {
  return (
    typeof value === "string" &&
    (IPC_METHODS as readonly string[]).includes(value)
  );
}

export interface IpcLimits {
  readonly max_request_bytes: number;
  readonly max_response_bytes: number;
  readonly max_deadline_ms: number;
  readonly idempotency_capacity: number;
}

/**
 * 默认上限偏小：IPC 只承载安全字段，不承载正文、附件或批量导出。
 * 幂等缓存是进程内的有界 LRU，重启即失效。
 */
export const DEFAULT_IPC_LIMITS: IpcLimits = Object.freeze({
  max_request_bytes: 64 * 1024,
  max_response_bytes: 256 * 1024,
  max_deadline_ms: 30_000,
  idempotency_capacity: 256,
});

export const DEFAULT_IPC_DEADLINE_MS = 5_000;

export interface IpcRequestEnvelope {
  readonly protocol_version: number;
  readonly request_id: string;
  readonly method: IpcMethod;
  readonly deadline_at: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface IpcSuccessEnvelope {
  readonly protocol_version: typeof IPC_PROTOCOL_VERSION;
  readonly request_id: string;
  readonly ok: true;
  readonly result: Readonly<Record<string, unknown>>;
}

export interface IpcFailureEnvelope {
  readonly protocol_version: typeof IPC_PROTOCOL_VERSION;
  readonly request_id: string;
  readonly ok: false;
  readonly code: ErrorCode;
  readonly invalid_fields: readonly string[];
}

export type IpcResponseEnvelope = IpcSuccessEnvelope | IpcFailureEnvelope;

/** 控制命令结果：成功只回安全状态与 revision，拒绝只回稳定 code。 */
export type IpcControlCommandOutcome =
  | {
      readonly kind: "applied";
      readonly target_kind: FeishuTargetKind;
      readonly target_id: string;
      readonly revision: number;
      readonly state: string;
    }
  | {
      readonly kind: "rejected";
      readonly target_kind: FeishuTargetKind;
      readonly target_id: string;
      readonly code: ErrorCode;
    };

/** private runner 的安全状态；不含 prompt、响应文本或会话持久化位置。 */
export interface PrivateSemanticSafeStatus {
  readonly request_id: string;
  readonly state: RunState;
  readonly has_authoritative_text: boolean;
  readonly retry_count?: number | undefined;
  readonly error_code?: ErrorCode | undefined;
}

export interface PrivateSemanticAbortResult {
  readonly request_id: string;
  readonly state: RunState;
}
