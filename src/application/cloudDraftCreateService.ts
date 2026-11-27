/**
 * LATER-05：合成云草稿创建。
 *
 * 预览、批准、派发与核对使用独立记录，不把云草稿塞进 email.send 的
 * ActionPlan 分支。正文和附件只从当前本地草稿派生；连接器最多收到一次
 * create 请求，结果未知后只允许 query。
 */

import { AppError, isAppError } from "../contracts/errors.js";
import {
  cloudDraftCreateApproveInputSchema,
  cloudDraftCreateDispatchInputSchema,
  cloudDraftCreatePlanRefSchema,
  cloudDraftCreatePrepareInputSchema,
  cloudDraftOperation,
  mobileCloudDraftCreateApproveInputSchema,
  mobileCloudDraftCreateDispatchInputSchema,
  type CloudDraftCreateApproval,
  type CloudDraftCreateApprovalResult,
  type CloudDraftCreateDispatchResult,
  type CloudDraftCreatePreview,
  type CloudDraftCreateReceipt,
  type CloudDraftCreateRecordSummary,
  type CloudDraftCreateRecord,
  type CloudDraftCreateReceiptView,
  type CloudDraftObservation,
  type CloudDraftOperationKind,
  type CloudDraftMutationTarget,
  type MobileCloudDraftCreateView,
  type MobileCloudDraftCreateLink,
} from "../contracts/cloudDraftCreate.js";
import type { ApprovalApprover, EmailDraft } from "../contracts/action.js";
import {
  makeIntentId,
  makeApprovalId,
  makeDraftId,
  makeOperationId,
  makePlanId,
  makeReceiptId,
  type PlanId,
  type DraftId,
} from "../contracts/ids.js";
import { parseInput } from "../contracts/schemas.js";
import { resourceDigestSchema } from "../contracts/resources.js";
import {
  assertAccountUsable,
  parseCanonicalActionText,
} from "../domain/action.js";
import { advanceRevision, expectRevision } from "../domain/invariants.js";
import { requireActivePairedDevice } from "../domain/device.js";
import type {
  CloudDraftCreateConnector,
  CloudDraftCreateQueryResult,
  CloudDraftCreateRequest,
  CloudDraftCreateResult,
  CloudDraftDeleteResult,
  CloudDraftUpdateResult,
} from "../ports/cloudDraftCreateConnector.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import { verifyDraftTx } from "./emailDraftBinding.js";
import { ActionDispatchHost } from "./actionDispatchHost.js";
import type { KeyedLock } from "./keyedLock.js";
import { ConnectorRegistry } from "./connectorRegistry.js";
import {
  insertBrokerObject,
  insertPrivateObject,
  requireActionActor,
  requirePairedDeviceActor,
  runCommand,
  runCommandAsync,
  withTimeout,
  type ActionActor,
  type ApplicationDeps,
} from "./support.js";

const MAX_PLAN_MS = 86_400_000;
const DEFAULT_TIMEOUT_MS = 15_000;

function approverFor(actor: ActionActor): ApprovalApprover {
  return {
    actor_id: actor.actor_id,
    surface: actor.surface,
    verified: true,
    ...(actor.surface === "paired_device"
      ? { device_id: actor.device_id }
      : {}),
  };
}

function sameActor(
  left: ApprovalApprover,
  right: ActionActor,
): boolean {
  return (
    left.actor_id === right.actor_id &&
    left.surface === right.surface &&
    (right.surface !== "paired_device" ||
      left.device_id === right.device_id)
  );
}

function preview(
  tx: DomainTransaction,
  record: CloudDraftCreateRecord,
): CloudDraftCreatePreview {
  const { payload, visibility } = parseCanonicalActionText(tx.getObject(record.payload_ref).content);
  return Object.freeze({
    plan_id: record.plan_id,
    revision: record.revision,
    local_draft_id: record.local_draft_id,
    local_revision: record.local_revision,
    account_id: record.account_id,
    visibility,
    payload,
    attachments: record.attachments.map((attachment) => ({
      attachment_id: attachment.attachment_id,
      file_name: attachment.file_name,
      content_type: attachment.content_type,
      byte_length: attachment.byte_length,
      content_digest: attachment.content_digest,
    })),
    state: record.state,
    expires_at: record.expires_at,
    synthetic: true,
    operation: cloudDraftOperation(record),
  });
}

export class CloudDraftCreateService {
  private readonly host: ActionDispatchHost;

  constructor(
    private readonly options: {
      readonly deps: ApplicationDeps;
      readonly connector: CloudDraftCreateConnector;
      /** 本地草稿所属邮箱连接器；云草稿传输可以是独立连接器。 */
      readonly sourceConnectorId: string;
      readonly registry: ConnectorRegistry;
      readonly lock: KeyedLock;
      readonly timeoutMs?: number | undefined;
    },
  ) {
    this.host = new ActionDispatchHost(options.lock);
  }

