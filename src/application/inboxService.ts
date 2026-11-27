/**
 * 收集箱用例：私密录入、外部受理、确定性解析、接受/延后/忽略/归档。
 *
 * 外部文本只作为数据解析，不执行其中指令；新内容版本复用同一收集项，
 * 不复制出平行事务。
 */

import { AppError, toAppError, type ErrorCode } from "../contracts/errors.js";
import {
  advanceRevision,
  expectRevision,
} from "../domain/invariants.js";
import type { z } from "zod";
import type {
  Commitment,
  FieldOriginMap,
  InboxItem,
} from "../contracts/entities.js";
import type {
  MobileInboxCommitment,
  MobileInboxDetail,
  MobileInboxSummary,
} from "../contracts/mobile.js";
import type {
  ExternalSourceKind,
  ObjectKind,
  ObjectRef,
  Purpose,
  SourceRef,
  SourceKind,
  SourceTrust,
} from "../contracts/common.js";
import type { ObservationScopeKind } from "../contracts/observation.js";
import {
  asExternalIdentifier,
  asRequestId,
  makeCommitmentId,
  makeInboxItemId,
  makeObjectId,
  type InboxItemId,
} from "../contracts/ids.js";
import {
  archiveInbox,
  beginInboxTriage,
  deferInbox,
  dismissInbox,
  failInboxTriage,
  finishInboxTriage,
  resumeInbox,
  acceptInbox,
} from "../domain/inbox.js";
import { parseCaptureText, type ParsedCapture } from "../domain/captureParser.js";
import { mergeCandidateFields } from "../domain/commitment.js";
import { maxSourceRevision, mergeSourceRefs } from "../domain/sourceRefs.js";
import { isValidTimeZone } from "../domain/time.js";
import { tombstoneBlocks } from "../domain/tombstone.js";
import {
  captureExternalInputSchema,
  capturePrivateInputSchema,
  captureSystemInputSchema,
  inboxMutationInputSchema,
  parseInput,
  proposeInferredCommitmentForDeviceInputSchema,
  triageInboxInputSchema,
  workbenchInboxDetailInputSchema,
} from "../contracts/schemas.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import {
  appendActivity,
  assertContentSize,
  digestParts,
  fieldOriginForInbox,
  insertPrivateObject,
  readObjectText,
  requireActor,
  requirePairedDeviceActor,
  runCommand,
  trustForExternalSource,
  type ApplicationDeps,
} from "./support.js";

export interface TriageResult {
  readonly inbox_item: InboxItem;
  readonly candidate?: Commitment | undefined;
  readonly parse_error_code?: ErrorCode | undefined;
}

type InferredCommitment = z.output<
  typeof proposeInferredCommitmentForDeviceInputSchema
>;

function commitProposalContent(input: InferredCommitment): string {
  const lines = [
    `title: ${input.title}`,
    `kind: ${input.kind}`,
  ];
  if (input.due_at !== undefined && input.due_timezone !== undefined) {
    lines.push(`due: ${input.due_at}`, `timezone: ${input.due_timezone}`);
  }
  if (input.next_action_text !== undefined) {
    lines.push(`next_action: ${input.next_action_text}`);
  }
  if (input.project_name !== undefined) {
    lines.push(`project: ${input.project_name}`);
  }
  if (input.waiting_for_text !== undefined) {
    lines.push(`waiting_for: ${input.waiting_for_text}`);
  }
  return lines.join("\n");
}

function candidateSourceRef(item: InboxItem): SourceRef {
  return {
    source_id: item.source.source_id,
    source_kind: item.source.source_kind,
    ...(item.source.account_id === undefined
      ? {}
      : { account_id: item.source.account_id }),
    inbox_item_id: item.inbox_item_id,
    object_revision: item.content_revision,
    observed_at: item.source.observed_at,
    source_trust: item.source_trust,
  };
}

export interface ExternalInboxWrite {
  readonly source: SourceRef;
  readonly account_id?: string | undefined;
  readonly tenant_id?: string | undefined;
  readonly content: string;
  readonly content_revision: number;
  /** 入站回执已锁定收集项时直接指定；否则按账户 + 连接器外部键查找。 */
  readonly existing_item_id?: InboxItemId | undefined;
}

export interface ExternalInboxWriteResult {
  readonly item: InboxItem;
  readonly event_code?: "inbox.received" | "inbox.updated" | undefined;
}

export interface VerifiedExternalInboxInput {
  readonly request_id: string;
  readonly connector_id: string;
  readonly account_id: string;
  readonly source_kind: ExternalSourceKind;
  readonly source_id: string;
  readonly source_url?: string | undefined;
  readonly title: string;
  readonly content: string;
  readonly content_revision: number;
  readonly observed_at: string;
}

