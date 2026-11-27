/**
 * 个人事实用例：推断候选、用户确认/拒绝、用户纠正。
 *
 * 后台候选写回前同时校验 tombstone、generation、来源版本和已确认值；
 * 用户纠正递增 generation，使旧候选只能得到冲突；纠正同时删除旧值的
 * 搜索索引，旧文本在下一次重建前不可检索。
 */

import { AppError } from "../contracts/errors.js";
import type { z } from "zod";
import {
  PERSONAL_SCOPE,
  type LocalWorkbenchActor,
  type PairedDeviceActor,
  type Scope,
  type SourceRef,
} from "../contracts/common.js";
import type { PersonalFact } from "../contracts/entities.js";
import type { MobileFactDetail } from "../contracts/mobile.js";
import { makeFactId } from "../contracts/ids.js";
import {
  assertFactCandidateWritable,
  confirmFact,
  factStateAt,
  correctFact,
  rejectFact,
} from "../domain/fact.js";
import { advanceRevision } from "../domain/invariants.js";
import { mergeSourceRefs } from "../domain/sourceRefs.js";
import {
  confirmFactInputSchema,
  correctFactInputSchema,
  parseInput,
  proposeInferredFactForDeviceInputSchema,
  proposeFactInputSchema,
  rejectFactInputSchema,
} from "../contracts/schemas.js";
import type { ObjectRef } from "../contracts/common.js";
import { ForgetService } from "./forgetService.js";
import {
  actorSourceRef,
  appendActivity,
  assertContentSize,
  insertPrivateObject,
  pairedDeviceSourceRef,
  readObjectText,
  requireActor,
  requirePairedDeviceActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

const FACT_PURPOSES = ["context_use", "context_retain"] as const;
type ParsedProposeFactInput = z.output<typeof proposeFactInputSchema>;

function buildSourceRef(
  source: {
    readonly source_id: string;
    readonly source_kind: SourceRef["source_kind"];
    readonly account_id?: string | undefined;
    readonly observed_at?: string | undefined;
  },
  trust: SourceRef["source_trust"],
  sourceRevision: number,
  now: string,
): SourceRef {
  return {
    source_id: source.source_id,
    source_kind: source.source_kind,
    ...(source.account_id === undefined ? {} : { account_id: source.account_id }),
    object_revision: sourceRevision,
    observed_at: source.observed_at ?? now,
    source_trust: trust,
  };
}

function resolveScope(
  scope: { readonly scope_id: string; readonly scope_kind: Scope["scope_kind"] } | undefined,
): Scope {
  return scope === undefined
    ? PERSONAL_SCOPE
    : { scope_id: scope.scope_id, scope_kind: scope.scope_kind };
}

export class FactService {
  constructor(
    private readonly deps: ApplicationDeps,
    private readonly forget = new ForgetService(deps),
  ) {}

  propose(actor: unknown, input: unknown): PersonalFact {
    requireActor(actor);
    const parsed = parseInput(proposeFactInputSchema, input);
    return this.proposeParsed(parsed);
  }

  /**
   * private Pi 从手机自然语言提出的个人事实候选。
   *
   * 固定只写 `candidate + inferred`，来源版本和 generation 都不能由模型
   * 指定。当前设备是否仍有效由调用方在写入前核验。
   */
  proposeInferredForPairedDevice(
    actor: unknown,
    input: unknown,
  ): PersonalFact {
    requirePairedDeviceActor(actor);
    const parsed = parseInput(
      proposeInferredFactForDeviceInputSchema,
      input,
    );
    return this.proposeParsed({
      fact_id: parsed.fact_id,
      kind: parsed.kind,
      value: parsed.value,
      source_trust: "inferred",
      source_revision: 1,
      generation: 1,
      source: {
        source_id: parsed.source_id,
        source_kind: "model_inferred",
      },
    });
  }

  private proposeParsed(parsed: ParsedProposeFactInput): PersonalFact {
    assertContentSize(parsed.value, this.deps.limits);
    const factId =
      parsed.fact_id === undefined
        ? makeFactId(this.deps.ids.next("fact"))
        : makeFactId(parsed.fact_id);

    return runCommand(this.deps, "proposeFact", () =>
      this.deps.store.transaction((tx) => {
        const now = this.deps.clock.now();
        const existing = tx.findFact(factId);
        const tombstones = tx.listTombstonesFor("fact", factId);
        const contentDiffers =
          existing === undefined ||
          readObjectText(tx, existing.value_ref, "") !== parsed.value;

        const idempotent = assertFactCandidateWritable({
          existing,
          targetId: factId,
          generation: parsed.generation,
          sourceRevision: parsed.source_revision,
          tombstones,
          contentDiffers,
        });
        if (idempotent && existing !== undefined) {
          return existing;
        }

        const needsNewValue = existing === undefined || contentDiffers;
        const valueRef = needsNewValue
          ? insertPrivateObject(this.deps, tx, "fact_value", parsed.value, now)
          : existing.value_ref;
        const sourceRef = buildSourceRef(
          parsed.source,
          parsed.source_trust,
          parsed.source_revision,
          now,
        );

        const fact: PersonalFact = {
          fact_id: factId,
          revision:
            existing === undefined ? 1 : advanceRevision(existing.revision),
          generation: existing === undefined ? parsed.generation : existing.generation,
          kind: parsed.kind,
          value_ref: valueRef,
          explicitness: "inferred",
          state: "candidate",
          sensitivity: "private",
          source_trust: parsed.source_trust,
          ...(parsed.account_id === undefined ? {} : { account_id: parsed.account_id }),
          scope: resolveScope(parsed.scope),
          allowed_purposes: FACT_PURPOSES,
          source_refs: mergeSourceRefs(existing?.source_refs ?? [], [sourceRef]),
          observed_at: parsed.source.observed_at ?? now,
          ...(parsed.expires_at === undefined ? {} : { expires_at: parsed.expires_at }),
        };

        if (existing === undefined) {
          tx.insertFact(fact);
        } else {
          tx.updateFact(fact, existing.revision);
          if (needsNewValue) {
            tx.deleteObject(existing.value_ref);
          }
        }

        appendActivity(
          this.deps,
          tx,
          now,
          "fact.candidate",
          "fact",
          fact.fact_id,
          fact.revision,
          fact.generation,
        );
        return fact;
      }),
    );
  }

  confirm(actor: unknown, input: unknown): PersonalFact {
    return this.confirmVerified(requireActor(actor), input);
  }

  /** 已配对设备读取事实候选；只能通过认证的私密工作台调用。 */
  getForDevice(
    actor: unknown,
    factIdValue: unknown,
    expectedRevision?: number,
  ): MobileFactDetail {
    requirePairedDeviceActor(actor);
    const factId = makeFactId(factIdValue);
    return this.deps.store.read((tx) => {
      const item = tx.findFact(factId);
      if (item === undefined) {
        throw new AppError("precondition_failed", "事实不存在");
      }
      if (
        expectedRevision !== undefined &&
        item.revision !== expectedRevision
      ) {
        throw new AppError("revision_conflict", "事实版本已变化");
      }
      const state = factStateAt(item, this.deps.clock.now());
      const valueVisible = state === "candidate" || state === "confirmed";
      return {
        fact_id: item.fact_id,
        revision: item.revision,
        kind: item.kind,
        value: valueVisible ? readObjectText(tx, item.value_ref, "") : "",
        state,
        explicitness: item.explicitness,
        source_trust: item.source_trust,
        allowed_purposes: item.allowed_purposes,
        observed_at: item.observed_at,
        ...(item.confirmed_at === undefined
          ? {}
          : { confirmed_at: item.confirmed_at }),
      };
    });
  }

  confirmForDevice(actor: unknown, input: unknown): PersonalFact {
    return this.confirmVerified(requirePairedDeviceActor(actor), input);
  }

  rejectForDevice(actor: unknown, input: unknown): PersonalFact {
    requirePairedDeviceActor(actor);
    return this.rejectVerified(input);
  }

  stopUseForDevice(actor: unknown, input: unknown): void {
    this.forget.stopFactUseForDevice(actor, input);
  }

  private confirmVerified(
    verifiedActor: LocalWorkbenchActor | PairedDeviceActor,
    input: unknown,
  ): PersonalFact {
    const parsed = parseInput(confirmFactInputSchema, input);
    const factId = makeFactId(parsed.fact_id);

    return runCommand(this.deps, "confirmFact", () =>
      this.deps.store.transaction((tx) => {
        const now = this.deps.clock.now();
        const item = tx.findFact(factId);
        if (item === undefined) {
          throw new AppError("precondition_failed", "事实不存在");
        }
        const confirmed = confirmFact(
          item,
          parsed.expected_revision,
          verifiedActor.surface === "paired_device"
            ? pairedDeviceSourceRef(verifiedActor, now)
            : actorSourceRef(verifiedActor, now),
          now,
        );
        tx.updateFact(confirmed, item.revision);
        appendActivity(
          this.deps,
          tx,
          now,
          "fact.confirmed",
          "fact",
          confirmed.fact_id,
          confirmed.revision,
          confirmed.generation,
        );
        return confirmed;
      }),
    );
  }

  reject(actor: unknown, input: unknown): PersonalFact {
    requireActor(actor);
    return this.rejectVerified(input);
  }

  private rejectVerified(
    input: unknown,
  ): PersonalFact {
    const parsed = parseInput(rejectFactInputSchema, input);
    const factId = makeFactId(parsed.fact_id);

    return runCommand(this.deps, "rejectFact", () =>
      this.deps.store.transaction((tx) => {
        const now = this.deps.clock.now();
        const item = tx.findFact(factId);
        if (item === undefined) {
          throw new AppError("precondition_failed", "事实不存在");
        }
        const rejected = rejectFact(item, parsed.expected_revision);
        tx.updateFact(rejected, item.revision);
        // AUDIT-52：拒绝后旧索引不能继续返回该事实内容。
        tx.deleteSearchDoc("fact", rejected.fact_id);
        appendActivity(
          this.deps,
          tx,
          now,
          "fact.rejected",
          "fact",
          rejected.fact_id,
          rejected.revision,
          rejected.generation,
        );
        return rejected;
      }),
    );
  }

  correct(actor: unknown, input: unknown): PersonalFact {
    return this.correctVerified(requireActor(actor), input);
  }

  correctForDevice(actor: unknown, input: unknown): PersonalFact {
    return this.correctVerified(requirePairedDeviceActor(actor), input);
  }

  private correctVerified(
    verifiedActor: LocalWorkbenchActor | PairedDeviceActor,
    input: unknown,
  ): PersonalFact {
    const parsed = parseInput(correctFactInputSchema, input);
    assertContentSize(parsed.value, this.deps.limits);
    const factId = makeFactId(parsed.fact_id);

    return runCommand(this.deps, "correctFact", () =>
      this.deps.store.transaction((tx) => {
        const now = this.deps.clock.now();
        const item = tx.findFact(factId);
        if (item === undefined) {
          throw new AppError("precondition_failed", "事实不存在");
        }
        const valueRef: ObjectRef = insertPrivateObject(
          this.deps,
          tx,
          "fact_value",
          parsed.value,
          now,
        );
        const corrected = correctFact(
          item,
          parsed.expected_revision,
          parsed.expected_generation,
          valueRef,
          verifiedActor.surface === "paired_device"
            ? pairedDeviceSourceRef(verifiedActor, now)
            : actorSourceRef(verifiedActor, now),
          now,
        );
        tx.updateFact(corrected, item.revision);
        tx.deleteObject(item.value_ref);
        tx.deleteSearchDoc("fact", item.fact_id);
        appendActivity(
          this.deps,
          tx,
          now,
          "fact.corrected",
          "fact",
          corrected.fact_id,
          corrected.revision,
          corrected.generation,
        );
        return corrected;
      }),
    );
  }
}
