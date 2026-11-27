/**
 * NEXT-02：各台账派发前的统一只读复核。
 *
 * 在同一目标前置检查与最终预览之上回答“现在派发是否仍然一致”：
 * 检查必须 ready、最终预览不得显示已开始派发、计划摘要必须与派发
 * 依据一致。只读，不创建批准、不消费 nonce、不写意图或调用连接器；
 * 各派发服务仍保留自己的预检、事务内 CAS 与 intent-before-call。
 */

import type { ActionLedgerKind } from "../contracts/maintenance.js";
import { AppError } from "../contracts/errors.js";
import { ApprovalContextService } from "./approvalContextService.js";
import type { DispatchAuthGate } from "./dispatchAuthGate.js";
import { FinalPreviewService } from "./finalPreviewService.js";
import { TargetPrecheckService } from "./targetPrecheckService.js";
import type { ApplicationDeps } from "./support.js";

/** 派发前复核接口；actor 与账户都由各派发服务在锁内传入。 */
export interface DispatchReadiness {
  /**
   * `fileIndex` 只用于逐文件派发的台账（课程上传）：传入时只判断该文件的
   * 派发状态，不能把“另一文件已派发”当成整计划已开始。
   */
  assertReady(
    actor: unknown,
    planId: string,
    planDigest: string,
    accountId: string,
    fileIndex?: number,
  ): void;
}

export interface DispatchReadinessOptions {
  /**
   * 可选：NEXT-08 切片 2 的写派发认证门。缺省时不检查认证会话，
   * 保持既有组合根与派发语义。
   */
  readonly authGate?: DispatchAuthGate | undefined;
}

/** 为指定台账创建复核器；单次调用只读，不产生外部影响。 */
export function createLedgerDispatchReadiness(
  deps: ApplicationDeps,
  ledger: ActionLedgerKind,
  options: DispatchReadinessOptions = {},
): DispatchReadiness {
  const approvalContext = new ApprovalContextService(deps);
  const precheck = new TargetPrecheckService(deps, approvalContext);
  const preview = new FinalPreviewService(deps, approvalContext);
  const authGate = options.authGate;
  return Object.freeze({
    assertReady(
      actor: unknown,
      planId: string,
      planDigest: string,
      accountId: string,
      fileIndex?: number,
    ): void {
      const check = precheck.resolve(
        actor,
        { ledger, record_id: planId },
        fileIndex,
      );
      if (check.verdict !== "ready") {
        throw new AppError("precondition_failed", "统一前置检查未通过");
      }
      const card = preview.resolve(actor, {
        ledger,
        record_id: planId,
      });
      // 逐文件派发已在前置检查中核对本次文件。预览仍展示整份计划。
      const isFileDispatch = ledger === "course_upload" && fileIndex !== undefined;
      if (!isFileDispatch && card.execution.dispatch_started) {
        throw new AppError("action_already_dispatched");
      }
      if (card.plan_digest !== planDigest) {
        throw new AppError("payload_digest_mismatch");
      }
      // 认证门最后执行：前置检查与摘要一致后再确认写会话；失败时同样
      // 零写入、零连接器调用，批准不被消费。
      authGate?.assertWriteAuthorized(accountId);
    },
  });
}