export function externalInboxSourceKey(
  scopeKind: ObservationScopeKind,
  scopeId: string,
  source: SourceRef,
): string {
  return JSON.stringify([
    "inbox-source.v2",
    scopeKind,
    scopeId,
    source.connector_id ?? null,
    source.source_id,
  ]);
}

export function isInboxItemSuppressed(
  tx: Pick<DomainTransaction, "listTombstonesFor">,
  item: InboxItem,
): boolean {
  return tombstoneBlocks(
    tx.listTombstonesFor("inbox_item", item.inbox_item_id),
    "inbox_item",
    item.inbox_item_id,
    item.generation,
    item.content_revision,
  );
}

/**
 * 在调用方事务内复用外部内容写入规则。
 *
 * 旧版本拒绝、同版本异内容冲突、新版本替换同一对象并推进收集项 revision；
 * 调用方负责事件去重、回执与活动记录，确保受理事实与收集项同事务提交。
 */
export function applyExternalInboxContent(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  write: ExternalInboxWrite,
  now: string,
): ExternalInboxWriteResult {
  const existing =
    write.existing_item_id !== undefined
      ? tx.findInboxItem(write.existing_item_id)
      : write.account_id !== undefined
        ? tx.findInboxItemByExternalKey(
            write.account_id,
            write.source.source_id,
            write.source.connector_id,
          )
        : undefined;
  if (write.existing_item_id !== undefined && existing === undefined) {
    throw new AppError("internal_error", "受理回执关联的收集项不存在");
  }

  // 只在创建收集项时检查删除墓碑；已受理项继续按自身版本和状态处理。
  if (existing === undefined) {
    const scopeId = write.account_id ?? write.tenant_id;
    // 旧键没有账户或租户，仍按原命名空间抑制低于门槛的版本。
    const legacyKey = `${write.source.connector_id ?? ""}\u0000${write.source.source_id}`;
    const sourceKeys = scopeId === undefined
      ? [legacyKey]
      : [
          externalInboxSourceKey(
            write.account_id === undefined ? "tenant" : "account",
            scopeId,
            write.source,
          ),
          legacyKey,
        ];
    const suppressed = sourceKeys.some((key) =>
      tx.listTombstonesFor("source", key).some((tombstone) =>
        tombstone.mode === "delete_local" &&
        write.content_revision < tombstone.minimum_source_revision,
      ),
    );
    if (suppressed) {
      throw new AppError("revision_conflict", "该来源版本已被删除，需显式重新受理");
    }
  }

  if (existing !== undefined) {
    if (write.content_revision < existing.content_revision) {
      throw new AppError("revision_conflict", "旧来源版本不能覆盖新版本");
    }
    if (write.content_revision === existing.content_revision) {
      const currentContent = tx.getObject(existing.content_ref).content;
      if (currentContent !== write.content) {
        throw new AppError("object_version_conflict", "同来源版本对应了不同内容");
      }
      return { item: existing };
    }
    if (existing.state === "archived" || existing.state === "dismissed") {
      throw new AppError("revision_conflict", "已关闭来源的新版本需要重新受理");
    }

    const replaced = tx.replaceObject(existing.content_ref, write.content, now);
    const updated: InboxItem = {
      ...existing,
      revision: advanceRevision(existing.revision),
      source: write.source,
      content_ref: replaced.ref,
      content_revision: write.content_revision,
      state: "received",
      parse_error_code: undefined,
      updated_at: now,
    };
    tx.updateInboxItem(updated, existing.revision);
    return { item: updated, event_code: "inbox.updated" };
  }

  const object = tx.insertObject(
    {
      object_id: makeObjectId(deps.ids.next("object")),
      object_kind: "inbox_content",
      sensitivity: "private",
      generation: 1,
      content: write.content,
    },
    now,
  );
  const item: InboxItem = {
    inbox_item_id: makeInboxItemId(deps.ids.next("inbox")),
    revision: 1,
    generation: 1,
    ...(write.account_id === undefined
      ? {}
      : { account_id: write.account_id }),
    source: write.source,
    content_ref: object.ref,
    content_revision: write.content_revision,
    sensitivity: "private",
    source_trust: write.source.source_trust,
    purposes: ["capture", "triage"],
    state: "received",
    linked_commitment_ids: [],
    received_at: now,
    updated_at: now,
  };
  tx.insertInboxItem(item);
  return { item, event_code: "inbox.received" };
}

function createTextObject(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  kind: ObjectKind,
  text: string,
  now: string,
  created: ObjectRef[],
): ObjectRef {
  const ref = insertPrivateObject(deps, tx, kind, text, now);
  created.push(ref);
  return ref;
}

function isUserAuthoritative(origin: string | undefined): boolean {
  return origin === "user_explicit" || origin === "host_verified";
}

interface CandidatePlan {
  readonly incoming: Commitment;
  readonly created: readonly ObjectRef[];
}