  prepare(actor: unknown, input: unknown) {
    return this.prepareOperation(actor, input, "create");
  }

  prepareUpdate(actor: unknown, input: unknown) {
    return this.prepareOperation(actor, input, "update");
  }

  prepareDelete(actor: unknown, input: unknown) {
    return this.prepareOperation(actor, input, "delete");
  }

  prepareDeleteFromPlan(actor: unknown, input: unknown) {
    const device = requirePairedDeviceActor(actor);
    const { plan_id } = parseInput(cloudDraftCreatePlanRefSchema, input);
    const plan = this.options.deps.store.read((tx) => this.ownedPlan(tx, plan_id, device));
    return this.prepareOperation(device, {
      local_draft_id: plan.local_draft_id, expires_in_ms: 10 * 60_000,
    }, "delete", plan.plan_id);
  }

  private prepareOperation(
    actor: unknown, input: unknown, operation: CloudDraftOperationKind, requiredPrior?: PlanId,
  ): {
    readonly preview: CloudDraftCreatePreview;
    readonly approval_nonce: string;
  } {
    const verifiedActor = requireActionActor(actor);
    const parsed = parseInput(cloudDraftCreatePrepareInputSchema, input);
    const command = operation === "create" ? "prepareCloudDraftCreate" :
      operation === "update" ? "prepareCloudDraftUpdate" : "prepareCloudDraftDelete";
    return runCommand(this.options.deps, command, () => {
      const now = this.options.deps.clock.now();
      const operationId = makeOperationId(
        parsed.operation_id ??
          this.options.deps.ids.next("operation"),
      );
      this.options.registry.assertCapability(
        this.options.connector.connector_id,
        `cloud_draft.${operation}`,
      );
      return this.options.deps.store.transaction((tx) => {
        if (verifiedActor.surface === "paired_device") {
          requireActivePairedDevice(tx.findDevice(verifiedActor.device_id));
        }
        const replay = tx.findCloudDraftCreatePlanByOperation(operationId);
        const draftId = makeDraftId(parsed.local_draft_id);
        if (replay !== undefined) {
          if (!sameActor(replay.requested_by, verifiedActor)) {
            throw new AppError("actor_mismatch");
          }
          if (replay.local_draft_id !== draftId || cloudDraftOperation(replay) !== operation) {
            throw new AppError("request_id_conflict");
          }
        }
        const prior = tx.findCloudDraftCreateEffect(draftId);
        if (requiredPrior !== undefined && (prior?.plan_id !== requiredPrior ||
            prior.state !== "succeeded" || prior.delete_target !== undefined)) {
          throw new AppError("revision_conflict", "请从最新确认的云草稿记录发起删除");
        }
        const priorDeleted = prior?.state === "succeeded" && cloudDraftOperation(prior) === "delete";
        const existing = replay ?? prior;
        const draft = tx.findEmailDraft(draftId);
        if (existing !== undefined) {
          if (!sameActor(existing.requested_by, verifiedActor)) {
            throw new AppError("action_already_dispatched");
          }
          const unchangedUpdate = operation === "update" && draft !== undefined &&
            (draft.revision <= existing.local_revision || draft.payload_digest === existing.payload_digest);
          if (replay !== undefined || existing.state !== "succeeded" ||
              (operation === "create" ? !priorDeleted : priorDeleted || unchangedUpdate)) {
            return {
              preview: preview(tx, existing),
              approval_nonce: tx.getObject(existing.approval_nonce_ref).content,
            };
          }
        }
        const source = operation === "delete" ? prior : draft;
        if (source === undefined) throw new AppError("precondition_failed", "草稿不存在或还没有确认的云端副本");
        const account = assertAccountUsable(
          tx.findAccount(source.account_id),
          source.account_subject_ref,
          source.consent_version,
        );
        if (account.connector_id !== this.options.sourceConnectorId) {
          throw new AppError("connector_unavailable");
        }
        let mutationTarget: CloudDraftMutationTarget | undefined;
        if (operation !== "create") {
          const receipt = prior?.receipt;
          if (prior?.state !== "succeeded" || receipt?.verification !== "verified" ||
              receipt.remote_reference_ref === undefined || prior.account_id !== source.account_id) {
            throw new AppError("precondition_failed", "请先核对这封草稿的云端副本");
          }
          this.assertBoundAccount(tx, prior);
          mutationTarget = {
            plan_id: prior.plan_id,
            remote_reference_ref: receipt.remote_reference_ref,
            expected_digest: prior.payload_digest,
          };
        }
        const snapshot = "local_revision" in source ? {
          local_revision: source.local_revision,
          payload_ref: source.payload_ref,
          payload_digest: source.payload_digest,
          attachments: source.attachments,
        } : this.copyLocalDraft(tx, source, now);
        const nonce = this.options.deps.ids.next("nonce");
        const nonceRef = insertPrivateObject(
          this.options.deps,
          tx,
          "approval_nonce",
          nonce,
          now,
        );
        const record: CloudDraftCreateRecord = {
          plan_id: makePlanId(this.options.deps.ids.next("plan")),
          revision: 1,
          operation_id: operationId,
          requested_by: approverFor(verifiedActor),
          local_draft_id: draftId,
          account_id: account.account_id,
          account_subject_ref: source.account_subject_ref,
          consent_version: source.consent_version,
          ...snapshot,
          approval_nonce_ref: nonceRef,
          state: "awaiting_approval",
          update_target: operation === "update" ? mutationTarget : undefined,
          delete_target: operation === "delete" ? mutationTarget : undefined,
          create_after_delete_plan_id: operation === "create" && priorDeleted ? prior.plan_id : undefined,
          expires_at: new Date(
            Date.parse(now) + Math.min(parsed.expires_in_ms, MAX_PLAN_MS),
          ).toISOString(),
          created_at: now,
          updated_at: now,
          synthetic: true,
        };
        tx.insertCloudDraftCreatePlan(record, now);
        return { preview: preview(tx, record), approval_nonce: nonce };
      });
    });
  }

