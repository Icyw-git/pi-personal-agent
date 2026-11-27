/**
 * control_broker 的类型化客户端。
 *
 * 调用方只提供业务输入与 request_id；actor 由传输/网关根据 peer 身份构造。
 * 响应在返回前重新校验，畸形结果折叠为 internal_error，不把未知对象带进业务层。
 */

import type { SafeActionStatus, SafeDeliveryStatus } from "../contracts/action.js";
import { AppError } from "../contracts/errors.js";
import type { FeishuDeepLinkStatus } from "../contracts/feishu.js";
import {
  DEFAULT_IPC_DEADLINE_MS,
  IPC_PROTOCOL_VERSION,
  isControlCommandMethod,
  type IpcControlCommandOutcome,
  type IpcMethod,
  type IpcRequestEnvelope,
} from "../contracts/ipc.js";
import {
  deepLinkStatusSchema,
  ipcControlCommandOutcomeSchema,
  safeActionStatusSchema,
  safeDeliveryStatusSchema,
} from "../contracts/ipcSchemas.js";
import type { Clock } from "../ports/clock.js";
import type { IpcClient } from "../ports/ipc.js";
import type { z } from "zod";

export interface IpcCallOptions {
  /** 不超过服务端 max_deadline_ms，也不超过调用方剩余预算。 */
  readonly deadlineMs?: number | undefined;
}

function payloadRecord(input: unknown): Readonly<Record<string, unknown>> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new AppError("invalid_request", "IPC 载荷必须是对象");
  }
  return input as Record<string, unknown>;
}

export class ControlBrokerClient {
  constructor(
    private readonly transport: IpcClient,
    private readonly clock: Clock,
  ) {}

  isOpen(): boolean {
    return this.transport.isOpen();
  }

  getActionStatus(
    requestId: string,
    input: unknown,
    options: IpcCallOptions = {},
  ): Promise<SafeActionStatus> {
    return this.invoke(
      requestId,
      "action.get_safe_status",
      input,
      safeActionStatusSchema,
      options,
    );
  }

  getDeliveryStatus(
    requestId: string,
    input: unknown,
    options: IpcCallOptions = {},
  ): Promise<SafeDeliveryStatus> {
    return this.invoke(
      requestId,
      "delivery.get_safe_status",
      input,
      safeDeliveryStatusSchema,
      options,
    );
  }

  getDeepLinkStatus(
    requestId: string,
    input: unknown,
    options: IpcCallOptions = {},
  ): Promise<FeishuDeepLinkStatus> {
    return this.invoke(
      requestId,
      "workbench.get_deep_link_status",
      input,
      deepLinkStatusSchema,
      options,
    );
  }

  applyControlCommand(
    requestId: string,
    input: unknown,
    options: IpcCallOptions = {},
  ): Promise<IpcControlCommandOutcome> {
    const command = (input as { readonly command?: unknown } | null)?.command;
    if (!isControlCommandMethod(command)) {
      throw new AppError("invalid_request", "控制命令不在允许列表内");
    }
    // 方法名与载荷 command 相同；目标与 revision 仍由服务端严格 schema 校验。
    return this.invoke(
      requestId,
      command,
      input,
      ipcControlCommandOutcomeSchema,
      options,
    );
  }

  private async invoke<T>(
    requestId: string,
    method: IpcMethod,
    input: unknown,
    schema: z.ZodType<T>,
    options: IpcCallOptions,
  ): Promise<T> {
    const now = Date.parse(this.clock.now());
    const deadlineMs = options.deadlineMs ?? DEFAULT_IPC_DEADLINE_MS;
    if (!Number.isFinite(now) || !Number.isFinite(deadlineMs) || deadlineMs <= 0) {
      throw new AppError("invalid_request", "IPC 期限无效");
    }
    const envelope: IpcRequestEnvelope = {
      protocol_version: IPC_PROTOCOL_VERSION,
      request_id: requestId,
      method,
      deadline_at: new Date(now + deadlineMs).toISOString(),
      payload: payloadRecord(input),
    };
    const response = await this.transport.call(envelope);
    if (!response.ok) {
      throw new AppError(
        response.code,
        undefined,
        undefined,
        response.invalid_fields,
      );
    }
    const parsed = schema.safeParse(response.result);
    if (!parsed.success) {
      throw new AppError("internal_error", "IPC 响应不符合契约");
    }
    return parsed.data;
  }
}
