/**
 * 今日页用例。
 *
 * 私密视图按需读取标题与等待对象；安全摘要只统计数量，不读取任何正文。
 */

import type { CommitmentState } from "../contracts/common.js";
import type {
  PrivateTodayView,
  SafeTodaySummary,
} from "../contracts/views.js";
import { factStateAt } from "../domain/fact.js";
import {
  buildPrivateTodayView,
  countToday,
  type TodayCommitmentInput,
  type TodayInboxInput,
} from "../domain/today.js";
import {
  firstLine,
  readObjectText,
  requireActor,
  requirePairedDeviceActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

const TODAY_VISIBLE_STATES: ReadonlySet<CommitmentState> = new Set<CommitmentState>([
  "candidate",
  "confirmed",
  "active",
  "waiting",
]);

const UNAVAILABLE = "（内容已不可用）";

export class TodayService {
  constructor(private readonly deps: ApplicationDeps) {}

  getToday(actor: unknown): PrivateTodayView {
    requireActor(actor);
    return this.readToday();
  }

  /** 已配对手机与本机读取同一私密今日投影；身份仍由 transport 构造。 */
  getTodayForPairedDevice(actor: unknown): PrivateTodayView {
    requirePairedDeviceActor(actor);
    return this.readToday();
  }

  getSafeTodaySummary(actor: unknown): SafeTodaySummary {
    requireActor(actor);
    return runCommand(this.deps, "getSafeTodaySummary", () =>
      this.deps.store.read((tx) => {
        const now = this.deps.clock.now();
        const counts = countToday(
          tx.listCommitments(),
          tx.listInboxItems(),
          tx.listFacts().filter((fact) => factStateAt(fact, now) === "candidate"),
        );
        return {
          generated_at: now,
          needs_attention: counts.needs_attention > 0,
          counts,
        };
      }),
    );
  }

  private readToday(): PrivateTodayView {
    return runCommand(this.deps, "getToday", () =>
      this.deps.store.read((tx) => {
        const now = this.deps.clock.now();

        const commitments: TodayCommitmentInput[] = [];
        for (const commitment of tx.listCommitments()) {
          if (!TODAY_VISIBLE_STATES.has(commitment.state)) {
            continue;
          }
          commitments.push({
            commitment,
            title: readObjectText(tx, commitment.title_ref, UNAVAILABLE),
            waitingFor:
              commitment.waiting_for_ref === undefined
                ? undefined
                : readObjectText(tx, commitment.waiting_for_ref, UNAVAILABLE),
            nextAction:
              commitment.next_action_ref === undefined
                ? undefined
                : readObjectText(tx, commitment.next_action_ref, UNAVAILABLE),
          });
        }

        const inbox: TodayInboxInput[] = [];
        for (const item of tx.listInboxItems()) {
          if (item.state !== "needs_review" && item.state !== "failed") {
            continue;
          }
          inbox.push({
            item,
            label: firstLine(readObjectText(tx, item.content_ref, "")),
          });
        }

        return buildPrivateTodayView({
          now,
          commitments,
          inbox,
          facts: tx.listFacts(),
        });
      }),
    );
  }
}
