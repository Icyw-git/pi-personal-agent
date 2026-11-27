import type { EmailDraft } from "../contracts/action.js";
import { AppError, isAppError } from "../contracts/errors.js";
import type { ObjectRef } from "../contracts/common.js";
import type { Commitment } from "../contracts/entities.js";
import type { PlanId, SubmissionPlanId } from "../contracts/ids.js";
import type {
  MobileAgentArtifactRef,
  MobileAgentArtifactView,
  MobileAgentHandoffOption,
  MobileAgentHandoffRef,
  MobileAgentHandoffView,
  MobilePendingLedger,
} from "../contracts/mobile.js";
import { mobileCloudDraftCreatePath } from "../contracts/mobileHttp.js";
import { parseCanonicalActionText } from "../domain/action.js";
import { parseMessageCanonicalText } from "../domain/message.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import { mobileAgentWorkItemIsForgotten } from "./mobileAgentWorkItem.js";
import { pcFileArtifact } from "./mobilePcFileReference.js";
import { readStoredEmail } from "./storedEmail.js";
import { readObjectText } from "./support.js";

const MAX_HANDOFF_OPTIONS = 30;

function textLabel(value: string, fallback: string): string {
  const compact = value.replace(/\s+/gu, " ").trim();
  if (compact === "") return fallback;
  return compact.length <= 80 ? compact : `${compact.slice(0, 79)}…`;
}

function objectTextLabel(
  tx: DomainTransaction,
  ref: ObjectRef,
  fallback: string,
): string {
  return textLabel(readObjectText(tx, ref, fallback), fallback);
}

function emailPayloadLabel(tx: DomainTransaction, ref: ObjectRef): string {
  const payload = parseCanonicalActionText(tx.getObject(ref).content).payload;
  return textLabel(payload.subject, "未命名邮件");
}

function messagePayloadLabel(tx: DomainTransaction, ref: ObjectRef): string {
  const payload = parseMessageCanonicalText(tx.getObject(ref).content).payload;
  return textLabel(payload.body, "未命名消息");
}

export function mobileActionPreviewHref(
  ledger: MobilePendingLedger,
  objectId: string,
): string {
  const encoded = encodeURIComponent(objectId);
  switch (ledger) {
    case "email_action":
      return `/mobile/plans/${encoded}/page`;
    case "social_react":
      return `/mobile/social/plans/${encoded}/page`;
    case "course_submission":
      return `/mobile/course-submission/plans/${encoded}/page`;
    case "message_send":
      return `/mobile/message/plans/${encoded}/page`;
  }
}

function commitmentOption(
  tx: DomainTransaction,
  commitment: Commitment,
): MobileAgentHandoffOption | undefined {
  const inboxItemId = commitment.linked_inbox_item_ids[0];
  if (inboxItemId === undefined) return undefined;
  return {
    kind: "commitment_candidate",
    object_id: commitment.commitment_id,
    revision: commitment.revision,
    label: `事务候选：${objectTextLabel(tx, commitment.title_ref, "未命名事务")}`,
    href: `/mobile/inbox/${encodeURIComponent(inboxItemId)}/page`,
  };
}

function draftOption(
  tx: DomainTransaction,
  draft: EmailDraft,
): MobileAgentHandoffOption {
  return {
    kind: "email_draft",
    object_id: draft.draft_id,
    revision: draft.revision,
    label: `邮件草稿：${emailPayloadLabel(tx, draft.payload_ref)}`,
    href: `/mobile/drafts/${encodeURIComponent(draft.draft_id)}/page`,
  };
}

function actionOption(
  tx: DomainTransaction,
  ledger: MobilePendingLedger,
  objectId: string,
  revision: number,
): MobileAgentHandoffOption {
  let label: string;
  switch (ledger) {
    case "email_action": {
      const plan = tx.findActionPlan(objectId as PlanId);
      if (plan === undefined) throw new Error("email plan missing");
      label = `邮件行动：${emailPayloadLabel(tx, plan.payload_ref)}`;
      break;
    }
    case "social_react": {
      const plan = tx.findSocialReactPlan(objectId as PlanId);
      if (plan === undefined) throw new Error("social plan missing");
      label = `互动点赞：${plan.target.object_id} → ${
        plan.payload.desired_state === "present" ? "已点赞" : "取消点赞"
      }`;
      break;
    }
    case "course_submission": {
      const plan = tx.findCourseSubmissionPlan(objectId as SubmissionPlanId);
      if (plan === undefined) throw new Error("course submission plan missing");
      label = `课程提交：${plan.assignment.name}`;
      break;
    }
    case "message_send": {
      const plan = tx.findMessageSendPlan(objectId as PlanId);
      if (plan === undefined) throw new Error("message plan missing");
      label = `消息行动：${messagePayloadLabel(tx, plan.payload_ref)}`;
      break;
    }
  }
  const option = {
    kind: "action_preview",
    revision,
    label,
    href: mobileActionPreviewHref(ledger, objectId),
  } as const;
  return ledger === "course_submission"
    ? {
        ...option,
        ledger,
        object_id: objectId as SubmissionPlanId,
      }
    : {
        ...option,
        ledger,
        object_id: objectId as PlanId,
      };
}

