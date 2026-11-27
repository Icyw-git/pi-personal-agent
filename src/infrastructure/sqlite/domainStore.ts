/**
 * node:sqlite 私有领域存储。
 *
 * 设计要点：
 * - 每个用例的读-写-提交在同一 BEGIN IMMEDIATE 事务内，失败整体回滚。
 * - 对象正文与领域元数据同库不同表，仅用于 R1 合成测试；真实数据阶段仍需
 *   单独确定对象库、WAL/temp 与备份的 OS 边界。
 * - 容量检查与写入在同一事务内，满额返回 capacity_exceeded，不删除既有未决证据。
 */

import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { agentDelegationRecordSchema, delegationRunKey, type AgentDelegationRecord } from "../../contracts/agentDelegation.js";
import { AppError, toAppError } from "../../contracts/errors.js";
import { mobileUploadImageMimeType, type MobileUploadDraftFile, type MobileUploadDraftText, type MobileUploadRecord } from "../../contracts/mobileUploads.js";
import { mobileUploadDraftOptionsSchema } from "../../contracts/schemas.js";
import {
  DEFAULT_STORE_LIMITS,
  nextCounter,
  type ObjectRef,
  type StoreLimits,
  type TombstoneTargetKind,
} from "../../contracts/common.js";
import type {
  AccountConnection,
  ActionApproval,
  ActionPlan,
  ActionReceipt,
  DeliveryAck,
  DeliveryRecord,
  DeliveryState,
  DispatchIntent,
  EmailDraft,
  NotificationOutboxEntry,
  NotificationSourceKind,
  OutboxState,
} from "../../contracts/action.js";
import type {
  ApprovalChallenge,
  DevicePairing,
  WebAuthnLoginChallenge,
  WebAuthnRegistrationChallenge,
} from "../../contracts/device.js";
import type {
  ActivityRecord,
  AutomationOccurrence,
  AutomationPolicy,
  CaptureRequestRecord,
  Commitment,
  DeviceRegistration,
  InboxItem,
  NewObject,
  PersonalFact,
  ProposalStepState,
  SearchDoc,
  SearchEntityKind,
  StoredObject,
  Suggestion,
  SuggestionPrompt,
  SuggestionPromptRun,
  SuppressionTombstone,
} from "../../contracts/entities.js";
import type { FeishuReceipt } from "../../contracts/feishu.js";
import type { FeishuEventReceipt } from "../../contracts/feishuEvent.js";
import type {
  MobileAgentArtifactRecord,
  MobileAgentHandoffRecord,
  MobileAgentRequestRecord,
  MobileAgentSessionCheckpointRecord,
  MobileAgentWorkItemRecord,
} from "../../contracts/mobile.js";
import type {
  ObservationFailureRecord,
  ObservationReceipt,
  ObservationScopeKind,
} from "../../contracts/observation.js";
import { INBOUND_FAILURE_BULK_RECOVERY_LIMIT } from "../../contracts/observation.js";
import { IMPROVEMENT_MAX_WORKSPACE_BYTES } from "../../contracts/improvement.js";
import type { CredentialMetadata } from "../../contracts/credential.js";
import type {
  CourseSubmissionDispatch,
  CourseSubmissionAcknowledgment,
  CourseSubmissionPlan,
  CourseUploadDispatch,
  CourseUploadPlan,
} from "../../contracts/course.js";
import type {
  SocialReactDispatch,
  SocialReactPlan,
} from "../../contracts/social.js";
import type {
  MessageSendDispatch,
  MessageSendPlan,
} from "../../contracts/message.js";
import type {
  ApprovalChallengeId,
  ApprovalId,
  AutomationId,
  CommitmentId,
  CourseSubmissionDispatchId,
  CourseUploadDispatchId,
  CredentialId,
  DeliveryId,
  DeviceId,
  DraftId,
  FactId,
  InboxItemId,
  IntentId,
  OutboxId,
  PairingId,
  PlanId,
  ProjectionId,
  SubmissionPlanId,
  SuggestionId,
  UploadPlanId,
  WorkItemId,
} from "../../contracts/ids.js";
import type { Clock } from "../../ports/clock.js";
import type { DomainStore, DomainTransaction } from "../../ports/domainStore.js";
import type { SafeLogger } from "../../ports/logger.js";
import type { ProjectionGrantRecord } from "../../contracts/lane.js";
import type { ResourceActivationRecord } from "../../contracts/resources.js";
import type { CloudDraft } from "../../contracts/cloudDraft.js";
import type { CloudDraftCreateRecord } from "../../contracts/cloudDraftCreate.js";
import { migrateDomainDatabase } from "./migrations.js";
import {
  mapAccountRow,
  mapActionPlanRow,
  mapActivityRow,
  mapApprovalChallengeRow,
  mapWebAuthnLoginChallengeRow,
  mapWebAuthnRegistrationChallengeRow,
  mapApprovalRow,
  mapAutomationOccurrenceRow,
  mapAutomationPolicyRow,
  mapCommitmentRow,
  mapCourseSubmissionDispatchRow,
  mapCourseSubmissionPlanRow,
  mapCourseUploadDispatchRow,
  mapCourseUploadPlanRow,
  mapCredentialRow,
  mapDeliveryAckRow,
  mapDeliveryRow,
  mapDeviceRow,
  mapEmailDraftRow,
  mapCloudDraftRow,
  mapCloudDraftCreatePlanRow,
  mapFactRow,
  mapFeishuEventRow,
  mapFeishuReceiptRow,
  mapInboxItemRow,
  mapIntentRow,
  mapObjectRow,
  mapObservationFailureRow,
  mapObservationReceiptRow,
  mapOutboxRow,
  mapPairingRow,
  mapProjectionGrantRow,
  mapReceiptRow,
  mapResourceActivationRow,
  mapSearchDocRow,
  mapMessageSendDispatchRow,
  mapMessageSendPlanRow,
  mapMobileAgentRequestRow,
  mapMobileAgentSessionCheckpointRow,
  mapMobileAgentWorkItemRow,
  mapMobileAgentHandoffRow,
  mapMobileAgentArtifactRow,
  mapMobileUploadRow,
  readNullableString,
  readNumber,
  readJsonField,
  readString,
  mapSocialReactDispatchRow,
  mapSocialReactPlanRow,
  mapSuggestionRow,
  mapSuggestionPromptRow,
  mapSuggestionPromptRunRow,
  mapTombstoneRow,
  type Row,
} from "./rows.js";

type BindValue = string | number | null;

function nullable(value: string | number | undefined): BindValue {
  return value === undefined ? null : value;
}

function json(value: unknown): string {
  return JSON.stringify(value);
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed/u.test(error.message);
}

/**
 * Inbox 外部键：账户 + 连接器 + 来源对象。
 *
 * 连接器只在入站观察时存在；本地录入与历史行保持旧的“账户 + 来源”键，
 * 因此新写入不会与旧键相遇，其他连接器也不会复用同一账户的同名对象。
 * 标识符在契约层已拒绝控制字符，`\u0000` 不会出现在任一段内。
 */
function inboxExternalKey(
  accountId: string,
  connectorId: string | undefined,
  sourceId: string,
): string {
  return connectorId === undefined
    ? `${accountId}\u0000${sourceId}`
    : `${accountId}\u0000${connectorId}\u0000${sourceId}`;
}

function assertLimits(limits: StoreLimits): void {
  const numeric: readonly (keyof StoreLimits)[] = [
    "maxContentBytes",
    "maxInboxItems",
    "maxCommitments",
    "maxFacts",
    "maxObjects",
    "maxObjectTotalBytes",
    "maxSearchResults",
    "maxActivityRows",
    "maxActionPlans",
    "maxEmailDrafts",
    "maxCourseUploadPlans",
    "maxCourseUploadDispatches",
    "maxCourseSubmissionPlans",
    "maxCourseSubmissionDispatches",
    "maxCredentials",
    "maxApprovals",
    "maxActionReceipts",
    "maxOutboxEntries",
    "maxDeliveries",
    "maxDeliveryAcks",
    "maxDevices",
    "maxDevicePairings",
    "maxApprovalChallenges",
    "maxAutomationPolicies",
    "maxAutomationOccurrences",
    "maxSuggestions",
    "maxProjectionGrants",
    "maxFeishuMessages",
    "maxObservationReceipts",
    "maxObservationFailures",
  ];
  for (const key of numeric) {
    const value = limits[key];
    if (!Number.isInteger(value) || value < 1) {
      throw new AppError("internal_error", "存储容量配置无效");
    }
  }
}

class SqliteTransaction implements DomainTransaction {
  constructor(
    private readonly db: DatabaseSync,
    private readonly limits: StoreLimits,
    private readonly writable: boolean,
  ) {}

  private assertWritable(): void {
    if (!this.writable) {
      throw new AppError("internal_error", "只读事务不允许写入");
    }
  }

  insertObject(
    object: NewObject,
    now: string,
    maxContentBytes = this.limits.maxContentBytes,
  ): StoredObject {
    this.assertWritable();
    const contentBytes = Buffer.byteLength(object.content, "utf8");
    if (contentBytes === 0) {
      throw new AppError("invalid_request", "内容不能为空");
    }
    if (contentBytes > maxContentBytes) {
      throw new AppError("payload_too_large", "内容超过允许大小");
    }
    if (this.countObjects() >= this.limits.maxObjects) {
      throw new AppError("capacity_exceeded", "对象数量已满，未执行本次写入");
    }
    if (this.totalObjectBytes() + contentBytes > this.limits.maxObjectTotalBytes) {
      throw new AppError("capacity_exceeded", "对象存储容量已满，未执行本次写入");
    }

    this.db
      .prepare(
        `INSERT INTO objects
          (object_id, object_kind, sensitivity, generation, revision, content, content_bytes, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)`,
      )
      .run(
        object.object_id,
        object.object_kind,
        object.sensitivity,
        object.generation,
        object.content,
        contentBytes,
        now,
        now,
      );

    return {
      ref: {
        object_id: object.object_id,
        owner: "private-broker",
        object_kind: object.object_kind,
        generation: object.generation,
        object_revision: 1,
        sensitivity: object.sensitivity,
      },
      content: object.content,
      content_bytes: contentBytes,
      created_at: now,
      updated_at: now,
    };
  }

  getObject(ref: ObjectRef): StoredObject {
    const row = this.db
      .prepare("SELECT * FROM objects WHERE object_id = ?")
      .get(ref.object_id) as Row | undefined;
    if (row === undefined) {
      throw new AppError("precondition_failed", "引用的内容已删除");
    }
    const stored = mapObjectRow(row);
    if (
      stored.ref.object_kind !== ref.object_kind ||
      stored.ref.generation !== ref.generation ||
      stored.ref.object_revision !== ref.object_revision ||
      stored.ref.sensitivity !== ref.sensitivity
    ) {
      throw new AppError("object_version_conflict", "对象版本已变化");
    }
    return stored;
  }

  replaceObject(ref: ObjectRef, content: string, now: string): StoredObject {
    this.assertWritable();
    const existing = this.getObject(ref);
    const contentBytes = Buffer.byteLength(content, "utf8");
    if (contentBytes === 0) {
      throw new AppError("invalid_request", "内容不能为空");
    }
    if (contentBytes > this.limits.maxContentBytes) {
      throw new AppError("payload_too_large", "内容超过允许大小");
    }
    const newTotal =
      this.totalObjectBytes() - existing.content_bytes + contentBytes;
    if (newTotal > this.limits.maxObjectTotalBytes) {
      throw new AppError("capacity_exceeded", "对象存储容量已满，未执行本次写入");
    }

    const nextRevision = nextCounter(existing.ref.object_revision, "object_revision");
    const result = this.db
      .prepare(
        `UPDATE objects
         SET content = ?, content_bytes = ?, revision = ?, updated_at = ?
         WHERE object_id = ? AND revision = ? AND generation = ?`,
      )
      .run(
        content,
        contentBytes,
        nextRevision,
        now,
        ref.object_id,
        ref.object_revision,
        ref.generation,
      );
    if (result.changes === 0) {
      throw new AppError("object_version_conflict", "对象版本已变化");
    }

    return {
      ref: { ...existing.ref, object_revision: nextRevision },
      content,
      content_bytes: contentBytes,
      created_at: existing.created_at,
      updated_at: now,
    };
  }

  deleteObject(ref: ObjectRef): "deleted" | "absent" {
    this.assertWritable();
    const row = this.db
      .prepare("SELECT * FROM objects WHERE object_id = ?")
      .get(ref.object_id) as Row | undefined;
    if (row === undefined) {
      return "absent";
    }
    const stored = mapObjectRow(row);
    if (
      stored.ref.object_kind !== ref.object_kind ||
      stored.ref.generation !== ref.generation ||
      stored.ref.object_revision !== ref.object_revision
    ) {
      throw new AppError("object_version_conflict", "对象版本已变化，拒绝按旧引用删除");
    }
    this.db.prepare("DELETE FROM objects WHERE object_id = ?").run(ref.object_id);
    return "deleted";
  }

  countObjects(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM objects").get() as Row;
    return Number(row.count);
  }

  totalObjectBytes(): number {
    const row = this.db
      .prepare("SELECT COALESCE(SUM(content_bytes), 0) AS total FROM objects")
      .get() as Row;
    return Number(row.total);
  }

  findInboxItem(inboxItemId: InboxItemId): InboxItem | undefined {
    const row = this.db
      .prepare("SELECT * FROM inbox_items WHERE inbox_item_id = ?")
      .get(inboxItemId) as Row | undefined;
    return row === undefined ? undefined : mapInboxItemRow(row);
  }

  findInboxItemByExternalKey(
    accountId: string,
    sourceId: string,
    connectorId?: string | undefined,
  ): InboxItem | undefined {
    const row = this.db
      .prepare("SELECT * FROM inbox_items WHERE external_key = ?")
      .get(inboxExternalKey(accountId, connectorId, sourceId)) as Row | undefined;
    return row === undefined ? undefined : mapInboxItemRow(row);
  }

  listInboxItems(): readonly InboxItem[] {
    const rows = this.db
      .prepare("SELECT * FROM inbox_items ORDER BY received_at ASC, inbox_item_id ASC")
      .all() as Row[];
    return rows.map(mapInboxItemRow);
  }

  insertInboxItem(item: InboxItem): void {
    this.assertWritable();
    if (this.countInboxItems() >= this.limits.maxInboxItems) {
      throw new AppError("capacity_exceeded", "收集箱已满，未执行本次写入");
    }
    const externalKey =
      item.account_id === undefined
        ? null
        : inboxExternalKey(
            item.account_id,
            item.source.connector_id,
            item.source.source_id,
          );
    try {
      this.db
        .prepare(
          `INSERT INTO inbox_items
            (inbox_item_id, revision, generation, account_id, source_json, content_ref_json,
             content_revision, sensitivity, source_trust, purposes_json, state,
             linked_commitment_ids_json, parse_error_code, received_at, updated_at, external_key)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          item.inbox_item_id,
          item.revision,
          item.generation,
          nullable(item.account_id),
          json(item.source),
          json(item.content_ref),
          item.content_revision,
          item.sensitivity,
          item.source_trust,
          json(item.purposes),
          item.state,
          json(item.linked_commitment_ids),
          nullable(item.parse_error_code),
          item.received_at,
          item.updated_at,
          externalKey,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("revision_conflict", "同一外部来源已经存在");
      }
      throw error;
    }
  }

  updateInboxItem(item: InboxItem, expectedRevision: number): void {
    this.assertWritable();
    const externalKey =
      item.account_id === undefined
        ? null
        : inboxExternalKey(
            item.account_id,
            item.source.connector_id,
            item.source.source_id,
          );
    const result = this.db
      .prepare(
        `UPDATE inbox_items
         SET revision = ?, generation = ?, account_id = ?, source_json = ?, content_ref_json = ?,
             content_revision = ?, sensitivity = ?, source_trust = ?, purposes_json = ?,
             state = ?, linked_commitment_ids_json = ?, parse_error_code = ?,
             received_at = ?, updated_at = ?, external_key = ?
         WHERE inbox_item_id = ? AND revision = ?`,
      )
      .run(
        item.revision,
        item.generation,
        nullable(item.account_id),
        json(item.source),
        json(item.content_ref),
        item.content_revision,
        item.sensitivity,
        item.source_trust,
        json(item.purposes),
        item.state,
        json(item.linked_commitment_ids),
        nullable(item.parse_error_code),
        item.received_at,
        item.updated_at,
        externalKey,
        item.inbox_item_id,
        expectedRevision,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "收集项已变化，未执行本次写入");
    }
  }

  deleteInboxItem(inboxItemId: InboxItemId): void {
    this.assertWritable();
    this.db.prepare("DELETE FROM inbox_items WHERE inbox_item_id = ?").run(inboxItemId);
  }

  countInboxItems(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM inbox_items").get() as Row;
    return Number(row.count);
  }

  findCaptureRequest(requestId: string): CaptureRequestRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM capture_requests WHERE request_id = ?")
      .get(requestId) as Row | undefined;
    if (row === undefined) {
      return undefined;
    }
    return {
      request_id: String(row.request_id),
      input_digest: String(row.input_digest),
      inbox_item_id: String(row.inbox_item_id) as InboxItemId,
      created_at: String(row.created_at),
    };
  }

  insertCaptureRequest(record: CaptureRequestRecord): void {
    this.assertWritable();
    try {
      this.db
        .prepare(
          "INSERT INTO capture_requests(request_id, input_digest, inbox_item_id, created_at) VALUES (?, ?, ?, ?)",
        )
        .run(
          record.request_id,
          record.input_digest,
          record.inbox_item_id,
          record.created_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("request_id_conflict", "请求标识已被不同输入使用");
      }
      throw error;
    }
  }

  findCommitment(commitmentId: CommitmentId): Commitment | undefined {
    const row = this.db
      .prepare("SELECT * FROM commitments WHERE commitment_id = ?")
      .get(commitmentId) as Row | undefined;
    return row === undefined ? undefined : mapCommitmentRow(row);
  }

  listCommitments(): readonly Commitment[] {
    const rows = this.db
      .prepare("SELECT * FROM commitments ORDER BY created_at ASC, commitment_id ASC")
      .all() as Row[];
    return rows.map(mapCommitmentRow);
  }

  insertCommitment(commitment: Commitment): void {
    this.assertWritable();
    if (this.countCommitments() >= this.limits.maxCommitments) {
      throw new AppError("capacity_exceeded", "事务数量已满，未执行本次写入");
    }
    this.db
      .prepare(
        `INSERT INTO commitments
          (commitment_id, revision, generation, title_ref_json, kind, state, account_ids_json,
           source_refs_json, project_ref_json, due_at, due_timezone, due_confirmation,
           next_action_ref_json, waiting_for_ref_json, follow_up_at, completion_evidence_json,
           linked_inbox_item_ids_json, field_origins_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        commitment.commitment_id,
        commitment.revision,
        commitment.generation,
        json(commitment.title_ref),
        commitment.kind,
        commitment.state,
        json(commitment.account_ids),
        json(commitment.source_refs),
        commitment.project_or_course_ref === undefined
          ? null
          : json(commitment.project_or_course_ref),
        nullable(commitment.due_at),
        nullable(commitment.due_timezone),
        commitment.due_confirmation,
        commitment.next_action_ref === undefined ? null : json(commitment.next_action_ref),
        commitment.waiting_for_ref === undefined ? null : json(commitment.waiting_for_ref),
        nullable(commitment.follow_up_at),
        commitment.completion_evidence === undefined
          ? null
          : json(commitment.completion_evidence),
        json(commitment.linked_inbox_item_ids),
        json(commitment.field_origins),
        commitment.created_at,
        commitment.updated_at,
      );
  }

  updateCommitment(commitment: Commitment, expectedRevision: number): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE commitments
         SET revision = ?, generation = ?, title_ref_json = ?, kind = ?, state = ?,
             account_ids_json = ?, source_refs_json = ?, project_ref_json = ?,
             due_at = ?, due_timezone = ?, due_confirmation = ?, next_action_ref_json = ?,
             waiting_for_ref_json = ?, follow_up_at = ?, completion_evidence_json = ?,
             linked_inbox_item_ids_json = ?, field_origins_json = ?, created_at = ?, updated_at = ?
         WHERE commitment_id = ? AND revision = ?`,
      )
      .run(
        commitment.revision,
        commitment.generation,
        json(commitment.title_ref),
        commitment.kind,
        commitment.state,
        json(commitment.account_ids),
        json(commitment.source_refs),
        commitment.project_or_course_ref === undefined
          ? null
          : json(commitment.project_or_course_ref),
        nullable(commitment.due_at),
        nullable(commitment.due_timezone),
        commitment.due_confirmation,
        commitment.next_action_ref === undefined ? null : json(commitment.next_action_ref),
        commitment.waiting_for_ref === undefined ? null : json(commitment.waiting_for_ref),
        nullable(commitment.follow_up_at),
        commitment.completion_evidence === undefined
          ? null
          : json(commitment.completion_evidence),
        json(commitment.linked_inbox_item_ids),
        json(commitment.field_origins),
        commitment.created_at,
        commitment.updated_at,
        commitment.commitment_id,
        expectedRevision,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "事务已变化，未执行本次写入");
    }
  }

  deleteCommitment(commitmentId: CommitmentId): void {
    this.assertWritable();
    this.db.prepare("DELETE FROM commitments WHERE commitment_id = ?").run(commitmentId);
  }

  countCommitments(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM commitments").get() as Row;
    return Number(row.count);
  }

  findFact(factId: FactId): PersonalFact | undefined {
    const row = this.db
      .prepare("SELECT * FROM facts WHERE fact_id = ?")
      .get(factId) as Row | undefined;
    return row === undefined ? undefined : mapFactRow(row);
  }

  listFacts(): readonly PersonalFact[] {
    const rows = this.db
      .prepare("SELECT * FROM facts ORDER BY observed_at ASC, fact_id ASC")
      .all() as Row[];
    return rows.map(mapFactRow);
  }

  insertFact(fact: PersonalFact): void {
    this.assertWritable();
    if (this.countFacts() >= this.limits.maxFacts) {
      throw new AppError("capacity_exceeded", "事实数量已满，未执行本次写入");
    }
    this.db
      .prepare(
        `INSERT INTO facts
          (fact_id, revision, generation, kind, value_ref_json, explicitness, state,
           sensitivity, source_trust, account_id, scope_json, allowed_purposes_json,
           source_refs_json, observed_at, confirmed_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        fact.fact_id,
        fact.revision,
        fact.generation,
        fact.kind,
        json(fact.value_ref),
        fact.explicitness,
        fact.state,
        fact.sensitivity,
        fact.source_trust,
        nullable(fact.account_id),
        json(fact.scope),
        json(fact.allowed_purposes),
        json(fact.source_refs),
        fact.observed_at,
        nullable(fact.confirmed_at),
        nullable(fact.expires_at),
      );
  }

  updateFact(fact: PersonalFact, expectedRevision: number): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE facts
         SET revision = ?, generation = ?, kind = ?, value_ref_json = ?, explicitness = ?,
             state = ?, sensitivity = ?, source_trust = ?, account_id = ?, scope_json = ?,
             allowed_purposes_json = ?, source_refs_json = ?, observed_at = ?,
             confirmed_at = ?, expires_at = ?
         WHERE fact_id = ? AND revision = ?`,
      )
      .run(
        fact.revision,
        fact.generation,
        fact.kind,
        json(fact.value_ref),
        fact.explicitness,
        fact.state,
        fact.sensitivity,
        fact.source_trust,
        nullable(fact.account_id),
        json(fact.scope),
        json(fact.allowed_purposes),
        json(fact.source_refs),
        fact.observed_at,
        nullable(fact.confirmed_at),
        nullable(fact.expires_at),
        fact.fact_id,
        expectedRevision,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "事实已变化，未执行本次写入");
    }
  }

  countFacts(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM facts").get() as Row;
    return Number(row.count);
  }

  insertTombstone(tombstone: SuppressionTombstone): void {
    this.assertWritable();
    this.db
      .prepare(
        `INSERT INTO tombstones
          (tombstone_id, target_kind, target_id, target_generation, minimum_source_revision,
           consent_version, mode, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        tombstone.tombstone_id,
        tombstone.target_kind,
        tombstone.target_id,
        tombstone.target_generation,
        tombstone.minimum_source_revision,
        tombstone.consent_version,
        tombstone.mode,
        tombstone.created_at,
      );
  }