  private copyLocalDraft(tx: DomainTransaction, draft: EmailDraft, now: string) {
    const verified = verifyDraftTx(tx, draft, draft.preflight.connector_id);
    const payloadRef = insertPrivateObject(this.options.deps, tx, "draft_payload", verified.payload_text, now);
    const attachments = draft.attachments.map((attachment, index) => {
      const content = verified.attachment_contents[index];
      if (content === undefined) throw new AppError("internal_error", "草稿附件字节缺失");
      return {
        ...attachment,
        content_ref: insertPrivateObject(this.options.deps, tx, "attachment_content", content.content, now),
      };
    });
    return { local_revision: draft.revision, payload_ref: payloadRef, payload_digest: draft.payload_digest, attachments };
  }

  getForDevice(actor: unknown, input: unknown): MobileCloudDraftCreateView {
    const device = requirePairedDeviceActor(actor);
    const { plan_id } = parseInput(cloudDraftCreatePlanRefSchema, input);
    return this.options.deps.store.read((tx) => {
      const record = this.ownedPlan(tx, plan_id, device);
      const operation = cloudDraftOperation(record);
      const { payload, attachments } = preview(tx, record);
      const draft = tx.findEmailDraft(record.local_draft_id);
      const draftChanged = operation !== "delete" &&
        (draft?.revision !== record.local_revision || draft.payload_digest !== record.payload_digest);
      const expired = Date.parse(this.options.deps.clock.now()) >= Date.parse(record.expires_at);
      const pending = record.state === "awaiting_approval" || record.state === "approved";
      const otherCreateRecorded = pending && !this.effectMatches(tx, record);
      const prior = record.update_target === undefined
        ? undefined : tx.findCloudDraftCreatePlan(record.update_target.plan_id);
      const previous = prior === undefined ? undefined : preview(tx, prior);
      let nextAction: MobileCloudDraftCreateView["next_action"];
      if (record.state === "unknown" || record.state === "dispatch_intent") {
        nextAction = "reconcile";
      } else if (
        operation !== "delete" && record.state === "succeeded" &&
        record.receipt?.remote_reference_ref !== undefined &&
        this.options.registry.find(this.options.connector.connector_id)?.capabilities.includes("cloud_draft.read")
      ) {
        nextAction = "observe";
      } else if (!draftChanged && !expired && !otherCreateRecorded) {
        if (record.state === "awaiting_approval") nextAction = "approve";
        if (record.state === "approved") nextAction = "dispatch";
      }
      return {
        plan_id: record.plan_id,
        revision: record.revision,
        state: record.state,
        mailbox: tx.getObject(record.account_subject_ref).content,
        payload,
        attachments: attachments.map(({ file_name, byte_length }) => ({ file_name, byte_length })),
        expires_at: record.expires_at,
        draft_changed: draftChanged,
        other_create_recorded: otherCreateRecorded,
        operation,
        remote_conflict: operation !== "create" && record.state === "failed" &&
          record.receipt?.execution_code === "verification_mismatch",
        can_prepare_delete: operation !== "delete" && record.state === "succeeded" &&
          record.receipt?.remote_reference_ref !== undefined &&
          this.options.registry.find(this.options.connector.connector_id)?.capabilities.includes("cloud_draft.delete") &&
          tx.findCloudDraftCreateEffect(record.local_draft_id)?.plan_id === record.plan_id,
        previous: previous === undefined ? undefined : {
          payload: previous.payload,
          attachments: previous.attachments.map(({ file_name, byte_length }) => ({ file_name, byte_length })),
        },
        next_action: nextAction,
        approval_id: nextAction === "dispatch" ? record.approval?.approval_id : undefined,
        verification: record.receipt?.verification,
        remote_observation: record.remote_observation,
      };
    });
  }

