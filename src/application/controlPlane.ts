/**
 * 飞书低敏控制面命令。
 *
 * 只实现降权与“意图前取消”：暂停/撤销账户、冻结/吊销设备、暂停自动化、
 * 取消尚未派发的行动。增权命令在受理层直接拒绝，不会到达这里。
 * 所有写入与飞书受理回执共用同一事务，任一步失败都不会留下半条命令。
 */

import { AppError, isAppError, type ErrorCode } from "../contracts/errors.js";
import type { FeishuDowngradeCommand, FeishuTarget, FeishuTargetKind } from "../contracts/feishu.js";
import type { AccountConnection } from "../contracts/action.js";
import type { AutomationPolicy, DeviceRegistration } from "../contracts/entities.js";
import {
  makeAutomationId,
  makeDeviceId,
  makePlanId,
} from "../contracts/ids.js";
import { pauseAccount, revokeAccount } from "../domain/account.js";
import { pauseAutomation } from "../domain/automation.js";
import { freezeDevice, revokeDevice } from "../domain/device.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import type { SafeLogState } from "../ports/logger.js";
import { advanceRevision } from "../domain/invariants.js";
import { cancelPlanInTransaction } from "./actionService.js";
import { appendActivity, type ApplicationDeps } from "./support.js";

const TARGET_KIND_BY_COMMAND: Readonly<
  Record<FeishuDowngradeCommand, FeishuTargetKind>
> = {
  "account.pause": "account",
  "account.revoke": "account",
  "device.freeze": "device",
  "device.revoke": "device",
  "automation.pause": "automation",
  "action.cancel_before_dispatch": "action_plan",
};

export type ControlCommandOutcome =
  | {
      readonly kind: "applied";
      readonly target_kind: FeishuTargetKind;
      readonly target_id: string;
      readonly revision: number;
      readonly state: SafeLogState;
    }
  | {
      readonly kind: "rejected";
      readonly target_kind: FeishuTargetKind;
      readonly target_id: string;
      readonly code: ErrorCode;
    };

function resolveRevision(
  current: number,
  expected: number | undefined,
): number {
  if (expected !== undefined && expected !== current) {
    throw new AppError("revision_conflict");
  }
  return current;
}

function reject(
  target: FeishuTarget,
  code: ErrorCode,
  deps: ApplicationDeps,
): ControlCommandOutcome {
  deps.logger.warn("control.command_rejected", {
    entity_kind: target.kind,
    code,
    ...(target.kind === "device" ? { device_id: target.id } : {}),
    ...(target.kind === "automation" ? { automation_id: target.id } : {}),
    ...(target.kind === "action_plan" ? { plan_id: target.id } : {}),
  });
  return {
    kind: "rejected",
    target_kind: target.kind,
    target_id: target.id,
    code,
  };
}

function applied(
  deps: ApplicationDeps,
  target: FeishuTarget,
  revision: number,
  state: SafeLogState,
): ControlCommandOutcome {
  deps.logger.info("control.command_applied", {
    entity_kind: target.kind,
    state,
    revision,
    ...(target.kind === "device" ? { device_id: target.id } : {}),
    ...(target.kind === "automation" ? { automation_id: target.id } : {}),
    ...(target.kind === "action_plan" ? { plan_id: target.id } : {}),
  });
  return {
    kind: "applied",
    target_kind: target.kind,
    target_id: target.id,
    revision,
    state,
  };
}

function applyAccountCommand(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  command: "account.pause" | "account.revoke",
  target: FeishuTarget,
  now: string,
): ControlCommandOutcome {
  const account = tx.findAccount(target.id);
  if (account === undefined) {
    throw new AppError("precondition_failed", "账户连接不存在");
  }
  const revision = resolveRevision(account.revision, target.expected_revision);
  const apply = command === "account.pause" ? pauseAccount : revokeAccount;
  const updated: AccountConnection = apply(account, revision, now);
  tx.updateAccount(updated, account.revision);
  appendActivity(
    deps,
    tx,
    now,
    command === "account.pause" ? "account.paused" : "account.revoked",
    "account",
    updated.account_id,
    updated.revision,
    updated.generation,
  );
  return applied(deps, target, updated.revision, updated.state);
}