  listTombstonesFor(
    targetKind: TombstoneTargetKind,
    targetId: string,
  ): readonly SuppressionTombstone[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM tombstones WHERE target_kind = ? AND target_id = ? ORDER BY created_at ASC",
      )
      .all(targetKind, targetId) as Row[];
    return rows.map(mapTombstoneRow);
  }

  listTombstones(): readonly SuppressionTombstone[] {
    const rows = this.db
      .prepare("SELECT * FROM tombstones ORDER BY created_at ASC, tombstone_id ASC")
      .all() as Row[];
    return rows.map(mapTombstoneRow);
  }

  replaceSearchIndex(docs: readonly SearchDoc[]): void {
    this.assertWritable();
    this.db.prepare("DELETE FROM search_docs").run();
    const statement = this.db.prepare(
      `INSERT INTO search_docs(entity_kind, entity_id, revision, generation, text)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (const doc of docs) {
      statement.run(doc.entity_kind, doc.entity_id, doc.revision, doc.generation, doc.text);
    }
  }

  searchDocs(query: string, limit: number, excludedFacts: readonly string[] = []): readonly SearchDoc[] {
    const trimmed = query.trim();
    if (trimmed.length === 0) {
      return [];
    }
    const escaped = trimmed.replace(/[\\%_]/gu, (character) => `\\${character}`);
    const safeLimit = Math.max(1, Math.min(limit, this.limits.maxSearchResults));
    const rows = this.db
      .prepare(
        `SELECT * FROM search_docs WHERE text LIKE ? ESCAPE '\\'
           AND (entity_kind <> 'fact' OR entity_id NOT IN (SELECT value FROM json_each(?)))
           ORDER BY entity_kind ASC, entity_id ASC LIMIT ?`,
      )
      .all(`%${escaped}%`, JSON.stringify(excludedFacts), safeLimit) as Row[];
    return rows.map(mapSearchDocRow);
  }

  deleteSearchDoc(entityKind: SearchEntityKind, entityId: string): void {
    this.assertWritable();
    this.db
      .prepare("DELETE FROM search_docs WHERE entity_kind = ? AND entity_id = ?")
      .run(entityKind, entityId);
  }

  findImprovementWorkspace(requestId: string): string | undefined {
    const row = this.db
      .prepare(
        "SELECT record_json FROM improvement_workspaces WHERE request_id = ?",
      )
      .get(requestId) as Row | undefined;
    return row === undefined ? undefined : String(row.record_json);
  }

  saveImprovementWorkspace(
    requestId: string,
    recordJson: string,
    updatedAt: string,
  ): void {
    this.assertWritable();
    if (
      Buffer.byteLength(recordJson, "utf8") >
      IMPROVEMENT_MAX_WORKSPACE_BYTES
    ) {
      throw new AppError("payload_too_large", "改进工作区超过允许大小");
    }
    this.db
      .prepare(
        `INSERT INTO improvement_workspaces(request_id, record_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(request_id) DO UPDATE SET
           record_json = excluded.record_json,
           updated_at = excluded.updated_at`,
      )
      .run(requestId, recordJson, updatedAt);
  }

  listHealthImprovementIncidents(): readonly string[] {
    const rows = this.db
      .prepare(
        `SELECT record_json FROM health_improvement_incidents
         ORDER BY signal_key ASC, revision ASC`,
      )
      .all() as Row[];
    return rows.map((row) => String(row.record_json));
  }

  findLatestHealthImprovementIncident(signalKey: string): string | undefined {
    const row = this.db
      .prepare(
        `SELECT record_json FROM health_improvement_incidents
         WHERE signal_key = ? ORDER BY revision DESC LIMIT 1`,
      )
      .get(signalKey) as Row | undefined;
    return row === undefined ? undefined : String(row.record_json);
  }

  findHealthImprovementIncident(incidentId: string): string | undefined {
    const row = this.db
      .prepare(
        `SELECT record_json FROM health_improvement_incidents
         WHERE incident_id = ?`,
      )
      .get(incidentId) as Row | undefined;
    return row === undefined ? undefined : String(row.record_json);
  }

  insertHealthImprovementIncident(
    incidentId: string,
    signalKey: string,
    revision: number,
    recordJson: string,
    updatedAt: string,
  ): void {
    this.assertWritable();
    try {
      this.db
        .prepare(
          `INSERT INTO health_improvement_incidents
            (incident_id, signal_key, revision, record_json, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(incidentId, signalKey, revision, recordJson, updatedAt);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("revision_conflict", "健康改进事件已存在");
      }
      throw toAppError(error);
    }
  }

  updateHealthImprovementIncident(
    incidentId: string,
    recordJson: string,
    expectedRevision: number,
    updatedAt: string,
  ): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE health_improvement_incidents
         SET record_json = ?, updated_at = ?
         WHERE incident_id = ? AND revision = ?`,
      )
      .run(recordJson, updatedAt, incidentId, expectedRevision);
    if (result.changes !== 1) {
      throw new AppError("revision_conflict", "健康改进事件已变化");
    }
  }

  listWorkspacePatches(): readonly string[] {
    const rows = this.db
      .prepare("SELECT record_json FROM workspace_patch_batches ORDER BY batch_id")
      .all() as Row[];
    return rows.map((row) => String(row.record_json));
  }

  saveWorkspacePatch(
    batchId: string,
    recordJson: string,
    updatedAt: string,
  ): void {
    this.assertWritable();
    this.db
      .prepare(
        `INSERT INTO workspace_patch_batches(batch_id, record_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(batch_id) DO UPDATE SET
           record_json = excluded.record_json,
           updated_at = excluded.updated_at`,
      )
      .run(batchId, recordJson, updatedAt);
  }

  listExtensionChanges(): readonly string[] {
    const rows = this.db
      .prepare("SELECT record_json FROM extension_changes ORDER BY change_id")
      .all() as Row[];
    return rows.map((row) => String(row.record_json));
  }

  saveExtensionChange(
    changeId: string,
    recordJson: string,
    updatedAt: string,
  ): void {
    this.assertWritable();
    this.db
      .prepare(
        `INSERT INTO extension_changes(change_id, record_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(change_id) DO UPDATE SET
           record_json = excluded.record_json,
           updated_at = excluded.updated_at`,
      )
      .run(changeId, recordJson, updatedAt);
  }

  listExtensionAcceptances(): readonly string[] {
    const rows = this.db
      .prepare("SELECT record_json FROM extension_acceptances ORDER BY slot_id")
      .all() as Row[];
    return rows.map((row) => String(row.record_json));
  }

  saveExtensionAcceptance(
    slotId: string,
    recordJson: string,
    updatedAt: string,
  ): void {
    this.assertWritable();
    this.db
      .prepare(
        `INSERT INTO extension_acceptances(slot_id, record_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(slot_id) DO UPDATE SET
           record_json = excluded.record_json,
           updated_at = excluded.updated_at`,
      )
      .run(slotId, recordJson, updatedAt);
  }

  listExtensionSlots(): readonly string[] {
    const rows = this.db
      .prepare("SELECT record_json FROM extension_slots ORDER BY slot_id")
      .all() as Row[];
    return rows.map((row) => String(row.record_json));
  }

  saveExtensionSlot(
    slotId: string,
    recordJson: string,
    generation: number,
    expectedRevision: number,
    updatedAt: string,
  ): void {
    this.assertWritable();
    const revision = expectedRevision + 1;
    if (expectedRevision === 0) {
      // 首次写入：generation 必须是 1（先落 intent 再切快照）。
      if (generation !== 1) {
        throw new AppError("internal_error", "扩展槽位初始 generation 无效");
      }
      this.db
        .prepare(
          `INSERT INTO extension_slots(slot_id, record_json, generation, revision, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(slotId, recordJson, generation, revision, updatedAt);
      return;
    }
    // CAS 使用独立 revision 列：停用、结算与任务固定不改变 generation，
    // 只用 generation 比较会让旧实例覆盖整行。
    const result = this.db
      .prepare(
        `UPDATE extension_slots
            SET record_json = ?, generation = ?, revision = ?, updated_at = ?
          WHERE slot_id = ? AND revision = ?`,
      )
      .run(
        recordJson,
        generation,
        revision,
        updatedAt,
        slotId,
        expectedRevision,
      );
    if (result.changes !== 1) {
      throw new AppError("revision_conflict", "扩展槽位状态已变化，未执行本次写入");
    }
  }

  appendActivity(record: ActivityRecord, maxRows: number): void {
    this.assertWritable();
    this.db
      .prepare(
        `INSERT INTO activity(event_id, occurred_at, event_code, target_kind, target_id, revision, generation)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.event_id,
        record.occurred_at,
        record.event_code,
        record.target_kind,
        record.target_id,
        record.revision,
        record.generation,
      );
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM activity").get() as Row;
    const excess = Number(row.count) - maxRows;
    if (excess > 0) {
      this.db
        .prepare(
          "DELETE FROM activity WHERE rowid IN (SELECT rowid FROM activity ORDER BY rowid ASC LIMIT ?)",
        )
        .run(excess);
    }
  }

  listActivity(limit: number): readonly ActivityRecord[] {
    const safeLimit = Math.max(1, Math.min(limit, 10_000));
    const rows = this.db
      .prepare("SELECT * FROM activity ORDER BY rowid ASC LIMIT ?")
      .all(safeLimit) as Row[];
    return rows.map(mapActivityRow);
  }

  findAccount(accountId: string): AccountConnection | undefined {
    const row = this.db
      .prepare("SELECT * FROM accounts WHERE account_id = ?")
      .get(accountId) as Row | undefined;
    return row === undefined ? undefined : mapAccountRow(row);
  }

  listAccounts(): readonly AccountConnection[] {
    const rows = this.db
      .prepare("SELECT * FROM accounts ORDER BY created_at ASC, account_id ASC")
      .all() as Row[];
    return rows.map(mapAccountRow);
  }

  insertAccount(account: AccountConnection): void {
    this.assertWritable();
    this.db
      .prepare(
        `INSERT INTO accounts
          (account_id, revision, generation, service, connector_id, subject_ref_json,
           subject_fingerprint_ref_json, state, scopes_json, consent_version,
           last_verified_at, health, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        account.account_id,
        account.revision,
        account.generation,
        account.service,
        account.connector_id,
        json(account.subject_ref),
        json(account.subject_fingerprint_ref),
        account.state,
        json(account.scopes),
        account.consent_version,
        nullable(account.last_verified_at),
        account.health,
        account.created_at,
        account.updated_at,
      );
  }

  updateAccount(account: AccountConnection, expectedRevision: number): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE accounts
         SET revision = ?, generation = ?, service = ?, connector_id = ?,
             subject_ref_json = ?, subject_fingerprint_ref_json = ?, state = ?,
             scopes_json = ?, consent_version = ?, last_verified_at = ?, health = ?,
             created_at = ?, updated_at = ?
         WHERE account_id = ? AND revision = ?`,
      )
      .run(
        account.revision,
        account.generation,
        account.service,
        account.connector_id,
        json(account.subject_ref),
        json(account.subject_fingerprint_ref),
        account.state,
        json(account.scopes),
        account.consent_version,
        nullable(account.last_verified_at),
        account.health,
        account.created_at,
        account.updated_at,
        account.account_id,
        expectedRevision,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "账户已变化，未执行本次写入");
    }
  }

  findCredential(credentialId: CredentialId): CredentialMetadata | undefined {
    const row = this.db
      .prepare("SELECT * FROM credential_metadata WHERE credential_id = ?")
      .get(credentialId) as Row | undefined;
    return row === undefined ? undefined : mapCredentialRow(row);
  }

  findCredentialByBinding(
    accountId: string,
    connectorId: string,
    kind: string,
  ): CredentialMetadata | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM credential_metadata
         WHERE account_id = ? AND connector_id = ? AND kind = ?`,
      )
      .get(accountId, connectorId, kind) as Row | undefined;
    return row === undefined ? undefined : mapCredentialRow(row);
  }

  listCredentials(accountId?: string): readonly CredentialMetadata[] {
    const rows =
      accountId === undefined
        ? (this.db
            .prepare(
              "SELECT * FROM credential_metadata ORDER BY created_at ASC, credential_id ASC",
            )
            .all() as Row[])
        : (this.db
            .prepare(
              `SELECT * FROM credential_metadata WHERE account_id = ?
               ORDER BY created_at ASC, credential_id ASC`,
            )
            .all(accountId) as Row[]);
    return rows.map(mapCredentialRow);
  }

  insertCredential(metadata: CredentialMetadata): void {
    this.assertWritable();
    if (this.countCredentials() >= this.limits.maxCredentials) {
      throw new AppError("capacity_exceeded", "凭据元数据已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO credential_metadata
            (credential_id, account_id, connector_id, kind, scopes_json,
             created_at, updated_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          metadata.credential_id,
          metadata.account_id,
          metadata.connector_id,
          metadata.kind,
          json(metadata.scopes),
          metadata.created_at,
          metadata.updated_at,
          nullable(metadata.expires_at),
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError(
          "precondition_failed",
          "同一账户与连接器已有同类凭据，未执行本次写入",
        );
      }
      throw toAppError(error);
    }
  }

  updateCredential(metadata: CredentialMetadata): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE credential_metadata
         SET account_id = ?, connector_id = ?, kind = ?, scopes_json = ?,
             created_at = ?, updated_at = ?, expires_at = ?
         WHERE credential_id = ?`,
      )
      .run(
        metadata.account_id,
        metadata.connector_id,
        metadata.kind,
        json(metadata.scopes),
        metadata.created_at,
        metadata.updated_at,
        nullable(metadata.expires_at),
        metadata.credential_id,
      );
    if (result.changes === 0) {
      throw new AppError("precondition_failed", "凭据元数据不存在，未执行本次写入");
    }
  }

  deleteCredential(credentialId: CredentialId): void {
    this.assertWritable();
    this.db
      .prepare("DELETE FROM credential_metadata WHERE credential_id = ?")
      .run(credentialId);
  }

  countCredentials(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM credential_metadata")
      .get() as Row;
    return Number(row.count);
  }

  findResourceActivation(
    kind: ResourceActivationRecord["kind"],
    resourceId: string,
  ): ResourceActivationRecord | undefined {
    const row = this.db
      .prepare(
        "SELECT * FROM resource_activations WHERE kind = ? AND resource_id = ?",
      )
      .get(kind, resourceId) as Row | undefined;
    return row === undefined ? undefined : mapResourceActivationRow(row);
  }

  listResourceActivations(): readonly ResourceActivationRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM resource_activations ORDER BY kind, resource_id")
      .all() as Row[];
    return rows.map(mapResourceActivationRow);
  }

  saveResourceActivation(
    record: ResourceActivationRecord,
    expectedGeneration: number,
  ): void {
    this.assertWritable();
    if (record.generation !== expectedGeneration + 1) {
      throw new AppError("internal_error", "激活 generation 不连续");
    }
    if (expectedGeneration === 0) {
      this.db
        .prepare(
          `INSERT INTO resource_activations
            (kind, resource_id, version, content_digest, state, generation,
             approved_by, approved_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          record.kind,
          record.resource_id,
          record.version,
          record.content_digest,
          record.state,
          record.generation,
          record.approved_by,
          record.approved_at,
          record.updated_at,
        );
      return;
    }
    const result = this.db
      .prepare(
        `UPDATE resource_activations
            SET version = ?, content_digest = ?, state = ?, generation = ?,
                approved_by = ?, approved_at = ?, updated_at = ?
          WHERE kind = ? AND resource_id = ? AND generation = ?`,
      )
      .run(
        record.version,
        record.content_digest,
        record.state,
        record.generation,
        record.approved_by,
        record.approved_at,
        record.updated_at,
        record.kind,
        record.resource_id,
        expectedGeneration,
      );
    if (result.changes !== 1) {
      throw new AppError("revision_conflict", "资源激活状态已变化，未执行本次写入");
    }
  }

  findActionPlan(planId: PlanId): ActionPlan | undefined {    const row = this.db
      .prepare("SELECT * FROM action_plans WHERE plan_id = ?")
      .get(planId) as Row | undefined;
    return row === undefined ? undefined : mapActionPlanRow(row);
  }

  findActionPlanByOperation(operationId: string): ActionPlan | undefined {
    const row = this.db
      .prepare("SELECT * FROM action_plans WHERE operation_id = ?")
      .get(operationId) as Row | undefined;
    return row === undefined ? undefined : mapActionPlanRow(row);
  }

  findActionPlanBySafeRef(safeRef: string): ActionPlan | undefined {
    const row = this.db
      .prepare("SELECT * FROM action_plans WHERE safe_ref = ?")
      .get(safeRef) as Row | undefined;
    return row === undefined ? undefined : mapActionPlanRow(row);
  }

  listActionPlans(): readonly ActionPlan[] {
    const rows = this.db
      .prepare("SELECT * FROM action_plans ORDER BY created_at ASC, plan_id ASC")
      .all() as Row[];
    return rows.map(mapActionPlanRow);
  }

  listActionPlansByDraft(draftId: DraftId): readonly ActionPlan[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM action_plans WHERE draft_id = ? ORDER BY created_at ASC, plan_id ASC",
      )
      .all(draftId) as Row[];
    return rows.map(mapActionPlanRow);
  }

  insertActionPlan(plan: ActionPlan): void {
    this.assertWritable();
    if (this.countActionPlans() >= this.limits.maxActionPlans) {
      throw new AppError("capacity_exceeded", "行动台账已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO action_plans
            (plan_id, revision, operation_id, safe_ref, action_type, account_id,
             account_subject_ref_json, target_json, visibility, payload_ref_json,
             payload_digest_ref_json, canonicalization_version, attachments_json,
             object_version, preconditions_json, policy_version, consent_version,
             execution_state, not_before, expires_at, approval_nonce_ref_json,
             draft_id, draft_revision, draft_payload_digest,
             approval_id, commitment_id, commitment_revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          plan.plan_id,
          plan.revision,
          plan.operation_id,
          plan.safe_ref,
          plan.action_type,
          plan.account_id,
          json(plan.account_subject_ref),
          json(plan.target),
          plan.visibility,
          json(plan.payload_ref),
          json(plan.payload_digest_ref),
          plan.canonicalization_version,
          json(plan.attachments),
          plan.object_version,
          json(plan.preconditions),
          plan.policy_version,
          plan.consent_version,
          plan.execution_state,
          plan.not_before,
          plan.expires_at,
          json(plan.approval_nonce_ref),
          nullable(plan.draft_binding?.draft_id),
          nullable(plan.draft_binding?.draft_revision),
          nullable(plan.draft_binding?.draft_payload_digest),
          nullable(plan.approval_id),
          nullable(plan.commitment_id),
          nullable(plan.commitment_revision),
          plan.created_at,
          plan.updated_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("request_id_conflict", "同一动作标识已经存在");
      }
      throw error;
    }
  }

  updateActionPlan(plan: ActionPlan, expectedRevision: number): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE action_plans
         SET revision = ?, operation_id = ?, safe_ref = ?, action_type = ?, account_id = ?,
             account_subject_ref_json = ?, target_json = ?, visibility = ?,
             payload_ref_json = ?, payload_digest_ref_json = ?,
             canonicalization_version = ?, attachments_json = ?, object_version = ?,
             preconditions_json = ?, policy_version = ?, consent_version = ?,
             execution_state = ?, not_before = ?, expires_at = ?,
             approval_nonce_ref_json = ?, approval_id = ?, commitment_id = ?,
             commitment_revision = ?, created_at = ?, updated_at = ?
         WHERE plan_id = ? AND revision = ?`,
      )
      .run(
        plan.revision,
        plan.operation_id,
        plan.safe_ref,
        plan.action_type,
        plan.account_id,
        json(plan.account_subject_ref),
        json(plan.target),
        plan.visibility,
        json(plan.payload_ref),
        json(plan.payload_digest_ref),
        plan.canonicalization_version,
        json(plan.attachments),
        plan.object_version,
        json(plan.preconditions),
        plan.policy_version,
        plan.consent_version,
        plan.execution_state,
        plan.not_before,
        plan.expires_at,
        json(plan.approval_nonce_ref),
        nullable(plan.approval_id),
        nullable(plan.commitment_id),
        nullable(plan.commitment_revision),
        plan.created_at,
        plan.updated_at,
        plan.plan_id,
        expectedRevision,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "行动计划已变化，未执行本次写入");
    }
  }

  countActionPlans(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM action_plans").get() as Row;
    return Number(row.count);
  }

  findEmailDraft(draftId: DraftId): EmailDraft | undefined {
    const row = this.db
      .prepare("SELECT * FROM email_drafts WHERE draft_id = ?")
      .get(draftId) as Row | undefined;
    return row === undefined ? undefined : mapEmailDraftRow(row);
  }

  listEmailDrafts(): readonly EmailDraft[] {
    const rows = this.db
      .prepare("SELECT * FROM email_drafts ORDER BY updated_at DESC, draft_id DESC")
      .all() as Row[];
    return rows.map(mapEmailDraftRow);
  }

  insertEmailDraft(draft: EmailDraft): void {
    this.assertWritable();
    if (this.countEmailDrafts() >= this.limits.maxEmailDrafts) {
      throw new AppError("capacity_exceeded", "本地草稿已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO email_drafts
            (draft_id, revision, account_id, account_subject_ref_json, target_json,
             visibility, payload_ref_json, payload_digest, canonicalization_version,
             attachments_json, object_version, consent_version, preflight_json,
             commitment_id, commitment_revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          draft.draft_id,
          draft.revision,
          draft.account_id,
          json(draft.account_subject_ref),
          json(draft.target),
          draft.visibility,
          json(draft.payload_ref),
          draft.payload_digest,
          draft.canonicalization_version,
          json(draft.attachments),
          draft.object_version,
          draft.consent_version,
          json(draft.preflight),
          nullable(draft.commitment_id),
          nullable(draft.commitment_revision),
          draft.created_at,
          draft.updated_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("request_id_conflict", "同一草稿标识已经存在");
      }
      throw error;
    }
  }

  updateEmailDraft(draft: EmailDraft, expectedRevision: number): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE email_drafts
         SET revision = ?, account_id = ?, account_subject_ref_json = ?,
             target_json = ?, visibility = ?, payload_ref_json = ?,
             payload_digest = ?, canonicalization_version = ?, attachments_json = ?,
             object_version = ?, consent_version = ?, preflight_json = ?,
             commitment_id = ?, commitment_revision = ?,
             created_at = ?, updated_at = ?
         WHERE draft_id = ? AND revision = ?`,
      )
      .run(
        draft.revision,
        draft.account_id,
        json(draft.account_subject_ref),
        json(draft.target),
        draft.visibility,
        json(draft.payload_ref),
        draft.payload_digest,
        draft.canonicalization_version,
        json(draft.attachments),
        draft.object_version,
        draft.consent_version,
        json(draft.preflight),
        nullable(draft.commitment_id),
        nullable(draft.commitment_revision),
        draft.created_at,
        draft.updated_at,
        draft.draft_id,
        expectedRevision,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "草稿已变化，未执行本次写入");
    }
  }

  deleteEmailDraft(draftId: DraftId): void {
    this.assertWritable();
    this.db.prepare("DELETE FROM email_drafts WHERE draft_id = ?").run(draftId);
  }

  countEmailDrafts(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM email_drafts").get() as Row;
    return Number(row.count);
  }

  listCloudDrafts(): readonly CloudDraft[] {
    return (
      this.db
        .prepare(
          "SELECT * FROM cloud_draft_mappings ORDER BY cloud_draft_id",
        )
        .all() as Row[]
    ).map(mapCloudDraftRow);
  }

  insertCloudDraft(draft: CloudDraft, now: string): void {
    this.assertWritable();
    try {
      this.db
        .prepare(
          `INSERT INTO cloud_draft_mappings
            (cloud_draft_id, local_draft_id, remote_ref_digest, record_json, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(
          draft.cloud_draft_id,
          draft.local_draft_id,
          draft.remote_ref_digest,
          json(draft),
          now,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("precondition_failed", "云草稿标识重复");
      }
      throw error;
    }
  }

  findCloudDraftCreatePlan(
    planId: PlanId,
  ): CloudDraftCreateRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM cloud_draft_create_plans WHERE plan_id = ?")
      .get(planId) as Row | undefined;
    return row === undefined
      ? undefined
      : mapCloudDraftCreatePlanRow(row);
  }

  findCloudDraftCreatePlanByOperation(
    operationId: string,
  ): CloudDraftCreateRecord | undefined {
    const row = this.db
      .prepare(
        "SELECT * FROM cloud_draft_create_plans WHERE operation_id = ?",
      )
      .get(operationId) as Row | undefined;
    return row === undefined
      ? undefined
      : mapCloudDraftCreatePlanRow(row);
  }

  listCloudDraftCreatePlans(): readonly CloudDraftCreateRecord[] {
    return (
      this.db
        .prepare(
          "SELECT * FROM cloud_draft_create_plans ORDER BY updated_at DESC, plan_id DESC",
        )
        .all() as Row[]
    ).map(mapCloudDraftCreatePlanRow);
  }

  findCloudDraftCreateEffect(draftId: DraftId): CloudDraftCreateRecord | undefined {
    const row = this.db.prepare(
      `SELECT * FROM cloud_draft_create_plans
       WHERE local_draft_id = ?
         AND json_extract(record_json, '$.state') IN ('dispatch_intent', 'unknown', 'succeeded')
       ORDER BY json_extract(record_json, '$.local_revision') DESC, rowid DESC
       LIMIT 1`,
    ).get(draftId) as Row | undefined;
    return row === undefined ? undefined : mapCloudDraftCreatePlanRow(row);
  }

  insertCloudDraftCreatePlan(
    plan: CloudDraftCreateRecord,
    now: string,
  ): void {
    this.assertWritable();
    try {
      this.db
        .prepare(
          `INSERT INTO cloud_draft_create_plans
            (plan_id, operation_id, account_id, local_draft_id,
             record_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          plan.plan_id,
          plan.operation_id,
          plan.account_id,
          plan.local_draft_id,
          json(plan),
          now,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("precondition_failed", "云草稿创建计划重复");
      }
      throw error;
    }
  }

  updateCloudDraftCreatePlan(
    plan: CloudDraftCreateRecord,
    expectedRevision: number,
  ): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE cloud_draft_create_plans
         SET record_json = ?, updated_at = ?
         WHERE plan_id = ? AND json_extract(record_json, '$.revision') = ?`,
      )
      .run(json(plan), plan.updated_at, plan.plan_id, expectedRevision);
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "云草稿创建计划已变化");
    }
  }

  findCourseUploadPlan(planId: UploadPlanId): CourseUploadPlan | undefined {
    const row = this.db
      .prepare("SELECT * FROM course_upload_plans WHERE plan_id = ?")
      .get(planId) as Row | undefined;
    return row === undefined ? undefined : mapCourseUploadPlanRow(row);
  }

  findCourseUploadPlanBySafeRef(safeRef: string): CourseUploadPlan | undefined {
    const row = this.db
      .prepare("SELECT * FROM course_upload_plans WHERE safe_ref = ?")
      .get(safeRef) as Row | undefined;
    return row === undefined ? undefined : mapCourseUploadPlanRow(row);
  }

  listCourseUploadPlans(): readonly CourseUploadPlan[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM course_upload_plans ORDER BY updated_at DESC, plan_id DESC",
      )
      .all() as Row[];
    return rows.map(mapCourseUploadPlanRow);
  }

  insertCourseUploadPlan(plan: CourseUploadPlan): void {
    this.assertWritable();
    if (this.countCourseUploadPlans() >= this.limits.maxCourseUploadPlans) {
      throw new AppError("capacity_exceeded", "上传计划已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO course_upload_plans
            (plan_id, revision, safe_ref, account_id, remote_course_id,
             remote_assignment_id, assignment_json, files_json, total_bytes,
             snapshot_digest, plan_digest, state, approval_json,
             created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          plan.plan_id,
          plan.revision,
          nullable(plan.safe_ref),
          plan.account_id,
          plan.remote_course_id,
          plan.remote_assignment_id,
          json(plan.assignment),
          json(plan.files),
          plan.total_bytes,
          plan.snapshot_digest,
          plan.plan_digest,
          plan.state,
          nullable(plan.approval === undefined ? undefined : json(plan.approval)),
          plan.created_at,
          plan.updated_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("request_id_conflict", "同一上传计划标识已经存在");
      }
      throw error;
    }
  }

  updateCourseUploadPlan(plan: CourseUploadPlan, expectedRevision: number): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE course_upload_plans
         SET revision = ?, account_id = ?, remote_course_id = ?,
             remote_assignment_id = ?, assignment_json = ?, files_json = ?,
             total_bytes = ?, snapshot_digest = ?, plan_digest = ?, state = ?,
             approval_json = ?, updated_at = ?
         WHERE plan_id = ? AND revision = ?`,
      )
      .run(
        plan.revision,
        plan.account_id,
        plan.remote_course_id,
        plan.remote_assignment_id,
        json(plan.assignment),
        json(plan.files),
        plan.total_bytes,
        plan.snapshot_digest,
        plan.plan_digest,
        plan.state,
        nullable(plan.approval === undefined ? undefined : json(plan.approval)),
        plan.updated_at,
        plan.plan_id,
        expectedRevision,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "上传计划已变化，未执行本次写入");
    }
  }

  countCourseUploadPlans(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM course_upload_plans")
      .get() as Row;
    return Number(row.count);
  }

  findCourseUploadDispatch(
    dispatchId: CourseUploadDispatchId,
  ): CourseUploadDispatch | undefined {
    const row = this.db
      .prepare("SELECT * FROM course_upload_dispatches WHERE dispatch_id = ?")
      .get(dispatchId) as Row | undefined;
    return row === undefined ? undefined : mapCourseUploadDispatchRow(row);
  }

  findCourseUploadDispatchByPlanFile(
    planId: UploadPlanId,
    fileIndex: number,
  ): CourseUploadDispatch | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM course_upload_dispatches
         WHERE plan_id = ? AND file_index = ?`,
      )
      .get(planId, fileIndex) as Row | undefined;
    return row === undefined ? undefined : mapCourseUploadDispatchRow(row);
  }

  listCourseUploadDispatches(): readonly CourseUploadDispatch[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM course_upload_dispatches
         ORDER BY recorded_at DESC, dispatch_id DESC`,
      )
      .all() as Row[];
    return rows.map(mapCourseUploadDispatchRow);
  }

  insertCourseUploadDispatch(dispatch: CourseUploadDispatch): void {
    this.assertWritable();
    if (
      this.countCourseUploadDispatches() >=
      this.limits.maxCourseUploadDispatches
    ) {
      throw new AppError("capacity_exceeded", "上传派发记录已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO course_upload_dispatches
            (dispatch_id, revision, plan_id, plan_revision, file_index,
             file_json, account_id, remote_course_id, remote_assignment_id,
             plan_digest, snapshot_digest, approval_expires_at, state,
             remote_file_id, error_code, recorded_at, updated_at, settled_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          dispatch.dispatch_id,
          dispatch.revision,
          dispatch.plan_id,
          dispatch.plan_revision,
          dispatch.file_index,
          json(dispatch.file),
          dispatch.account_id,
          dispatch.remote_course_id,
          dispatch.remote_assignment_id,
          dispatch.plan_digest,
          dispatch.snapshot_digest,
          dispatch.approval_expires_at,
          dispatch.state,
          nullable(dispatch.remote_file_id),
          nullable(dispatch.error_code),
          dispatch.recorded_at,
          dispatch.updated_at,
          nullable(dispatch.settled_at),
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError(
          "request_id_conflict",
          "该计划与文件的派发记录已经存在",
        );
      }
      throw error;
    }
  }

  /**
   * 只允许从 `intent_recorded` 结算一次；重复结算按版本冲突拒绝。
   * 已结算记录不能在原记录上重发或改写结果。
   */
  updateCourseUploadDispatch(
    dispatch: CourseUploadDispatch,
    expectedRevision: number,
  ): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE course_upload_dispatches
         SET revision = ?, state = ?, remote_file_id = ?, error_code = ?,
             updated_at = ?, settled_at = ?
         WHERE dispatch_id = ? AND revision = ? AND state = 'intent_recorded'`,
      )
      .run(
        dispatch.revision,
        dispatch.state,
        nullable(dispatch.remote_file_id),
        nullable(dispatch.error_code),
        dispatch.updated_at,
        nullable(dispatch.settled_at),
        dispatch.dispatch_id,
        expectedRevision,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "上传派发记录已变化，未执行本次写入");
    }
  }

  countCourseUploadDispatches(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM course_upload_dispatches")
      .get() as Row;
    return Number(row.count);
  }

  findCourseSubmissionPlan(
    planId: SubmissionPlanId,
  ): CourseSubmissionPlan | undefined {
    const row = this.db
      .prepare("SELECT * FROM course_submission_plans WHERE plan_id = ?")
      .get(planId) as Row | undefined;
    return row === undefined ? undefined : mapCourseSubmissionPlanRow(row);
  }

  findCourseSubmissionPlanBySafeRef(
    safeRef: string,
  ): CourseSubmissionPlan | undefined {
    const row = this.db
      .prepare("SELECT * FROM course_submission_plans WHERE safe_ref = ?")
      .get(safeRef) as Row | undefined;
    return row === undefined ? undefined : mapCourseSubmissionPlanRow(row);
  }

  listCourseSubmissionPlans(): readonly CourseSubmissionPlan[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM course_submission_plans
         ORDER BY updated_at DESC, plan_id DESC`,
      )
      .all() as Row[];
    return rows.map(mapCourseSubmissionPlanRow);
  }

  insertCourseSubmissionPlan(plan: CourseSubmissionPlan): void {
    this.assertWritable();
    if (
      this.countCourseSubmissionPlans() >=
      this.limits.maxCourseSubmissionPlans
    ) {
      throw new AppError("capacity_exceeded", "提交计划已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO course_submission_plans
            (plan_id, revision, safe_ref, mode, account_id, remote_course_id,
             remote_assignment_id, assignment_json, baseline_json,
             supersedes_json, files_json, plan_digest, state, approval_json,
             created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          plan.plan_id,
          plan.revision,
          nullable(plan.safe_ref),
          plan.mode,
          plan.account_id,
          plan.remote_course_id,
          plan.remote_assignment_id,
          json(plan.assignment),
          json(plan.baseline),
          nullable(
            plan.supersedes === undefined ? undefined : json(plan.supersedes),
          ),
          json(plan.files),
          plan.plan_digest,
          plan.state,
          nullable(plan.approval === undefined ? undefined : json(plan.approval)),
          plan.created_at,
          plan.updated_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("request_id_conflict", "同一提交计划标识已经存在");
      }
      throw error;
    }
  }

  updateCourseSubmissionPlan(
    plan: CourseSubmissionPlan,
    expectedRevision: number,
  ): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE course_submission_plans
         SET revision = ?, account_id = ?, remote_course_id = ?,
             remote_assignment_id = ?, assignment_json = ?, baseline_json = ?,
             files_json = ?, plan_digest = ?, state = ?, approval_json = ?,
             updated_at = ?
         WHERE plan_id = ? AND revision = ?`,
      )
      .run(
        plan.revision,
        plan.account_id,
        plan.remote_course_id,
        plan.remote_assignment_id,
        json(plan.assignment),
        json(plan.baseline),
        json(plan.files),
        plan.plan_digest,
        plan.state,
        nullable(plan.approval === undefined ? undefined : json(plan.approval)),
        plan.updated_at,
        plan.plan_id,
        expectedRevision,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "提交计划已变化，未执行本次写入");
    }
  }

  countCourseSubmissionPlans(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM course_submission_plans")
      .get() as Row;
    return Number(row.count);
  }

  findCourseSubmissionDispatch(
    dispatchId: CourseSubmissionDispatchId,
  ): CourseSubmissionDispatch | undefined {
    const row = this.db
      .prepare(
        "SELECT * FROM course_submission_dispatches WHERE dispatch_id = ?",
      )
      .get(dispatchId) as Row | undefined;
    return row === undefined
      ? undefined
      : mapCourseSubmissionDispatchRow(row);
  }

  findCourseSubmissionDispatchByPlan(
    planId: SubmissionPlanId,
  ): CourseSubmissionDispatch | undefined {
    const row = this.db
      .prepare(
        "SELECT * FROM course_submission_dispatches WHERE plan_id = ?",
      )
      .get(planId) as Row | undefined;
    return row === undefined
      ? undefined
      : mapCourseSubmissionDispatchRow(row);
  }

  listCourseSubmissionDispatches(): readonly CourseSubmissionDispatch[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM course_submission_dispatches
         ORDER BY recorded_at DESC, dispatch_id DESC`,
      )
      .all() as Row[];
    return rows.map(mapCourseSubmissionDispatchRow);
  }

  insertCourseSubmissionDispatch(dispatch: CourseSubmissionDispatch): void {
    this.assertWritable();
    if (
      this.countCourseSubmissionDispatches() >=
      this.limits.maxCourseSubmissionDispatches
    ) {
      throw new AppError("capacity_exceeded", "提交派发记录已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO course_submission_dispatches
            (dispatch_id, revision, plan_id, plan_revision, mode, account_id,
             remote_course_id, remote_assignment_id, plan_digest,
             approval_expires_at, supersedes_json, files_json, state,
             remote_submission_id, attempt, workflow_state, submitted_at,
             error_code, recorded_at, updated_at, settled_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          dispatch.dispatch_id,
          dispatch.revision,
          dispatch.plan_id,
          dispatch.plan_revision,
          dispatch.mode,
          dispatch.account_id,
          dispatch.remote_course_id,
          dispatch.remote_assignment_id,
          dispatch.plan_digest,
          dispatch.approval_expires_at,
          nullable(
            dispatch.supersedes === undefined
              ? undefined
              : json(dispatch.supersedes),
          ),
          json(dispatch.files),
          dispatch.state,
          nullable(dispatch.remote_submission_id),
          nullable(dispatch.attempt),
          nullable(dispatch.workflow_state),
          nullable(dispatch.submitted_at),
          nullable(dispatch.error_code),
          dispatch.recorded_at,
          dispatch.updated_at,
          nullable(dispatch.settled_at),
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError(
          "request_id_conflict",
          "该提交计划的派发记录已经存在",
        );
      }
      throw error;
    }
  }

  /** 首次结算或确认同一平台回执，原派发仍只有一条。 */
  updateCourseSubmissionDispatch(
    dispatch: CourseSubmissionDispatch,
    expectedRevision: number,
  ): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE course_submission_dispatches
         SET revision = ?, state = ?, remote_submission_id = ?, attempt = ?,
             workflow_state = ?, submitted_at = ?, error_code = ?,
             updated_at = ?, settled_at = ?
         WHERE dispatch_id = ? AND revision = ?
           AND (state = 'intent_recorded' OR (
             state = 'unknown' AND ? = 'succeeded' AND EXISTS (
               SELECT 1 FROM course_submission_acknowledgments AS ack
               WHERE ack.dispatch_id = course_submission_dispatches.dispatch_id
                 AND ack.remote_submission_id = ? AND ack.attempt = ?
             )
           ))`,
      )
      .run(
        dispatch.revision,
        dispatch.state,
        nullable(dispatch.remote_submission_id),
        nullable(dispatch.attempt),
        nullable(dispatch.workflow_state),
        nullable(dispatch.submitted_at),
        nullable(dispatch.error_code),
        dispatch.updated_at,
        nullable(dispatch.settled_at),
        dispatch.dispatch_id,
        expectedRevision,
        dispatch.state,
        nullable(dispatch.remote_submission_id),
        nullable(dispatch.attempt),
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "提交派发记录已变化，未执行本次写入");
    }
  }

  countCourseSubmissionDispatches(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM course_submission_dispatches")
      .get() as Row;
    return Number(row.count);
  }

  findCourseSubmissionAcknowledgment(dispatchId: CourseSubmissionDispatchId): CourseSubmissionAcknowledgment | undefined {
    const row = this.db.prepare(
      `SELECT ack.remote_submission_id, ack.attempt, evidence.attachment_set_digest
         FROM course_submission_acknowledgments AS ack
         LEFT JOIN course_submission_attachment_evidence AS evidence ON evidence.dispatch_id = ack.dispatch_id
        WHERE ack.dispatch_id = ?`,
    ).get(dispatchId) as Row | undefined;
    if (row === undefined) return undefined;
    const attachmentDigest = readNullableString(row, "attachment_set_digest");
    return {
      remote_submission_id: readString(row, "remote_submission_id"),
      attempt: readNumber(row, "attempt"),
      ...(attachmentDigest === undefined ? {} : { attachment_set_digest: attachmentDigest }),
    };
  }

  insertCourseSubmissionAcknowledgment(dispatchId: CourseSubmissionDispatchId, receipt: CourseSubmissionAcknowledgment): void {
    this.assertWritable();
    this.db.prepare(
      "INSERT INTO course_submission_acknowledgments (dispatch_id, remote_submission_id, attempt) VALUES (?, ?, ?)",
    ).run(dispatchId, receipt.remote_submission_id, receipt.attempt);
    if (receipt.attachment_set_digest !== undefined) {
      this.db.prepare(
        "INSERT INTO course_submission_attachment_evidence (dispatch_id, attachment_set_digest) VALUES (?, ?)",
      ).run(dispatchId, receipt.attachment_set_digest);
    }
  }

  findSocialReactPlan(planId: PlanId): SocialReactPlan | undefined {
    const row = this.db
      .prepare("SELECT * FROM social_react_plans WHERE plan_id = ?")
      .get(planId) as Row | undefined;
    return row === undefined ? undefined : mapSocialReactPlanRow(row);
  }

  findSocialReactPlanBySafeRef(safeRef: string): SocialReactPlan | undefined {
    const row = this.db
      .prepare("SELECT * FROM social_react_plans WHERE safe_ref = ?")
      .get(safeRef) as Row | undefined;
    return row === undefined ? undefined : mapSocialReactPlanRow(row);
  }

  listSocialReactPlans(): readonly SocialReactPlan[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM social_react_plans
         ORDER BY updated_at DESC, plan_id DESC`,
      )
      .all() as Row[];
    return rows.map(mapSocialReactPlanRow);
  }

  insertSocialReactPlan(plan: SocialReactPlan): void {
    this.assertWritable();
    if (this.countSocialReactPlans() >= this.limits.maxSocialReactPlans) {
      throw new AppError("capacity_exceeded", "互动计划已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO social_react_plans
            (plan_id, revision, safe_ref, operation_id, account_id,
             account_subject_ref_json, platform, target_json, visibility,
             payload_json, payload_digest, canonicalization_version,
             consent_version, state, approval_json, expires_at,
             created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          plan.plan_id,
          plan.revision,
          plan.safe_ref,
          plan.operation_id,
          plan.account_id,
          json(plan.account_subject_ref),
          plan.platform,
          json(plan.target),
          plan.visibility,
          json(plan.payload),
          plan.payload_digest,
          plan.canonicalization_version,
          plan.consent_version,
          plan.state,
          plan.approval === undefined ? null : json(plan.approval),
          plan.expires_at,
          plan.created_at,
          plan.updated_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("request_id_conflict", "同一互动计划标识已经存在");
      }
      throw error;
    }
  }

  updateSocialReactPlan(
    plan: SocialReactPlan,
    expectedRevision: number,
  ): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE social_react_plans
         SET revision = ?, safe_ref = ?, operation_id = ?, account_id = ?,
             account_subject_ref_json = ?, platform = ?, target_json = ?,
             visibility = ?, payload_json = ?, payload_digest = ?,
             canonicalization_version = ?, consent_version = ?, state = ?,
             approval_json = ?, expires_at = ?, updated_at = ?
         WHERE plan_id = ? AND revision = ?`,
      )
      .run(
        plan.revision,
        plan.safe_ref,
        plan.operation_id,
        plan.account_id,
        json(plan.account_subject_ref),
        plan.platform,
        json(plan.target),
        plan.visibility,
        json(plan.payload),
        plan.payload_digest,
        plan.canonicalization_version,
        plan.consent_version,
        plan.state,
        plan.approval === undefined ? null : json(plan.approval),
        plan.expires_at,
        plan.updated_at,
        plan.plan_id,
        expectedRevision,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "互动计划已变化，未执行本次写入");
    }
  }

  countSocialReactPlans(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM social_react_plans")
      .get() as Row;
    return Number(row.count);
  }

  findSocialReactDispatch(
    dispatchId: IntentId,
  ): SocialReactDispatch | undefined {
    const row = this.db
      .prepare("SELECT * FROM social_react_dispatches WHERE dispatch_id = ?")
      .get(dispatchId) as Row | undefined;
    return row === undefined ? undefined : mapSocialReactDispatchRow(row);
  }

  findSocialReactDispatchByPlan(planId: PlanId): SocialReactDispatch | undefined {
    const row = this.db
      .prepare("SELECT * FROM social_react_dispatches WHERE plan_id = ?")
      .get(planId) as Row | undefined;
    return row === undefined ? undefined : mapSocialReactDispatchRow(row);
  }

  listSocialReactDispatches(): readonly SocialReactDispatch[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM social_react_dispatches
         ORDER BY created_at DESC, dispatch_id DESC`,
      )
      .all() as Row[];
    return rows.map(mapSocialReactDispatchRow);
  }

  insertSocialReactDispatch(dispatch: SocialReactDispatch): void {
    this.assertWritable();
    if (
      this.countSocialReactDispatches() >=
      this.limits.maxSocialReactDispatches
    ) {
      throw new AppError("capacity_exceeded", "互动派发记录已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO social_react_dispatches
            (dispatch_id, revision, plan_id, plan_revision, operation_id,
             account_id, payload_digest, target_json, payload_json, state,
             execution_code, verification, remote_object_version,
             observed_state, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          dispatch.dispatch_id,
          dispatch.revision,
          dispatch.plan_id,
          dispatch.plan_revision,
          dispatch.operation_id,
          dispatch.account_id,
          dispatch.payload_digest,
          json(dispatch.target),
          json(dispatch.payload),
          dispatch.state,
          dispatch.execution_code,
          dispatch.verification,
          nullable(dispatch.remote_object_version),
          nullable(dispatch.observed_state),
          dispatch.created_at,
          dispatch.updated_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("action_already_dispatched", "该互动计划已经派发过");
      }
      throw error;
    }
  }

  updateSocialReactDispatch(
    dispatch: SocialReactDispatch,
    expectedRevision: number,
  ): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE social_react_dispatches
         SET revision = ?, plan_id = ?, plan_revision = ?, operation_id = ?,
             account_id = ?, payload_digest = ?, target_json = ?,
             payload_json = ?, state = ?, execution_code = ?,
             verification = ?, remote_object_version = ?, observed_state = ?,
             updated_at = ?
         WHERE dispatch_id = ? AND revision = ?`,
      )
      .run(
        dispatch.revision,
        dispatch.plan_id,
        dispatch.plan_revision,
        dispatch.operation_id,
        dispatch.account_id,
        dispatch.payload_digest,
        json(dispatch.target),
        json(dispatch.payload),
        dispatch.state,
        dispatch.execution_code,
        dispatch.verification,
        nullable(dispatch.remote_object_version),
        nullable(dispatch.observed_state),
        dispatch.updated_at,
        dispatch.dispatch_id,
        expectedRevision,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "互动派发记录已变化，未执行本次写入");
    }
  }

  countSocialReactDispatches(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM social_react_dispatches")
      .get() as Row;
    return Number(row.count);
  }

  findMessageSendPlan(planId: PlanId): MessageSendPlan | undefined {
    const row = this.db
      .prepare("SELECT * FROM message_send_plans WHERE plan_id = ?")
      .get(planId) as Row | undefined;
    return row === undefined ? undefined : mapMessageSendPlanRow(row);
  }

  findMessageSendPlanBySafeRef(safeRef: string): MessageSendPlan | undefined {
    const row = this.db
      .prepare("SELECT * FROM message_send_plans WHERE safe_ref = ?")
      .get(safeRef) as Row | undefined;
    return row === undefined ? undefined : mapMessageSendPlanRow(row);
  }

  listMessageSendPlans(): readonly MessageSendPlan[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM message_send_plans
         ORDER BY updated_at DESC, plan_id DESC`,
      )
      .all() as Row[];
    return rows.map(mapMessageSendPlanRow);
  }

  insertMessageSendPlan(plan: MessageSendPlan): void {
    this.assertWritable();
    if (this.countMessageSendPlans() >= this.limits.maxMessageSendPlans) {
      throw new AppError("capacity_exceeded", "消息计划已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO message_send_plans
            (plan_id, revision, safe_ref, operation_id, account_id,
             account_subject_ref_json, platform, target_json, visibility,
             payload_ref_json, payload_digest, canonicalization_version,
             consent_version, state, approval_json, expires_at,
             created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          plan.plan_id,
          plan.revision,
          plan.safe_ref,
          plan.operation_id,
          plan.account_id,
          json(plan.account_subject_ref),
          plan.platform,
          json(plan.target),
          plan.visibility,
          json(plan.payload_ref),
          plan.payload_digest,
          plan.canonicalization_version,
          plan.consent_version,
          plan.state,
          plan.approval === undefined ? null : json(plan.approval),
          plan.expires_at,
          plan.created_at,
          plan.updated_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("request_id_conflict", "同一消息计划标识已经存在");
      }
      throw error;
    }
  }

  updateMessageSendPlan(
    plan: MessageSendPlan,
    expectedRevision: number,
  ): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE message_send_plans
         SET revision = ?, safe_ref = ?, operation_id = ?, account_id = ?,
             account_subject_ref_json = ?, platform = ?, target_json = ?,
             visibility = ?, payload_ref_json = ?, payload_digest = ?,
             canonicalization_version = ?, consent_version = ?, state = ?,
             approval_json = ?, expires_at = ?, updated_at = ?
         WHERE plan_id = ? AND revision = ?`,
      )
      .run(
        plan.revision,
        plan.safe_ref,
        plan.operation_id,
        plan.account_id,
        json(plan.account_subject_ref),
        plan.platform,
        json(plan.target),
        plan.visibility,
        json(plan.payload_ref),
        plan.payload_digest,
        plan.canonicalization_version,
        plan.consent_version,
        plan.state,
        plan.approval === undefined ? null : json(plan.approval),
        plan.expires_at,
        plan.updated_at,
        plan.plan_id,
        expectedRevision,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "消息计划已变化，未执行本次写入");
    }
  }

  countMessageSendPlans(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM message_send_plans")
      .get() as Row;
    return Number(row.count);
  }

  findMessageSendDispatch(
    dispatchId: IntentId,
  ): MessageSendDispatch | undefined {
    const row = this.db
      .prepare("SELECT * FROM message_send_dispatches WHERE dispatch_id = ?")
      .get(dispatchId) as Row | undefined;
    return row === undefined ? undefined : mapMessageSendDispatchRow(row);
  }

  findMessageSendDispatchByPlan(
    planId: PlanId,
  ): MessageSendDispatch | undefined {
    const row = this.db
      .prepare("SELECT * FROM message_send_dispatches WHERE plan_id = ?")
      .get(planId) as Row | undefined;
    return row === undefined ? undefined : mapMessageSendDispatchRow(row);
  }

  listMessageSendDispatches(): readonly MessageSendDispatch[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM message_send_dispatches
         ORDER BY created_at DESC, dispatch_id DESC`,
      )
      .all() as Row[];
    return rows.map(mapMessageSendDispatchRow);
  }

  insertMessageSendDispatch(dispatch: MessageSendDispatch): void {
    this.assertWritable();
    if (
      this.countMessageSendDispatches() >=
      this.limits.maxMessageSendDispatches
    ) {
      throw new AppError("capacity_exceeded", "消息派发记录已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO message_send_dispatches
            (dispatch_id, revision, plan_id, plan_revision, operation_id,
             account_id, payload_digest, target_json, payload_ref_json, state,
             execution_code, verification, remote_message_id,
             created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          dispatch.dispatch_id,
          dispatch.revision,
          dispatch.plan_id,
          dispatch.plan_revision,
          dispatch.operation_id,
          dispatch.account_id,
          dispatch.payload_digest,
          json(dispatch.target),
          json(dispatch.payload_ref),
          dispatch.state,
          dispatch.execution_code,
          dispatch.verification,
          nullable(dispatch.remote_message_id),
          dispatch.created_at,
          dispatch.updated_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("action_already_dispatched", "该消息计划已经派发过");
      }
      throw error;
    }
  }

  updateMessageSendDispatch(
    dispatch: MessageSendDispatch,
    expectedRevision: number,
  ): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE message_send_dispatches
         SET revision = ?, plan_id = ?, plan_revision = ?, operation_id = ?,
             account_id = ?, payload_digest = ?, target_json = ?,
             payload_ref_json = ?, state = ?, execution_code = ?,
             verification = ?, remote_message_id = ?, updated_at = ?
         WHERE dispatch_id = ? AND revision = ?`,
      )
      .run(
        dispatch.revision,
        dispatch.plan_id,
        dispatch.plan_revision,
        dispatch.operation_id,
        dispatch.account_id,
        dispatch.payload_digest,
        json(dispatch.target),
        json(dispatch.payload_ref),
        dispatch.state,
        dispatch.execution_code,
        dispatch.verification,
        nullable(dispatch.remote_message_id),
        dispatch.updated_at,
        dispatch.dispatch_id,
        expectedRevision,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "消息派发记录已变化，未执行本次写入");
    }
  }

  countMessageSendDispatches(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM message_send_dispatches")
      .get() as Row;
    return Number(row.count);
  }

  findApproval(approvalId: ApprovalId): ActionApproval | undefined {
    const row = this.db
      .prepare("SELECT * FROM action_approvals WHERE approval_id = ?")
      .get(approvalId) as Row | undefined;
    return row === undefined ? undefined : mapApprovalRow(row);
  }

  findApprovalByPlan(planId: PlanId): ActionApproval | undefined {
    const row = this.db
      .prepare("SELECT * FROM action_approvals WHERE plan_id = ?")
      .get(planId) as Row | undefined;
    return row === undefined ? undefined : mapApprovalRow(row);
  }

  insertApproval(approval: ActionApproval): void {
    this.assertWritable();
    if (this.countApprovals() >= this.limits.maxApprovals) {
      throw new AppError("capacity_exceeded", "批准台账已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO action_approvals
            (approval_id, plan_id, plan_revision, account_subject_ref_json,
             canonicalization_version, payload_digest_ref_json, policy_version,
             consent_version, approver_json, device_id,
             user_verification_ref_json, challenge_binding_ref_json,
             nonce_ref_json, state, issued_at, expires_at, consumed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          approval.approval_id,
          approval.plan_id,
          approval.plan_revision,
          json(approval.account_subject_ref),
          approval.canonicalization_version,
          json(approval.payload_digest_ref),
          approval.policy_version,
          approval.consent_version,
          json(approval.approver),
          nullable(approval.device_id),
          json(approval.user_verification_ref),
          json(approval.challenge_binding_ref),
          json(approval.nonce_ref),
          approval.state,
          approval.issued_at,
          approval.expires_at,
          nullable(approval.consumed_at),
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("stale_approval", "该计划已有批准");
      }
      throw error;
    }
  }

  updateApproval(approval: ActionApproval): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE action_approvals
         SET plan_revision = ?, account_subject_ref_json = ?,
             canonicalization_version = ?, payload_digest_ref_json = ?,
             policy_version = ?, consent_version = ?, approver_json = ?,
             device_id = ?, user_verification_ref_json = ?,
             challenge_binding_ref_json = ?, nonce_ref_json = ?, state = ?,
             issued_at = ?, expires_at = ?, consumed_at = ?
         WHERE approval_id = ?`,
      )
      .run(
        approval.plan_revision,
        json(approval.account_subject_ref),
        approval.canonicalization_version,
        json(approval.payload_digest_ref),
        approval.policy_version,
        approval.consent_version,
        json(approval.approver),
        nullable(approval.device_id),
        json(approval.user_verification_ref),
        json(approval.challenge_binding_ref),
        json(approval.nonce_ref),
        approval.state,
        approval.issued_at,
        approval.expires_at,
        nullable(approval.consumed_at),
        approval.approval_id,
      );
    if (result.changes === 0) {
      throw new AppError("precondition_failed", "批准不存在");
    }
  }

  countApprovals(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM action_approvals")
      .get() as Row;
    return Number(row.count);
  }

  findIntentByOperation(operationId: string): DispatchIntent | undefined {
    const row = this.db
      .prepare("SELECT * FROM dispatch_intents WHERE operation_id = ?")
      .get(operationId) as Row | undefined;
    return row === undefined ? undefined : mapIntentRow(row);
  }

  insertIntent(intent: DispatchIntent): void {
    this.assertWritable();
    try {
      this.db
        .prepare(
          `INSERT INTO dispatch_intents
            (intent_id, operation_id, plan_id, plan_revision, approval_id,
             payload_digest_ref_json, account_id, object_version, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          intent.intent_id,
          intent.operation_id,
          intent.plan_id,
          intent.plan_revision,
          intent.approval_id,
          json(intent.payload_digest_ref),
          intent.account_id,
          intent.object_version,
          intent.recorded_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("action_already_dispatched", "该操作已有派发意图");
      }
      throw error;
    }
  }

  findReceiptByPlan(planId: PlanId): ActionReceipt | undefined {
    const row = this.db
      .prepare("SELECT * FROM action_receipts WHERE plan_id = ?")
      .get(planId) as Row | undefined;
    return row === undefined ? undefined : mapReceiptRow(row);
  }

  findReceiptByOperation(operationId: string): ActionReceipt | undefined {
    const row = this.db
      .prepare("SELECT * FROM action_receipts WHERE operation_id = ?")
      .get(operationId) as Row | undefined;
    return row === undefined ? undefined : mapReceiptRow(row);
  }

  insertReceipt(receipt: ActionReceipt): void {
    this.assertWritable();
    if (this.countReceipts() >= this.limits.maxActionReceipts) {
      throw new AppError("capacity_exceeded", "行动回执已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO action_receipts
            (receipt_id, plan_id, operation_id, execution_state, execution_code,
             remote_receipt_ref_json, executed_at, verification, verification_method,
             verified_object_version, last_observed_at, reconcile_attempts,
             next_reconcile_at, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          receipt.receipt_id,
          receipt.plan_id,
          receipt.operation_id,
          receipt.execution_state,
          receipt.execution_code,
          receipt.remote_receipt_ref === undefined
            ? null
            : json(receipt.remote_receipt_ref),
          nullable(receipt.executed_at),
          receipt.verification,
          nullable(receipt.verification_method),
          nullable(receipt.verified_object_version),
          nullable(receipt.last_observed_at),
          receipt.reconcile_attempts,
          nullable(receipt.next_reconcile_at),
          receipt.revision,
          receipt.created_at,
          receipt.updated_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("action_already_dispatched", "该计划已有回执");
      }
      throw error;
    }
  }

  updateReceipt(receipt: ActionReceipt, expectedRevision: number): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE action_receipts
         SET execution_state = ?, execution_code = ?, remote_receipt_ref_json = ?,
             executed_at = ?, verification = ?, verification_method = ?,
             verified_object_version = ?, last_observed_at = ?,
             reconcile_attempts = ?, next_reconcile_at = ?, revision = ?,
             updated_at = ?
         WHERE receipt_id = ? AND revision = ?`,
      )
      .run(
        receipt.execution_state,
        receipt.execution_code,
        receipt.remote_receipt_ref === undefined
          ? null
          : json(receipt.remote_receipt_ref),
        nullable(receipt.executed_at),
        receipt.verification,
        nullable(receipt.verification_method),
        nullable(receipt.verified_object_version),
        nullable(receipt.last_observed_at),
        receipt.reconcile_attempts,
        nullable(receipt.next_reconcile_at),
        receipt.revision,
        receipt.updated_at,
        receipt.receipt_id,
        expectedRevision,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "回执已变化，未执行本次写入");
    }
  }

  countReceipts(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM action_receipts")
      .get() as Row;
    return Number(row.count);
  }

  findOutbox(outboxId: OutboxId): NotificationOutboxEntry | undefined {
    const row = this.db
      .prepare("SELECT * FROM notification_outbox WHERE outbox_id = ?")
      .get(outboxId) as Row | undefined;
    return row === undefined ? undefined : mapOutboxRow(row);
  }

  findOutboxByDelivery(deliveryId: DeliveryId): NotificationOutboxEntry | undefined {
    const row = this.db
      .prepare("SELECT * FROM notification_outbox WHERE delivery_id = ?")
      .get(deliveryId) as Row | undefined;
    return row === undefined ? undefined : mapOutboxRow(row);
  }

  listPendingOutbox(limit: number): readonly NotificationOutboxEntry[] {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    const rows = this.db
      .prepare(
        "SELECT * FROM notification_outbox WHERE state = 'pending' ORDER BY created_at ASC, outbox_id ASC LIMIT ?",
      )
      .all(safeLimit) as Row[];
    return rows.map(mapOutboxRow);
  }

  /**
   * 在限量前排除尚未到期的 `retry_wait` 和仍未结算的 `delivering`。
   * 遗留的 `delivering` 由通知恢复入口处理。
   */
  listRelayableOutbox(
    limit: number,
    now: string,
  ): readonly NotificationOutboxEntry[] {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    const rows = this.db
      .prepare(
        `SELECT o.* FROM notification_outbox o
           JOIN deliveries d ON d.delivery_id = o.delivery_id
          WHERE o.state = 'pending'
            AND d.state <> 'delivering'
            AND NOT (
              d.state = 'retry_wait'
              AND d.next_retry_at IS NOT NULL
              AND d.next_retry_at > ?
            )
          ORDER BY o.created_at ASC, o.outbox_id ASC
          LIMIT ?`,
      )
      .all(now, safeLimit) as Row[];
    return rows.map(mapOutboxRow);
  }

  insertOutbox(entry: NotificationOutboxEntry): void {
    this.assertWritable();
    if (this.countOutbox() >= this.limits.maxOutboxEntries) {
      throw new AppError("capacity_exceeded", "通知队列已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO notification_outbox
            (outbox_id, delivery_id, source_kind, source_id, source_revision,
             recipient, template_id, safe_args_json, state, control_persisted_at,
             expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          entry.outbox_id,
          entry.delivery_id,
          entry.source_kind,
          entry.source_id,
          entry.source_revision,
          entry.recipient,
          entry.template_id,
          json(entry.safe_args),
          entry.state,
          nullable(entry.control_persisted_at),
          entry.expires_at,
          entry.created_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("precondition_failed", "通知已存在");
      }
      throw error;
    }
  }

  updateOutbox(entry: NotificationOutboxEntry): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE notification_outbox
         SET source_kind = ?, source_id = ?, source_revision = ?, recipient = ?,
             template_id = ?, safe_args_json = ?, state = ?, control_persisted_at = ?,
             expires_at = ?, created_at = ?
         WHERE outbox_id = ?`,
      )
      .run(
        entry.source_kind,
        entry.source_id,
        entry.source_revision,
        entry.recipient,
        entry.template_id,
        json(entry.safe_args),
        entry.state,
        nullable(entry.control_persisted_at),
        entry.expires_at,
        entry.created_at,
        entry.outbox_id,
      );
    if (result.changes === 0) {
      throw new AppError("precondition_failed", "通知队列记录不存在");
    }
  }

  countOutbox(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM notification_outbox")
      .get() as Row;
    return Number(row.count);
  }

  /** AUDIT-56：按状态真实计数，不受列表接口 100 条上限影响。 */
  countOutboxByState(state: OutboxState): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS count FROM notification_outbox WHERE state = ?",
      )
      .get(state) as Row;
    return Number(row.count);
  }

  findDelivery(deliveryId: DeliveryId): DeliveryRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM deliveries WHERE delivery_id = ?")
      .get(deliveryId) as Row | undefined;
    return row === undefined ? undefined : mapDeliveryRow(row);
  }

  findLatestDeliveryBySource(
    sourceKind: NotificationSourceKind,
    sourceId: string,
  ): DeliveryRecord | undefined {
    const row = this.db
      .prepare(
        "SELECT * FROM deliveries WHERE source_kind = ? AND source_id = ? ORDER BY rowid DESC LIMIT 1",
      )
      .get(sourceKind, sourceId) as Row | undefined;
    return row === undefined ? undefined : mapDeliveryRow(row);
  }

  findLatestDeliveryByTemplate(templateId: string): DeliveryRecord | undefined {
    const row = this.db
      .prepare(
        "SELECT * FROM deliveries WHERE template_id = ? ORDER BY rowid DESC LIMIT 1",
      )
      .get(templateId) as Row | undefined;
    return row === undefined ? undefined : mapDeliveryRow(row);
  }

  listDeliveries(limit: number): readonly DeliveryRecord[] {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    const rows = this.db
      .prepare("SELECT * FROM deliveries ORDER BY rowid ASC LIMIT ?")
      .all(safeLimit) as Row[];
    return rows.map(mapDeliveryRow);
  }

  /**
   * AUDIT-40：按状态分页列出投递，供崩溃恢复有界推进。
   *
   * 只返回目标状态的行；`(updated_at, delivery_id)` 升序游标保证分页稳定，
   * 不会被更早的其它状态记录挤占窗口。
   */
  listDeliveriesByState(
    state: DeliveryState,
    limit: number,
    cursor?:
      | { readonly updated_at: string; readonly delivery_id: string }
      | undefined,
  ): readonly DeliveryRecord[] {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    const rows =
      cursor === undefined
        ? (this.db
            .prepare(
              `SELECT * FROM deliveries
                WHERE state = ?
                ORDER BY updated_at ASC, delivery_id ASC
                LIMIT ?`,
            )
            .all(state, safeLimit) as Row[])
        : (this.db
            .prepare(
              `SELECT * FROM deliveries
                WHERE state = ?
                  AND (updated_at > ? OR (updated_at = ? AND delivery_id > ?))
                ORDER BY updated_at ASC, delivery_id ASC
                LIMIT ?`,
            )
            .all(
              state,
              cursor.updated_at,
              cursor.updated_at,
              cursor.delivery_id,
              safeLimit,
            ) as Row[]);
    return rows.map(mapDeliveryRow);
  }

  insertDelivery(delivery: DeliveryRecord): void {
    this.assertWritable();
    if (this.countDeliveries() >= this.limits.maxDeliveries) {
      throw new AppError("capacity_exceeded", "通知投递记录已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO deliveries
            (delivery_id, source_kind, source_id, source_revision, recipient,
             template_id, safe_args_json, state, attempts, next_retry_at,
             expires_at, last_error_code, supersedes_delivery_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          delivery.delivery_id,
          delivery.source_kind,
          delivery.source_id,
          delivery.source_revision,
          delivery.recipient,
          delivery.template_id,
          json(delivery.safe_args),
          delivery.state,
          delivery.attempts,
          nullable(delivery.next_retry_at),
          delivery.expires_at,
          nullable(delivery.last_error_code),
          nullable(delivery.supersedes_delivery_id),
          delivery.created_at,
          delivery.updated_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("precondition_failed", "投递记录已存在");
      }
      throw error;
    }
  }

  updateDelivery(delivery: DeliveryRecord, expectedAttempts: number): void {    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE deliveries
         SET source_kind = ?, source_id = ?, source_revision = ?, recipient = ?,
             template_id = ?, safe_args_json = ?, state = ?, attempts = ?,
             next_retry_at = ?, expires_at = ?, last_error_code = ?,
             supersedes_delivery_id = ?, created_at = ?, updated_at = ?
         WHERE delivery_id = ? AND attempts = ?`,
      )
      .run(
        delivery.source_kind,
        delivery.source_id,
        delivery.source_revision,
        delivery.recipient,
        delivery.template_id,
        json(delivery.safe_args),
        delivery.state,
        delivery.attempts,
        nullable(delivery.next_retry_at),
        delivery.expires_at,
        nullable(delivery.last_error_code),
        nullable(delivery.supersedes_delivery_id),
        delivery.created_at,
        delivery.updated_at,
        delivery.delivery_id,
        expectedAttempts,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "投递记录已变化，未执行本次写入");
    }
  }

  /**
   * 保留期计划：真实计数，不受 `listDeliveries` 的 100 条上限影响。
   *
   * 只按状态与 `updated_at` 计数，不读取载荷、收件人或正文。
   */
  countTerminalDeliveriesBefore(state: DeliveryState, cutoff: string): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS count FROM deliveries WHERE state = ? AND updated_at < ?",
      )
      .get(state, cutoff) as Row;
    return Number(row.count);
  }

  /** 同一口径下最老的 `updated_at`；没有匹配行时返回 `undefined`。 */
  oldestTerminalDeliveryAt(
    state: DeliveryState,
    cutoff: string,
  ): string | undefined {
    const row = this.db
      .prepare(
        "SELECT MIN(updated_at) AS oldest FROM deliveries WHERE state = ? AND updated_at < ?",
      )
      .get(state, cutoff) as Row;
    const oldest = row.oldest;
    return typeof oldest === "string" && oldest.length > 0 ? oldest : undefined;
  }

  findDeliveryAck(
    deliveryId: DeliveryId,
    recipient: string,
  ): DeliveryAck | undefined {
    const row = this.db
      .prepare(
        "SELECT * FROM delivery_acks WHERE delivery_id = ? AND recipient = ?",
      )
      .get(deliveryId, recipient) as Row | undefined;
    return row === undefined ? undefined : mapDeliveryAckRow(row);
  }

  insertDeliveryAck(ack: DeliveryAck): void {
    this.assertWritable();
    if (this.countDeliveryAcks() >= this.limits.maxDeliveryAcks) {
      throw new AppError("capacity_exceeded", "投递回执台账已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO delivery_acks
            (delivery_id, recipient, revision, acked_at)
           VALUES (?, ?, ?, ?)`,
        )
        .run(ack.delivery_id, ack.recipient, ack.revision, ack.acked_at);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("precondition_failed", "该通知已确认送达");
      }
      throw toAppError(error);
    }
  }

  countDeliveryAcks(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM delivery_acks")
      .get() as Row;
    return Number(row.count);
  }

  countDeliveries(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM deliveries").get() as Row;
    return Number(row.count);
  }

  countDeliveriesByTemplate(
    templateId: string,
    from: string,
    to: string,
  ): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS count FROM deliveries
         WHERE template_id = ?
           AND (CASE WHEN state = 'delivered' THEN updated_at
                     ELSE COALESCE(next_retry_at, created_at) END) >= ?
           AND (CASE WHEN state = 'delivered' THEN updated_at
                     ELSE COALESCE(next_retry_at, created_at) END) < ?`,
      )
      .get(templateId, from, to) as Row;
    return Number(row.count);
  }

  findDevice(deviceId: DeviceId): DeviceRegistration | undefined {
    const row = this.db
      .prepare("SELECT * FROM devices WHERE device_id = ?")
      .get(deviceId) as Row | undefined;
    return row === undefined ? undefined : mapDeviceRow(row);
  }

  listDevices(): readonly DeviceRegistration[] {
    const rows = this.db
      .prepare("SELECT * FROM devices ORDER BY created_at ASC, device_id ASC")
      .all() as Row[];
    return rows.map(mapDeviceRow);
  }

  insertDevice(device: DeviceRegistration): void {
    this.assertWritable();
    if (this.countDevices() >= this.limits.maxDevices) {
      throw new AppError("capacity_exceeded", "设备数量已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO devices
            (device_id, revision, state, label, credential_ref_json, node_id,
             paired_by, paired_at, last_verified_at, frozen_at, revoked_at,
             created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          device.device_id,
          device.revision,
          device.state,
          device.label,
          device.credential_ref === undefined ? null : json(device.credential_ref),
          nullable(device.node_id),
          device.paired_by,
          device.paired_at,
          nullable(device.last_verified_at),
          nullable(device.frozen_at),
          nullable(device.revoked_at),
          device.created_at,
          device.updated_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("precondition_failed", "设备已登记");
      }
      throw error;
    }
  }

  updateDevice(device: DeviceRegistration, expectedRevision: number): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE devices
         SET revision = ?, state = ?, label = ?, credential_ref_json = ?,
             node_id = ?, paired_by = ?, paired_at = ?, last_verified_at = ?,
             frozen_at = ?, revoked_at = ?, created_at = ?, updated_at = ?
         WHERE device_id = ? AND revision = ?`,
      )
      .run(
        device.revision,
        device.state,
        device.label,
        device.credential_ref === undefined ? null : json(device.credential_ref),
        nullable(device.node_id),
        device.paired_by,
        device.paired_at,
        nullable(device.last_verified_at),
        nullable(device.frozen_at),
        nullable(device.revoked_at),
        device.created_at,
        device.updated_at,
        device.device_id,
        expectedRevision,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "设备已变化，未执行本次写入");
    }
  }

  countDevices(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM devices").get() as Row;
    return Number(row.count);
  }

  findPairing(pairingId: PairingId): DevicePairing | undefined {
    const row = this.db
      .prepare("SELECT * FROM device_pairings WHERE pairing_id = ?")
      .get(pairingId) as Row | undefined;
    return row === undefined ? undefined : mapPairingRow(row);
  }

  findPairingByDevice(deviceId: DeviceId): DevicePairing | undefined {
    const row = this.db
      .prepare("SELECT * FROM device_pairings WHERE device_id = ?")
      .get(deviceId) as Row | undefined;
    return row === undefined ? undefined : mapPairingRow(row);
  }

  insertPairing(pairing: DevicePairing): void {
    this.assertWritable();
    if (this.countPairings() >= this.limits.maxDevicePairings) {
      throw new AppError("capacity_exceeded", "配对票据已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO device_pairings
            (pairing_id, revision, device_id, code_digest_ref_json,
             code_expires_at, attempts, max_attempts, state, consumed_at,
             created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          pairing.pairing_id,
          pairing.revision,
          pairing.device_id,
          json(pairing.code_digest_ref),
          pairing.code_expires_at,
          pairing.attempts,
          pairing.max_attempts,
          pairing.state,
          nullable(pairing.consumed_at),
          pairing.created_at,
          pairing.updated_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("precondition_failed", "设备已有配对票据");
      }
      throw error;
    }
  }

  updatePairing(pairing: DevicePairing, expectedRevision: number): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE device_pairings
         SET revision = ?, code_digest_ref_json = ?, code_expires_at = ?,
             attempts = ?, max_attempts = ?, state = ?, consumed_at = ?,
             updated_at = ?
         WHERE pairing_id = ? AND revision = ?`,
      )
      .run(
        pairing.revision,
        json(pairing.code_digest_ref),
        pairing.code_expires_at,
        pairing.attempts,
        pairing.max_attempts,
        pairing.state,
        nullable(pairing.consumed_at),
        pairing.updated_at,
        pairing.pairing_id,
        expectedRevision,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "配对票据已变化，未执行本次写入");
    }
  }

  countPairings(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM device_pairings")
      .get() as Row;
    return Number(row.count);
  }

  findApprovalChallenge(
    challengeId: ApprovalChallengeId,
  ): ApprovalChallenge | undefined {
    const row = this.db
      .prepare("SELECT * FROM approval_challenges WHERE challenge_id = ?")
      .get(challengeId) as Row | undefined;
    return row === undefined ? undefined : mapApprovalChallengeRow(row);
  }

  listApprovalChallengesForDevice(
    deviceId: DeviceId,
  ): readonly ApprovalChallenge[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM approval_challenges
         WHERE device_id = ?
         ORDER BY issued_at DESC, challenge_id DESC`,
      )
      .all(deviceId) as Row[];
    return rows.map(mapApprovalChallengeRow);
  }

  listApprovalChallengesForPlan(
    planId: PlanId,
  ): readonly ApprovalChallenge[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM approval_challenges
         WHERE plan_id = ?
         ORDER BY issued_at DESC, challenge_id DESC`,
      )
      .all(planId) as Row[];
    return rows.map(mapApprovalChallengeRow);
  }

  ensureApprovalChallengeCapacity(now: string): void {
    this.assertWritable();
    const limit = this.limits.maxApprovalChallenges;
    const count = this.countApprovalChallenges();
    if (count < limit) return;

    // 批准期限独立于挑战期限。先排除仍关联有效批准的已消费挑战，再从最旧行回收。
    const history = this.db.prepare(
      `WITH candidates AS (
         SELECT c.*, a.approval_id AS live_email_approval,
                COALESCE(s.approval_json, t.approval_json, m.approval_json) AS embedded_approval,
                COALESCE(s.state, t.state, m.state) AS embedded_plan_state
           FROM approval_challenges c
           LEFT JOIN action_approvals a ON c.subject_kind = 'email_action'
                AND a.plan_id = c.plan_id AND a.plan_revision = c.plan_revision
                AND a.device_id = c.device_id AND a.state = 'issued' AND a.expires_at > :now
           LEFT JOIN social_react_plans s ON c.subject_kind = 'social_react' AND s.plan_id = c.plan_id
           LEFT JOIN course_submission_plans t ON c.subject_kind = 'course_submission' AND t.plan_id = c.plan_id
           LEFT JOIN message_send_plans m ON c.subject_kind = 'message_send' AND m.plan_id = c.plan_id
          WHERE c.state IN ('consumed', 'invalidated')
             OR (c.state = 'issued' AND c.expires_at <= :now)
       )
       SELECT *, json_extract(embedded_approval, '$.nonce_ref.object_id') AS approval_nonce_id
         FROM candidates
        WHERE state <> 'consumed' OR (
          live_email_approval IS NULL AND NOT COALESCE(
            embedded_plan_state = 'approved'
            AND json_extract(embedded_approval, '$.plan_revision') = plan_revision
            AND json_extract(embedded_approval, '$.approver.device_id') = device_id
            AND json_extract(embedded_approval, '$.consumed_at') IS NULL
            AND json_extract(embedded_approval, '$.expires_at') > :now, 0)
        )
        ORDER BY issued_at ASC, challenge_id ASC
        LIMIT :budget`,
    ).all({ now, budget: Math.max(1, Math.floor(limit / 4)) }) as Row[];
    if (count - history.length >= limit) {
      throw new AppError("capacity_exceeded", "批准挑战已满，未执行本次写入");
    }

    const remove = this.db.prepare("DELETE FROM approval_challenges WHERE challenge_id = ?");
    const sharedNonce = this.db.prepare(
      `SELECT 1 FROM approval_challenges
        WHERE subject_kind = ? AND plan_id = ?
          AND json_extract(nonce_ref_json, '$.object_id') = ?
        LIMIT 1`,
    );
    for (const row of history) {
      const challenge = mapApprovalChallengeRow(row);
      remove.run(challenge.challenge_id);
      this.deleteObject(challenge.challenge_digest_ref);
      if (challenge.subject_kind === "email_action") continue;

      // 邮件摘要与 nonce 归计划所有。内嵌台账的摘要由挑战独占，nonce 可由
      // 同一台账计划的批准和其他挑战共享，仍有引用时保留，包括历史批准引用。
      this.deleteObject(challenge.payload_digest_ref);
      if (
        row.approval_nonce_id !== challenge.nonce_ref.object_id &&
        sharedNonce.get(challenge.subject_kind, challenge.plan_id, challenge.nonce_ref.object_id) === undefined
      ) {
        this.deleteObject(challenge.nonce_ref);
      }
    }
  }

  insertApprovalChallenge(challenge: ApprovalChallenge): void {
    this.assertWritable();
    if (this.countApprovalChallenges() >= this.limits.maxApprovalChallenges) {
      throw new AppError("capacity_exceeded", "批准挑战已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO approval_challenges
            (challenge_id, revision, subject_kind, device_id, plan_id,
             plan_revision, account_subject_ref_json, payload_digest_ref_json,
             nonce_ref_json, challenge_digest_ref_json, state, issued_at,
             expires_at, consumed_at, invalidated_at, assertion_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          challenge.challenge_id,
          challenge.revision,
          challenge.subject_kind,
          challenge.device_id,
          challenge.plan_id,
          challenge.plan_revision,
          json(challenge.account_subject_ref),
          json(challenge.payload_digest_ref),
          json(challenge.nonce_ref),
          json(challenge.challenge_digest_ref),
          challenge.state,
          challenge.issued_at,
          challenge.expires_at,
          nullable(challenge.consumed_at),
          nullable(challenge.invalidated_at),
          nullable(challenge.assertion_id),
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("precondition_failed", "批准挑战已存在");
      }
      throw error;
    }
  }

  updateApprovalChallenge(
    challenge: ApprovalChallenge,
    expectedRevision: number,
  ): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE approval_challenges
         SET revision = ?, state = ?, consumed_at = ?, invalidated_at = ?,
             assertion_id = ?
         WHERE challenge_id = ? AND revision = ?`,
      )
      .run(
        challenge.revision,
        challenge.state,
        nullable(challenge.consumed_at),
        nullable(challenge.invalidated_at),
        nullable(challenge.assertion_id),
        challenge.challenge_id,
        expectedRevision,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "批准挑战已变化，未执行本次写入");
    }
  }

  countApprovalChallenges(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM approval_challenges")
      .get() as Row;
    return Number(row.count);
  }

  findWebAuthnRegistrationChallenge(
    challengeId: ApprovalChallengeId,
  ): WebAuthnRegistrationChallenge | undefined {
    const row = this.db
      .prepare(
        "SELECT * FROM webauthn_registration_challenges WHERE challenge_id = ?",
      )
      .get(challengeId) as Row | undefined;
    return row === undefined
      ? undefined
      : mapWebAuthnRegistrationChallengeRow(row);
  }

  listWebAuthnRegistrationChallengesForDevice(
    deviceId: DeviceId,
  ): readonly WebAuthnRegistrationChallenge[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM webauthn_registration_challenges
         WHERE device_id = ?
         ORDER BY issued_at DESC, challenge_id DESC`,
      )
      .all(deviceId) as Row[];
    return rows.map(mapWebAuthnRegistrationChallengeRow);
  }

  insertWebAuthnRegistrationChallenge(
    challenge: WebAuthnRegistrationChallenge,
  ): void {
    this.assertWritable();
    const limit = this.limits.maxWebAuthnRegistrationChallenges;
    if (this.countWebAuthnRegistrationChallenges() >= limit) {
      this.db.prepare(
        `DELETE FROM webauthn_registration_challenges
          WHERE challenge_id IN (
            SELECT challenge_id FROM webauthn_registration_challenges
             WHERE state IN ('consumed', 'expired')
                OR (state = 'issued' AND expires_at <= ?)
             ORDER BY issued_at ASC, challenge_id ASC
             LIMIT ?
          )`,
      ).run(challenge.issued_at, Math.max(1, Math.floor(limit / 4)));
      if (this.countWebAuthnRegistrationChallenges() >= limit) {
        throw new AppError("capacity_exceeded", "WebAuthn 注册挑战已满");
      }
    }
    try {
      this.db
        .prepare(
          `INSERT INTO webauthn_registration_challenges
            (challenge_id, revision, device_id, challenge, origin, rp_id,
             state, issued_at, expires_at, consumed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          challenge.challenge_id,
          challenge.revision,
          challenge.device_id,
          challenge.challenge,
          challenge.origin,
          challenge.rp_id,
          challenge.state,
          challenge.issued_at,
          challenge.expires_at,
          nullable(challenge.consumed_at),
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("precondition_failed", "WebAuthn 注册挑战已存在");
      }
      throw error;
    }
  }

  updateWebAuthnRegistrationChallenge(
    challenge: WebAuthnRegistrationChallenge,
    expectedRevision: number,
  ): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE webauthn_registration_challenges
         SET revision = ?, state = ?, consumed_at = ?
         WHERE challenge_id = ? AND revision = ?`,
      )
      .run(
        challenge.revision,
        challenge.state,
        nullable(challenge.consumed_at),
        challenge.challenge_id,
        expectedRevision,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "WebAuthn 注册挑战已变化");
    }
  }

  countWebAuthnRegistrationChallenges(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM webauthn_registration_challenges")
      .get() as Row;
    return Number(row.count);
  }

  findWebAuthnLoginChallenge(
    challengeId: ApprovalChallengeId,
  ): WebAuthnLoginChallenge | undefined {
    const row = this.db
      .prepare("SELECT * FROM webauthn_login_challenges WHERE challenge_id = ?")
      .get(challengeId) as Row | undefined;
    return row === undefined ? undefined : mapWebAuthnLoginChallengeRow(row);
  }

  listWebAuthnLoginChallengesForDevice(
    deviceId: DeviceId,
  ): readonly WebAuthnLoginChallenge[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM webauthn_login_challenges
         WHERE device_id = ?
         ORDER BY issued_at DESC, challenge_id DESC`,
      )
      .all(deviceId) as Row[];
    return rows.map(mapWebAuthnLoginChallengeRow);
  }

  insertWebAuthnLoginChallenge(challenge: WebAuthnLoginChallenge): void {
    this.assertWritable();
    // AUDIT-37：终态（已消费/已过期）挑战不再可能被接受，但“被新挑战替代
    // 即过期”是既有语义，不能提前删除。只在容量压力下按最旧优先回收终态行，
    // 避免反复登录后全表占满、重启也不恢复。
    if (
      this.countWebAuthnLoginChallenges() >=
      this.limits.maxWebAuthnLoginChallenges
    ) {
      this.reclaimTerminalLoginChallenges();
    }
    if (
      this.countWebAuthnLoginChallenges() >=
      this.limits.maxWebAuthnLoginChallenges
    ) {
      throw new AppError("capacity_exceeded", "WebAuthn 登录挑战已满");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO webauthn_login_challenges
            (challenge_id, revision, device_id, challenge, origin, rp_id,
             state, issued_at, expires_at, consumed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          challenge.challenge_id,
          challenge.revision,
          challenge.device_id,
          challenge.challenge,
          challenge.origin,
          challenge.rp_id,
          challenge.state,
          challenge.issued_at,
          challenge.expires_at,
          nullable(challenge.consumed_at),
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("precondition_failed", "WebAuthn 登录挑战已存在");
      }
      throw error;
    }
  }

  updateWebAuthnLoginChallenge(
    challenge: WebAuthnLoginChallenge,
    expectedRevision: number,
  ): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE webauthn_login_challenges
         SET revision = ?, state = ?, consumed_at = ?
         WHERE challenge_id = ? AND revision = ?`,
      )
      .run(
        challenge.revision,
        challenge.state,
        nullable(challenge.consumed_at),
        challenge.challenge_id,
        expectedRevision,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "WebAuthn 登录挑战已变化");
    }
  }

  countWebAuthnLoginChallenges(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM webauthn_login_challenges")
      .get() as Row;
    return Number(row.count);
  }

  /**
   * AUDIT-37：容量压力下回收终态登录挑战。
   *
   * 只删除 `consumed`/`expired` 终态行（它们不可能再被接受），按签发时间最旧
   * 优先，最多回收容量的四分之一，保证单次写入有界；`issued` 行一律不动。
   * 被回收的挑战随后报告 `precondition_failed` 而非 `challenge_expired`，
   * 仍满足“旧断言不能重新消费”。
   */
  private reclaimTerminalLoginChallenges(): void {
    const budget = Math.max(
      1,
      Math.floor(this.limits.maxWebAuthnLoginChallenges / 4),
    );
    this.db
      .prepare(
        `DELETE FROM webauthn_login_challenges
          WHERE challenge_id IN (
            SELECT challenge_id FROM webauthn_login_challenges
             WHERE state IN ('consumed', 'expired')
             ORDER BY issued_at ASC, challenge_id ASC
             LIMIT ?
          )`,
      )
      .run(budget);
  }

  findAgentDelegation(id: string): AgentDelegationRecord | undefined {
    const row = this.db.prepare("SELECT record_json FROM agent_delegations WHERE id = ?")
      .get(id) as Row | undefined;
    return row === undefined ? undefined : readJsonField(row, "record_json", agentDelegationRecordSchema);
  }

  hasAgentDelegationRun(key: string): boolean {
    return this.db.prepare("SELECT 1 FROM agent_delegations WHERE run_key = ?").get(key) !== undefined;
  }

  listAgentDelegations(requestId: string): readonly AgentDelegationRecord[] {
    const rows = this.db.prepare("SELECT record_json FROM agent_delegations WHERE request_id = ? ORDER BY rowid")
      .all(requestId) as Row[];
    return rows.map((row) => readJsonField(row, "record_json", agentDelegationRecordSchema));
  }

  listAgentDelegationsForWorkItem(workItemId: string): readonly AgentDelegationRecord[] {
    const rows = this.db.prepare("SELECT record_json FROM agent_delegations WHERE work_item_id = ? ORDER BY rowid DESC")
      .all(workItemId) as Row[];
    return rows.map((row) => readJsonField(row, "record_json", agentDelegationRecordSchema));
  }

  listOpenAgentDelegationSessions(executor: string, profileId: string): readonly string[] {
    const rows = this.db.prepare(`
      SELECT DISTINCT coalesce(
        json_extract(record_json, '$.run.session_ref'),
        json_extract(record_json, '$.start_session_ref')
      ) AS session_ref
      FROM agent_delegations
      WHERE json_extract(record_json, '$.selection.executor') = ?
        AND json_extract(record_json, '$.profile_id') = ?
        AND json_extract(record_json, '$.state') IN ('dispatching', 'unknown', 'running', 'cancel_requested')
    `).all(executor, profileId) as Row[];
    return rows.flatMap((row) => typeof row.session_ref === "string" ? [row.session_ref] : []);
  }

  listCompletedCodexDelegations(actorKey: string, snapshotId: string, profileId: string): readonly AgentDelegationRecord[] {
    const rows = this.db.prepare(`
      SELECT d.record_json
      FROM mobile_agent_work_items w
      JOIN agent_delegations d ON d.work_item_id = w.work_item_id
      JOIN mobile_agent_requests r ON r.request_id = d.request_id AND r.work_item_id = w.work_item_id
      WHERE w.actor_key = ? AND r.actor_key = w.actor_key AND w.state <> 'forgotten'
        AND json_extract(d.record_json, '$.state') = 'completed'
        AND json_extract(d.record_json, '$.selection.executor') = 'codex'
        AND json_extract(d.record_json, '$.task.snapshot_id') = ?
        AND json_extract(d.record_json, '$.profile_id') = ?
      ORDER BY d.rowid DESC LIMIT 80
    `).all(actorKey, snapshotId, profileId) as Row[];
    return rows.map((row) => readJsonField(row, "record_json", agentDelegationRecordSchema));
  }

  insertAgentDelegation(record: AgentDelegationRecord): void {
    this.assertWritable();
    this.db.prepare(`INSERT INTO agent_delegations (id, request_id, work_item_id, revision, record_json)
      VALUES (?, ?, ?, ?, ?)`).run(record.id, record.request_id, record.work_item_id, record.revision, JSON.stringify(record));
  }

  updateAgentDelegation(record: AgentDelegationRecord): void {
    this.assertWritable();
    const key = "run" in record ? delegationRunKey(record.selection.executor, record.profile_id, record.run) : null;
    const result = this.db.prepare(`UPDATE agent_delegations SET revision = ?, run_key = ?, record_json = ?
      WHERE id = ? AND request_id = ? AND work_item_id = ? AND revision = ?`)
      .run(record.revision, key, JSON.stringify(record), record.id, record.request_id, record.work_item_id, record.revision - 1);
    if (result.changes === 0) throw new AppError("revision_conflict");
  }

  findMobileAgentRequest(
    requestId: string,
  ): MobileAgentRequestRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM mobile_agent_requests WHERE request_id = ?")
      .get(requestId) as Row | undefined;
    return row === undefined ? undefined : mapMobileAgentRequestRow(row);
  }

  listMobileAgentRequests(
    actorKey?: string | undefined,
  ): readonly MobileAgentRequestRecord[] {
    const rows =
      actorKey === undefined
        ? (this.db
            .prepare(
              `SELECT * FROM mobile_agent_requests
               ORDER BY created_at DESC, rowid DESC`,
            )
            .all() as Row[])
        : (this.db
            .prepare(
              `SELECT * FROM mobile_agent_requests
               WHERE actor_key = ?
               ORDER BY created_at DESC, rowid DESC`,
            )
            .all(actorKey) as Row[]);
    return rows.map(mapMobileAgentRequestRow);
  }

  findLatestSettledMobileAgentRequest(workItemId: WorkItemId, actorKey: string): MobileAgentRequestRecord | undefined {
    const row = this.db.prepare(
      `SELECT * FROM mobile_agent_requests
       WHERE work_item_id = ? AND actor_key = ? AND state = 'settled'
       ORDER BY rowid DESC LIMIT 1`,
    ).get(workItemId, actorKey) as Row | undefined;
    return row === undefined ? undefined : mapMobileAgentRequestRow(row);
  }

  listSettledMobileAgentRequestsWithAttachments(
    actorKey: string, from: string, before: string, limit: number,
    after?: Pick<MobileAgentRequestRecord, "created_at" | "request_id">,
  ): readonly MobileAgentRequestRecord[] {
    const rows = this.db.prepare(
      `SELECT * FROM mobile_agent_requests AS requests
       WHERE actor_key = ? AND state = 'settled' AND created_at >= ? AND created_at < ?
         AND (created_at, request_id) < (?, ?)
         AND (images_ref_json IS NOT NULL OR files_ref_json IS NOT NULL OR outputs_ref_json IS NOT NULL
           OR EXISTS (SELECT 1 FROM mobile_agent_uploads WHERE accepted_request_id = COALESCE(
             (SELECT source_request_id FROM mobile_agent_attachment_reuse WHERE request_id = requests.request_id),
             requests.request_id)))
       ORDER BY created_at DESC, request_id DESC
       LIMIT ?`,
    ).all(actorKey, from, before, after?.created_at ?? before, after?.request_id ?? "", limit) as Row[];
    return rows.map(mapMobileAgentRequestRow);
  }

  listPreviousMobileAgentWorkItemRequests(
    workItemId: WorkItemId,
    requestId: string,
    actorKey: string,
    limit: number,
    states: "settled" | "any",
  ): readonly MobileAgentRequestRecord[] {
    // Insertion order still holds when consecutive requests share a timestamp.
    const stateFilter = states === "settled" ? "AND state = 'settled'" : "";
    const rows = this.db.prepare(
      `SELECT * FROM mobile_agent_requests
       WHERE work_item_id = ? AND actor_key = ? ${stateFilter}
         AND rowid < (SELECT rowid FROM mobile_agent_requests WHERE request_id = ?)
       ORDER BY rowid DESC LIMIT ?`,
    ).all(workItemId, actorKey, requestId, limit) as Row[];
    return rows.map(mapMobileAgentRequestRow);
  }

  listSettledMobileAgentRequestsWithPcFiles(actorKey: string, limit: number, workItemId?: WorkItemId): readonly MobileAgentRequestRecord[] {
    const scope = workItemId === undefined ? "" : "AND work_item_id = ?";
    const rows = this.db.prepare(
      `SELECT * FROM mobile_agent_requests AS requests
       WHERE actor_key = ? ${scope} AND state = 'settled' AND EXISTS (
         SELECT 1 FROM mobile_agent_artifacts
         WHERE request_id = requests.request_id AND kind IN ('pc_file', 'pc_pdf', 'pc_workbook')
       )
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    ).all(actorKey, ...(workItemId === undefined ? [] : [workItemId]), limit) as Row[];
    return rows.map(mapMobileAgentRequestRow);
  }

  insertMobileAgentRequest(record: MobileAgentRequestRecord): void {
    this.assertWritable();
    try {
      this.db
        .prepare(
          `INSERT INTO mobile_agent_requests
            (request_id, parent_request_id, branch_from_request_id, work_item_id, actor_key, input_ref_json, images_ref_json,
             files_ref_json, outputs_ref_json, state, run_id,
             response_ref_json, document_sources_ref_json, group_message_sources_ref_json,
             active_input_mode, error_code, pi_user_entry_id, pi_branch_from_entry_id,
             created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          record.request_id,
          nullable(record.parent_request_id),
          nullable(record.branch_from_request_id),
          nullable(record.work_item_id),
          record.actor_key,
          json(record.input_ref),
          record.images_ref === undefined ? null : json(record.images_ref),
          record.files_ref === undefined ? null : json(record.files_ref),
          record.outputs_ref === undefined ? null : json(record.outputs_ref),
          record.state,
          nullable(record.run_id),
          nullable(
            record.response_ref === undefined
              ? undefined
              : JSON.stringify(record.response_ref),
          ),
          record.document_sources_ref === undefined ? null : json(record.document_sources_ref),
          record.group_message_sources_ref === undefined ? null : json(record.group_message_sources_ref),
          nullable(record.active_input_mode),
          nullable(record.error_code),
          nullable(record.pi_user_entry_id),
          nullable(record.pi_branch_from_entry_id),
          record.created_at,
          record.updated_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("precondition_failed", "手机 Pi 请求已存在");
      }
      throw error;
    }
  }

  updateMobileAgentRequest(record: MobileAgentRequestRecord): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE mobile_agent_requests
         SET work_item_id = ?, files_ref_json = ?, outputs_ref_json = ?, state = ?, run_id = ?,
             response_ref_json = ?, document_sources_ref_json = ?, group_message_sources_ref_json = ?,
             active_input_mode = ?, error_code = ?, pi_user_entry_id = ?,
             pi_branch_from_entry_id = ?, updated_at = ?
         WHERE request_id = ?`,
      )
      .run(
        nullable(record.work_item_id),
        record.files_ref === undefined ? null : json(record.files_ref),
        record.outputs_ref === undefined ? null : json(record.outputs_ref),
        record.state,
        nullable(record.run_id),
        nullable(
          record.response_ref === undefined
            ? undefined
            : JSON.stringify(record.response_ref),
        ),
        record.document_sources_ref === undefined ? null : json(record.document_sources_ref),
        record.group_message_sources_ref === undefined ? null : json(record.group_message_sources_ref),
        nullable(record.active_input_mode),
        nullable(record.error_code),
        nullable(record.pi_user_entry_id),
        nullable(record.pi_branch_from_entry_id),
        record.updated_at,
        record.request_id,
      );
    if (result.changes === 0) {
      throw new AppError("precondition_failed", "手机 Pi 请求不存在");
    }
  }

  findMobileAgentWorkItem(
    workItemId: WorkItemId,
  ): MobileAgentWorkItemRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM mobile_agent_work_items WHERE work_item_id = ?")
      .get(workItemId) as Row | undefined;
    return row === undefined ? undefined : mapMobileAgentWorkItemRow(row);
  }

  findActiveMobileAgentRequestForWorkItem(
    workItemId: WorkItemId,
  ): MobileAgentRequestRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM mobile_agent_requests
         WHERE work_item_id = ?
           AND state IN ('accepted', 'queued', 'running')
         ORDER BY created_at DESC, request_id DESC
         LIMIT 1`,
      )
      .get(workItemId) as Row | undefined;
    return row === undefined ? undefined : mapMobileAgentRequestRow(row);
  }

  insertMobileAgentWorkItem(record: MobileAgentWorkItemRecord): void {
    this.assertWritable();
    try {
      this.db
        .prepare(
          `INSERT INTO mobile_agent_work_items
            (work_item_id, actor_key, state, workspace_id, model_option_id,
             thinking_level, session_id, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          record.work_item_id,
          record.actor_key,
          record.state,
          nullable(record.workspace_id),
          nullable(record.model_option_id),
          nullable(record.thinking_level),
          nullable(record.session_id),
          record.revision,
          record.created_at,
          record.updated_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("precondition_failed", "手机 Pi 工作项已存在");
      }
      throw error;
    }
  }

  updateMobileAgentWorkItem(
    record: MobileAgentWorkItemRecord,
    expectedRevision: number,
  ): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE mobile_agent_work_items
         SET state = ?, workspace_id = ?, model_option_id = ?,
             thinking_level = ?, session_id = ?, revision = ?, updated_at = ?
         WHERE work_item_id = ? AND revision = ?`,
      )
      .run(
        record.state,
        nullable(record.workspace_id),
        nullable(record.model_option_id),
        nullable(record.thinking_level),
        nullable(record.session_id),
        record.revision,
        record.updated_at,
        record.work_item_id,
        expectedRevision,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict");
    }
  }

  findMobileAgentSessionCheckpoint(
    workItemId: WorkItemId,
  ): MobileAgentSessionCheckpointRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM mobile_agent_session_checkpoints
         WHERE work_item_id = ?`,
      )
      .get(workItemId) as Row | undefined;
    return row === undefined
      ? undefined
      : mapMobileAgentSessionCheckpointRow(row);
  }

  saveMobileAgentSessionCheckpoint(
    record: MobileAgentSessionCheckpointRecord,
  ): void {
    this.assertWritable();
    const previous = this.findMobileAgentSessionCheckpoint(record.work_item_id);
    this.db
      .prepare(
        `INSERT INTO mobile_agent_session_checkpoints
          (work_item_id, session_id, session_format, payload_ref_json,
           entry_count, leaf_entry_id, created_at, updated_at, covered_request_id,
           context_percent, context_compaction)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(work_item_id) DO UPDATE SET
           session_id = excluded.session_id,
           session_format = excluded.session_format,
           payload_ref_json = excluded.payload_ref_json,
           entry_count = excluded.entry_count,
           leaf_entry_id = excluded.leaf_entry_id,
           updated_at = excluded.updated_at,
           covered_request_id = excluded.covered_request_id,
           context_percent = excluded.context_percent,
           context_compaction = excluded.context_compaction`,
      )
      .run(
        record.work_item_id,
        record.session_id,
        record.session_format,
        json(record.payload_ref),
        record.entry_count,
        nullable(record.leaf_entry_id),
        record.created_at,
        record.updated_at,
        nullable(record.covered_request_id),
        nullable(record.context?.percent),
        record.context?.compaction === "running" ? null : nullable(record.context?.compaction),
      );
    if (
      previous !== undefined &&
      previous.payload_ref.object_id !== record.payload_ref.object_id
    ) {
      this.db
        .prepare(
          `DELETE FROM objects
           WHERE object_id = ? AND object_kind = 'mobile_agent_session_checkpoint'`,
        )
        .run(previous.payload_ref.object_id);
    }
  }

  deleteMobileAgentSessionCheckpoint(workItemId: WorkItemId): void {
    this.assertWritable();
    const checkpoint = this.findMobileAgentSessionCheckpoint(workItemId);
    if (checkpoint === undefined) {
      return;
    }
    this.deleteObject(checkpoint.payload_ref);
    this.db
      .prepare(
        "DELETE FROM mobile_agent_session_checkpoints WHERE work_item_id = ?",
      )
      .run(workItemId);
  }

  findMobileAgentHandoff(
    requestId: string,
  ): MobileAgentHandoffRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM mobile_agent_handoffs WHERE request_id = ?")
      .get(requestId) as Row | undefined;
    return row === undefined ? undefined : mapMobileAgentHandoffRow(row);
  }

  insertMobileAgentHandoff(record: MobileAgentHandoffRecord): void {
    this.assertWritable();
    const handoff = record.handoff;
    try {
      this.db
        .prepare(
          `INSERT INTO mobile_agent_handoffs
            (request_id, kind, object_id, revision, ledger, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          record.request_id,
          handoff.kind,
          handoff.object_id,
          handoff.revision,
          nullable(
            handoff.kind === "action_preview" ? handoff.ledger : undefined,
          ),
          record.created_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("precondition_failed", "手机 Pi 请求关联已存在");
      }
      throw error;
    }
  }

  findMobileUpload(id: string): MobileUploadRecord | undefined {
    const row = this.db.prepare("SELECT * FROM mobile_agent_uploads WHERE upload_id = ?").get(id);
    return row === undefined ? undefined : mapMobileUploadRow(row);
  }

  listBoundMobileUploads(requestId: string): readonly MobileUploadRecord[] {
    return this.db.prepare(`SELECT * FROM mobile_agent_uploads WHERE accepted_request_id = COALESCE(
      (SELECT source_request_id FROM mobile_agent_attachment_reuse WHERE request_id = ?), ?) ORDER BY file_index`)
      .all(requestId, requestId).map(mapMobileUploadRow);
  }

  findMobileAgentAttachmentSource(requestId: string): string | undefined {
    const row = this.db.prepare("SELECT source_request_id FROM mobile_agent_attachment_reuse WHERE request_id = ?").get(requestId);
    return row === undefined ? undefined : readString(row, "source_request_id");
  }

  linkMobileAgentAttachments(requestId: string, sourceRequestId: string): void {
    this.assertWritable();
    this.db.prepare("INSERT INTO mobile_agent_attachment_reuse (request_id, source_request_id) VALUES (?, ?)")
      .run(requestId, sourceRequestId);
  }

  listPendingMobileUploads(requestId: string, actorKey: string, updatedSince: string): readonly MobileUploadDraftFile[] {
    return this.db.prepare(`SELECT upload_id, name, mime_type, byte_length, received_bytes FROM mobile_agent_uploads
      WHERE request_id = ? AND actor_key = ? AND updated_at > ?
        AND accepted_request_id IS NULL AND output_state IS NULL
      ORDER BY rowid`).all(requestId, actorKey, updatedSince).map((row) => {
        const mime = mobileUploadImageMimeType(readString(row, "mime_type"));
        return {
          upload_id: readString(row, "upload_id"),
          name: readString(row, "name"),
          byte_length: readNumber(row, "byte_length"),
          received_bytes: readNumber(row, "received_bytes"),
          ...(mime === undefined ? {} : { image_mime_type: mime }),
        };
      });
  }

  findMobileUploadDraft(requestId: string, actorKey: string, updatedSince: string): MobileUploadDraftText | undefined {
    const row = this.db.prepare(`SELECT input, parent_request_id, options_json FROM mobile_agent_upload_drafts
      WHERE request_id = ? AND actor_key = ? AND updated_at > ?`).get(requestId, actorKey, updatedSince);
    return row === undefined ? undefined : {
      input: readString(row, "input"),
      ...(row.parent_request_id === null ? {} : { parent_request_id: readString(row, "parent_request_id") }),
      ...(row.options_json === null ? {} : {
        options: mobileUploadDraftOptionsSchema.parse(JSON.parse(readString(row, "options_json"))),
      }),
    };
  }

  saveMobileUploadDraft(requestId: string, actorKey: string, now: string, draft: MobileUploadDraftText): void {
    this.assertWritable();
    this.db.prepare(`INSERT INTO mobile_agent_upload_drafts (request_id, actor_key, parent_request_id, input, updated_at, options_json)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(request_id, actor_key) DO UPDATE SET
        input = excluded.input, updated_at = excluded.updated_at, options_json = excluded.options_json`)
      .run(requestId, actorKey, nullable(draft.parent_request_id), draft.input, now, JSON.stringify(draft.options) ?? null);
  }

  deleteMobileUploadDraft(requestId: string, actorKey: string): void {
    this.assertWritable();
    this.db.prepare("DELETE FROM mobile_agent_upload_drafts WHERE request_id = ? AND actor_key = ?")
      .run(requestId, actorKey);
  }

  insertMobileUpload(record: MobileUploadRecord): void {
    this.assertWritable();
    this.db.prepare(`INSERT INTO mobile_agent_uploads
      (upload_id, request_id, actor_key, name, mime_type, byte_length, chunk_hashes_json, updated_at, output_state)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(record.upload_id, record.request_id, record.actor_key,
        record.name, record.mime_type, record.byte_length, JSON.stringify(record.chunks), record.updated_at,
        nullable(record.output_state));
  }

  reservedMobileUploadBytes(): number {
    const row = this.db.prepare(`SELECT
      (SELECT COALESCE(SUM(byte_length), 0) FROM mobile_agent_uploads)
      + (SELECT COALESCE(SUM(length(CAST(input AS BLOB)) + COALESCE(length(CAST(options_json AS BLOB)), 0)), 0)
         FROM mobile_agent_upload_drafts) AS reserved`).get()!;
    return readNumber(row, "reserved");
  }

  appendMobileUploadChunk(id: string, index: number, bytes: Uint8Array, now: string): void {
    this.assertWritable();
    this.db.prepare("INSERT INTO mobile_agent_upload_chunks VALUES (?, ?, ?)").run(id, index, bytes);
    this.db.prepare(`UPDATE mobile_agent_uploads SET received_bytes = received_bytes + ?, updated_at = ? WHERE upload_id = ?`)
      .run(bytes.byteLength, now, id);
  }

  readMobileUploadChunk(id: string, index: number, start: number, length: number): Uint8Array | undefined {
    const content = this.db.prepare(`SELECT substr(content, ?, ?) AS content FROM mobile_agent_upload_chunks
      WHERE upload_id = ? AND chunk_index = ?`).get(start + 1, length, id, index)?.content;
    if (content === undefined || content instanceof Uint8Array) return content;
    throw new AppError("internal_error", "附件分块无效");
  }

  bindMobileUpload(id: string, fileIndex: number): void {
    this.assertWritable();
    this.db.prepare(`UPDATE mobile_agent_uploads SET accepted_request_id = request_id, file_index = ? WHERE upload_id = ?`)
      .run(fileIndex, id);
  }

  completeMobileUploadOutput(id: string): void {
    this.assertWritable();
    const result = this.db.prepare(`UPDATE mobile_agent_uploads SET output_state = 'ready'
      WHERE upload_id = ? AND output_state = 'writing' AND received_bytes = byte_length`).run(id);
    if (result.changes !== 1) throw new AppError("precondition_failed", "结果文件还未写完");
  }

  deleteIncompleteMobileOutputs(requestId: string): void {
    this.assertWritable();
    this.db.prepare("DELETE FROM mobile_agent_uploads WHERE request_id = ? AND output_state = 'writing'").run(requestId);
  }

  deleteMobileUpload(id: string): void {
    this.assertWritable();
    this.db.prepare(`DELETE FROM mobile_agent_uploads WHERE upload_id = ? AND accepted_request_id IS NULL
      AND (output_state IS NULL OR output_state = 'writing')`).run(id);
  }

  pruneMobileUploads(before: string): void {
    this.assertWritable();
    this.db.prepare(`DELETE FROM mobile_agent_uploads WHERE accepted_request_id IS NULL AND updated_at <= ?
      AND (output_state IS NULL OR output_state = 'writing')`).run(before);
    this.db.prepare("DELETE FROM mobile_agent_upload_drafts WHERE updated_at <= ?").run(before);
  }

  deleteMobileUploadsForWorkItem(workItemId: WorkItemId): void {
    this.assertWritable();
    this.db.prepare(`DELETE FROM mobile_agent_uploads WHERE request_id IN
      (SELECT request_id FROM mobile_agent_requests WHERE work_item_id = ?)`).run(workItemId);
    this.db.prepare(`DELETE FROM mobile_agent_uploads
      WHERE accepted_request_id IS NULL AND output_state IS NULL AND EXISTS (
        SELECT 1 FROM mobile_agent_upload_drafts AS draft
        JOIN mobile_agent_requests AS parent ON parent.request_id = draft.parent_request_id
        WHERE parent.work_item_id = ? AND draft.request_id = mobile_agent_uploads.request_id
          AND draft.actor_key = mobile_agent_uploads.actor_key
      )`).run(workItemId);
    this.db.prepare(`DELETE FROM mobile_agent_upload_drafts WHERE parent_request_id IN (
      SELECT request_id FROM mobile_agent_requests WHERE work_item_id = ?
    )`).run(workItemId);
  }

  listMobileAgentArtifacts(
    requestId: string,
  ): readonly MobileAgentArtifactRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM mobile_agent_artifacts
         WHERE request_id = ?
         ORDER BY created_at ASC, object_id ASC`,
      )
      .all(requestId) as Row[];
    return rows.map(mapMobileAgentArtifactRow);
  }

  insertMobileAgentArtifact(record: MobileAgentArtifactRecord): void {
    this.assertWritable();
    const artifact = record.artifact;
    this.db
      .prepare(
        `INSERT INTO mobile_agent_artifacts
          (request_id, kind, object_id, revision, ledger, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(request_id, kind, object_id) DO UPDATE SET
           revision = MAX(mobile_agent_artifacts.revision, excluded.revision)`,
      )
      .run(
        record.request_id,
        artifact.kind,
        artifact.object_id,
        artifact.revision,
        nullable(
          artifact.kind === "action_preview"
            ? artifact.ledger
            : undefined,
        ),
        record.created_at,
      );
  }

  findAutomationPolicy(policyId: AutomationId): AutomationPolicy | undefined {
    const row = this.db
      .prepare("SELECT * FROM automation_policies WHERE policy_id = ?")
      .get(policyId) as Row | undefined;
    return row === undefined ? undefined : mapAutomationPolicyRow(row);
  }

  listAutomationPolicies(): readonly AutomationPolicy[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM automation_policies ORDER BY created_at ASC, policy_id ASC",
      )
      .all() as Row[];
    return rows.map(mapAutomationPolicyRow);
  }

  insertAutomationPolicy(policy: AutomationPolicy): void {
    this.assertWritable();
    if (this.countAutomationPolicies() >= this.limits.maxAutomationPolicies) {
      throw new AppError("capacity_exceeded", "自动化策略已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO automation_policies
            (policy_id, revision, template_id, state, account_ids_json,
             schedule_json, paused_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          policy.policy_id,
          policy.revision,
          policy.template_id,
          policy.state,
          json(policy.account_ids),
          nullable(
            policy.schedule === undefined
              ? undefined
              : JSON.stringify(policy.schedule),
          ),
          nullable(policy.paused_at),
          policy.created_at,
          policy.updated_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("precondition_failed", "自动化策略已登记");
      }
      throw error;
    }
  }

  updateAutomationPolicy(policy: AutomationPolicy, expectedRevision: number): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE automation_policies
         SET revision = ?, template_id = ?, state = ?, account_ids_json = ?,
             schedule_json = ?, paused_at = ?, created_at = ?, updated_at = ?
         WHERE policy_id = ? AND revision = ?`,
      )
      .run(
        policy.revision,
        policy.template_id,
        policy.state,
        json(policy.account_ids),
        nullable(
          policy.schedule === undefined
            ? undefined
            : JSON.stringify(policy.schedule),
        ),
        nullable(policy.paused_at),
        policy.created_at,
        policy.updated_at,
        policy.policy_id,
        expectedRevision,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "自动化策略已变化，未执行本次写入");
    }
  }

  countAutomationPolicies(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM automation_policies")
      .get() as Row;
    return Number(row.count);
  }

  findAutomationOccurrence(
    policyId: AutomationId,
    occurrenceStart: string,
  ): AutomationOccurrence | undefined {
    const row = this.db
      .prepare(
        "SELECT * FROM automation_occurrences WHERE policy_id = ? AND occurrence_start = ?",
      )
      .get(policyId, occurrenceStart) as Row | undefined;
    return row === undefined ? undefined : mapAutomationOccurrenceRow(row);
  }

  countProducedOccurrences(
    policyId: AutomationId,
    fromInstant: string,
    toInstant: string,
  ): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS count FROM automation_occurrences
          WHERE policy_id = ? AND status = 'produced'
            AND suggestion_count > 0
            AND occurrence_start >= ? AND occurrence_start < ?`,
      )
      .get(policyId, fromInstant, toInstant) as Row;
    return Number(row.count);
  }

  listAutomationOccurrences(limit: number): readonly AutomationOccurrence[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM automation_occurrences
          ORDER BY occurrence_start DESC, occurrence_id ASC LIMIT ?`,
      )
      .all(limit) as Row[];
    return rows.map(mapAutomationOccurrenceRow);
  }

  insertAutomationOccurrence(occurrence: AutomationOccurrence): void {
    this.assertWritable();
    if (this.countAutomationOccurrences() >= this.limits.maxAutomationOccurrences) {
      throw new AppError(
        "capacity_exceeded",
        "调度 occurrence 台账已满，未执行本次写入",
      );
    }
    try {
      this.db
        .prepare(
          `INSERT INTO automation_occurrences
            (occurrence_id, policy_id, occurrence_start, status,
             suggestion_count, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          occurrence.occurrence_id,
          occurrence.policy_id,
          occurrence.occurrence_start,
          occurrence.status,
          occurrence.suggestion_count,
          occurrence.created_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("request_id_conflict", "同一计划窗口已记录");
      }
      throw toAppError(error);
    }
  }

  countAutomationOccurrences(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM automation_occurrences")
      .get() as Row;
    return Number(row.count);
  }

  findSuggestion(suggestionId: SuggestionId): Suggestion | undefined {
    const row = this.db
      .prepare("SELECT * FROM suggestions WHERE suggestion_id = ?")
      .get(suggestionId) as Row | undefined;
    return row === undefined ? undefined : mapSuggestionRow(row);
  }

  findSuggestionByDedupe(dedupeKey: string): Suggestion | undefined {
    const row = this.db
      .prepare("SELECT * FROM suggestions WHERE dedupe_key = ?")
      .get(dedupeKey) as Row | undefined;
    return row === undefined ? undefined : mapSuggestionRow(row);
  }

  listSuggestionsByPolicy(policyId: AutomationId): readonly Suggestion[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM suggestions WHERE policy_id = ? ORDER BY proposed_at ASC, suggestion_id ASC",
      )
      .all(policyId) as Row[];
    return rows.map(mapSuggestionRow);
  }

  listSuggestions(limit: number): readonly Suggestion[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM suggestions ORDER BY proposed_at DESC, suggestion_id ASC LIMIT ?",
      )
      .all(limit) as Row[];
    return rows.map(mapSuggestionRow);
  }

  insertSuggestion(suggestion: Suggestion): void {
    this.assertWritable();
    if (this.countSuggestions() >= this.limits.maxSuggestions) {
      throw new AppError("capacity_exceeded", "建议台账已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO suggestions
            (suggestion_id, revision, policy_id, kind, subject_kind, subject_id,
             subject_revision, dedupe_key, status, snooze_until, proposed_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          suggestion.suggestion_id,
          suggestion.revision,
          suggestion.policy_id,
          suggestion.kind,
          suggestion.subject_kind,
          suggestion.subject_id,
          suggestion.subject_revision,
          suggestion.dedupe_key,
          suggestion.status,
          nullable(suggestion.snooze_until),
          suggestion.proposed_at,
          suggestion.updated_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("request_id_conflict", "同一对象版本已有一条建议");
      }
      throw toAppError(error);
    }
  }

  updateSuggestion(suggestion: Suggestion, expectedRevision: number): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE suggestions
          SET revision = ?, policy_id = ?, kind = ?, subject_kind = ?, subject_id = ?,
              subject_revision = ?, dedupe_key = ?, status = ?, snooze_until = ?,
              proposed_at = ?, updated_at = ?
          WHERE suggestion_id = ? AND revision = ?`,
      )
      .run(
        suggestion.revision,
        suggestion.policy_id,
        suggestion.kind,
        suggestion.subject_kind,
        suggestion.subject_id,
        suggestion.subject_revision,
        suggestion.dedupe_key,
        suggestion.status,
        nullable(suggestion.snooze_until),
        suggestion.proposed_at,
        suggestion.updated_at,
        suggestion.suggestion_id,
        expectedRevision,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "建议已变化，未执行本次写入");
    }
  }

  countSuggestions(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM suggestions")
      .get() as Row;
    return Number(row.count);
  }

  listSuggestionPrompts(
    suggestionId?: SuggestionId | undefined,
  ): readonly SuggestionPrompt[] {
    const rows = (
      suggestionId === undefined
        ? this.db
            .prepare(
              `SELECT * FROM suggestion_prompts
               ORDER BY created_at DESC, suggestion_id ASC, ordinal ASC`,
            )
            .all()
        : this.db
            .prepare(
              `SELECT * FROM suggestion_prompts
               WHERE suggestion_id = ?
               ORDER BY created_at DESC, suggestion_revision DESC, ordinal ASC`,
            )
            .all(suggestionId)
    ) as Row[];
    return rows.map(mapSuggestionPromptRow);
  }

  findSuggestionPrompt(promptId: string): SuggestionPrompt | undefined {
    const row = this.db
      .prepare("SELECT * FROM suggestion_prompts WHERE prompt_id = ?")
      .get(promptId) as Row | undefined;
    return row === undefined ? undefined : mapSuggestionPromptRow(row);
  }

  findApprovedSuggestionPromptForRequest(requestId: string): SuggestionPrompt | undefined {
    const row = this.db.prepare("SELECT * FROM suggestion_prompts WHERE request_id = ? AND status = 'approved'")
      .get(requestId) as Row | undefined;
    return row === undefined ? undefined : mapSuggestionPromptRow(row);
  }

  updateSuggestionPreparationSteps(requestId: string, states: readonly ProposalStepState[]): void {
    this.assertWritable();
    const result = this.db.prepare(
      "UPDATE suggestion_prompts SET preparation_step_states_json = ? WHERE request_id = ? AND status = 'approved'",
    ).run(JSON.stringify(states), requestId);
    if (result.changes !== 1) throw new AppError("precondition_failed", "提案未批准");
  }

  findSuggestionPromptReplacement(previousId: string): SuggestionPrompt | undefined {
    const row = this.db.prepare("SELECT * FROM suggestion_prompts WHERE previous_prompt_id = ?").get(previousId) as Row | undefined;
    return row === undefined ? undefined : mapSuggestionPromptRow(row);
  }

  findRevisedSuggestionPrompt(previousId: string, digest: string): SuggestionPrompt | undefined {
    const row = this.db
      .prepare("SELECT * FROM suggestion_prompts WHERE previous_prompt_id = ? AND revision_digest = ?")
      .get(previousId, digest) as Row | undefined;
    return row === undefined ? undefined : mapSuggestionPromptRow(row);
  }

  replaceSuggestionPrompt(previousId: string, digest: string, prompt: SuggestionPrompt): void {
    this.assertWritable();
    const result = this.db.prepare(
      `UPDATE suggestion_prompts
       SET previous_prompt_id = prompt_id, revision_digest = ?, prompt_id = ?, request_id = ?,
           title = ?, overview = ?, facts_json = ?, action_steps_json = ?, prompt = ?, revision_feedback_json = ?,
           time_bucket = ?, created_at = ?, snoozed_until = NULL
       WHERE prompt_id = ? AND status = 'proposed' AND dismissed_at IS NULL
         AND (snoozed_until IS NULL OR snoozed_until <= ?)`,
    ).run(
      digest, prompt.prompt_id, prompt.request_id, prompt.title, prompt.overview,
      JSON.stringify(prompt.facts), JSON.stringify(prompt.action_steps), prompt.prompt,
      prompt.revision_feedback === undefined ? null : JSON.stringify(prompt.revision_feedback),
      prompt.time_bucket, prompt.created_at, previousId, prompt.created_at,
    );
    if (result.changes !== 1) throw new AppError("revision_conflict", "提案状态已变化");
  }

  insertSuggestionPrompt(prompt: SuggestionPrompt): void {
    this.assertWritable();
    try {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO suggestion_prompts
            (prompt_id, suggestion_id, suggestion_revision, kind, time_bucket,
             ordinal, title, overview, facts_json, action_steps_json,
             prompt, request_id, status,
             created_at, approved_at, snoozed_until, dismissed_at, revision_feedback_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          prompt.prompt_id,
          prompt.suggestion_id,
          prompt.suggestion_revision,
          prompt.kind,
          prompt.time_bucket,
          prompt.ordinal,
          prompt.title,
          prompt.overview,
          JSON.stringify(prompt.facts),
          JSON.stringify(prompt.action_steps),
          prompt.prompt,
          prompt.request_id,
          prompt.status,
          prompt.created_at,
          prompt.approved_at ?? null,
          prompt.snoozed_until ?? null,
          prompt.dismissed_at ?? null,
          prompt.revision_feedback === undefined ? null : JSON.stringify(prompt.revision_feedback),
        );
    } catch (error) {
      throw toAppError(error);
    }
  }

  markSuggestionPromptApproved(promptId: string, approvedAt: string): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE suggestion_prompts
         SET status = 'approved', approved_at = ?, snoozed_until = NULL
         WHERE prompt_id = ? AND status = 'proposed' AND dismissed_at IS NULL
           AND (snoozed_until IS NULL OR snoozed_until <= ?)`,
      )
      .run(approvedAt, promptId, approvedAt);
    if (result.changes === 0) {
      const existing = this.findSuggestionPrompt(promptId);
      if (existing?.status !== "approved") {
        throw new AppError("revision_conflict", "提案状态已变化");
      }
    }
  }

  setSuggestionPromptDisposition(
    promptId: string,
    disposition: { snoozed_until: string } | { dismissed_at: string },
  ): void {
    this.assertWritable();
    const values = "dismissed_at" in disposition
      ? [null, disposition.dismissed_at] as const
      : [disposition.snoozed_until, null] as const;
    const result = this.db.prepare(
      `UPDATE suggestion_prompts SET snoozed_until = ?, dismissed_at = ?
       WHERE prompt_id = ? AND status = 'proposed' AND dismissed_at IS NULL`,
    ).run(...values, promptId);
    if (result.changes === 0) throw new AppError("revision_conflict", "提案状态已变化");
  }

  findSuggestionPromptRun(
    suggestionId: SuggestionId,
    suggestionRevision: number,
  ): SuggestionPromptRun | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM suggestion_prompt_runs
         WHERE suggestion_id = ? AND suggestion_revision = ?`,
      )
      .get(suggestionId, suggestionRevision) as Row | undefined;
    return row === undefined ? undefined : mapSuggestionPromptRunRow(row);
  }

  insertSuggestionPromptRun(run: SuggestionPromptRun): void {
    this.assertWritable();
    try {
      this.db
        .prepare(
          `INSERT INTO suggestion_prompt_runs
            (suggestion_id, suggestion_revision, status, prompt_count, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(
          run.suggestion_id,
          run.suggestion_revision,
          run.status,
          run.prompt_count,
          run.created_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("request_id_conflict", "同一建议版本已调研");
      }
      throw toAppError(error);
    }
  }

  updateSuggestionPromptRun(run: SuggestionPromptRun): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE suggestion_prompt_runs
         SET status = ?, prompt_count = ?, created_at = ?
         WHERE suggestion_id = ? AND suggestion_revision = ?`,
      )
      .run(
        run.status,
        run.prompt_count,
        run.created_at,
        run.suggestion_id,
        run.suggestion_revision,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "建议调研记录不存在");
    }
  }

  findProjectionGrant(
    projectionId: ProjectionId,
  ): ProjectionGrantRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM projection_grants WHERE projection_id = ?")
      .get(projectionId) as Row | undefined;
    return row === undefined ? undefined : mapProjectionGrantRow(row);
  }

  listProjectionGrants(limit: number): readonly ProjectionGrantRecord[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM projection_grants ORDER BY created_at DESC, projection_id ASC LIMIT ?",
      )
      .all(limit) as Row[];
    return rows.map(mapProjectionGrantRow);
  }

  insertProjectionGrant(record: ProjectionGrantRecord): void {
    this.assertWritable();
    if (this.countProjectionGrants() >= this.limits.maxProjectionGrants) {
      throw new AppError("capacity_exceeded", "投影批准台账已满，未执行本次写入");
    }
    const grant = record.grant;
    try {
      this.db
        .prepare(
          `INSERT INTO projection_grants
            (projection_id, revision, state, target_provider_id, target_session_id,
             approved_by_json, field_policy_json, source_refs_json,
             payload_ref_json, digest_ref_json, canonicalization_version,
             purpose, snapshot_json, expires_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          grant.projection_id,
          grant.revision,
          grant.state,
          grant.target_provider_id,
          nullable(grant.target_session_id),
          nullable(
            grant.approved_by === undefined
              ? undefined
              : JSON.stringify(grant.approved_by),
          ),
          json(grant.field_policy),
          json(grant.source_refs),
          json(grant.projected_payload_ref),
          json(grant.payload_digest_ref),
          grant.canonicalization_version,
          grant.purpose,
          json({
            commitment_id: record.source_commitment_id,
            commitment_revision: record.source_commitment_revision,
            source_object_refs: record.source_object_refs,
          }),
          grant.expires_at,
          grant.created_at,
          grant.updated_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("precondition_failed", "同一投影已存在");
      }
      throw toAppError(error);
    }
  }

  updateProjectionGrant(
    record: ProjectionGrantRecord,
    expectedRevision: number,
  ): void {
    this.assertWritable();
    const grant = record.grant;
    const result = this.db
      .prepare(
        `UPDATE projection_grants
         SET revision = ?, state = ?, target_provider_id = ?,
             target_session_id = ?, approved_by_json = ?, field_policy_json = ?,
             source_refs_json = ?, payload_ref_json = ?, digest_ref_json = ?,
             canonicalization_version = ?, purpose = ?, snapshot_json = ?,
             expires_at = ?, created_at = ?, updated_at = ?
         WHERE projection_id = ? AND revision = ?`,
      )
      .run(
        grant.revision,
        grant.state,
        grant.target_provider_id,
        nullable(grant.target_session_id),
        nullable(
          grant.approved_by === undefined
            ? undefined
            : JSON.stringify(grant.approved_by),
        ),
        json(grant.field_policy),
        json(grant.source_refs),
        json(grant.projected_payload_ref),
        json(grant.payload_digest_ref),
        grant.canonicalization_version,
        grant.purpose,
        json({
          commitment_id: record.source_commitment_id,
          commitment_revision: record.source_commitment_revision,
          source_object_refs: record.source_object_refs,
        }),
        grant.expires_at,
        grant.created_at,
        grant.updated_at,
        grant.projection_id,
        expectedRevision,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "投影批准已变化，未执行本次写入");
    }
  }

  countProjectionGrants(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM projection_grants")
      .get() as Row;
    return Number(row.count);
  }

  findFeishuReceipt(messageId: string): FeishuReceipt | undefined {
    const row = this.db
      .prepare("SELECT * FROM feishu_messages WHERE message_id = ?")
      .get(messageId) as Row | undefined;
    return row === undefined ? undefined : mapFeishuReceiptRow(row);
  }

  insertFeishuReceipt(receipt: FeishuReceipt): void {
    this.assertWritable();
    if (this.countFeishuReceipts() >= this.limits.maxFeishuMessages) {
      throw new AppError("capacity_exceeded", "飞书消息台账已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO feishu_messages
            (message_id, disposition, command, safe_code, result_ref, duplicate, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          receipt.message_id,
          receipt.disposition,
          nullable(receipt.command),
          nullable(receipt.safe_code),
          nullable(receipt.result_ref),
          receipt.duplicate ? 1 : 0,
          receipt.created_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("precondition_failed", "同一飞书消息已有受理记录");
      }
      throw error;
    }
  }

  countFeishuReceipts(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM feishu_messages")
      .get() as Row;
    return Number(row.count);
  }

  findFeishuEvent(eventId: string): FeishuEventReceipt | undefined {
    const row = this.db
      .prepare("SELECT * FROM feishu_inbound_events WHERE event_id = ?")
      .get(eventId) as Row | undefined;
    return row === undefined ? undefined : mapFeishuEventRow(row);
  }

  insertFeishuEvent(receipt: FeishuEventReceipt): void {
    this.assertWritable();
    if (this.countFeishuEvents() >= this.limits.maxFeishuEvents) {
      throw new AppError("capacity_exceeded", "飞书事件台账已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO feishu_inbound_events
            (event_id, event_type, message_id, disposition, safe_code, result_ref, duplicate, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          receipt.event_id,
          receipt.event_type,
          nullable(receipt.message_id),
          receipt.disposition,
          nullable(receipt.safe_code),
          nullable(receipt.result_ref),
          receipt.duplicate ? 1 : 0,
          receipt.created_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("precondition_failed", "同一飞书事件已有受理记录");
      }
      throw error;
    }
  }

  countFeishuEvents(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM feishu_inbound_events")
      .get() as Row;
    return Number(row.count);
  }

  findObservationReceipt(
    connectorId: string,
    scopeKind: ObservationScopeKind,
    scopeId: string,
    eventId: string,
  ): ObservationReceipt | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM observation_receipts
         WHERE connector_id = ? AND scope_kind = ? AND scope_id = ? AND event_id = ?`,
      )
      .get(connectorId, scopeKind, scopeId, eventId) as Row | undefined;
    return row === undefined ? undefined : mapObservationReceiptRow(row);
  }

  findLatestObservationReceiptForObject(
    connectorId: string,
    scopeKind: ObservationScopeKind,
    scopeId: string,
    objectId: string,
  ): ObservationReceipt | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM observation_receipts
         WHERE connector_id = ? AND scope_kind = ? AND scope_id = ? AND object_id = ?
         ORDER BY object_revision DESC, received_at DESC
         LIMIT 1`,
      )
      .get(connectorId, scopeKind, scopeId, objectId) as Row | undefined;
    return row === undefined ? undefined : mapObservationReceiptRow(row);
  }

  findTenantObservationScopeForInboxItem(inboxItemId: InboxItemId): string | undefined {
    const row = this.db
      .prepare(
        `SELECT scope_id FROM observation_receipts
         WHERE inbox_item_id = ? AND scope_kind = 'tenant'
         LIMIT 1`,
      )
      .get(inboxItemId) as { scope_id: string } | undefined;
    return row?.scope_id;
  }

  insertObservationReceipt(receipt: ObservationReceipt): void {
    this.assertWritable();
    if (this.countObservationReceipts() >= this.limits.maxObservationReceipts) {
      throw new AppError("capacity_exceeded", "入站受理台账已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO observation_receipts
            (connector_id, source_kind, scope_kind, scope_id, event_id, event_type,
             object_id, object_revision, observed_at, payload_digest, body_ref_json,
             inbox_item_id, sensitivity, source_trust, received_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          receipt.connector_id,
          receipt.source_kind,
          receipt.scope_kind,
          receipt.scope_id,
          receipt.event_id,
          receipt.event_type,
          receipt.object_id,
          receipt.object_revision,
          receipt.observed_at,
          receipt.payload_digest,
          json(receipt.body_ref),
          receipt.inbox_item_id,
          receipt.sensitivity,
          receipt.source_trust,
          receipt.received_at,
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("event_id_conflict", "同一来源事件已有不同受理记录");
      }
      throw error;
    }
  }

  countObservationReceipts(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS count FROM observation_receipts")
      .get() as Row;
    return Number(row.count);
  }

  findObservationFailure(
    connectorId: string,
    scopeKind: ObservationScopeKind,
    scopeId: string,
    eventId: string,
  ): ObservationFailureRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM observation_failures
         WHERE connector_id = ? AND scope_kind = ? AND scope_id = ? AND event_id = ?`,
      )
      .get(connectorId, scopeKind, scopeId, eventId) as Row | undefined;
    return row === undefined ? undefined : mapObservationFailureRow(row);
  }

  listObservationFailures(limit: number): readonly ObservationFailureRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM observation_failures
         ORDER BY CASE state WHEN 'dead_letter' THEN 0 ELSE 1 END,
                  last_failed_at DESC, connector_id, scope_kind, scope_id, event_id
         LIMIT ?`,
      )
      .all(limit) as Row[];
    return rows.map(mapObservationFailureRow);
  }

  insertObservationFailure(record: ObservationFailureRecord): void {
    this.assertWritable();
    if (this.countObservationFailures() >= this.limits.maxObservationFailures) {
      throw new AppError("capacity_exceeded", "入站失败台账已满，未执行本次写入");
    }
    try {
      this.db
        .prepare(
          `INSERT INTO observation_failures
            (binding_id, connector_id, source_kind, scope_kind, scope_id, event_id,
             event_type, object_id, code, attempts, state, first_failed_at,
             last_failed_at, dead_lettered_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          record.binding_id,
          record.connector_id,
          record.source_kind,
          record.scope_kind,
          record.scope_id,
          record.event_id,
          record.event_type,
          record.object_id,
          record.code,
          record.attempts,
          record.state,
          record.first_failed_at,
          record.last_failed_at,
          nullable(record.dead_lettered_at),
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError("precondition_failed", "同一入站事件已有失败记录");
      }
      throw error;
    }
  }

  updateObservationFailure(
    record: ObservationFailureRecord,
    expectedAttempts: number,
  ): void {
    this.assertWritable();
    const result = this.db
      .prepare(
        `UPDATE observation_failures
         SET binding_id = ?, event_type = ?, object_id = ?, code = ?, attempts = ?,
             state = ?, last_failed_at = ?, dead_lettered_at = ?
         WHERE connector_id = ? AND scope_kind = ? AND scope_id = ? AND event_id = ?
           AND attempts = ?`,
      )
      .run(
        record.binding_id,
        record.event_type,
        record.object_id,
        record.code,
        record.attempts,
        record.state,
        record.last_failed_at,
        nullable(record.dead_lettered_at),
        record.connector_id,
        record.scope_kind,
        record.scope_id,
        record.event_id,
        expectedAttempts,
      );
    if (result.changes === 0) {
      throw new AppError("revision_conflict", "入站失败记录已变化，未执行本次写入");
    }
  }

  deleteObservationFailure(
    connectorId: string,
    scopeKind: ObservationScopeKind,
    scopeId: string,
    eventId: string,
  ): void {
    this.assertWritable();
    this.db
      .prepare(
        `DELETE FROM observation_failures
         WHERE connector_id = ? AND scope_kind = ? AND scope_id = ? AND event_id = ?`,
      )
      .run(connectorId, scopeKind, scopeId, eventId);
  }

  /**
   * NEXT-07 切片 6：按来源删除最旧的至多 `limit` 条死信。
   *
   * `rowid IN (SELECT ...)` 让 SQLite 在单条语句内先选中再删除；排序按
   * 死信提交时间与事件键，重复调用会继续删除下一批。只匹配完全相等的来源
   * 范围与 `dead_letter` 状态，不做前缀或通配。
   */
  deleteDeadLettersBySource(
    connectorId: string,
    scopeKind: ObservationScopeKind,
    scopeId: string,
    limit: number,
  ): number {
    this.assertWritable();
    const result = this.db
      .prepare(
        `DELETE FROM observation_failures
         WHERE rowid IN (
           SELECT rowid FROM observation_failures
           WHERE connector_id = ? AND scope_kind = ? AND scope_id = ?
             AND state = 'dead_letter'
           ORDER BY dead_lettered_at ASC, event_id ASC
           LIMIT ?
         )`,
      )
      .run(connectorId, scopeKind, scopeId, limit);
    return Number(result.changes);
  }

  /**
   * NEXT-07：只读选择最旧的至多 `limit` 条死信，供批量恢复在单事务内
   * 先检查归属与装配、再逐条 CAS 更新；排序与旧的删除接口一致。
   */
  listDeadLettersBySource(
    connectorId: string,
    scopeKind: ObservationScopeKind,
    scopeId: string,
    limit: number,
  ): readonly ObservationFailureRecord[] {
    // 与批量恢复契约一致：只接受 1..50 的整数；存储层不能靠 SQL 接受任意值。
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > INBOUND_FAILURE_BULK_RECOVERY_LIMIT
    ) {
      throw new AppError("invalid_request", "来源死信查询上限无效");
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM observation_failures
         WHERE connector_id = ? AND scope_kind = ? AND scope_id = ?
           AND state = 'dead_letter'
         ORDER BY dead_lettered_at ASC, event_id ASC
         LIMIT ?`,
      )
      .all(connectorId, scopeKind, scopeId, limit) as Row[];
    return rows.map(mapObservationFailureRow);
  }

  countObservationFailures(
    state?: ObservationFailureRecord["state"],
  ): number {
    const row =
      state === undefined
        ? (this.db
            .prepare("SELECT COUNT(*) AS count FROM observation_failures")
            .get() as Row)
        : (this.db
            .prepare(
              "SELECT COUNT(*) AS count FROM observation_failures WHERE state = ?",
            )
            .get(state) as Row);
    return Number(row.count);
  }

  countObservationFailuresBySource(
    connectorId: string,
    scopeKind: ObservationScopeKind,
    scopeId: string,
    state?: ObservationFailureRecord["state"],
  ): number {
    const row =
      state === undefined
        ? (this.db
            .prepare(
              `SELECT COUNT(*) AS count FROM observation_failures
               WHERE connector_id = ? AND scope_kind = ? AND scope_id = ?`,
            )
            .get(connectorId, scopeKind, scopeId) as Row)
        : (this.db
            .prepare(
              `SELECT COUNT(*) AS count FROM observation_failures
               WHERE connector_id = ? AND scope_kind = ? AND scope_id = ?
                 AND state = ?`,
            )
            .get(connectorId, scopeKind, scopeId, state) as Row);
    return Number(row.count);
  }
}

