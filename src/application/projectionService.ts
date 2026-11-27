/**
 * 私密投影的 prepare / approve / consume / revoke。
 *
 * 投影正文与摘要都是派生受限对象；公共安全状态只含计数、状态、目的地和期限。
 * 任何来源 revision、对象版本或摘要变化都使批准失效，不重新生成旧批准。
 *
 * R2 补齐：grant 与其准备时的来源快照持久化到私有库，重启后按需重新加载；
 * 已批准但未使用的投影不会因进程重启而丢失，也不会被静默重建为新的批准。
 */

import { AppError, isAppError } from "../contracts/errors.js";
import type { CommitmentId } from "../contracts/ids.js";
import {
  makeCommitmentId,
  makeProjectionId,
  type ProjectionId,
} from "../contracts/ids.js";
import type { ObjectRef } from "../contracts/common.js";
import {
  PROJECTION_CANONICALIZATION_VERSION,
  type PrivateProjectionView,
  type ProjectedPayload,
  type ProjectionField,
  type ProjectionGrant,
  type ProjectionGrantRecord,
  type SafeProjectionStatus,
} from "../contracts/lane.js";
import {
  buildProjectedPayload,
  canonicalProjectionText,
  normalizeFieldPolicy,
  parseCanonicalProjectionText,
} from "../domain/projection.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import type { LaneSession, LaneSessionFactory } from "../ports/laneRunner.js";
import {
  digestParts,
  insertBrokerObject,
  requireActor,
  type ApplicationDeps,
} from "./support.js";
import {
  parseInput,
  projectionConsumeInputSchema,
  projectionPrepareInputSchema,
  projectionRefInputSchema,
  projectionStatusInputSchema,
} from "../contracts/schemas.js";

export interface ProjectionServiceOptions {
  readonly deps: ApplicationDeps;
  readonly sessions: LaneSessionFactory;
}

export interface ConsumedProjection {
  readonly grant: ProjectionGrant;
  readonly session_ref: string;
  readonly session: LaneSession;
}

interface PreparationSnapshot {
  readonly commitment_id: CommitmentId;
  readonly commitment_revision: number;
  readonly object_refs: readonly ObjectRef[];
}

interface GrantEntry {
  grant: ProjectionGrant;
  readonly payload: ProjectedPayload;
  readonly snapshot: PreparationSnapshot;
}

function readOptionalObject(
  tx: DomainTransaction,
  ref: ObjectRef | undefined,
): string | undefined {
  if (ref === undefined) {
    return undefined;
  }
  return tx.getObject(ref).content;
}

function assign(
  values: Partial<Record<ProjectionField, string>>,
  field: ProjectionField,
  value: string | undefined,
): void {
  if (value !== undefined && value.length > 0) {
    values[field] = value;
  }
}

export class ProjectionService {
  private readonly deps: ApplicationDeps;
  private readonly sessions: LaneSessionFactory;
  private readonly grants = new Map<ProjectionId, GrantEntry>();

  constructor(options: ProjectionServiceOptions) {
    this.deps = options.deps;
    this.sessions = options.sessions;
  }

  prepare(actor: unknown, input: unknown): PrivateProjectionView {
    requireActor(actor);
    const parsed = parseInput(projectionPrepareInputSchema, input);
    const now = this.deps.clock.now();
    const expiresAt = new Date(
      Date.parse(now) + parsed.expires_in_ms,
    ).toISOString();
    const commitmentId = makeCommitmentId(parsed.source_commitment_id);
    const projectionId = makeProjectionId(this.deps.ids.next("projection"));

    const entry = this.deps.store.transaction((tx) => {
      const commitment = tx.findCommitment(commitmentId);
      if (commitment === undefined) {
        throw new AppError("precondition_failed", "事务不存在");
      }
      if (
        commitment.state !== "confirmed" &&
        commitment.state !== "active" &&
        commitment.state !== "waiting"
      ) {
        throw new AppError("precondition_failed", "当前事务状态不能生成投影");
      }

      const values: Partial<Record<ProjectionField, string>> = {};
      assign(values, "title", readOptionalObject(tx, commitment.title_ref));
      assign(values, "kind", commitment.kind);
      assign(values, "due_at", commitment.due_at);
      assign(values, "due_timezone", commitment.due_timezone);
      assign(
        values,
        "next_action",
        readOptionalObject(tx, commitment.next_action_ref),
      );
      assign(
        values,
        "waiting_for",
        readOptionalObject(tx, commitment.waiting_for_ref),
      );

      const fieldPolicy = normalizeFieldPolicy(parsed.field_policy);
      const payload = buildProjectedPayload(fieldPolicy, values);
      const payloadText = canonicalProjectionText(payload);
      const payloadRef = insertBrokerObject(
        this.deps,
        tx,
        "projection_payload",
        payloadText,
        "derived-restricted",
        now,
      );
      const digestRef = insertBrokerObject(
        this.deps,
        tx,
        "projection_digest",
        digestParts([payloadText]),
        "derived-restricted",
        now,
      );

      const objectRefs = new Set<ObjectRef>();
      if (payload.fields.some((field) => field.field === "title")) {
        objectRefs.add(commitment.title_ref);
      }
      if (
        payload.fields.some((field) => field.field === "next_action") &&
        commitment.next_action_ref !== undefined
      ) {
        objectRefs.add(commitment.next_action_ref);
      }
      if (
        payload.fields.some((field) => field.field === "waiting_for") &&
        commitment.waiting_for_ref !== undefined
      ) {
        objectRefs.add(commitment.waiting_for_ref);
      }
      if (objectRefs.size === 0) {
        objectRefs.add(commitment.title_ref);
      }

      const grant: ProjectionGrant = {
        projection_id: projectionId,
        revision: 1,
        source_refs: [...objectRefs],
        field_policy: fieldPolicy,
        projected_payload_ref: payloadRef,
        payload_digest_ref: digestRef,
        canonicalization_version: PROJECTION_CANONICALIZATION_VERSION,
        purpose: "projection",
        target_provider_id: parsed.target_provider_id,
        state: "prepared",
        expires_at: expiresAt,
        created_at: now,
        updated_at: now,
      };
      tx.insertProjectionGrant({
        grant,
        source_commitment_id: commitmentId,
        source_commitment_revision: commitment.revision,
        source_object_refs: [...objectRefs],
      });
      return {
        grant,
        payload,
        snapshot: {
          commitment_id: commitmentId,
          commitment_revision: commitment.revision,
          object_refs: [...objectRefs],
        },
      } satisfies GrantEntry;
    });

    this.grants.set(projectionId, entry);
    this.deps.logger.info("projection.prepared", {
      projection_id: projectionId,
      revision: entry.grant.revision,
      count: entry.grant.field_policy.length,
    });
    return this.privateView(entry);
  }