function planCandidate(
  deps: ApplicationDeps,
  tx: DomainTransaction,
  item: InboxItem,
  parsed: ParsedCapture,
  existing: Commitment | undefined,
  now: string,
): CandidatePlan {
  const created: ObjectRef[] = [];
  const origin = fieldOriginForInbox(item);
  const existingOrigins = existing?.field_origins;

  const planRef = (
    field: keyof FieldOriginMap,
    kind: ObjectKind,
    text: string | undefined,
    current: ObjectRef | undefined,
  ): ObjectRef | undefined => {
    if (isUserAuthoritative(existingOrigins?.[field])) {
      return current;
    }
    if (text === undefined) {
      return undefined;
    }
    return createTextObject(deps, tx, kind, text, now, created);
  };

  const titleRef = planRef(
    "title",
    "commitment_title",
    parsed.title,
    existing?.title_ref,
  );
  if (titleRef === undefined) {
    throw new AppError("internal_error", "候选事务缺少标题");
  }
  const nextActionRef = planRef(
    "next_action",
    "commitment_next_action",
    parsed.nextActionText,
    existing?.next_action_ref,
  );
  const waitingForRef = planRef(
    "waiting_for",
    "commitment_waiting_for",
    parsed.waitingForText,
    existing?.waiting_for_ref,
  );
  const projectRef = planRef(
    "project",
    "commitment_project",
    parsed.projectName,
    existing?.project_or_course_ref,
  );

  const due =
    parsed.due.kind === "confirmed"
      ? {
          due_at: parsed.due.due_at,
          due_timezone: parsed.due.due_timezone,
          due_confirmation: "confirmed" as const,
        }
      : parsed.due.kind === "unconfirmed"
        ? { due_confirmation: "unconfirmed" as const }
        : { due_confirmation: "not_applicable" as const };

  const origins: FieldOriginMap = {
    title: origin,
    kind: origin,
    due: origin,
    ...(nextActionRef === undefined ? {} : { next_action: origin }),
    ...(waitingForRef === undefined ? {} : { waiting_for: origin }),
    ...(projectRef === undefined ? {} : { project: origin }),
  };

  const sourceRef = candidateSourceRef(item);
  const sourceRefs = mergeSourceRefs(existing?.source_refs ?? [], [sourceRef]);
  const accountIds = [
    ...new Set([
      ...(existing?.account_ids ?? []),
      ...(item.account_id === undefined ? [] : [item.account_id]),
    ]),
  ];

  const incoming: Commitment = {
    commitment_id: existing?.commitment_id ?? makeCommitmentId(deps.ids.next("commitment")),
    revision: existing?.revision ?? 1,
    generation: existing?.generation ?? 1,
    title_ref: titleRef,
    kind: parsed.kind,
    state: "candidate",
    account_ids: accountIds,
    source_refs: sourceRefs,
    ...(projectRef === undefined ? {} : { project_or_course_ref: projectRef }),
    ...(due.due_confirmation === "confirmed"
      ? { due_at: due.due_at, due_timezone: due.due_timezone }
      : {}),
    due_confirmation: due.due_confirmation,
    ...(nextActionRef === undefined ? {} : { next_action_ref: nextActionRef }),
    ...(waitingForRef === undefined ? {} : { waiting_for_ref: waitingForRef }),
    linked_inbox_item_ids: [item.inbox_item_id],
    field_origins: origins,
    created_at: existing?.created_at ?? now,
    updated_at: now,
  };

  return { incoming, created };
}

function cleanupUnusedObjects(
  tx: DomainTransaction,
  created: readonly ObjectRef[],
  commitment: Commitment,
): void {
  const used = new Set<string>();
  used.add(commitment.title_ref.object_id);
  if (commitment.next_action_ref !== undefined) {
    used.add(commitment.next_action_ref.object_id);
  }
  if (commitment.waiting_for_ref !== undefined) {
    used.add(commitment.waiting_for_ref.object_id);
  }
  if (commitment.project_or_course_ref !== undefined) {
    used.add(commitment.project_or_course_ref.object_id);
  }
  for (const ref of created) {
    if (!used.has(ref.object_id)) {
      tx.deleteObject(ref);
    }
  }
}

const MOBILE_INBOX_PENDING_STATES = new Set<InboxItem["state"]>([
  "received",
  "needs_review",
  "accepted",
  "deferred",
  "failed",
]);

function linkedCommitment(
  tx: DomainTransaction,
  item: InboxItem,
): Commitment | undefined {
  for (let index = item.linked_commitment_ids.length - 1; index >= 0; index -= 1) {
    const id = item.linked_commitment_ids[index];
    if (id === undefined) continue;
    const commitment = tx.findCommitment(id);
    if (commitment !== undefined) return commitment;
  }
  return undefined;
}