  findEffectForDevice(actor: unknown, draftId: DraftId): MobileCloudDraftCreateLink | undefined {
    const device = requirePairedDeviceActor(actor);
    return this.options.deps.store.read((tx) => {
      requireActivePairedDevice(tx.findDevice(device.device_id));
      const effect = tx.findCloudDraftCreateEffect(draftId);
      if (effect === undefined || !sameActor(effect.requested_by, device)) return undefined;
      return {
        plan_id: effect.plan_id,
        confirmed: effect.state === "succeeded",
        operation: cloudDraftOperation(effect),
        draft_changed: tx.findEmailDraft(draftId)?.revision !== effect.local_revision,
        remote_observation: effect.remote_observation,
      };
    });
  }

  approveForDevice(actor: unknown, input: unknown): CloudDraftCreateApprovalResult {
    const device = requirePairedDeviceActor(actor);
    const parsed = parseInput(mobileCloudDraftCreateApproveInputSchema, input);
    return this.approve(device, { ...parsed, nonce: this.deviceNonce(device, parsed.plan_id) });
  }

  dispatchForDevice(actor: unknown, input: unknown): Promise<CloudDraftCreateDispatchResult> {
    const device = requirePairedDeviceActor(actor);
    const parsed = parseInput(mobileCloudDraftCreateDispatchInputSchema, input);
    return this.dispatch(device, { ...parsed, nonce: this.deviceNonce(device, parsed.plan_id) });
  }

  private deviceNonce(device: ReturnType<typeof requirePairedDeviceActor>, planId: string): string {
    return this.options.deps.store.read((tx) =>
      tx.getObject(this.ownedPlan(tx, planId, device).approval_nonce_ref).content,
    );
  }

  private ownedPlan(tx: DomainTransaction, planId: string, actor: ActionActor): CloudDraftCreateRecord {
    if (actor.surface === "paired_device") {
      requireActivePairedDevice(tx.findDevice(actor.device_id));
    }
    const record = tx.findCloudDraftCreatePlan(makePlanId(planId));
    if (record === undefined) {
      throw new AppError("precondition_failed", "云草稿创建计划不存在");
    }
    if (!sameActor(record.requested_by, actor)) throw new AppError("actor_mismatch");
    return record;
  }

  approve(actor: unknown, input: unknown): CloudDraftCreateApprovalResult {
    const verifiedActor = requireActionActor(actor);
    const parsed = parseInput(cloudDraftCreateApproveInputSchema, input);
    return runCommand(this.options.deps, "approveCloudDraftCreate", () => {
      const now = this.options.deps.clock.now();
      return this.options.deps.store.transaction((tx) => {
        const record = this.ownedPlan(tx, parsed.plan_id, verifiedActor);
        expectRevision(record.revision, parsed.expected_revision);
        if (record.state !== "awaiting_approval") {
          throw new AppError("precondition_failed", "云草稿创建计划不可批准");
        }
        this.assertCurrentEffect(tx, record);
        if (Date.parse(now) >= Date.parse(record.expires_at)) {
          throw new AppError("action_expired");
        }
        if (
          tx.getObject(record.approval_nonce_ref).content !== parsed.nonce
        ) {
          throw new AppError("approval_invalidated");
        }
        if (record.delete_target === undefined) this.assertCurrentDraft(tx, record);
        this.assertBoundAccount(tx, record);
        this.options.registry.assertCapability(
          this.options.connector.connector_id,
          `cloud_draft.${cloudDraftOperation(record)}`,
        );
        const approval: CloudDraftCreateApproval = {
          approval_id: makeApprovalId(
            this.options.deps.ids.next("approval"),
          ),
          plan_id: record.plan_id,
          plan_revision: record.revision,
          approver: approverFor(verifiedActor),
          ...(verifiedActor.surface === "paired_device"
            ? { device_id: verifiedActor.device_id }
            : {}),
          nonce_ref: record.approval_nonce_ref,
          state: "issued",
          issued_at: now,
          expires_at: record.expires_at,
        };
        const next: CloudDraftCreateRecord = {
          ...record,
          revision: advanceRevision(record.revision),
          state: "approved",
          approval,
          updated_at: now,
        };
        tx.updateCloudDraftCreatePlan(next, record.revision);
        return {
          plan_id: next.plan_id,
          plan_revision: next.revision,
          approval_id: approval.approval_id,
          expires_at: approval.expires_at,
        };
      });
    });
  }

