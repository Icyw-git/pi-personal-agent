/**
 * 真实飞书应用回调的离线受理核心（M1-c）。
 *
 * HTTP 边缘在签名/来源校验后构造 feishu_app 控制面 actor，再调用这里。
 * 解析器负责信封与白名单；本服务只做幂等落库、安全处置、活动记录与
 * 受限日志。正文不进入回执，也没有任何批准或增权路径。
 */

import { FeishuEventParser } from "../adapters/feishu/feishuEventParser.js";
import { AppError } from "../contracts/errors.js";
import type {
  FeishuCallbackResult,
  FeishuChannelConfig,
  FeishuEventReceipt,
  FeishuParsedCallback,
} from "../contracts/feishuEvent.js";
import { feishuEventRefInputSchema, parseInput } from "../contracts/schemas.js";
import {
  appendActivity,
  requireControlPlaneActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

export interface FeishuInboundServiceOptions {
  readonly deps: ApplicationDeps;
  readonly config: FeishuChannelConfig;
}

export class FeishuInboundService {
  private readonly deps: ApplicationDeps;
  private readonly parser: FeishuEventParser;

  constructor(options: FeishuInboundServiceOptions) {
    this.deps = options.deps;
    this.parser = new FeishuEventParser(options.config);
  }

  /** 真实回调只接受宿主构造的 feishu_app actor，模拟器 actor 不能代用。 */
  handleCallback(actorValue: unknown, raw: unknown): FeishuCallbackResult {
    const actor = requireControlPlaneActor(actorValue);
    if (actor.channel !== "feishu_app") {
      throw new AppError("forbidden", "真实飞书回调仅接受应用通道");
    }
    return this.record(this.parser.parse(raw));
  }

  /** 飞书 SDK 出站连接认证完成后，由宿主传入已解帧的单聊事件。 */
  handleSocketMessage(actorValue: unknown, event: unknown): FeishuCallbackResult {
    const actor = requireControlPlaneActor(actorValue);
    if (actor.channel !== "feishu_app") {
      throw new AppError("forbidden", "飞书长连接仅接受应用通道");
    }
    return this.record(this.parser.parseSocketMessage(event));
  }

  private record(parsed: FeishuParsedCallback): FeishuCallbackResult {
    if (parsed.kind === "url_verification") {
      return parsed;
    }
    if (parsed.kind === "ignored") {
      // 不在白名单或类型不支持的事件不落库；只回成功以避免无限重投。
      return { kind: "ignored" };
    }
    const receipt = runCommand(this.deps, "handleFeishuEvent", () =>
      this.deps.store.transaction((tx) => {
        const existing = tx.findFeishuEvent(parsed.event_id);
        if (existing !== undefined) {
          return { ...existing, duplicate: true };
        }
        const now = this.deps.clock.now();
        const decision = parsed.decision;
        const receipt: FeishuEventReceipt = {
          event_id: parsed.event_id,
          event_type: parsed.event_type,
          ...(parsed.message_id === undefined
            ? {}
            : { message_id: parsed.message_id }),
          disposition:
            decision.kind === "rejected" ? "rejected" : decision.kind,
          ...(decision.kind === "rejected"
            ? { safe_code: decision.code }
            : decision.kind === "open_workbench"
              ? { result_ref: decision.target.id }
              : {}),
          duplicate: false,
          created_at: now,
        };
        tx.insertFeishuEvent(receipt);
        if (decision.kind === "safe_notice_only") {
          appendActivity(
            this.deps,
            tx,
            now,
            "feishu.safe_notice",
            "feishu_event",
            parsed.event_id,
            1,
            1,
          );
        } else if (decision.kind === "rejected") {
          appendActivity(
            this.deps,
            tx,
            now,
            "feishu.command_rejected",
            "feishu_event",
            parsed.event_id,
            1,
            1,
          );
          this.deps.logger.warn("feishu.command_rejected", {
            code: decision.code,
            count: 1,
          });
        }
        return receipt;
      }),
    );
    return { kind: "receipt", receipt };
  }

  getEventReceipt(actorValue: unknown, input: unknown): FeishuEventReceipt {
    const actor = requireControlPlaneActor(actorValue);
    if (actor.channel !== "feishu_app") {
      throw new AppError("forbidden", "真实飞书回调仅接受应用通道");
    }
    const parsed = parseInput(feishuEventRefInputSchema, input);
    return runCommand(this.deps, "getFeishuEventReceipt", () => {
      const receipt = this.deps.store.read((tx) =>
        tx.findFeishuEvent(parsed.event_id),
      );
      if (receipt === undefined) {
        throw new AppError("precondition_failed", "事件受理记录不存在");
      }
      return receipt;
    });
  }
}
