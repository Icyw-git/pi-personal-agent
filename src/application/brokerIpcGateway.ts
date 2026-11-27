/**
 * private broker 的 control_broker 网关。
 *
 * 只做：安全状态读取、私密端可达性查询、降权命令。
 * 不提供通用 SQL、文件/路径读取、任意 HTTP、正文解引用或批准签发。
 * 身份来自传输层认证后的 principal；载荷里的 actor/surface 会被 schema 拒绝。
 */

import type { FeishuDeepLinkStatus, DeepLinkState } from "../contracts/feishu.js";
import {
  actionStatusInputSchema,
  deliveryRefInputSchema,
  feishuDeepLinkInputSchema,
  parseInput,
} from "../contracts/schemas.js";
import { AppError } from "../contracts/errors.js";
import {
  isControlCommandMethod,
  type IpcRequestEnvelope,
} from "../contracts/ipc.js";
import type { ActionService } from "./actionService.js";
import type { ControlCommandService } from "./controlCommandService.js";
import type { NotificationService } from "./notificationService.js";
import type { ApplicationDeps } from "./support.js";
import type { IpcPrincipal } from "../ports/ipc.js";

export interface BrokerIpcGatewayOptions {
  readonly deps: ApplicationDeps;
  readonly actions: ActionService;
  readonly notifications: NotificationService;
  readonly controlCommands: ControlCommandService;
  readonly workbenchReachability?: (() => DeepLinkState) | undefined;
}

export class BrokerIpcGateway {
  private readonly deps: ApplicationDeps;
  private readonly actions: ActionService;
  private readonly notifications: NotificationService;
  private readonly controlCommands: ControlCommandService;
  private readonly workbenchReachability: () => DeepLinkState;

  constructor(options: BrokerIpcGatewayOptions) {
    this.deps = options.deps;
    this.actions = options.actions;
    this.notifications = options.notifications;
    this.controlCommands = options.controlCommands;
    this.workbenchReachability =
      options.workbenchReachability ?? (() => "reachable");
  }

  async handle(
    principal: IpcPrincipal,
    request: IpcRequestEnvelope,
  ): Promise<unknown> {
    if (principal.surface !== "control_plane") {
      throw new AppError("unauthenticated", "该通道只接受控制面身份");
    }
    switch (request.method) {
      case "action.get_safe_status": {
        const input = parseInput(actionStatusInputSchema, request.payload);
        return this.actions.getSafeStatus(input);
      }
      case "delivery.get_safe_status": {
        const input = parseInput(deliveryRefInputSchema, request.payload);
        return this.notifications.getStatus(input);
      }
      case "workbench.get_deep_link_status": {
        const input = parseInput(feishuDeepLinkInputSchema, request.payload);
        const status: FeishuDeepLinkStatus = {
          link_ref: input.link_ref,
          state: this.workbenchReachability(),
          requires_unlock: true,
          checked_at: this.deps.clock.now(),
        };
        return status;
      }
      default: {
        if (!isControlCommandMethod(request.method)) {
          throw new AppError("forbidden", "该通道不支持此方法");
        }
        // 方法和载荷 command 都能选择操作时，拒绝两者不一致，避免审计记录与实际命令漂移。
        const payloadCommand = request.payload["command"];
        if (
          isControlCommandMethod(payloadCommand) &&
          payloadCommand !== request.method
        ) {
          throw new AppError("invalid_request", "IPC 方法与载荷命令不一致");
        }
        return this.controlCommands.apply(principal.actor, request.payload);
      }
    }
  }
}