  async dispatch(
    actor: unknown,
    input: unknown,
  ): Promise<CloudDraftCreateDispatchResult> {
    const verifiedActor = requireActionActor(actor);
    const parsed = parseInput(cloudDraftCreateDispatchInputSchema, input);
    const record = this.options.deps.store.read((tx) => this.ownedPlan(tx, parsed.plan_id, verifiedActor));
    const operation = cloudDraftOperation(record);
    const action = `cloud_draft.${operation}` as const;
    const command = {
      actor: verifiedActor,
      plan_id: parsed.plan_id,
      expected_revision: parsed.expected_revision,
      approval_id: parsed.approval_id,
      nonce: parsed.nonce,
    };
    return runCommandAsync(
      this.options.deps,
      operation === "create" ? "dispatchCloudDraftCreate" :
        operation === "update" ? "dispatchCloudDraftUpdate" : "dispatchCloudDraftDelete",
      () =>
        this.host.dispatch(
          {
            action_kind: action,
            capability: action,
            canonicalization_version: `${action}.v1`,
            parse: () => command,
            prepare: async () => {
              this.options.registry.assertCapability(this.options.connector.connector_id, action);
              return record.account_id;
            },
            execute: (value, trackWrite) =>
              this.dispatchLocked(value, trackWrite),
          },
          command,
        ),
    );
  }

  async reconcile(
    actor: unknown,
    input: unknown,
  ): Promise<CloudDraftCreateReceiptView> {
    const verifiedActor = requireActionActor(actor);
    const parsed = parseInput(cloudDraftCreatePlanRefSchema, input);
    const record = this.options.deps.store.read((tx) => this.ownedPlan(tx, parsed.plan_id, verifiedActor));
    const operation = cloudDraftOperation(record);
    const action = `cloud_draft.${operation}`;
    const command = operation === "create" ? "reconcileCloudDraftCreate" :
      operation === "update" ? "reconcileCloudDraftUpdate" : "reconcileCloudDraftDelete";
    if (
      record.approval !== undefined &&
      (record.approval.approver.actor_id !== verifiedActor.actor_id ||
        record.approval.approver.surface !== verifiedActor.surface ||
        (verifiedActor.surface === "paired_device" &&
          record.approval.device_id !== verifiedActor.device_id))
    ) {
      throw new AppError("actor_mismatch");
    }
    if (record.state !== "unknown" && record.state !== "dispatch_intent") {
      return runCommandAsync(
        this.options.deps,
        command,
        () => Promise.resolve({
          plan_id: record.plan_id,
          state: record.state,
          receipt: record.receipt,
        }),
      );
    }
    return runCommandAsync(
      this.options.deps,
      command,
      () =>
        this.host.query(
          {
            action_kind: action,
            capability: action,
            canonicalization_version: `${action}.v1`,
            parse: () => parsed,
            prepare: async () => record.account_id,
            query: (value) => this.reconcileLocked(verifiedActor, value.plan_id),
          },
          parsed,
        ),
    );
  }

  /** Check the current remote copy separately from reconciliation of the creation. */
  async observe(actor: unknown, input: unknown): Promise<CloudDraftObservation> {
    const verifiedActor = requireActionActor(actor);
    const { plan_id } = parseInput(cloudDraftCreatePlanRefSchema, input);
    return runCommandAsync(this.options.deps, "observeCloudDraft", async () => {
      this.options.registry.assertCapability(this.options.connector.connector_id, "cloud_draft.read");
      const { account_id } = this.options.deps.store.read((tx) => this.ownedPlan(tx, plan_id, verifiedActor));
      return this.options.lock.run(account_id, async () => {
        const { record, remoteId } = this.options.deps.store.read((tx) => {
          const record = this.ownedPlan(tx, plan_id, verifiedActor);
          const receipt = record.receipt;
          if (
            record.state !== "succeeded" || record.delete_target !== undefined ||
            receipt?.verification !== "verified" ||
            receipt.remote_reference_ref === undefined
          ) {
            throw new AppError("precondition_failed", "云草稿创建尚未确认");
          }
          this.assertBoundAccount(tx, record);
          return { record, remoteId: tx.getObject(receipt.remote_reference_ref).content };
        });
        let result: CloudDraftCreateQueryResult | undefined;
        try {
          result = await withTimeout(
            this.options.connector.readDraft(record.account_id, remoteId),
            this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          );
        } catch {
          // The failed read says nothing about the current remote draft.
        }
        let state: CloudDraftObservation["state"] = "unavailable";
        if (result?.kind === "not_found") {
          state = "not_found";
        } else if (
          result?.kind === "found" &&
          result.remote_draft_id === remoteId &&
          resourceDigestSchema.safeParse(result.remote_content_digest).success
        ) {
          state = result.remote_content_digest === record.payload_digest ? "unchanged" : "changed";
        }
        const observation = { state, checked_at: this.options.deps.clock.now() };
        this.options.deps.store.transaction((tx) => {
          const current = this.ownedPlan(tx, plan_id, verifiedActor);
          this.assertBoundAccount(tx, current);
          expectRevision(current.revision, record.revision);
          tx.updateCloudDraftCreatePlan({
            ...current,
            revision: advanceRevision(current.revision),
            remote_observation: observation,
            updated_at: observation.checked_at,
          }, current.revision);
        });
        return observation;
      });
    });
  }