function mobileInboxSummary(
  tx: DomainTransaction,
  item: InboxItem,
): MobileInboxSummary {
  const linked = linkedCommitment(tx, item);
  return {
    inbox_item_id: item.inbox_item_id,
    revision: item.revision,
    source_kind: item.source.source_kind,
    state: item.state,
    ...(linked === undefined ? {} : { linked_commitment_state: linked.state }),
    received_at: item.received_at,
    updated_at: item.updated_at,
  };
}

function mobileCommitment(
  tx: DomainTransaction,
  commitment: Commitment,
): MobileInboxCommitment {
  return {
    commitment_id: commitment.commitment_id,
    revision: commitment.revision,
    title: readObjectText(tx, commitment.title_ref, "（标题不可用）"),
    kind: commitment.kind,
    state: commitment.state,
    due_confirmation: commitment.due_confirmation,
    ...(commitment.due_at === undefined ? {} : { due_at: commitment.due_at }),
    ...(commitment.due_timezone === undefined
      ? {}
      : { due_timezone: commitment.due_timezone }),
    ...(commitment.next_action_ref === undefined
      ? {}
      : {
          next_action: readObjectText(
            tx,
            commitment.next_action_ref,
            "（下一动作不可用）",
          ),
        }),
    updated_at: commitment.updated_at,
  };
}

export class InboxService {
  constructor(private readonly deps: ApplicationDeps) {}

  capturePrivate(actor: unknown, input: unknown): InboxItem {
    requireActor(actor);
    return this.capturePrivateByPolicy(input, {
      digest_namespace: "private",
      source_kind: "local_input",
      source_trust: "user_explicit",
      purposes: ["capture", "triage", "commitment_tracking"],
    });
  }

  /**
   * private Pi 从手机自然语言提出的待整理事项。
   *
   * 内容由模型整理，因此固定标记为推断来源，不能冒充用户明确确认。
   * 调用方必须先核验当前配对设备仍有效；本方法只校验 actor 形态，并
   * 创建待整理的 Inbox 项，不确认事务、事实或行动。
   */
  captureInferredForPairedDevice(
    actor: unknown,
    input: unknown,
  ): InboxItem {
    requirePairedDeviceActor(actor);
    return this.capturePrivateByPolicy(input, {
      digest_namespace: "paired-device-inferred",
      source_kind: "model_inferred",
      source_trust: "inferred",
      purposes: ["capture", "triage"],
    });
  }

  /**
   * private Pi 把自然语言事务整理成结构化候选。
   *
   * 仍先落一条 model_inferred 的私密 Inbox 来源，再复用确定性 triage
   * 创建 candidate 事务。两步分开提交，崩溃后重试会从同一来源继续；
   * 已关联候选后重放只读取原事务，不会重复创建或改变确认状态。
   */
  proposeInferredCommitmentForPairedDevice(
    actor: unknown,
    input: unknown,
  ): Commitment {
    requirePairedDeviceActor(actor);
    const parsed = parseInput(
      proposeInferredCommitmentForDeviceInputSchema,
      input,
    );
    if (
      parsed.due_timezone !== undefined &&
      !isValidTimeZone(parsed.due_timezone)
    ) {
      throw new AppError("invalid_request", "截止时间时区无效");
    }
    const captured = this.captureInferredForPairedDevice(actor, {
      request_id: parsed.request_id,
      client_source_id: parsed.source_id,
      content: commitProposalContent(parsed),
    });

    const linked = this.deps.store.read((tx) => {
      for (const commitmentId of captured.linked_commitment_ids) {
        const commitment = tx.findCommitment(commitmentId);
        if (commitment !== undefined) {
          return commitment;
        }
      }
      return undefined;
    });
    if (linked !== undefined) {
      return linked;
    }

    const triaged = this.triageForDevice(actor, {
      inbox_item_id: captured.inbox_item_id,
      expected_revision: captured.revision,
    });
    if (triaged.candidate === undefined) {
      throw new AppError("internal_error", "事务候选未创建");
    }
    return triaged.candidate;
  }

