/**
 * 自动化策略的合成子集。
 *
 * 首版自动化只做只读观察与建议；R4-a 只支持登记和暂停，
 * 不包含调度、自动写或恢复接口。
 */

import { AppError } from "../contracts/errors.js";
import type { AutomationPolicy, AutomationState } from "../contracts/entities.js";
import { advanceRevision, expectRevision } from "./invariants.js";

const AUTOMATION_TRANSITIONS: Readonly<Record<AutomationState, readonly AutomationState[]>> = {
  enabled: ["paused", "disabled"],
  paused: ["enabled", "disabled"],
  disabled: [],
};

export function assertAutomationTransition(
  from: AutomationState,
  to: AutomationState,
): void {
  if (!AUTOMATION_TRANSITIONS[from].includes(to)) {
    throw new AppError("precondition_failed", `自动化不能从 ${from} 变为 ${to}`);
  }
}

export function pauseAutomation(
  policy: AutomationPolicy,
  expectedRevision: number,
  now: string,
): AutomationPolicy {
  return changeAutomationPause(policy, expectedRevision, true, now);
}

export function changeAutomationPause(
  policy: AutomationPolicy,
  expectedRevision: number,
  paused: boolean,
  now: string,
): AutomationPolicy {
  expectRevision(policy.revision, expectedRevision);
  const state = paused ? "paused" : "enabled";
  assertAutomationTransition(policy.state, state);
  return {
    ...policy,
    state,
    paused_at: paused ? now : undefined,
    revision: advanceRevision(policy.revision),
    updated_at: now,
  };
}