function applyDeviceCommand(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  command: "device.freeze" | "device.revoke",
  target: FeishuTarget,
  now: string,
): ControlCommandOutcome {
  const device = tx.findDevice(makeDeviceId(target.id));
  if (device === undefined) {
    throw new AppError("precondition_failed", "设备不存在");
  }
  const revision = resolveRevision(device.revision, target.expected_revision);
  const apply = command === "device.freeze" ? freezeDevice : revokeDevice;
  const updated: DeviceRegistration = apply(device, revision, now);
  tx.updateDevice(updated, device.revision);

  // 冻结/吊销同时让所有未消费挑战失效；已签发批准由派发前设备复查拦截。
  let invalidated = 0;
  for (const challenge of tx.listApprovalChallengesForDevice(
    updated.device_id,
  )) {
    if (challenge.state !== "issued") {
      continue;
    }
    const invalidatedRevision = advanceRevision(challenge.revision);
    tx.updateApprovalChallenge(
      {
        ...challenge,
        state: "invalidated",
        invalidated_at: now,
        revision: invalidatedRevision,
      },
      challenge.revision,
    );
    appendActivity(
      deps,
      tx,
      now,
      "device.challenge_invalidated",
      "approval_challenge",
      challenge.challenge_id,
      invalidatedRevision,
      1,
    );
    invalidated += 1;
  }
  if (invalidated > 0) {
    deps.logger.info("device.challenge_invalidated", {
      entity_kind: "device",
      device_id: updated.device_id,
      count: invalidated,
      revision: updated.revision,
    });
  }

  appendActivity(
    deps,
    tx,
    now,
    command === "device.freeze" ? "device.frozen" : "device.revoked",
    "device",
    updated.device_id,
    updated.revision,
    1,
  );
  return applied(deps, target, updated.revision, updated.state);
}

function applyAutomationPause(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  target: FeishuTarget,
  now: string,
): ControlCommandOutcome {
  const policy = tx.findAutomationPolicy(makeAutomationId(target.id));
  if (policy === undefined) {
    throw new AppError("precondition_failed", "自动化策略不存在");
  }
  const revision = resolveRevision(policy.revision, target.expected_revision);
  const updated: AutomationPolicy = pauseAutomation(policy, revision, now);
  tx.updateAutomationPolicy(updated, policy.revision);
  appendActivity(
    deps,
    tx,
    now,
    "automation.paused",
    "automation",
    updated.policy_id,
    updated.revision,
    1,
  );
  return applied(deps, target, updated.revision, updated.state);
}

function applyCancelBeforeDispatch(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  target: FeishuTarget,
  now: string,
): ControlCommandOutcome {
  const plan = tx.findActionPlan(makePlanId(target.id));
  if (plan === undefined) {
    throw new AppError("precondition_failed", "行动计划不存在");
  }
  const revision = resolveRevision(plan.revision, target.expected_revision);
  const nextPlan = cancelPlanInTransaction(deps, tx, plan, revision, now);
  return applied(deps, target, nextPlan.revision, nextPlan.execution_state);
}

/**
 * 在调用方事务内执行一条降权命令。
 *
 * 目标类型不匹配、实体不存在、revision 冲突或状态机不允许时返回 rejected，
 * 由调用方继续写入受理回执；非 AppError 的内部故障照常抛出并回滚。
 */
export function applyControlCommand(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  command: FeishuDowngradeCommand,
  target: FeishuTarget,
  now: string,
): ControlCommandOutcome {
  if (target.kind !== TARGET_KIND_BY_COMMAND[command]) {
    return reject(target, "precondition_failed", deps);
  }
  try {
    switch (command) {
      case "account.pause":
      case "account.revoke":
        return applyAccountCommand(deps, tx, command, target, now);
      case "device.freeze":
      case "device.revoke":
        return applyDeviceCommand(deps, tx, command, target, now);
      case "automation.pause":
        return applyAutomationPause(deps, tx, target, now);
      case "action.cancel_before_dispatch":
        return applyCancelBeforeDispatch(deps, tx, target, now);
    }
  } catch (error) {
    if (isAppError(error)) {
      return reject(target, error.code, deps);
    }
    throw error;
  }
}