  private capturePrivateByPolicy(
    input: unknown,
    policy: {
      readonly digest_namespace: string;
      readonly source_kind: SourceKind;
      readonly source_trust: SourceTrust;
      readonly purposes: readonly Purpose[];
    },
  ): InboxItem {
    const parsedInput = parseInput(capturePrivateInputSchema, input);
    assertContentSize(parsedInput.content, this.deps.limits);
    const requestId = asRequestId(parsedInput.request_id);
    const digest = digestParts([
      policy.digest_namespace,
      parsedInput.content,
      parsedInput.client_source_id ?? "",
    ]);

    return runCommand(this.deps, "capturePrivate", () =>
      this.deps.store.transaction((tx) => {
        const now = this.deps.clock.now();
        const existingRequest = tx.findCaptureRequest(requestId);
        if (existingRequest !== undefined) {
          if (existingRequest.input_digest !== digest) {
            throw new AppError("request_id_conflict", "同一请求标识对应了不同输入");
          }
          const existingItem = tx.findInboxItem(existingRequest.inbox_item_id);
          if (existingItem === undefined) {
            throw new AppError("internal_error", "请求关联的收集项不存在");
          }
          return existingItem;
        }

        const sourceId =
          parsedInput.client_source_id !== undefined
            ? asExternalIdentifier(parsedInput.client_source_id)
            : this.deps.ids.next("source");
        const source: SourceRef = {
          source_id: sourceId,
          source_kind: policy.source_kind,
          observed_at: now,
          source_trust: policy.source_trust,
        };

        const object = tx.insertObject(
          {
            object_id: makeObjectId(this.deps.ids.next("object")),
            object_kind: "inbox_content",
            sensitivity: "private",
            generation: 1,
            content: parsedInput.content,
          },
          now,
        );

        const item: InboxItem = {
          inbox_item_id: makeInboxItemId(this.deps.ids.next("inbox")),
          revision: 1,
          generation: 1,
          source,
          content_ref: object.ref,
          content_revision: 1,
          sensitivity: "private",
          source_trust: policy.source_trust,
          purposes: policy.purposes,
          state: "received",
          linked_commitment_ids: [],
          received_at: now,
          updated_at: now,
        };

        tx.insertInboxItem(item);
        tx.insertCaptureRequest({
          request_id: requestId,
          input_digest: digest,
          inbox_item_id: item.inbox_item_id,
          created_at: now,
        });
        appendActivity(
          this.deps,
          tx,
          now,
          "inbox.received",
          "inbox_item",
          item.inbox_item_id,
          item.revision,
          item.generation,
        );
        return item;
      }),
    );
  }

  /**
   * 宿主系统来源的私密录入（R10 接受建议）。
   *
   * 与 capturePrivate 的差异只在来源语义：source_kind=system、
   * source_trust=host_verified，状态仍是 received，后续照常 triage/确认。
   * actor 仍必须是已解锁本机工作台；接受建议不是外部写权限。
   * 接受建议时复用调用方事务，使来源复核和正文写入一起提交。
   */
  captureSystem(
    actor: unknown,
    input: unknown,
    transaction?: DomainTransaction,
  ): InboxItem {
    requireActor(actor);
    const parsedInput = parseInput(captureSystemInputSchema, input);
    assertContentSize(parsedInput.content, this.deps.limits);
    const requestId = asRequestId(parsedInput.request_id);
    const digest = digestParts([
      "system",
      parsedInput.content,
      parsedInput.source_id ?? "",
    ]);

    const capture = (tx: DomainTransaction): InboxItem => {
      const now = this.deps.clock.now();
      const existingRequest = tx.findCaptureRequest(requestId);
      if (existingRequest !== undefined) {
        if (existingRequest.input_digest !== digest) {
          throw new AppError("request_id_conflict", "同一请求标识对应了不同输入");
        }
        const existingItem = tx.findInboxItem(existingRequest.inbox_item_id);
        if (existingItem === undefined) {
          throw new AppError("internal_error", "请求关联的收集项不存在");
        }
        return existingItem;
      }

      const source: SourceRef = {
        source_id:
          parsedInput.source_id !== undefined
            ? asExternalIdentifier(parsedInput.source_id)
            : this.deps.ids.next("source"),
        source_kind: "system",
        observed_at: now,
        source_trust: "host_verified",
      };

      const object = tx.insertObject(
        {
          object_id: makeObjectId(this.deps.ids.next("object")),
          object_kind: "inbox_content",
          sensitivity: "private",
          generation: 1,
          content: parsedInput.content,
        },
        now,
      );

      const item: InboxItem = {
        inbox_item_id: makeInboxItemId(this.deps.ids.next("inbox")),
        revision: 1,
        generation: 1,
        source,
        content_ref: object.ref,
        content_revision: 1,
        sensitivity: "private",
        source_trust: "host_verified",
        purposes: ["capture", "triage", "commitment_tracking"],
        state: "received",
        linked_commitment_ids: [],
        received_at: now,
        updated_at: now,
      };

      tx.insertInboxItem(item);
      tx.insertCaptureRequest({
        request_id: requestId,
        input_digest: digest,
        inbox_item_id: item.inbox_item_id,
        created_at: now,
      });
      appendActivity(
        this.deps,
        tx,
        now,
        "inbox.received",
        "inbox_item",
        item.inbox_item_id,
        item.revision,
        item.generation,
      );
      return item;
    };
    if (transaction !== undefined) {
      return capture(transaction);
    }
    return runCommand(this.deps, "captureSystem", () => this.deps.store.transaction(capture));
  }

