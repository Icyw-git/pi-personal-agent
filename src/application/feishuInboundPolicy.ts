/**
 * 飞书非命令入站的单一处置策略。
 *
 * 模拟器与真实应用回调共用同一规则：文本只回安全提示，卡片只允许
 * 打开私密工作台；批准或未知动作一律拒绝。正文永不参与判断。
 */

import type { ActivityEventCode } from "../contracts/entities.js";
import type { ErrorCode } from "../contracts/errors.js";
import type { FeishuDisposition, FeishuInboundMessage } from "../contracts/feishu.js";

export interface FeishuInboundDecision {
  readonly disposition: FeishuDisposition;
  readonly safe_code?: ErrorCode | undefined;
  readonly result_ref?: string | undefined;
  readonly activity?: ActivityEventCode | undefined;
}

export function resolveFeishuNonCommandInbound(
  message: FeishuInboundMessage,
): FeishuInboundDecision {
  switch (message.kind) {
    case "text":
      // 刻意不读取 message.text：正文不解析、不保存、不写日志。
      return {
        disposition: "safe_notice_only",
        activity: "feishu.safe_notice",
      };
    case "card_action": {
      const target = message.target;
      if (target === undefined) {
        return { disposition: "rejected", safe_code: "invalid_request" };
      }
      if (message.button_action === "private_workbench.open") {
        return { disposition: "open_workbench", result_ref: target.id };
      }
      return {
        disposition: "rejected",
        safe_code: "forbidden",
        activity: "feishu.command_rejected",
      };
    }
    case "command":
      // 命令必须经控制面执行；误路由到此也只得到拒绝，不会产生副作用。
      return {
        disposition: "rejected",
        safe_code: "forbidden",
        activity: "feishu.command_rejected",
      };
  }
}
