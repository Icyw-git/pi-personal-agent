/**
 * R4-a 合成自动化策略登记。
 *
 * 只有策略登记与暂停，没有调度器、occurrence 或任何自动外部写。
 */

import { AppError } from "../contracts/errors.js";
import type { AutomationPolicy } from "../contracts/entities.js";
import { isValidTimeZone, profileForPolicy } from "../domain/scheduler.js";
import { assertAutomationScheduleForTemplate } from "../domain/reviewSchedule.js";
import { makeAutomationId } from "../contracts/ids.js";
import { automationRegisterInputSchema, parseInput } from "../contracts/schemas.js";
import {
  appendActivity,
  requireActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

export class AutomationService {
  constructor(private readonly deps: ApplicationDeps) {}

  register(actor: unknown, input: unknown): AutomationPolicy {
    requireActor(actor);
    const parsed = parseInput(automationRegisterInputSchema, input);
    if (
      parsed.schedule?.notification?.time_zone !== undefined &&
      !isValidTimeZone(parsed.schedule.notification.time_zone)
    ) {
      throw new AppError("invalid_request", "摘要时区无效");
    }
    if (parsed.schedule !== undefined) {
      // 复用调度器的边界校验（含 IANA 时区）；这里的基础值会被 schedule 全量覆盖。
      profileForPolicy(
        {
          templateId: parsed.template_id,
          cadenceMs: 60_000,
          lookaheadMs: 0,
          waitingFollowUpMs: 0,
          misfireGraceMs: 0,
          dailySuggestionBudget: 1,
        },
        parsed.schedule,
      );
    }
    assertAutomationScheduleForTemplate(parsed.template_id, parsed.schedule);
    return runCommand(this.deps, "registerAutomation", () => {
      const now = this.deps.clock.now();
      return this.deps.store.transaction((tx) => {
        for (const accountId of parsed.account_ids) {
          if (tx.findAccount(accountId) === undefined) {
            throw new AppError("precondition_failed", "自动化引用的账户不存在");
          }
        }
        const policy: AutomationPolicy = {
          policy_id: makeAutomationId(this.deps.ids.next("automation")),
          revision: 1,
          template_id: parsed.template_id,
          state: "enabled",
          account_ids: [...parsed.account_ids],
          ...(parsed.schedule === undefined ? {} : { schedule: parsed.schedule }),
          created_at: now,
          updated_at: now,
        };
        tx.insertAutomationPolicy(policy);
        appendActivity(
          this.deps,
          tx,
          now,
          "automation.registered",
          "automation",
          policy.policy_id,
          policy.revision,
          1,
        );
        this.deps.logger.info("automation.registered", {
          entity_kind: "automation",
          automation_id: policy.policy_id,
          state: policy.state,
          revision: policy.revision,
        });
        return policy;
      });
    });
  }
}