  list(actor: unknown): readonly CloudDraftCreateRecordSummary[] {
    const verifiedActor = requireActionActor(actor);
    return this.options.deps.store.read((tx) =>
      tx.listCloudDraftCreatePlans()
        .filter((record) =>
          sameActor(record.requested_by, verifiedActor),
        )
        .map((record) => ({
        plan_id: record.plan_id,
        revision: record.revision,
        local_draft_id: record.local_draft_id,
        local_revision: record.local_revision,
        state: record.state,
        expires_at: record.expires_at,
        ...(record.approval === undefined
          ? {}
          : { approval_id: record.approval.approval_id }),
        ...(record.receipt === undefined
          ? {}
          : { receipt: record.receipt }),
        })),
    );
  }

  private async dispatchLocked(
    command: {
      readonly actor: ActionActor;
      readonly plan_id: string;
      readonly expected_revision: number;
      readonly approval_id: string;
      readonly nonce: string;
    },
    trackWrite: <T>(pending: Promise<T>) => Promise<T>,
  ): Promise<CloudDraftCreateDispatchResult> {
    const now = this.options.deps.clock.now();
    const intent = this.options.deps.store.transaction((tx) => {
      const record = this.ownedPlan(tx, command.plan_id, command.actor);
      expectRevision(record.revision, command.expected_revision);
      if (
        record.state !== "approved" ||
        record.approval === undefined ||
        record.approval.approval_id !== command.approval_id
      ) {
        throw new AppError("stale_approval");
      }
      if (record.approval.state !== "issued") {
        throw new AppError("approval_consumed");
      }
      this.assertCurrentEffect(tx, record);
      if (
        record.approval.plan_revision + 1 !== record.revision ||
        record.approval.approver.actor_id !== command.actor.actor_id ||
        record.approval.approver.surface !== command.actor.surface ||
        (command.actor.surface === "paired_device" &&
          record.approval.device_id !== command.actor.device_id)
      ) {
        throw new AppError("stale_approval");
      }
      if (Date.parse(now) >= Date.parse(record.approval.expires_at)) {
        throw new AppError("approval_expired");
      }
      if (tx.getObject(record.approval_nonce_ref).content !== command.nonce) {
        throw new AppError("approval_invalidated");
      }
      this.assertBoundAccount(tx, record);
      if (record.delete_target === undefined) this.assertCurrentDraft(tx, record);
      if (record.intent !== undefined) {
        throw new AppError("action_already_dispatched");
      }
      const consumed: CloudDraftCreateApproval = {
        ...record.approval,
        state: "consumed",
        consumed_at: now,
      };
      const intent = {
        intent_id: makeIntentId(this.options.deps.ids.next("intent")),
        operation_id: record.operation_id,
        plan_id: record.plan_id,
        recorded_at: now,
      };
      const next: CloudDraftCreateRecord = {
        ...record,
        revision: advanceRevision(record.revision),
        state: "dispatch_intent",
        approval: consumed,
        intent,
        updated_at: now,
      };
      const target = record.delete_target ?? record.update_target;
      const mutation = target === undefined ? undefined : {
        remote_draft_id: tx.getObject(target.remote_reference_ref).content,
        expected_remote_content_digest: target.expected_digest,
      };
      tx.updateCloudDraftCreatePlan(next, record.revision);
      return { record: next, mutation };
    });

    let raw: unknown;
    try {
      const { record, mutation } = intent;
      let pending: Promise<CloudDraftCreateResult | CloudDraftUpdateResult | CloudDraftDeleteResult>;
      if (record.delete_target !== undefined && mutation !== undefined) {
        pending = this.options.connector.deleteDraft({
          operation_id: record.operation_id, account_id: record.account_id, ...mutation,
        });
      } else {
        const request = this.writeRequest(record);
        pending = mutation === undefined ? this.options.connector.create(request) :
          this.options.connector.update({ ...request, ...mutation });
      }
      raw = await withTimeout(
        trackWrite(pending),
        this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      );
    } catch (error) {
      return this.finalize(
        intent.record,
        "unknown",
        isAppError(error) ? error.code : "connector_unavailable",
      );
    }
    if (
      typeof raw !== "object" ||
      raw === null ||
      !("kind" in raw)
    ) {
      return this.finalize(
        intent.record,
        "unknown",
        "connector_response_invalid",
      );
    }
    const kind = (raw as { readonly kind?: unknown }).kind;
    if (kind === "rejected") {
      const code = (raw as { readonly code?: unknown }).code;
      return this.finalize(
        intent.record,
        "failed",
        typeof code === "string" ? code : "connector_unavailable",
      );
    }
    const operation = cloudDraftOperation(intent.record);
    const expectedKind = operation === "create" ? "created" : operation === "update" ? "updated" : "deleted";
    if (kind !== expectedKind) {
      return this.finalize(
        intent.record,
        "unknown",
        "connector_response_invalid",
      );
    }
    const created = raw as unknown as {
      readonly remote_draft_id: string;
      readonly remote_content_digest?: string;
    };
    if (
      (operation !== "delete" && created.remote_content_digest !== intent.record.payload_digest) ||
      (intent.mutation !== undefined && created.remote_draft_id !== intent.mutation.remote_draft_id)
    ) {
      return this.finalize(
        intent.record,
        "unknown",
        "verification_mismatch",
      );
    }
    return this.finalize(intent.record, "succeeded", "ok", {
      remote_reference: created.remote_draft_id,
      remote_digest: operation === "delete" ? undefined : created.remote_content_digest,
      verification: "verified",
    });
  }