interface TimedOption {
  readonly option: MobileAgentHandoffOption;
  readonly updated_at: string;
}

export function listMobileAgentHandoffOptions(
  tx: DomainTransaction,
): readonly MobileAgentHandoffOption[] {
  const options: TimedOption[] = [];
  for (const commitment of tx.listCommitments()) {
    if (commitment.state !== "candidate") continue;
    const option = commitmentOption(tx, commitment);
    if (option !== undefined) {
      options.push({ option, updated_at: commitment.updated_at });
    }
  }
  for (const draft of tx.listEmailDrafts()) {
    options.push({ option: draftOption(tx, draft), updated_at: draft.updated_at });
  }
  for (const plan of tx.listActionPlans()) {
    options.push({
      option: actionOption(tx, "email_action", plan.plan_id, plan.revision),
      updated_at: plan.updated_at,
    });
  }
  for (const plan of tx.listSocialReactPlans()) {
    options.push({
      option: actionOption(tx, "social_react", plan.plan_id, plan.revision),
      updated_at: plan.updated_at,
    });
  }
  for (const plan of tx.listCourseSubmissionPlans()) {
    options.push({
      option: actionOption(tx, "course_submission", plan.plan_id, plan.revision),
      updated_at: plan.updated_at,
    });
  }
  for (const plan of tx.listMessageSendPlans()) {
    options.push({
      option: actionOption(tx, "message_send", plan.plan_id, plan.revision),
      updated_at: plan.updated_at,
    });
  }
  options.sort((left, right) =>
    left.updated_at === right.updated_at
      ? left.option.object_id.localeCompare(right.option.object_id)
      : left.updated_at < right.updated_at
        ? 1
        : -1,
  );
  return options.slice(0, MAX_HANDOFF_OPTIONS).map(({ option }) => option);
}

function actionRevision(
  tx: DomainTransaction,
  ledger: MobilePendingLedger,
  objectId: string,
): number | undefined {
  switch (ledger) {
    case "email_action":
      return tx.findActionPlan(objectId as PlanId)?.revision;
    case "social_react":
      return tx.findSocialReactPlan(objectId as PlanId)?.revision;
    case "course_submission":
      return tx.findCourseSubmissionPlan(objectId as SubmissionPlanId)?.revision;
    case "message_send":
      return tx.findMessageSendPlan(objectId as PlanId)?.revision;
  }
}

export function resolveMobileAgentHandoff(
  tx: DomainTransaction,
  ref: MobileAgentHandoffRef,
): MobileAgentHandoffView {
  const current = listMobileAgentHandoffOptions(tx).find((option) => {
    if (
      option.kind !== ref.kind ||
      option.object_id !== ref.object_id ||
      option.revision !== ref.revision
    ) {
      return false;
    }
    return option.kind !== "action_preview" ||
      (ref.kind === "action_preview" && option.ledger === ref.ledger);
  });
  if (current !== undefined) {
    return { ...current, link_state: "current" };
  }

  let currentRevision: number | undefined;
  if (ref.kind === "commitment_candidate") {
    const commitment = tx.findCommitment(ref.object_id);
    currentRevision = commitment?.revision;
  } else if (ref.kind === "email_draft") {
    currentRevision = tx.findEmailDraft(ref.object_id)?.revision;
  } else {
    currentRevision = actionRevision(tx, ref.ledger, ref.object_id);
  }
  const label =
    ref.kind === "commitment_candidate"
      ? "事务候选"
      : ref.kind === "email_draft"
        ? "邮件草稿"
        : "行动预览";
  return {
    ...ref,
    label,
    href: ref.kind === "commitment_candidate"
      ? ""
      : ref.kind === "email_draft"
        ? `/mobile/drafts/${encodeURIComponent(ref.object_id)}/page`
        : mobileActionPreviewHref(ref.ledger, ref.object_id),
    link_state: currentRevision === undefined ? "missing" : "stale",
    ...(currentRevision === undefined ? {} : { current_revision: currentRevision }),
  };
}

