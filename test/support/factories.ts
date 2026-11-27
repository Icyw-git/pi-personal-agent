/**
 * 领域单元测试的合成对象工厂。
 */

import type {
  CommitmentKind,
  CommitmentState,
  FactKind,
  FactState,
  ObjectKind,
  ObjectRef,
  SourceRef,
} from "../../src/contracts/common.js";
import type {
  Commitment,
  PersonalFact,
  SuppressionTombstone,
} from "../../src/contracts/entities.js";
import type { CommitmentId, FactId, TombstoneId } from "../../src/contracts/ids.js";

export function makeObjectRef(
  kind: ObjectKind,
  objectId = "object_000001",
  objectRevision = 1,
): ObjectRef {
  return {
    object_id: objectId,
    owner: "private-broker",
    object_kind: kind,
    generation: 1,
    object_revision: objectRevision,
    sensitivity: "private",
  };
}

export function makeSourceRef(observedAt = "2026-11-14T00:00:00.000Z"): SourceRef {
  return {
    source_id: "test-source",
    source_kind: "local_input",
    observed_at: observedAt,
    source_trust: "user_explicit",
  };
}

export function makeCommitment(overrides: Partial<Commitment> = {}): Commitment {
  const base: Commitment = {
    commitment_id: "commitment_000001" as CommitmentId,
    revision: 1,
    generation: 1,
    title_ref: makeObjectRef("commitment_title"),
    kind: "obligation" as CommitmentKind,
    state: "candidate" as CommitmentState,
    account_ids: [],
    source_refs: [makeSourceRef()],
    due_confirmation: "not_applicable",
    linked_inbox_item_ids: [],
    field_origins: { title: "user_explicit" },
    created_at: "2026-11-14T00:00:00.000Z",
    updated_at: "2026-11-14T00:00:00.000Z",
  };
  return Object.assign(base, overrides);
}

export function makeFact(overrides: Partial<PersonalFact> = {}): PersonalFact {
  const base: PersonalFact = {
    fact_id: "fact_000001" as FactId,
    revision: 1,
    generation: 1,
    kind: "preference" as FactKind,
    value_ref: makeObjectRef("fact_value"),
    explicitness: "inferred",
    state: "candidate" as FactState,
    sensitivity: "private",
    source_trust: "inferred",
    scope: { scope_id: "personal", scope_kind: "personal" },
    allowed_purposes: ["context_use", "context_retain"],
    source_refs: [
      {
        source_id: "test-model",
        source_kind: "model_inferred",
        object_revision: 1,
        observed_at: "2026-11-14T00:00:00.000Z",
        source_trust: "inferred",
      },
    ],
    observed_at: "2026-11-14T00:00:00.000Z",
  };
  return Object.assign(base, overrides);
}

export function makeTombstone(
  overrides: Partial<SuppressionTombstone> = {},
): SuppressionTombstone {
  const base: SuppressionTombstone = {
    tombstone_id: "tombstone_000001" as TombstoneId,
    target_kind: "fact",
    target_id: "fact_000001",
    target_generation: 1,
    minimum_source_revision: 2,
    consent_version: 1,
    mode: "stop_use",
    created_at: "2026-11-14T00:00:00.000Z",
  };
  return Object.assign(base, overrides);
}