  private writeRequest(record: CloudDraftCreateRecord): CloudDraftCreateRequest {
    return this.options.deps.store.read((tx) => {
      const { payload } = parseCanonicalActionText(tx.getObject(record.payload_ref).content);
      return {
        operation_id: record.operation_id,
        account_id: record.account_id,
        local_draft_id: record.local_draft_id,
        local_revision: record.local_revision,
        payload_digest: record.payload_digest,
        subject: payload.subject,
        to: payload.to,
        cc: payload.cc,
        bcc: payload.bcc,
        body: payload.body,
        attachments: record.attachments.map((attachment) => ({
          file_name: attachment.file_name,
          content_type: attachment.content_type,
          content: tx.getObject(attachment.content_ref).content,
          content_encoding: attachment.content_encoding ?? "utf8",
        })),
      };
    });
  }

  private finalize(
    record: CloudDraftCreateRecord,
    state: "succeeded" | "failed" | "unknown",
    code: string,
    details?: {
      readonly remote_reference: string;
      readonly remote_digest?: string | undefined;
      readonly verification: "verified";
    },
  ): CloudDraftCreateDispatchResult {
    const now = this.options.deps.clock.now();
    return this.options.deps.store.transaction((tx) => {
      const current = tx.findCloudDraftCreatePlan(record.plan_id);
      if (current === undefined) {
        throw new AppError("internal_error");
      }
      const receipt: CloudDraftCreateReceipt = {
        receipt_id: makeReceiptId(this.options.deps.ids.next("receipt")),
        plan_id: record.plan_id,
        operation_id: record.operation_id,
        state,
        execution_code: code,
        verification:
          details === undefined ? "unverified" : details.verification,
        verification_method:
          details === undefined ? "none" : `${cloudDraftOperation(record)}_response`,
        ...(details === undefined
          ? {}
          : {
              remote_reference_ref: insertBrokerObject(
                this.options.deps,
                tx,
                "remote_receipt",
                details.remote_reference,
                "derived-restricted",
                now,
              ),
              remote_content_digest: details.remote_digest,
            }),
        created_at: now,
        updated_at: now,
      };
      const next: CloudDraftCreateRecord = {
        ...current,
        revision: advanceRevision(current.revision),
        state,
        receipt,
        updated_at: now,
      };
      tx.updateCloudDraftCreatePlan(next, current.revision);
      return {
        plan_id: next.plan_id,
        state,
        receipt,
        connector_called: true,
      };
    });
  }

  private assertCurrentDraft(
    tx: DomainTransaction,
    record: CloudDraftCreateRecord,
  ): void {
    const draft = tx.findEmailDraft(makeDraftId(record.local_draft_id));
    if (
      draft === undefined ||
      draft.revision !== record.local_revision ||
      draft.payload_digest !== record.payload_digest
    ) {
      throw new AppError("revision_conflict", "本地草稿已变化");
    }
    verifyDraftTx(tx, draft, this.options.sourceConnectorId);
  }

