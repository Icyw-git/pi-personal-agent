/**
 * application 层共享依赖与安全辅助。
 */

import { createHash } from "node:crypto";
import { AppError, toAppError } from "../contracts/errors.js";
import {
  assertControlPlaneActor,
  assertLocalWorkbenchActor,
  assertPairedDeviceActor,
  type ControlPlaneActor,
  type LocalWorkbenchActor,
  type ObjectKind,
  type ObjectRef,
  type PairedDeviceActor,
  type SourceKind,
  type SourceRef,
  type SourceTrust,
  type StoreLimits,
} from "../contracts/common.js";
import type {
  ActivityEventCode,
  ActivityRecord,
  ActivityTargetKind,
  InboxItem,
} from "../contracts/entities.js";
import type { ApprovalApprover } from "../contracts/action.js";
import { makeEventId, makeObjectId } from "../contracts/ids.js";
import type { DeviceId } from "../contracts/ids.js";
import type { Clock } from "../ports/clock.js";
import type { DomainStore, DomainTransaction } from "../ports/domainStore.js";
import type { IdGenerator } from "../ports/idGenerator.js";
import type { CommandName, SafeLogger } from "../ports/logger.js";

export interface ApplicationDeps {
  readonly store: DomainStore;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: SafeLogger;
  readonly limits: StoreLimits;
}

export function requireActor(value: unknown): LocalWorkbenchActor {
  return assertLocalWorkbenchActor(value);
}

/** 低敏控制面 actor 只能提交降权命令；私密读取与批准仍走 requireActor。 */
export function requireControlPlaneActor(value: unknown): ControlPlaneActor {
  return assertControlPlaneActor(value);
}

/** 已配对设备 actor 必须由宿主在验证 assertion 后构造，不能由客户端自报。 */
export function requirePairedDeviceActor(value: unknown): PairedDeviceActor {
  return assertPairedDeviceActor(value);
}

export type ActionActor = LocalWorkbenchActor | PairedDeviceActor;

/** 派发允许本机或已配对设备；其他 surface 一律拒绝。 */
export function requireActionActor(value: unknown): ActionActor {
  if (
    typeof value === "object" &&
    value !== null &&
    "surface" in value &&
    (value as { readonly surface?: unknown }).surface === "paired_device"
  ) {
    return assertPairedDeviceActor(value);
  }
  return assertLocalWorkbenchActor(value);
}

/** 只读台账投影与深链允许本机或已配对设备；不授予核对、批准或派发。 */
export function requireLedgerReadActor(value: unknown): ActionActor {
  return requireActionActor(value);
}

/** 设备 actor 的标识与批准人绑定由 device_id 派生，避免客户端自报身份。 */
export function pairedDeviceActorId(deviceId: DeviceId): string {
  return `paired-device:${deviceId}`;
}

export function actorKey(actor: PairedDeviceActor): string {
  return `paired_device:${actor.device_id}`;
}

/**
 * 宿主在验证设备 assertion 之后构造该 actor。
 *
 * L0 的解锁验证位于宿主组合层；服务只接受已构造的 paired_device actor，
 * 不接受任何“声明自己是设备”的普通输入。
 */
export function pairedDeviceActor(deviceId: DeviceId): PairedDeviceActor {
  return {
    actor_id: pairedDeviceActorId(deviceId),
    surface: "paired_device",
    device_id: deviceId,
    verified: true,
    user_verification: "passkey",
  };
}

export function pairedDeviceApprover(deviceId: DeviceId): ApprovalApprover {
  return {
    actor_id: pairedDeviceActorId(deviceId),
    surface: "paired_device",
    verified: true,
    device_id: deviceId,
  };
}

export function runCommand<T>(
  deps: ApplicationDeps,
  command: CommandName,
  action: () => T,
): T {
  const startedAt = Date.now();
  try {
    const result = action();
    deps.logger.info("command.succeeded", {
      command,
      duration_ms: Date.now() - startedAt,
    });
    return result;
  } catch (error) {
    const appError = toAppError(error);
    deps.logger.error("command.failed", {
      command,
      code: appError.code,
    });
    throw appError;
  }
}

