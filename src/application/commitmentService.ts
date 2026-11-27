/**
 * 事务用例：确认、开始、编辑、等待、恢复、完成、取消、忽略。
 *
 * 确认候选时必须同时把来源收集项推进到 converted；完成只接受用户明确确认，
 * 模型摘要或来源消失不能充当完成依据。
 */

import { AppError } from "../contracts/errors.js";
import type {
  ObjectRef,
  LocalWorkbenchActor,
  PairedDeviceActor,
} from "../contracts/common.js";
import type { Commitment, InboxItem } from "../contracts/entities.js";
import { makeCommitmentId, makeInboxItemId, type InboxItemId } from "../contracts/ids.js";
import {
  activateCommitment,
  assertCommitmentEditable,
  cancelCommitment,
  completeCommitment,
  confirmCommitment,
  dismissCommitment,
  markCommitmentWaiting,
  resumeCommitment,
  updateCommitmentFields,
  type CommitmentFieldPatch,
} from "../domain/commitment.js";
import { advanceInboxToConverted } from "../domain/inbox.js";
import {
  commitmentRefInputSchema,
  completeCommitmentInputSchema,
  mobileInboxCommitmentConfirmInputSchema,
  parseInput,
  startCommitmentInputSchema,
  updateCommitmentInputSchema,
  waitCommitmentInputSchema,
} from "../contracts/schemas.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import {
  actorSourceRef,
  appendActivity,
  insertPrivateObject,
  pairedDeviceSourceRef,
  requireActor,
  requirePairedDeviceActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

type MutableCommitmentPatch = {
  -readonly [Key in keyof CommitmentFieldPatch]: CommitmentFieldPatch[Key];
};

function convertLinkedInbox(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  item: InboxItem,
  now: string,
  commitmentId: Commitment["commitment_id"],
): void {
  if (
    item.state !== "needs_review" &&
    item.state !== "accepted" &&
    item.state !== "converted"
  ) {
    return;
  }
  if (
    item.state === "converted" &&
    item.linked_commitment_ids.includes(commitmentId)
  ) {
    return;
  }
  const next = advanceInboxToConverted(item, now, commitmentId);
  tx.updateInboxItem(next, item.revision);
  appendActivity(
    deps,
    tx,
    now,
    "inbox.converted",
    "inbox_item",
    next.inbox_item_id,
    next.revision,
    next.generation,
  );
}

export class CommitmentService {
  constructor(private readonly deps: ApplicationDeps) {}

  confirm(actor: unknown, input: unknown): Commitment {
    requireActor(actor);
    return this.confirmVerified(input);
  }

  /** 已配对设备确认来源候选；只复用既有候选状态机，不授予外部写。 */
  confirmForDevice(actor: unknown, input: unknown): Commitment {
    requirePairedDeviceActor(actor);
    const parsed = parseInput(
      mobileInboxCommitmentConfirmInputSchema,
      input,
    );
    return this.confirmVerified(
      {
        commitment_id: parsed.commitment_id,
        expected_revision: parsed.expected_revision,
      },
      makeInboxItemId(parsed.inbox_item_id),
    );
  }

  /** 已配对设备直接确认一个不再依赖来源页的候选。 */
  confirmAnyForDevice(actor: unknown, input: unknown): Commitment {
    requirePairedDeviceActor(actor);
    return this.confirmVerified(input);
  }

  private confirmVerified(
    input: unknown,
    expectedInboxItemId?: InboxItemId | undefined,
  ): Commitment {
    const parsed = parseInput(commitmentRefInputSchema, input);
    const commitmentId = makeCommitmentId(parsed.commitment_id);

    return runCommand(this.deps, "confirmCommitment", () =>
      this.deps.store.transaction((tx) => {
        const now = this.deps.clock.now();
        const item = tx.findCommitment(commitmentId);
        if (item === undefined) {
          throw new AppError("precondition_failed", "事务不存在");
        }
        if (
          expectedInboxItemId !== undefined &&
          !item.linked_inbox_item_ids.includes(expectedInboxItemId)
        ) {
          throw new AppError(
            "precondition_failed",
            "事务不属于当前来源收集项",
          );
        }
        const confirmed = confirmCommitment(item, parsed.expected_revision, now);
        tx.updateCommitment(confirmed, item.revision);

        for (const linkedId of confirmed.linked_inbox_item_ids) {
          const inbox = tx.findInboxItem(linkedId);
          if (inbox !== undefined) {
            convertLinkedInbox(this.deps, tx, inbox, now, confirmed.commitment_id);
          }
        }

        appendActivity(
          this.deps,
          tx,
          now,
          "commitment.confirmed",
          "commitment",
          confirmed.commitment_id,
          confirmed.revision,
          confirmed.generation,
        );
        return confirmed;
      }),
    );
  }

