/**
 * 飞书模拟器受理服务。
 *
 * 每条入站消息只按 message_id 受理一次：重复消息返回原受理关联并标记 duplicate，
 * 不重复执行命令、不重复写活动。自由文本只回安全提示，正文不落库、不写日志。
 * 卡片“批准”按钮与所有增权命令明确返回 forbidden；降权命令与回执同事务提交。
 */

import { AppError, type ErrorCode } from "../contracts/errors.js";
import type {
  DeepLinkState,
  FeishuCommand,
  FeishuDeepLinkStatus,
  FeishuDisposition,
  FeishuDowngradeCommand,
  FeishuInboundMessage,
  FeishuReceipt,
} from "../contracts/feishu.js";
import {
  FEISHU_DOWNGRADE_COMMANDS,
} from "../contracts/feishu.js";
import type { ActivityEventCode } from "../contracts/entities.js";
import {
  feishuDeepLinkInputSchema,
  feishuInboundInputSchema,
  feishuMessageRefInputSchema,
  parseInput,
} from "../contracts/schemas.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import { applyControlCommand } from "./controlPlane.js";
import { resolveFeishuNonCommandInbound } from "./feishuInboundPolicy.js";
import {
  appendActivity,
  requireControlPlaneActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

export interface FeishuSimulatorServiceOptions {
  readonly deps: ApplicationDeps;
  /** 私密端可达性由宿主注入；这里不探测网络，也不代理正文。 */
  readonly workbenchReachability?: (() => DeepLinkState) | undefined;
}

interface DispositionResult {
  readonly disposition: FeishuDisposition;
  readonly command?: FeishuCommand | undefined;
  readonly safe_code?: ErrorCode | undefined;
  readonly result_ref?: string | undefined;
  readonly activity?: ActivityEventCode | undefined;
}

function isDowngrade(command: FeishuCommand): command is FeishuDowngradeCommand {
  return (FEISHU_DOWNGRADE_COMMANDS as readonly string[]).includes(command);
}

export class FeishuSimulatorService {
  private readonly deps: ApplicationDeps;
  private readonly workbenchReachability: () => DeepLinkState;

  constructor(options: FeishuSimulatorServiceOptions) {
    this.deps = options.deps;
    this.workbenchReachability =
      options.workbenchReachability ?? (() => "reachable");
  }

  handleInbound(actor: unknown, input: unknown): FeishuReceipt {
    requireControlPlaneActor(actor);
    const parsed = parseInput(feishuInboundInputSchema, input);
    return runCommand(this.deps, "handleFeishuMessage", () =>
      this.deps.store.transaction((tx) => {
        const existing = tx.findFeishuReceipt(parsed.message_id);
        if (existing !== undefined) {
          return { ...existing, duplicate: true };
        }
        const now = this.deps.clock.now();
        const result = this.disposition(tx, parsed, now);
        const receipt: FeishuReceipt = {
          message_id: parsed.message_id,
          disposition: result.disposition,
          ...(result.command === undefined ? {} : { command: result.command }),
          ...(result.safe_code === undefined
            ? {}
            : { safe_code: result.safe_code }),
          ...(result.result_ref === undefined
            ? {}
            : { result_ref: result.result_ref }),
          duplicate: false,
          created_at: now,
        };
        tx.insertFeishuReceipt(receipt);
        if (result.activity !== undefined) {
          appendActivity(
            this.deps,
            tx,
            now,
            result.activity,
            "feishu_message",
            receipt.message_id,
            1,
            1,
          );
        }
        // 已生效的降权命令由 controlPlane 记录实体状态；这里只补受理层事件。
        if (result.disposition === "rejected") {
          this.deps.logger.warn("feishu.command_rejected", {
            ...(result.safe_code === undefined ? {} : { code: result.safe_code }),
            count: 1,
          });
        } else if (result.disposition === "safe_notice_only") {
          this.deps.logger.info("feishu.safe_notice", { count: 1 });
        }
        return receipt;      }),
    );
  }

  getInboundReceipt(actor: unknown, input: unknown): FeishuReceipt {
    requireControlPlaneActor(actor);
    const parsed = parseInput(feishuMessageRefInputSchema, input);
    return runCommand(this.deps, "getFeishuInboundReceipt", () => {
      const receipt = this.deps.store.read((tx) =>
        tx.findFeishuReceipt(parsed.message_id),
      );
      if (receipt === undefined) {
        throw new AppError("precondition_failed", "受理记录不存在");
      }
      return receipt;
    });
  }

  /** 只回答私密端是否可达；不查询实体、不返回正文、不修改任何主机状态。 */
  getDeepLinkStatus(actor: unknown, input: unknown): FeishuDeepLinkStatus {
    requireControlPlaneActor(actor);
    const parsed = parseInput(feishuDeepLinkInputSchema, input);
    return runCommand(this.deps, "getFeishuDeepLinkStatus", () => ({
      link_ref: parsed.link_ref,
      state: this.workbenchReachability(),
      requires_unlock: true,
      checked_at: this.deps.clock.now(),
    }));
  }

  private disposition(
    tx: DomainTransaction,
    message: FeishuInboundMessage,
    now: string,
  ): DispositionResult {
    if (message.kind !== "command") {
      return resolveFeishuNonCommandInbound(message);
    }
    const command = message.command;
    const target = message.target;
    if (command === undefined || target === undefined) {
      return { disposition: "rejected", safe_code: "invalid_request" };
    }
    if (!isDowngrade(command)) {
      return {
        disposition: "rejected",
        command,
        safe_code: "forbidden",
        activity: "feishu.command_rejected",
      };
    }
    const outcome = applyControlCommand(this.deps, tx, command, target, now);
    if (outcome.kind === "rejected") {
      return {
        disposition: "rejected",
        command,
        safe_code: outcome.code,
        activity: "feishu.command_rejected",
      };
    }
    return {
      disposition: "applied",
      command,
      result_ref: outcome.target_id,
      activity: "feishu.command_applied",
    };
  }
}
