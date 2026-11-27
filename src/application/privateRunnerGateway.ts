/**
 * broker→private runner 的语义网关。
 *
 * 该通道只接受已认证的 private_broker peer，且只提供安全状态与中止；
 * 不转发 public/control 请求，也不返回 prompt、响应正文或会话文件位置。
 */

import { AppError } from "../contracts/errors.js";
import type { IpcRequestEnvelope } from "../contracts/ipc.js";
import {
  ipcRunnerStatusInputSchema,
  privateSemanticAbortResultSchema,
  privateSemanticSafeStatusSchema,
} from "../contracts/ipcSchemas.js";
import { parseInput } from "../contracts/schemas.js";
import type { IpcPrincipal, PrivateSemanticBackend } from "../ports/ipc.js";
import type { z } from "zod";

function checkedResult<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new AppError("semantic_output_invalid", "本地语义输出不符合契约");
  }
  return parsed.data;
}

export class PrivateRunnerGateway {
  constructor(private readonly backend: PrivateSemanticBackend) {}

  async handle(
    principal: IpcPrincipal,
    request: IpcRequestEnvelope,
  ): Promise<unknown> {
    if (principal.surface !== "private_broker") {
      throw new AppError("unauthenticated", "该通道只接受 private broker");
    }
    switch (request.method) {
      case "semantic.get_safe_status": {
        const input = parseInput(ipcRunnerStatusInputSchema, request.payload);
        const status = await this.backend.getSafeStatus(input.request_id);
        return checkedResult(privateSemanticSafeStatusSchema, status);
      }
      case "semantic.abort": {
        const input = parseInput(ipcRunnerStatusInputSchema, request.payload);
        const result = await this.backend.abort(input.request_id);
        return checkedResult(privateSemanticAbortResultSchema, result);
      }
      default:
        throw new AppError("forbidden", "该通道不支持此方法");
    }
  }
}