export interface OpenPrivateDomainStoreOptions {
  readonly dataRoot: string;
  readonly clock: Clock;
  readonly logger: SafeLogger;
  readonly limits?: StoreLimits | undefined;
}

export interface OpenReadOnlyPrivateDomainStoreOptions {
  readonly dataRoot: string;
  readonly logger: SafeLogger;
  readonly limits?: StoreLimits | undefined;
}

export class SqliteDomainStore implements DomainStore {
  readonly dataRoot: string;
  private readonly db: DatabaseSync;
  private readonly limits: StoreLimits;
  private readonly logger: SafeLogger;
  private inTransaction = false;
  private closed = false;

  constructor(
    dataRoot: string,
    db: DatabaseSync,
    limits: StoreLimits,
    logger: SafeLogger,
  ) {
    this.dataRoot = dataRoot;
    this.db = db;
    this.limits = limits;
    this.logger = logger;
  }

  transaction<T>(fn: (tx: DomainTransaction) => T): T {
    return this.runTransaction("BEGIN IMMEDIATE", true, fn);
  }

  read<T>(fn: (tx: DomainTransaction) => T): T {
    return this.runTransaction("BEGIN", false, fn);
  }

  close(): void {
    if (this.closed) {
      return;
    }
    if (this.inTransaction) {
      throw new AppError("internal_error", "事务进行中不能关闭存储");
    }
    try {
      this.db.close();
      this.closed = true;
      this.logger.info("store.closed");
    } catch (error) {
      throw toAppError(error);
    }
  }