  captureExternal(actor: unknown, input: unknown): InboxItem {
    requireActor(actor);
    const parsedInput = parseInput(captureExternalInputSchema, input);
    assertContentSize(parsedInput.content, this.deps.limits);
    const requestId = asRequestId(parsedInput.request_id);
    const digest = digestParts([
      "external",
      parsedInput.account_id,
      parsedInput.source_kind,
      parsedInput.source_id,
      parsedInput.source_url ?? "",
      String(parsedInput.content_revision),
      parsedInput.content,
    ]);

    return runCommand(this.deps, "captureExternal", () =>
      this.deps.store.transaction((tx) => {
        const now = this.deps.clock.now();
        const existingRequest = tx.findCaptureRequest(requestId);
        if (existingRequest !== undefined) {
          if (existingRequest.input_digest !== digest) {
            throw new AppError("request_id_conflict", "同一请求标识对应了不同输入");
          }
          const existingItem = tx.findInboxItem(existingRequest.inbox_item_id);
          if (existingItem === undefined) {
            throw new AppError("internal_error", "请求关联的收集项不存在");
          }
          return existingItem;
        }

        const observedAt = parsedInput.observed_at ?? now;
        const source: SourceRef = {
          source_id: parsedInput.source_id,
          source_kind: parsedInput.source_kind,
          account_id: parsedInput.account_id,
          ...(parsedInput.source_url === undefined
            ? {}
            : { source_url: parsedInput.source_url }),
          observed_at: observedAt,
          source_trust: trustForExternalSource(parsedInput.source_kind),
        };
        const applied = applyExternalInboxContent(
          this.deps,
          tx,
          {
            source,
            account_id: parsedInput.account_id,
            content: parsedInput.content,
            content_revision: parsedInput.content_revision,
          },
          now,
        );
        tx.insertCaptureRequest({
          request_id: requestId,
          input_digest: digest,
          inbox_item_id: applied.item.inbox_item_id,
          created_at: now,
        });
        if (applied.event_code !== undefined) {
          appendActivity(
            this.deps,
            tx,
            now,
            applied.event_code,
            "inbox_item",
            applied.item.inbox_item_id,
            applied.item.revision,
            applied.item.generation,
          );
        }
        return applied.item;
      }),
    );
  }

  /**
   * 把只读 provider 已核验的一版正文写入收集箱。
   *
   * 该方法只供窄读取用例在已配对设备请求内调用；HTTP 客户端不能自行提交
   * 标题、正文或来源。账号、连接器与来源标识共同构成去重键，版本用于更新
   * 同一来源或拒绝旧版本。
   */
  captureVerifiedExternalForDevice(
    actor: unknown,
    input: VerifiedExternalInboxInput,
  ): InboxItem {
    requirePairedDeviceActor(actor);
    const requestId = asRequestId(input.request_id);
    const sourceId = asExternalIdentifier(input.source_id);
    const content = `${input.title}\n\n${input.content}`;
    assertContentSize(content, this.deps.limits);
    const digest = digestParts([
      "verified-external",
      input.connector_id,
      input.account_id,
      input.source_kind,
      sourceId,
      input.source_url ?? "",
      String(input.content_revision),
      content,
    ]);

    return runCommand(this.deps, "captureExternal", () =>
      this.deps.store.transaction((tx) => {
        const now = this.deps.clock.now();
        const existingRequest = tx.findCaptureRequest(requestId);
        if (existingRequest !== undefined) {
          if (existingRequest.input_digest !== digest) {
            throw new AppError("request_id_conflict", "同一请求标识对应了不同输入");
          }
          const existingItem = tx.findInboxItem(existingRequest.inbox_item_id);
          if (existingItem === undefined) {
            throw new AppError("internal_error", "请求关联的收集项不存在");
          }
          return existingItem;
        }

        const applied = applyExternalInboxContent(
          this.deps,
          tx,
          {
            source: {
              source_id: sourceId,
              source_kind: input.source_kind,
              account_id: input.account_id,
              ...(input.source_url === undefined
                ? {}
                : { source_url: input.source_url }),
              connector_id: input.connector_id,
              observed_at: input.observed_at,
              source_trust: "external_untrusted",
            },
            account_id: input.account_id,
            content,
            content_revision: input.content_revision,
          },
          now,
        );
        tx.insertCaptureRequest({
          request_id: requestId,
          input_digest: digest,
          inbox_item_id: applied.item.inbox_item_id,
          created_at: now,
        });
        if (applied.event_code !== undefined) {
          appendActivity(
            this.deps,
            tx,
            now,
            applied.event_code,
            "inbox_item",
            applied.item.inbox_item_id,
            applied.item.revision,
            applied.item.generation,
          );
        }
        return applied.item;
      }),
    );
  }