  approve(actor: unknown, input: unknown): ProjectionGrant {
    const verifiedActor = requireActor(actor);
    const parsed = parseInput(projectionRefInputSchema, input);
    const entry = this.requireGrant(parsed.projection_id);
    const now = this.deps.clock.now();
    this.assertNotExpired(entry, now);
    if (parsed.expected_revision !== entry.grant.revision) {
      throw new AppError("revision_conflict");
    }
    if (entry.grant.state === "consumed") {
      throw new AppError("approval_consumed");
    }
    if (entry.grant.state !== "prepared") {
      throw new AppError("precondition_failed", "投影不处于待批准状态");
    }
    const next: ProjectionGrant = {
      ...entry.grant,
      state: "approved",
      approved_by: verifiedActor,
      updated_at: now,
    };
    this.persist(entry, next);
    entry.grant = next;
    this.deps.logger.info("projection.approved", {
      projection_id: entry.grant.projection_id,
      revision: entry.grant.revision,
    });
    return entry.grant;
  }

  async consume(actor: unknown, input: unknown): Promise<ConsumedProjection> {
    const verifiedActor = requireActor(actor);
    const parsed = parseInput(projectionConsumeInputSchema, input);
    const entry = this.requireGrant(parsed.projection_id);
    const now = this.deps.clock.now();
    this.assertNotExpired(entry, now);
    if (parsed.expected_revision !== entry.grant.revision) {
      throw new AppError("revision_conflict");
    }
    if (entry.grant.state === "consumed") {
      throw new AppError("approval_consumed");
    }
    if (entry.grant.state === "prepared") {
      throw new AppError("projection_required");
    }
    if (entry.grant.state !== "approved") {
      throw new AppError("precondition_failed", "投影不处于已批准状态");
    }
    if (entry.grant.approved_by === undefined) {
      throw new AppError("approval_invalidated");
    }
    if (entry.grant.approved_by.actor_id !== verifiedActor.actor_id) {
      throw new AppError("actor_mismatch");
    }
    if (entry.grant.target_provider_id !== parsed.target_provider_id) {
      throw new AppError("projection_destination_mismatch");
    }
    if (this.sessions.public_provider_id !== parsed.target_provider_id) {
      throw new AppError("projection_destination_mismatch");
    }
    this.assertUnchanged(entry);

    const session = await this.sessions.openProjection({
      projection: entry.payload,
    });
    const next: ProjectionGrant = {
      ...entry.grant,
      state: "consumed",
      target_session_id: session.session_ref,
      updated_at: now,
    };
    try {
      this.persist(entry, next);
    } catch (error) {
      // 持久化失败时关闭刚打开的会话，避免出现无法登记的一次性投影使用。
      try {
        await session.dispose();
      } catch {
        // 保留原始持久化错误。
      }
      throw error;
    }
    entry.grant = next;
    this.deps.logger.info("projection.consumed", {
      projection_id: entry.grant.projection_id,
      revision: entry.grant.revision,
      count: entry.grant.field_policy.length,
    });
    return {
      grant: entry.grant,
      session_ref: session.session_ref,
      session,
    };
  }