/** 解析宿主登记的本次请求对象；直接按对象读取，不受 handoff 列表上限影响。 */
export function resolveMobileAgentArtifact(
  tx: DomainTransaction,
  ref: MobileAgentArtifactRef,
  now = new Date().toISOString(),
  requestId?: string,
): MobileAgentArtifactView {
  if (ref.kind === "course_upload_plan") {
    const plan = tx.findCourseUploadPlan(ref.object_id);
    const result = { ...ref, label: plan?.assignment.name ?? "作业文件预览", href: "" };
    if (plan === undefined || plan.state === "discarded") return { ...result, link_state: "missing" };
    if (plan.revision !== ref.revision) {
      return { ...result, link_state: "stale", current_revision: plan.revision };
    }
    return {
      ...result,
      link_state: "current",
      course_upload: {
        due_at: plan.assignment.due_at,
        files: plan.files.map(({ name, byte_length }) => ({ name, byte_length })),
      },
    };
  }
  if (ref.kind === "cloud_draft_create") {
    const plan = tx.findCloudDraftCreatePlan(ref.object_id);
    const result = {
      ...ref,
      label: plan?.delete_target !== undefined ? "合成云草稿删除计划"
        : plan?.update_target === undefined ? "合成云草稿计划" : "合成云草稿更新计划",
      href: `${mobileCloudDraftCreatePath(ref.object_id)}/page`,
    };
    if (plan === undefined) return { ...result, link_state: "missing" };
    if (plan.local_revision !== ref.revision) {
      return { ...result, link_state: "stale", current_revision: plan.local_revision };
    }
    if (plan.intent === undefined && plan.delete_target === undefined) {
      const draft = tx.findEmailDraft(plan.local_draft_id);
      if (draft === undefined) return { ...result, link_state: "missing" };
      if (draft.revision !== ref.revision) {
        return { ...result, link_state: "stale", current_revision: draft.revision };
      }
    }
    // State transitions advance the plan revision without changing its reviewed payload.
    // Keep the original link available so the user can check the outcome.
    return { ...result, link_state: "current" };
  }
  if (ref.kind === "pc_pdf" || ref.kind === "pc_workbook" || ref.kind === "pc_file") {
    if (requestId === undefined) throw new AppError("internal_error", "电脑文件引用缺少原请求");
    return pcFileArtifact(tx, requestId, ref.object_id, ref.kind);
  }
  if (ref.kind === "mobile_agent_request") {
    const request = tx.findMobileAgentRequest(ref.object_id);
    if (request === undefined || mobileAgentWorkItemIsForgotten(tx, request.work_item_id)) {
      return {
        ...ref,
        label: "过去的对话",
        href: "",
        link_state: "missing",
      };
    }
    return {
      ...ref,
      label: `过去的对话：${objectTextLabel(
        tx,
        request.input_ref,
        "未命名请求",
      )}`,
      href: `/mobile/agent/${encodeURIComponent(ref.object_id)}/page`,
      continue_href: `/mobile/agent/${encodeURIComponent(ref.object_id)}/continue`,
      link_state: "current",
    };
  }
  if (ref.kind === "email_source") {
    let item;
    try {
      item = tx.findInboxItem(ref.object_id);
    } catch (error) {
      if (!isAppError(error) || error.code !== "internal_error") throw error;
      return {
        ...ref,
        label: "本地邮件",
        href: "",
        link_state: "missing",
      };
    }
    if (
      item?.source.source_kind !== "email" ||
      item.state === "archived" ||
      item.state === "dismissed"
    ) {
      return { ...ref, label: "本地邮件", href: "", link_state: "missing" };
    }
    if (item.revision !== ref.revision) {
      return {
        ...ref, label: "本地邮件", href: "", link_state: "stale",
        current_revision: item.revision,
      };
    }
    const email = readStoredEmail(readObjectText(tx, item.content_ref, ""));
    return {
      ...ref,
      label: textLabel(email?.subject ?? "", "本地邮件"),
      href: `/mobile/inbox/${encodeURIComponent(ref.object_id)}/page`,
      link_state: "current",
    };
  }
  if (ref.kind === "inbox_item") {
    const item = tx.findInboxItem(ref.object_id);
    if (item === undefined) {
      return {
        ...ref,
        label: "待整理事项",
        href: `/mobile/inbox/${encodeURIComponent(ref.object_id)}/page`,
        link_state: "missing",
      };
    }
    return {
      ...ref,
      label: "待整理事项",
      href: `/mobile/inbox/${encodeURIComponent(ref.object_id)}/page`,
      link_state: item.revision === ref.revision ? "current" : "stale",
      ...(item.revision === ref.revision
        ? {}
        : { current_revision: item.revision }),
    };
  }
  if (ref.kind === "email_draft") {
    const draft = tx.findEmailDraft(ref.object_id);
    if (draft === undefined) {
      return {
        ...ref,
        label: "邮件草稿",
        href: `/mobile/drafts/${encodeURIComponent(ref.object_id)}/page`,
        link_state: "missing",
      };
    }
    const option = draftOption(tx, draft);
    return draft.revision === ref.revision
      ? { ...option, link_state: "current" }
      : {
          ...option,
          revision: ref.revision,
          link_state: "stale",
          current_revision: draft.revision,
        };
  }
  if (ref.kind === "proposal") {
    const prompt = tx.findSuggestionPrompt(ref.object_id);
    const suggestion =
      prompt === undefined
        ? undefined
        : tx.findSuggestion(prompt.suggestion_id);
    if (
      prompt === undefined ||
      suggestion === undefined ||
      suggestion.status !== "proposed" ||
      suggestion.revision !== prompt.suggestion_revision
    ) {
      return {
        ...ref,
        label: "提案",
        href: "",
        link_state: "missing",
      };
    }
    if (
      suggestion.revision !== prompt.suggestion_revision ||
      prompt.suggestion_revision !== ref.revision
    ) {
      return {
        ...ref,
        label: `提案：${textLabel(prompt.title, "未命名提案")}`,
        href: "",
        link_state: "stale",
        current_revision: prompt.suggestion_revision,
      };
    }
    const unavailable =
      prompt.dismissed_at !== undefined ||
      (prompt.snoozed_until !== undefined &&
        Date.parse(prompt.snoozed_until) > Date.parse(now));
    if (prompt.status !== "proposed" || unavailable) {
      return {
        ...ref,
        label: `提案：${textLabel(prompt.title, "未命名提案")}`,
        href: "",
        link_state: "stale",
      };
    }
    return {
      ...ref,
      label: `提案：${textLabel(prompt.title, "未命名提案")}`,
      href: `/mobile/agent/page?prompt_id=${encodeURIComponent(ref.object_id)}`,
      link_state: "current",
    };
  }
  if (ref.kind === "fact") {
    const fact = tx.findFact(ref.object_id);
    if (fact === undefined) {
      return {
        ...ref,
        label: "个人事实候选",
        href: `/mobile/facts/${encodeURIComponent(ref.object_id)}/page`,
        link_state: "missing",
      };
    }
    return {
      ...ref,
      label: fact.state === "candidate" ? "个人事实候选" : "个人记忆",
      href: `/mobile/facts/${encodeURIComponent(ref.object_id)}/page`,
      link_state: fact.revision === ref.revision ? "current" : "stale",
      ...(fact.revision === ref.revision
        ? {}
        : { current_revision: fact.revision }),
    };
  }
  if (ref.kind === "commitment") {
    const commitment = tx.findCommitment(ref.object_id);
    const inboxItemId = commitment?.linked_inbox_item_ids[0];
    const inboxItem =
      inboxItemId === undefined ? undefined : tx.findInboxItem(inboxItemId);
    if (commitment === undefined || inboxItem === undefined) {
      return {
        ...ref,
        label: "事务候选",
        href: "/mobile/pending",
        link_state: "missing",
      };
    }
    return {
      ...ref,
      label: `事务候选：${objectTextLabel(
        tx,
        commitment.title_ref,
        "未命名事务",
      )}`,
      href: `/mobile/inbox/${encodeURIComponent(
        inboxItem.inbox_item_id,
      )}/page`,
      link_state:
        commitment.revision === ref.revision ? "current" : "stale",
      ...(commitment.revision === ref.revision
        ? {}
        : { current_revision: commitment.revision }),
    };
  }
  if (ref.kind === "action_preview") {
    const currentRevision = actionRevision(
      tx,
      ref.ledger,
      ref.object_id,
    );
    if (currentRevision === undefined) {
      return {
        ...ref,
        label: "行动预览",
        href: mobileActionPreviewHref(ref.ledger, ref.object_id),
        link_state: "missing",
      };
    }
    const option = actionOption(
      tx,
      ref.ledger,
      ref.object_id,
      ref.revision,
    );
    return currentRevision === ref.revision
      ? { ...option, link_state: "current" }
      : {
          ...option,
          link_state: "stale",
          current_revision: currentRevision,
        };
  }
  return resolveMobileAgentHandoff(tx, ref);
}

export function mobileAgentHandoffMatches(
  left: MobileAgentHandoffRef | undefined,
  right: MobileAgentHandoffRef | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  if (
    left.kind !== right.kind ||
    left.object_id !== right.object_id ||
    left.revision !== right.revision
  ) {
    return false;
  }
  return left.kind !== "action_preview" ||
    (right.kind === "action_preview" && left.ledger === right.ledger);
}
