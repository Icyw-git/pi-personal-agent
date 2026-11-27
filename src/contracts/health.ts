/**
 * R5-a 部署单元健康与有界关闭契约。
 *
 * 健康按受理、runner、存储、连接器、投递和 IPC 分别报告；单个进程存活
 * 不构成健康证明。R5-a 只覆盖同进程组合根，OS 隔离与网络边界仍待 R5-b。
 */

import type { ErrorCode } from "./errors.js";

export const DEPLOYMENT_UNITS = [
  "control_plane",
  "public_pi_runner",
  "private_broker",
  "private_pi_runner",
] as const;
export type DeploymentUnitName = (typeof DEPLOYMENT_UNITS)[number];

export const UNIT_STATES = ["starting", "ready", "degraded", "stopped"] as const;
export type UnitState = (typeof UNIT_STATES)[number];

export const COMPONENT_NAMES = [
  "accepting",
  "ipc",
  "runner",
  "model",
  "storage",
  "connector",
  "delivery",
  "feishu",
] as const;
export type ComponentName = (typeof COMPONENT_NAMES)[number];

export const COMPONENT_STATES = [
  "ok",
  "idle",
  "unknown",
  "unavailable",
] as const;
export type ComponentState = (typeof COMPONENT_STATES)[number];

export interface ComponentHealth {
  readonly name: ComponentName;
  readonly state: ComponentState;
  /** 只放稳定 code；不携带异常原文、路径或配置。 */
  readonly code?: ErrorCode | undefined;
}

export interface UnitHealth {
  readonly unit: DeploymentUnitName;
  readonly state: UnitState;
  readonly accepting: boolean;
  readonly components: readonly ComponentHealth[];
  readonly checked_at: string;
}

export interface ShutdownOutcome {
  readonly clean: boolean;
  readonly timed_out: readonly string[];
  readonly failed: readonly string[];
}

export interface DeploymentUnit {
  readonly name: DeploymentUnitName;
  start(): Promise<void>;
  health(): UnitHealth;
  shutdown(): Promise<ShutdownOutcome>;
}