  private runTransaction<T>(
    begin: "BEGIN IMMEDIATE" | "BEGIN",
    writable: boolean,
    fn: (tx: DomainTransaction) => T,
  ): T {
    if (this.closed) {
      throw new AppError("internal_error", "存储已关闭");
    }
    if (this.inTransaction) {
      throw new AppError("internal_error", "不允许嵌套事务");
    }

    this.db.exec(begin);
    this.inTransaction = true;
    const tx = new SqliteTransaction(this.db, this.limits, writable);
    try {
      const result = fn(tx);
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // 保留导致失败的主错误。
      }
      throw toAppError(error);
    } finally {
      this.inTransaction = false;
    }
  }
}

export function openPrivateDomainStore(
  options: OpenPrivateDomainStoreOptions,
): SqliteDomainStore {
  const limits = options.limits ?? DEFAULT_STORE_LIMITS;
  assertLimits(limits);

  const dataRoot = resolve(options.dataRoot);
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
  const dbPath = join(dataRoot, "private-domain.sqlite");

  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath);
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = FULL");
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("PRAGMA busy_timeout = 5000");
    migrateDomainDatabase(db, options.clock.now());

    const store = new SqliteDomainStore(dataRoot, db, limits, options.logger);
    options.logger.info("store.opened", { count: 0 });
    return store;
  } catch (error) {
    if (db !== undefined) {
      try {
        db.close();
      } catch {
        // 保留打开失败的主错误。
      }
    }
    throw toAppError(error);
  }
}