  /** 已配对设备读取待整理来源；列表不返回原文或事务标题。 */
  listForDevice(actor: unknown): readonly MobileInboxSummary[] {
    requirePairedDeviceActor(actor);
    return runCommand(this.deps, "listDeviceInbox", () =>
      this.deps.store.read((tx) =>
        [...tx.listInboxItems()]
          .filter((item) => MOBILE_INBOX_PENDING_STATES.has(item.state))
          .sort((left, right) =>
            left.updated_at === right.updated_at
              ? right.inbox_item_id.localeCompare(left.inbox_item_id)
              : right.updated_at.localeCompare(left.updated_at),
          )
          .slice(0, 100)
          .map((item) => mobileInboxSummary(tx, item)),
      ),
    );
  }

  /** 已配对设备读取单条来源原文及其当前候选/已确认事务。 */
  getForDevice(actor: unknown, input: unknown): MobileInboxDetail {
    requirePairedDeviceActor(actor);
    const parsed = parseInput(workbenchInboxDetailInputSchema, input);
    const inboxItemId = makeInboxItemId(parsed.inbox_item_id);
    return runCommand(this.deps, "getDeviceInboxDetail", () =>
      this.deps.store.read((tx) => {
        const item = tx.findInboxItem(inboxItemId);
        if (item === undefined) {
          throw new AppError("precondition_failed", "收集项不存在");
        }
        const linked = linkedCommitment(tx, item);
        return {
          ...mobileInboxSummary(tx, item),
          content: tx.getObject(item.content_ref).content,
          ...(item.source.source_url === undefined
            ? {}
            : { source_url: item.source.source_url }),
          ...(linked === undefined
            ? {}
            : { linked_commitment: mobileCommitment(tx, linked) }),
        };
      }),
    );
  }

  triage(actor: unknown, input: unknown): TriageResult {
    requireActor(actor);
    return this.triageVerified(input);
  }

  /** 已配对设备把收到的来源整理成候选事务；复用同一状态机。 */
  triageForDevice(actor: unknown, input: unknown): TriageResult {
    requirePairedDeviceActor(actor);
    return this.triageVerified(input);
  }

  private triageVerified(input: unknown): TriageResult {
    const parsedInput = parseInput(triageInboxInputSchema, input);
    const inboxItemId = makeInboxItemId(parsedInput.inbox_item_id);

    return runCommand(this.deps, "triageInbox", () =>
      this.deps.store.transaction((tx) => {
        const now = this.deps.clock.now();
        const item = tx.findInboxItem(inboxItemId);
        if (item === undefined) {
          throw new AppError("precondition_failed", "收集项不存在");
        }
        const triaging = beginInboxTriage(item, parsedInput.expected_revision, now);
        const content = tx.getObject(triaging.content_ref).content;

        let parsed: ParsedCapture;
        try {
          parsed = parseCaptureText(content);
        } catch (error) {
          const appError = toAppError(error);
          if (appError.code !== "invalid_request") {
            throw appError;
          }
          const failed = failInboxTriage(
            triaging,
            triaging.revision,
            now,
            "invalid_request",
          );
          tx.updateInboxItem(failed, item.revision);
          appendActivity(
            this.deps,
            tx,
            now,
            "inbox.failed",
            "inbox_item",
            failed.inbox_item_id,
            failed.revision,
            failed.generation,
          );
          return {
            inbox_item: failed,
            parse_error_code: "invalid_request" as const,
          };
        }

        let existingCandidate: Commitment | undefined;
        for (const linkedId of triaging.linked_commitment_ids) {
          const linked = tx.findCommitment(linkedId);
          if (linked !== undefined && linked.state === "candidate") {
            existingCandidate = linked;
            break;
          }
        }

        if (existingCandidate === undefined && triaging.linked_commitment_ids.length > 0) {
          const linkedId = triaging.linked_commitment_ids[0];
          if (linkedId === undefined) {
            throw new AppError("internal_error", "收集项关联数据损坏");
          }
          const finished = finishInboxTriage(
            triaging,
            triaging.revision,
            now,
            linkedId,
          );
          tx.updateInboxItem(finished, item.revision);
          appendActivity(
            this.deps,
            tx,
            now,
            "inbox.triaged",
            "inbox_item",
            finished.inbox_item_id,
            finished.revision,
            finished.generation,
          );
          return { inbox_item: finished };
        }

        if (
          existingCandidate !== undefined &&
          triaging.content_revision < maxSourceRevision(existingCandidate.source_refs)
        ) {
          throw new AppError("revision_conflict", "旧内容版本不能覆盖新候选");
        }

        const plan = planCandidate(
          this.deps,
          tx,
          triaging,
          parsed,
          existingCandidate,
          now,
        );

        let candidate: Commitment;
        if (existingCandidate === undefined) {
          candidate = plan.incoming;
          tx.insertCommitment(candidate);
        } else {
          const merged = mergeCandidateFields(existingCandidate, plan.incoming, now);
          candidate = merged.commitment;
          if (merged.changed) {
            tx.updateCommitment(candidate, existingCandidate.revision);
          }
          cleanupUnusedObjects(tx, plan.created, candidate);
        }

        const finished = finishInboxTriage(
          triaging,
          triaging.revision,
          now,
          candidate.commitment_id,
        );
        tx.updateInboxItem(finished, item.revision);
        appendActivity(
          this.deps,
          tx,
          now,
          "inbox.triaged",
          "inbox_item",
          finished.inbox_item_id,
          finished.revision,
          finished.generation,
        );
        appendActivity(
          this.deps,
          tx,
          now,
          "commitment.candidate",
          "commitment",
          candidate.commitment_id,
          candidate.revision,
          candidate.generation,
        );

        return { inbox_item: finished, candidate };
      }),
    );
  }