export async function runCommandAsync<T>(
  deps: ApplicationDeps,
  command: CommandName,
  action: () => Promise<T>,
): Promise<T> {
  const startedAt = Date.now();
  try {
    const result = await action();
    deps.logger.info("command.succeeded", {
      command,
      duration_ms: Date.now() - startedAt,
    });
    return result;
  } catch (error) {
    const appError = toAppError(error);
    deps.logger.error("command.failed", {
      command,
      code: appError.code,
    });
    throw appError;
  }
}

/**
 * 给外部调用加超时。超时只表示结果未知，调用方不得据此自动重发。
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new AppError("deadline_exceeded"));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export function assertContentSize(content: string, limits: StoreLimits): void {
  if (content.length === 0) {
    throw new AppError("invalid_request", "内容不能为空");
  }
  if (Buffer.byteLength(content, "utf8") > limits.maxContentBytes) {
    throw new AppError("payload_too_large", "内容超过允许大小");
  }
}

export function digestParts(parts: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(parts), "utf8").digest("hex");
}

export function insertBrokerObject(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  kind: ObjectKind,
  text: string,
  sensitivity: "private" | "derived-restricted",
  now: string,
  maxContentBytes?: number | undefined,
): ObjectRef {
  return tx.insertObject(
    {
      object_id: makeObjectId(deps.ids.next("object")),
      object_kind: kind,
      sensitivity,
      generation: 1,
      content: text,
    },
    now,
    maxContentBytes,
  ).ref;
}

export function insertPrivateObject(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  kind: ObjectKind,
  text: string,
  now: string,
  maxContentBytes?: number | undefined,
): ObjectRef {
  return insertBrokerObject(
    deps,
    tx,
    kind,
    text,
    "private",
    now,
    maxContentBytes,
  );
}

/** 凭据材料使用 credential 敏感度；不得复制到普通对象、日志或通知。 */
export function insertCredentialObject(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  kind: ObjectKind,
  text: string,
  now: string,
): ObjectRef {
  return tx.insertObject(
    {
      object_id: makeObjectId(deps.ids.next("object")),
      object_kind: kind,
      sensitivity: "credential",
      generation: 1,
      content: text,
    },
    now,
  ).ref;
}

export function appendActivity(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  now: string,
  eventCode: ActivityEventCode,
  targetKind: ActivityTargetKind,
  targetId: string,
  revision: number,
  generation: number,
): void {
  const record: ActivityRecord = {
    event_id: makeEventId(deps.ids.next("event")),
    occurred_at: now,
    event_code: eventCode,
    target_kind: targetKind,
    target_id: targetId,
    revision,
    generation,
  };
  tx.appendActivity(record, deps.limits.maxActivityRows);
}

export function actorSourceRef(
  actor: LocalWorkbenchActor,
  now: string,
): SourceRef {
  return {
    source_id: actor.actor_id,
    source_kind: "user_confirmed",
    observed_at: now,
    source_trust: "user_explicit",
  };
}

/** 已配对设备已由宿主验证；确认来源不能伪装成本机 actor。 */
export function pairedDeviceSourceRef(
  actor: PairedDeviceActor,
  now: string,
): SourceRef {
  return {
    source_id: actor.actor_id,
    source_kind: "user_confirmed",
    observed_at: now,
    source_trust: "user_explicit",
  };
}

export function trustForExternalSource(sourceKind: SourceKind): SourceTrust {
  return sourceKind === "system" ? "host_verified" : "external_untrusted";
}

export function fieldOriginForInbox(item: InboxItem): SourceTrust {
  if (item.source_trust === "external_untrusted") {
    return "external_untrusted";
  }
  if (item.source_trust === "host_verified") {
    return "host_verified";
  }
  return "inferred";
}

export function firstLine(content: string): string {
  for (const line of content.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return "";
}

export function readObjectText(
  tx: DomainTransaction,
  ref: ObjectRef,
  fallback: string,
): string {
  try {
    return tx.getObject(ref).content;
  } catch (error) {
    if (error instanceof AppError && error.code === "precondition_failed") {
      return fallback;
    }
    throw error;
  }
}