  start(actor: unknown, input: unknown): Commitment {
    requireActor(actor);
    return this.startVerified(input);
  }

  startForDevice(actor: unknown, input: unknown): Commitment {
    requirePairedDeviceActor(actor);
    return this.startVerified(input);
  }

  private startVerified(input: unknown): Commitment {
    const parsed = parseInput(startCommitmentInputSchema, input);
    const commitmentId = makeCommitmentId(parsed.commitment_id);

    return runCommand(this.deps, "startCommitment", () =>
      this.deps.store.transaction((tx) => {
        const now = this.deps.clock.now();
        const item = tx.findCommitment(commitmentId);
        if (item === undefined) {
          throw new AppError("precondition_failed", "事务不存在");
        }
        const started = activateCommitment(
          item,
          parsed.expected_revision,
          now,
          parsed.explicit_start,
        );
        tx.updateCommitment(started, item.revision);
        appendActivity(
          this.deps,
          tx,
          now,
          "commitment.started",
          "commitment",
          started.commitment_id,
          started.revision,
          started.generation,
        );
        return started;
      }),
    );
  }

  update(actor: unknown, input: unknown): Commitment {
    requireActor(actor);
    return this.updateVerified(input);
  }

  updateForDevice(actor: unknown, input: unknown): Commitment {
    requirePairedDeviceActor(actor);
    return this.updateVerified(input);
  }

  private updateVerified(input: unknown): Commitment {
    const parsed = parseInput(updateCommitmentInputSchema, input);
    const commitmentId = makeCommitmentId(parsed.commitment_id);

    return runCommand(this.deps, "updateCommitment", () =>
      this.deps.store.transaction((tx) => {
        const now = this.deps.clock.now();
        const item = tx.findCommitment(commitmentId);
        if (item === undefined) {
          throw new AppError("precondition_failed", "事务不存在");
        }
        assertCommitmentEditable(item, parsed.expected_revision);

        const patch: MutableCommitmentPatch = {};

        if (parsed.title !== undefined) {
          patch.title_ref = insertPrivateObject(
            this.deps,
            tx,
            "commitment_title",
            parsed.title,
            now,
          );
        }
        if (parsed.kind !== undefined) {
          patch.kind = parsed.kind;
        }
        if (parsed.next_action_text !== undefined) {
          patch.next_action_ref = insertPrivateObject(
            this.deps,
            tx,
            "commitment_next_action",
            parsed.next_action_text,
            now,
          );
        }
        if (parsed.waiting_for_text !== undefined) {
          patch.waiting_for_ref = insertPrivateObject(
            this.deps,
            tx,
            "commitment_waiting_for",
            parsed.waiting_for_text,
            now,
          );
        }
        if (parsed.due_at !== undefined) {
          if (parsed.due_timezone === undefined) {
            throw new AppError("invalid_request", "截止时间需要时区");
          }
          patch.due_at = parsed.due_at;
          patch.due_timezone = parsed.due_timezone;
        } else if (parsed.due_timezone !== undefined) {
          throw new AppError("invalid_request", "时区需要与截止时间一起提供");
        }
        if (parsed.clear_due === true) {
          patch.clear_due = true;
        }

        const updated = updateCommitmentFields(item, item.revision, patch, now);
        tx.updateCommitment(updated, item.revision);
        // AUDIT-52：标题或等待对象变化后旧索引仍会返回旧正文；在同一事务内
        // 失效该条目，查询不会展示已过期的缓存内容。
        if (
          patch.title_ref !== undefined ||
          patch.next_action_ref !== undefined ||
          patch.waiting_for_ref !== undefined
        ) {
          tx.deleteSearchDoc("commitment", updated.commitment_id);
        }
        appendActivity(
          this.deps,
          tx,
          now,
          "commitment.updated",
          "commitment",
          updated.commitment_id,
          updated.revision,
          updated.generation,
        );
        return updated;
      }),
    );
  }

  wait(actor: unknown, input: unknown): Commitment {
    requireActor(actor);
    const parsed = parseInput(waitCommitmentInputSchema, input);
    const commitmentId = makeCommitmentId(parsed.commitment_id);

    return runCommand(this.deps, "waitCommitment", () =>
      this.deps.store.transaction((tx) => {
        const now = this.deps.clock.now();
        const item = tx.findCommitment(commitmentId);
        if (item === undefined) {
          throw new AppError("precondition_failed", "事务不存在");
        }

        let waitingForRef: ObjectRef | undefined;
        if (parsed.waiting_for_text !== undefined) {
          waitingForRef = insertPrivateObject(
            this.deps,
            tx,
            "commitment_waiting_for",
            parsed.waiting_for_text,
            now,
          );
        } else {
          waitingForRef = item.waiting_for_ref;
        }
        if (waitingForRef === undefined) {
          throw new AppError("invalid_request", "等待状态需要等待对象");
        }

        const waiting = markCommitmentWaiting(
          item,
          parsed.expected_revision,
          waitingForRef,
          now,
        );
        tx.updateCommitment(waiting, item.revision);
        appendActivity(
          this.deps,
          tx,
          now,
          "commitment.waiting",
          "commitment",
          waiting.commitment_id,
          waiting.revision,
          waiting.generation,
        );
        return waiting;
      }),
    );
  }

