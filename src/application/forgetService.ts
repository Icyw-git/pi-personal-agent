/**
 * 遗忘用例。
 *
 * 顺序固定：先写 tombstone，再停止使用/删除本地对象和索引，最后报告残留。
 * 远端删除、撤销连接器等外部效果不属于本地遗忘，R1 不支持 source/account 目标。
 */

import { AppError } from "../contracts/errors.js";
import {
  R1_CONSENT_VERSION,
  nextCounter,
  type TombstoneMode,
  type TombstoneTargetKind,
} from "../contracts/common.js";
import type { PersonalFact, SuppressionTombstone } from "../contracts/entities.js";
import {
  makeCommitmentId,
  makeFactId,
  makeInboxItemId,
  makeTombstoneId,
} from "../contracts/ids.js";
import { suppressFact, maxFactSourceRevision } from "../domain/fact.js";
import { archiveInboxForForget } from "../domain/inbox.js";
import { expectGeneration, expectRevision, advanceRevision } from "../domain/invariants.js";
import { maxSourceRevision } from "../domain/sourceRefs.js";
import { assertForgetModeAllowed } from "../domain/tombstone.js";
import { confirmFactInputSchema, forgetInputSchema, parseInput } from "../contracts/schemas.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import { externalInboxSourceKey } from "./inboxService.js";
import {
  appendActivity,
  requireActor,
  requirePairedDeviceActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

export type ForgetResidue = "storage_journal";

export interface ForgetResult {
  readonly tombstone: SuppressionTombstone;
  readonly mode: TombstoneMode;
  readonly deleted_local: boolean;
  readonly residues: readonly ForgetResidue[];
}

function makeTombstone(
  deps: ApplicationDeps,
  now: string,
  targetKind: TombstoneTargetKind,
  targetId: string,
  targetGeneration: number,
  minimumSourceRevision: number,
  mode: TombstoneMode,
): SuppressionTombstone {
  return {
    tombstone_id: makeTombstoneId(deps.ids.next("tombstone")),
    target_kind: targetKind,
    target_id: targetId,
    target_generation: targetGeneration,
    minimum_source_revision: minimumSourceRevision,
    consent_version: R1_CONSENT_VERSION,
    mode,
    created_at: now,
  };
}

export class ForgetService {
  constructor(private readonly deps: ApplicationDeps) {}

  forget(actor: unknown, input: unknown): ForgetResult {
    requireActor(actor);
    const parsed = parseInput(forgetInputSchema, input);
    assertForgetModeAllowed(parsed.target_kind, parsed.mode);

    return runCommand(this.deps, "forget", () =>
      this.deps.store.transaction((tx) => {
        const now = this.deps.clock.now();
        switch (parsed.target_kind) {
          case "fact":
            return this.forgetFact(tx, parsed, now);
          case "inbox_item":
            return this.forgetInboxItem(tx, parsed, now);
          case "commitment":
            return this.forgetCommitment(tx, parsed, now);
          case "work_item":
            throw new AppError(
              "precondition_failed",
              "对话任务请从原手机请求页执行遗忘",
            );
          case "source":
          case "account":
            throw new AppError(
              "precondition_failed",
              "R1 没有账户/来源连接，不能执行该遗忘目标",
            );
        }
      }),
    );
  }

  stopFactUseForDevice(actor: unknown, input: unknown): ForgetResult {
    requirePairedDeviceActor(actor);
    const { fact_id, expected_revision } = parseInput(confirmFactInputSchema, input);
    return runCommand(this.deps, "forget", () =>
      this.deps.store.transaction((tx) => this.forgetFact(tx, {
        target_id: fact_id,
        expected_revision,
        mode: "stop_use",
      }, this.deps.clock.now(), "confirmed")),
    );
  }

  private forgetFact(
    tx: DomainTransaction,
    parsed: {
      readonly target_id: string;
      readonly expected_revision: number;
      readonly expected_generation?: number | undefined;
      readonly mode: TombstoneMode;
    },
    now: string,
    requiredState?: PersonalFact["state"],
  ): ForgetResult {
    const factId = makeFactId(parsed.target_id);
    const fact = tx.findFact(factId);
    if (fact === undefined) {
      throw new AppError("precondition_failed", "事实不存在");
    }
    expectRevision(fact.revision, parsed.expected_revision);
    if (requiredState !== undefined && fact.state !== requiredState) {
      throw new AppError("precondition_failed", "只有已确认的记忆可停止使用");
    }
    if (parsed.expected_generation !== undefined) {
      expectGeneration(fact.generation, parsed.expected_generation);
    }

    const tombstone = makeTombstone(
      this.deps,
      now,
      "fact",
      fact.fact_id,
      fact.generation,
      nextCounter(maxFactSourceRevision(fact), "source_revision"),
      parsed.mode,
    );
    tx.insertTombstone(tombstone);

    const suppressed = suppressFact(fact, fact.revision);
    tx.updateFact(suppressed, fact.revision);
    tx.deleteSearchDoc("fact", fact.fact_id);

    const deleteLocal = parsed.mode === "delete_local";
    if (deleteLocal) {
      tx.deleteObject(fact.value_ref);
    }

    appendActivity(
      this.deps,
      tx,
      now,
      "fact.forgotten",
      "fact",
      suppressed.fact_id,
      suppressed.revision,
      suppressed.generation,
    );

    return {
      tombstone,
      mode: parsed.mode,
      deleted_local: deleteLocal,
      residues: deleteLocal ? ["storage_journal"] : [],
    };
  }

  private forgetInboxItem(
    tx: DomainTransaction,
    parsed: {
      readonly target_id: string;
      readonly expected_revision: number;
      readonly expected_generation?: number | undefined;
      readonly mode: TombstoneMode;
    },
    now: string,
  ): ForgetResult {
    if (parsed.mode !== "stop_use" && parsed.mode !== "delete_local") {
      throw new AppError("precondition_failed", "R1 收集项只支持 stop_use 或 delete_local");
    }
    const inboxItemId = makeInboxItemId(parsed.target_id);
    const item = tx.findInboxItem(inboxItemId);
    if (item === undefined) {
      throw new AppError("precondition_failed", "收集项不存在");
    }
    expectRevision(item.revision, parsed.expected_revision);
    if (parsed.expected_generation !== undefined) {
      expectGeneration(item.generation, parsed.expected_generation);
    }

    const tombstone = makeTombstone(
      this.deps,
      now,
      "inbox_item",
      item.inbox_item_id,
      item.generation,
      nextCounter(item.content_revision, "content_revision"),
      parsed.mode,
    );
    tx.insertTombstone(tombstone);
    // 租户观察的范围只保存在回执中，必须在删除收集项及级联清除回执之前取出。
    const scopeId = item.account_id ?? (
      item.source.connector_id === undefined
        ? undefined
        : tx.findTenantObservationScopeForInboxItem(item.inbox_item_id)
    );
    if (scopeId !== undefined) {
      tx.insertTombstone(makeTombstone(
        this.deps,
        now,
        "source",
        externalInboxSourceKey(
          item.account_id === undefined ? "tenant" : "account",
          scopeId,
          item.source,
        ),
        item.generation,
        tombstone.minimum_source_revision,
        parsed.mode,
      ));
    }
    tx.deleteSearchDoc("inbox_item", item.inbox_item_id);

    const deleteLocal = parsed.mode === "delete_local";
    let revision: number;
    if (deleteLocal) {
      tx.deleteObject(item.content_ref);
      tx.deleteInboxItem(item.inbox_item_id);
      revision = advanceRevision(item.revision);
    } else {
      const archived = archiveInboxForForget(item, item.revision, now);
      if (archived !== item) {
        tx.updateInboxItem(archived, item.revision);
      }
      revision = archived.revision;
    }

    appendActivity(
      this.deps,
      tx,
      now,
      "inbox.forgotten",
      "inbox_item",
      item.inbox_item_id,
      revision,
      item.generation,
    );

    return {
      tombstone,
      mode: parsed.mode,
      deleted_local: deleteLocal,
      residues: deleteLocal ? ["storage_journal"] : [],
    };
  }

  private forgetCommitment(
    tx: DomainTransaction,
    parsed: {
      readonly target_id: string;
      readonly expected_revision: number;
      readonly expected_generation?: number | undefined;
      readonly mode: TombstoneMode;
    },
    now: string,
  ): ForgetResult {
    if (parsed.mode !== "delete_local") {
      throw new AppError(
        "precondition_failed",
        "R1 事务只支持 delete_local；普通取消请使用 cancelCommitment",
      );
    }
    const commitmentId = makeCommitmentId(parsed.target_id);
    const item = tx.findCommitment(commitmentId);
    if (item === undefined) {
      throw new AppError("precondition_failed", "事务不存在");
    }
    expectRevision(item.revision, parsed.expected_revision);
    if (parsed.expected_generation !== undefined) {
      expectGeneration(item.generation, parsed.expected_generation);
    }

    const tombstone = makeTombstone(
      this.deps,
      now,
      "commitment",
      item.commitment_id,
      item.generation,
      nextCounter(maxSourceRevision(item.source_refs), "source_revision"),
      parsed.mode,
    );
    tx.insertTombstone(tombstone);

    const refs = [
      item.title_ref,
      item.next_action_ref,
      item.waiting_for_ref,
      item.project_or_course_ref,
    ];
    const deleted = new Set<string>();
    for (const ref of refs) {
      if (ref === undefined || deleted.has(ref.object_id)) {
        continue;
      }
      tx.deleteObject(ref);
      deleted.add(ref.object_id);
    }
    tx.deleteCommitment(item.commitment_id);
    tx.deleteSearchDoc("commitment", item.commitment_id);

    appendActivity(
      this.deps,
      tx,
      now,
      "commitment.forgotten",
      "commitment",
      item.commitment_id,
      advanceRevision(item.revision),
      item.generation,
    );

    return {
      tombstone,
      mode: parsed.mode,
      deleted_local: true,
      residues: ["storage_journal"],
    };
  }
}