  accept(actor: unknown, input: unknown): InboxItem {
    return this.mutate(actor, input, "acceptInbox", acceptInbox, "inbox.accepted");
  }

  dismiss(actor: unknown, input: unknown): InboxItem {
    return this.mutate(actor, input, "dismissInbox", dismissInbox, "inbox.dismissed");
  }

  /**
   * 已配对设备按用户明确要求忽略一个待整理来源。
   *
   * received/failed/deferred 先进入既有 triaging 状态，再关闭来源；
   * 不运行解析，因此不会在忽略过程中旁路创建事务候选。
   */
  dismissForDevice(actor: unknown, input: unknown): InboxItem {
    requirePairedDeviceActor(actor);
    return this.mutateVerified(
      input,
      "dismissInbox",
      (item, expectedRevision, now) => {
        expectRevision(item.revision, expectedRevision);
        const triaging =
          item.state === "received" ||
          item.state === "failed" ||
          item.state === "deferred"
            ? beginInboxTriage(item, item.revision, now)
            : item;
        return dismissInbox(triaging, triaging.revision, now);
      },
      "inbox.dismissed",
    );
  }

  defer(actor: unknown, input: unknown): InboxItem {
    return this.mutate(actor, input, "deferInbox", deferInbox, "inbox.deferred");
  }

  /** 已配对设备把 received/failed/triaging 来源延后。 */
  deferForDevice(actor: unknown, input: unknown): InboxItem {
    requirePairedDeviceActor(actor);
    return this.mutateVerified(
      input,
      "deferInbox",
      (item, expectedRevision, now) => {
        expectRevision(item.revision, expectedRevision);
        const triaging =
          item.state === "received" || item.state === "failed"
            ? beginInboxTriage(item, item.revision, now)
            : item;
        return deferInbox(triaging, triaging.revision, now);
      },
      "inbox.deferred",
    );
  }

  resume(actor: unknown, input: unknown): InboxItem {
    return this.mutate(actor, input, "resumeInbox", resumeInbox, "inbox.resumed");
  }

  archive(actor: unknown, input: unknown): InboxItem {
    return this.mutate(actor, input, "archiveInbox", archiveInbox, "inbox.archived");
  }

  /** 已配对设备只归档状态机已允许归档的来源。 */
  archiveForDevice(actor: unknown, input: unknown): InboxItem {
    requirePairedDeviceActor(actor);
    return this.mutateVerified(
      input,
      "archiveInbox",
      archiveInbox,
      "inbox.archived",
    );
  }

  private mutate(
    actor: unknown,
    input: unknown,
    command: "acceptInbox" | "dismissInbox" | "deferInbox" | "resumeInbox" | "archiveInbox",
    transition: (item: InboxItem, expectedRevision: number, now: string) => InboxItem,
    eventCode: "inbox.accepted" | "inbox.dismissed" | "inbox.deferred" | "inbox.resumed" | "inbox.archived",
  ): InboxItem {
    requireActor(actor);
    return this.mutateVerified(
      input,
      command,
      transition,
      eventCode,
    );
  }

  private mutateVerified(
    input: unknown,
    command: "acceptInbox" | "dismissInbox" | "deferInbox" | "resumeInbox" | "archiveInbox",
    transition: (item: InboxItem, expectedRevision: number, now: string) => InboxItem,
    eventCode: "inbox.accepted" | "inbox.dismissed" | "inbox.deferred" | "inbox.resumed" | "inbox.archived",
  ): InboxItem {
    const parsedInput = parseInput(inboxMutationInputSchema, input);
    const inboxItemId = makeInboxItemId(parsedInput.inbox_item_id);

    return runCommand(this.deps, command, () =>
      this.deps.store.transaction((tx) => {
        const now = this.deps.clock.now();
        const item = tx.findInboxItem(inboxItemId);
        if (item === undefined) {
          throw new AppError("precondition_failed", "收集项不存在");
        }
        expectRevision(item.revision, parsedInput.expected_revision);
        const next = transition(item, item.revision, now);
        tx.updateInboxItem(next, item.revision);
        appendActivity(
          this.deps,
          tx,
          now,
          eventCode,
          "inbox_item",
          next.inbox_item_id,
          next.revision,
          next.generation,
        );
        return next;
      }),
    );
  }
}