/**
 * 以只读连接打开既有私有库，供本机查看使用。
 *
 * 不创建目录、不迁移 schema、不修改数据库内容；库不存在时返回
 * precondition_failed。SQLite 打开 WAL 库时可能留下 0 字节 -wal 与 -shm
 * 运行时文件，它们不含新数据。只应作用于已正常关闭的数据根。
 */
export function openPrivateDomainStoreReadOnly(
  options: OpenReadOnlyPrivateDomainStoreOptions,
): SqliteDomainStore {
  const limits = options.limits ?? DEFAULT_STORE_LIMITS;
  assertLimits(limits);

  const dataRoot = resolve(options.dataRoot);
  const dbPath = join(dataRoot, "private-domain.sqlite");
  if (!existsSync(dbPath)) {
    throw new AppError("precondition_failed", "数据根中不存在私有库");
  }

  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec("PRAGMA query_only = ON");
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("PRAGMA busy_timeout = 5000");

    const store = new SqliteDomainStore(dataRoot, db, limits, options.logger);
    options.logger.info("store.opened", { count: 0 });
    return store;
  } catch (error) {
    if (db !== undefined) {
      try {
        db.close();
      } catch {
        // 保留打开失败的主错误。
      }
    }
    throw toAppError(error);
  }
}