  revoke(actor: unknown, input: unknown): ProjectionGrant {
    requireActor(actor);
    const parsed = parseInput(projectionRefInputSchema, input);
    const entry = this.requireGrant(parsed.projection_id);
    const now = this.deps.clock.now();
    if (parsed.expected_revision !== entry.grant.revision) {
      throw new AppError("revision_conflict");
    }
    if (entry.grant.state === "consumed") {
      throw new AppError("approval_consumed");
    }
    if (entry.grant.state === "expired" || entry.grant.state === "revoked") {
      throw new AppError("precondition_failed", "投影已经不可撤销");
    }
    const next: ProjectionGrant = {
      ...entry.grant,
      state: "revoked",
      updated_at: now,
    };
    this.persist(entry, next);
    entry.grant = next;
    this.deps.logger.info("projection.revoked", {
      projection_id: entry.grant.projection_id,
      revision: entry.grant.revision,
    });
    return entry.grant;
  }

  getPrivateView(actor: unknown, input: unknown): PrivateProjectionView {
    requireActor(actor);
    const parsed = parseInput(projectionStatusInputSchema, input);
    return this.privateView(this.requireGrant(parsed.projection_id));
  }

  getSafeStatus(input: unknown): SafeProjectionStatus {
    const parsed = parseInput(projectionStatusInputSchema, input);
    const entry = this.requireGrant(parsed.projection_id);
    return {
      projection_id: entry.grant.projection_id,
      revision: entry.grant.revision,
      state: entry.grant.state,
      field_count: entry.grant.field_policy.length,
      source_count: entry.grant.source_refs.length,
      target_provider_id: entry.grant.target_provider_id,
      expires_at: entry.grant.expires_at,
      approval_required: entry.grant.state === "prepared",
    };
  }

  private privateView(entry: GrantEntry): PrivateProjectionView {
    return {
      grant: entry.grant,
      payload: entry.payload,
    };
  }

  private recordOf(
    grant: ProjectionGrant,
    snapshot: PreparationSnapshot,
  ): ProjectionGrantRecord {
    return {
      grant,
      source_commitment_id: snapshot.commitment_id,
      source_commitment_revision: snapshot.commitment_revision,
      source_object_refs: snapshot.object_refs,
    };
  }

  private persist(entry: GrantEntry, next: ProjectionGrant): void {
    const expectedRevision = entry.grant.revision;
    this.deps.store.transaction((tx) =>
      tx.updateProjectionGrant(
        this.recordOf(next, entry.snapshot),
        expectedRevision,
      ),
    );
  }

  /** 先查内存；重启后从私有库加载并重新校验正文/摘要对应关系。 */
  private requireGrant(projectionId: string): GrantEntry {
    const id = makeProjectionId(projectionId);
    const cached = this.grants.get(id);
    if (cached !== undefined) {
      return cached;
    }
    const record = this.deps.store.read((tx) => tx.findProjectionGrant(id));
    if (record === undefined) {
      throw new AppError("precondition_failed", "投影不存在");
    }
    const payloadText = this.deps.store.read((tx) =>
      tx.getObject(record.grant.projected_payload_ref).content,
    );
    const payload = parseCanonicalProjectionText(payloadText);
    const entry: GrantEntry = {
      grant: record.grant,
      payload,
      snapshot: {
        commitment_id: record.source_commitment_id,
        commitment_revision: record.source_commitment_revision,
        object_refs: record.source_object_refs,
      },
    };
    this.grants.set(id, entry);
    return entry;
  }

  private assertNotExpired(entry: GrantEntry, now: string): void {
    if (Date.parse(now) < Date.parse(entry.grant.expires_at)) {
      return;
    }
    const next: ProjectionGrant = {
      ...entry.grant,
      state: "expired",
      updated_at: now,
    };
    this.persist(entry, next);
    entry.grant = next;
    throw new AppError("projection_expired");
  }

  /**
   * 批准绑定的是准备时的来源 revision、对象版本与摘要；
   * 任一变化都拒绝消费，不尝试修复或生成新批准。
   */
  private assertUnchanged(entry: GrantEntry): void {
    this.deps.store.read((tx) => {
      const commitment = tx.findCommitment(entry.snapshot.commitment_id);
      if (
        commitment === undefined ||
        commitment.revision !== entry.snapshot.commitment_revision
      ) {
        throw new AppError("approval_invalidated");
      }
      for (const ref of entry.snapshot.object_refs) {
        this.readOrInvalidate(tx, ref);
      }
      const payloadText = this.readOrInvalidate(
        tx,
        entry.grant.projected_payload_ref,
      ).content;
      if (payloadText !== canonicalProjectionText(entry.payload)) {
        throw new AppError("approval_invalidated");
      }
      const digestText = this.readOrInvalidate(
        tx,
        entry.grant.payload_digest_ref,
      ).content;
      if (digestText !== digestParts([payloadText])) {
        throw new AppError("approval_invalidated");
      }
    });
  }

  private readOrInvalidate(
    tx: DomainTransaction,
    ref: ObjectRef,
  ): ReturnType<DomainTransaction["getObject"]> {
    try {
      return tx.getObject(ref);
    } catch (error) {
      if (isAppError(error)) {
        throw new AppError("approval_invalidated");
      }
      throw error;
    }
  }
}