  private effectMatches(tx: DomainTransaction, record: CloudDraftCreateRecord): boolean {
    const effect = tx.findCloudDraftCreateEffect(record.local_draft_id);
    const target = record.delete_target ?? record.update_target;
    if (target !== undefined) return effect?.plan_id === target.plan_id && effect.state === "succeeded";
    return record.create_after_delete_plan_id === undefined ? effect === undefined :
      effect?.plan_id === record.create_after_delete_plan_id && effect.state === "succeeded" && effect.delete_target !== undefined;
  }

  private assertCurrentEffect(tx: DomainTransaction, record: CloudDraftCreateRecord): void {
    if (!this.effectMatches(tx, record)) {
      throw new AppError("action_already_dispatched", "这封草稿的云端记录已变化，请打开最新记录");
    }
  }

  private assertBoundAccount(tx: DomainTransaction, record: CloudDraftCreateRecord): void {
    const account = assertAccountUsable(
      tx.findAccount(record.account_id),
      record.account_subject_ref,
      record.consent_version,
    );
    if (account.connector_id !== this.options.sourceConnectorId) {
      throw new AppError("connector_unavailable");
    }
  }

  private async reconcileLocked(actor: ActionActor, planId: string): Promise<CloudDraftCreateReceiptView> {
    let record = this.options.deps.store.read((tx) => this.ownedPlan(tx, planId, actor));
    if (record.state === "dispatch_intent" && !this.host.hasUnsettledWrite(record.account_id)) {
      this.finalize(record, "unknown", "internal_error");
      record = this.options.deps.store.read((tx) => this.ownedPlan(tx, planId, actor));
    }
    if (record.state !== "unknown" || !this.options.registry.assertCapability(
      this.options.connector.connector_id, `cloud_draft.${cloudDraftOperation(record)}`,
    ).receipt_query) {
      return { plan_id: record.plan_id, state: record.state, receipt: record.receipt };
    }
    let result: Awaited<
      ReturnType<CloudDraftCreateConnector["query"]>
    >;
    try {
      result = await withTimeout(
        this.options.connector.query(record.operation_id),
        this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      );
    } catch {
      result = {
        kind: "failed" as const,
        code: "verification_unavailable" as const,
      };
    }
    const now = this.options.deps.clock.now();
    return this.options.deps.store.transaction((tx) => {
      const current = tx.findCloudDraftCreatePlan(makePlanId(planId));
      if (current === undefined || current.receipt === undefined) {
        throw new AppError("precondition_failed", "云草稿创建计划不存在");
      }
      if (result.kind === "not_found") {
        const receipt = {
          ...current.receipt,
          verification: "unverified" as const,
          updated_at: now,
        };
        tx.updateCloudDraftCreatePlan(
          {
            ...current,
            revision: advanceRevision(current.revision),
            receipt,
            updated_at: now,
          },
          current.revision,
        );
        return {
          plan_id: current.plan_id,
          state: current.state,
          receipt,
        };
      }
      if (result.kind === "failed") {
        const receipt = {
          ...current.receipt,
          verification: "unverified" as const,
          execution_code: result.code,
          updated_at: now,
        };
        const next: CloudDraftCreateRecord = {
          ...current,
          revision: advanceRevision(current.revision),
          receipt,
          updated_at: now,
        };
        tx.updateCloudDraftCreatePlan(next, current.revision);
        return {
          plan_id: next.plan_id,
          state: next.state,
          receipt,
        };
      }
      const target = current.delete_target ?? current.update_target;
      const targetMatches = target === undefined || result.remote_draft_id === tx.getObject(target.remote_reference_ref).content;
      const verified = targetMatches && (current.delete_target === undefined
        ? result.kind === "found" && result.remote_content_digest === current.payload_digest
        : result.kind === "deleted");
      const receipt: CloudDraftCreateReceipt = {
        ...current.receipt,
        state: verified ? "succeeded" : "unknown",
        execution_code: verified
          ? "ok"
          : "verification_mismatch",
        verification: verified ? "verified" : "mismatch",
        verification_method: "api_query",
        ...(verified
          ? {
              remote_reference_ref: insertBrokerObject(
                this.options.deps,
                tx,
                "remote_receipt",
                result.remote_draft_id,
                "derived-restricted",
                now,
              ),
              remote_content_digest: result.kind === "found" ? result.remote_content_digest : undefined,
            }
          : {}),
        updated_at: now,
      };
      const next: CloudDraftCreateRecord = {
        ...current,
        revision: advanceRevision(current.revision),
        state: receipt.state,
        receipt,
        updated_at: now,
      };
      tx.updateCloudDraftCreatePlan(next, current.revision);
      return {
        plan_id: next.plan_id,
        state: next.state,
        receipt,
      };
    });
  }
}
