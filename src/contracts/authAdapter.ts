/**
 * NEXT-08 切片 1：按服务的认证适配清单与离线就绪核对。
 *
 * 清单由宿主在组合根静态声明，每条只描述一个服务、连接器与用途
 * （read / write）。它不携带账号、主体、密码、令牌或 scope 字符串，
 * 也不代表真实认证已经执行；核对只比较已登记的连接器 manifest 与已注入
 * 的认证策略声明，不发起网络调用、不读取凭据保险库、不写数据库。
 */

import { z } from "zod";
import type {
  AuthCapability,
  AuthSessionPurpose,
  AuthTransport,
} from "./auth.js";
import { AUTH_SESSION_PURPOSES } from "./auth.js";
import type {
  ConnectorAuthKind,
  ConnectorService,
} from "./connector.js";
import {
  CONNECTOR_AUTH_KINDS,
  CONNECTOR_SERVICES,
} from "./connector.js";

/**
 * 适配器对外承诺的响应形态：
 * - read：只能返回有界只读内容；
 * - write：写入后必须能回读目标状态用于核对。
 */
export const AUTH_ADAPTER_RESPONSE_MODES = [
  "bounded_read_only",
  "write_readback",
] as const;
export type AuthAdapterResponseMode =
  (typeof AUTH_ADAPTER_RESPONSE_MODES)[number];

/**
 * 就绪阻断原因。顺序即输出顺序，便于稳定比较。
 *
 * `synthetic_transport` 表示策略只在合成传输上声明能力，不能据此认为
 * 真实服务已完成适配。
 */
export const AUTH_ADAPTER_BLOCKERS = [
  "unknown_connector",
  "connector_service_mismatch",
  "connector_auth_mismatch",
  "unknown_strategy",
  "strategy_auth_mismatch",
  "synthetic_transport",
  "session_ttl_exceeded",
  "challenge_ttl_exceeded",
  "capability_missing",
  "refresh_missing",
  "refresh_margin_insufficient",
  "duplicate_profile",
] as const;
export type AuthAdapterBlocker = (typeof AUTH_ADAPTER_BLOCKERS)[number];

const MAX_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_CHALLENGE_TTL_MS = 24 * 60 * 60 * 1000;
const MIN_REFRESH_MARGIN_MS = 1_000;
const PROFILE_ID_PATTERN = /^[a-z][a-z0-9-]{2,63}$/u;
const CONNECTOR_ID_PATTERN = /^[a-z][a-z0-9-]*$/u;

/**
 * 单条适配清单。
 *
 * `session_ttl_max_ms` 与 `challenge_ttl_max_ms` 是该服务允许的上限，
 * 用来拒绝比服务实际期限更长或更短的策略声明；刷新余量由清单给出下限，
 * 不在服务里设置全局固定刷新时长。
 *
 * 响应形态必须与用途一致：read → `bounded_read_only`，
 * write → `write_readback`。不一致在构造期即拒绝。
 */
export const authAdapterProfileSchema = z
  .strictObject({
    profile_id: z
      .string()
      .regex(PROFILE_ID_PATTERN, "invalid_profile_id"),
    service: z.enum(CONNECTOR_SERVICES),
    connector_id: z
      .string()
      .regex(CONNECTOR_ID_PATTERN, "invalid_connector_id"),
    auth_kind: z.enum(CONNECTOR_AUTH_KINDS),
    purpose: z.enum(AUTH_SESSION_PURPOSES),
    strategy_id: z
      .string()
      .regex(PROFILE_ID_PATTERN, "invalid_strategy_id"),
    response_mode: z.enum(AUTH_ADAPTER_RESPONSE_MODES),
    challenge_ttl_max_ms: z
      .number()
      .int()
      .min(MIN_REFRESH_MARGIN_MS)
      .max(MAX_CHALLENGE_TTL_MS),
    session_ttl_max_ms: z
      .number()
      .int()
      .min(60_000)
      .max(MAX_SESSION_TTL_MS),
    refresh_required: z.boolean(),
    min_refresh_margin_ms: z
      .number()
      .int()
      .min(0)
      .max(MAX_SESSION_TTL_MS),
  })
  .superRefine((value, ctx) => {
    const expectedMode: AuthAdapterResponseMode =
      value.purpose === "read" ? "bounded_read_only" : "write_readback";
    if (value.response_mode !== expectedMode) {
      ctx.addIssue({
        code: "custom",
        message: "response_mode_mismatch",
        path: ["response_mode"],
      });
    }
    if (value.refresh_required) {
      if (value.min_refresh_margin_ms < MIN_REFRESH_MARGIN_MS) {
        ctx.addIssue({
          code: "custom",
          message: "refresh_margin_too_small",
          path: ["min_refresh_margin_ms"],
        });
      }
      if (value.min_refresh_margin_ms >= value.session_ttl_max_ms) {
        ctx.addIssue({
          code: "custom",
          message: "refresh_margin_too_large",
          path: ["min_refresh_margin_ms"],
        });
      }
    } else if (value.min_refresh_margin_ms !== 0) {
      ctx.addIssue({
        code: "custom",
        message: "refresh_margin_not_applicable",
        path: ["min_refresh_margin_ms"],
      });
    }
  });

export type AuthAdapterProfile = z.infer<typeof authAdapterProfileSchema>;

/** 已注册策略的只读声明；不含任何策略方法或秘密材料。 */
export interface AuthAdapterObservedStrategy {
  readonly auth_kind: ConnectorAuthKind;
  readonly transport: AuthTransport;
  readonly capabilities: readonly AuthCapability[];
  readonly challenge_ttl_ms: number;
  readonly session_ttl_ms: number;
  readonly refresh_margin_ms: number;
}

export interface AuthAdapterReadinessEntry {
  readonly profile_id: string;
  readonly service: ConnectorService;
  readonly connector_id: string;
  readonly auth_kind: ConnectorAuthKind;
  readonly purpose: AuthSessionPurpose;
  readonly strategy_id: string;
  readonly response_mode: AuthAdapterResponseMode;
  readonly refresh_required: boolean;
  readonly state: "ready" | "blocked";
  readonly blockers: readonly AuthAdapterBlocker[];
  readonly missing_capabilities: readonly AuthCapability[];
  readonly observed?: AuthAdapterObservedStrategy | undefined;
}

/**
 * 只读就绪视图。
 *
 * `real_execution` 固定为 `not_run`：本切片只验证清单与声明是否自洽，
 * 不代表已对真实服务完成认证。视图不含账号、主体、凭据标识或 scope。
 */
export interface AuthAdapterReadinessView {
  readonly generated_at: string;
  readonly real_execution: "not_run";
  readonly ready: number;
  readonly blocked: number;
  readonly entries: readonly AuthAdapterReadinessEntry[];
}