  resume(actor: unknown, input: unknown): Commitment {
    requireActor(actor);
    const parsed = parseInput(commitmentRefInputSchema, input);
    const commitmentId = makeCommitmentId(parsed.commitment_id);

    return runCommand(this.deps, "resumeCommitment", () =>
      this.deps.store.transaction((tx) => {
        const now = this.deps.clock.now();
        const item = tx.findCommitment(commitmentId);
        if (item === undefined) {
          throw new AppError("precondition_failed", "事务不存在");
        }
        const resumed = resumeCommitment(item, parsed.expected_revision, now);
        tx.updateCommitment(resumed, item.revision);
        appendActivity(
          this.deps,
          tx,
          now,
          "commitment.resumed",
          "commitment",
          resumed.commitment_id,
          resumed.revision,
          resumed.generation,
        );
        return resumed;
      }),
    );
  }

  complete(actor: unknown, input: unknown): Commitment {
    return this.completeVerified(requireActor(actor), input);
  }

  completeForDevice(actor: unknown, input: unknown): Commitment {
    return this.completeVerified(requirePairedDeviceActor(actor), input);
  }

  private completeVerified(
    verifiedActor: LocalWorkbenchActor | PairedDeviceActor,
    input: unknown,
  ): Commitment {
    const parsed = parseInput(completeCommitmentInputSchema, input);
    const commitmentId = makeCommitmentId(parsed.commitment_id);

    return runCommand(this.deps, "completeCommitment", () =>
      this.deps.store.transaction((tx) => {
        const now = this.deps.clock.now();
        const item = tx.findCommitment(commitmentId);
        if (item === undefined) {
          throw new AppError("precondition_failed", "事务不存在");
        }
        const completed = completeCommitment(
          item,
          parsed.expected_revision,
          {
            kind: "user_explicit",
            confirmed_at: now,
            source_ref: verifiedActor.surface === "local_workbench"
              ? actorSourceRef(verifiedActor, now)
              : pairedDeviceSourceRef(verifiedActor, now),
          },
          now,
        );
        tx.updateCommitment(completed, item.revision);
        appendActivity(
          this.deps,
          tx,
          now,
          "commitment.completed",
          "commitment",
          completed.commitment_id,
          completed.revision,
          completed.generation,
        );
        return completed;
      }),
    );
  }

  cancel(actor: unknown, input: unknown): Commitment {
    requireActor(actor);
    return this.cancelVerified(input);
  }

  cancelForDevice(actor: unknown, input: unknown): Commitment {
    requirePairedDeviceActor(actor);
    return this.cancelVerified(input);
  }

  private cancelVerified(input: unknown): Commitment {
    const parsed = parseInput(commitmentRefInputSchema, input);
    const commitmentId = makeCommitmentId(parsed.commitment_id);

    return runCommand(this.deps, "cancelCommitment", () =>
      this.deps.store.transaction((tx) => {
        const now = this.deps.clock.now();
        const item = tx.findCommitment(commitmentId);
        if (item === undefined) {
          throw new AppError("precondition_failed", "事务不存在");
        }
        const cancelled = cancelCommitment(item, parsed.expected_revision, now);
        tx.updateCommitment(cancelled, item.revision);
        appendActivity(
          this.deps,
          tx,
          now,
          "commitment.cancelled",
          "commitment",
          cancelled.commitment_id,
          cancelled.revision,
          cancelled.generation,
        );
        return cancelled;
      }),
    );
  }

  dismiss(actor: unknown, input: unknown): Commitment {
    requireActor(actor);
    const parsed = parseInput(commitmentRefInputSchema, input);
    const commitmentId = makeCommitmentId(parsed.commitment_id);

    return runCommand(this.deps, "dismissCommitment", () =>
      this.deps.store.transaction((tx) => {
        const now = this.deps.clock.now();
        const item = tx.findCommitment(commitmentId);
        if (item === undefined) {
          throw new AppError("precondition_failed", "事务不存在");
        }
        const dismissed = dismissCommitment(item, parsed.expected_revision, now);
        tx.updateCommitment(dismissed, item.revision);
        appendActivity(
          this.deps,
          tx,
          now,
          "commitment.dismissed",
          "commitment",
          dismissed.commitment_id,
          dismissed.revision,
          dismissed.generation,
        );
        return dismissed;
      }),
    );
  }
}
