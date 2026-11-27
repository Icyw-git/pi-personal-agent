import { randomInt } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeCloudDocumentReader } from "../adapters/fake/fakeCloudDocumentReader.js";
import { FakeConversationReader } from "../adapters/fake/fakeConversationReader.js";
import {
  FAKE_MESSAGE_REPLY_MANIFEST,
  FakeMessageConnector,
} from "../adapters/fake/fakeMessageConnector.js";
import {
  FAKE_MESSAGE_INBOUND_MANIFEST,
  fakeMessageInboundBinding,
} from "../adapters/fake/fakeMessageInboundSource.js";
import { FakeNotificationChannel } from "../adapters/fake/fakeNotificationChannel.js";
import { ConnectorAccountService } from "../application/connectorAccountService.js";
import { ConnectorRegistry } from "../application/connectorRegistry.js";
import { CourseReadService } from "../application/courseReadService.js";
import { computeSubmissionPlanDigest } from "../application/courseSubmissionBinding.js";
import { CourseSubmissionDispatchService } from "../application/courseSubmissionDispatchService.js";
import type { CourseSubmissionDeviceApprovalPort } from "../application/courseSubmissionPlanService.js";
import type { FactService } from "../application/factService.js";
import { KeyedLock } from "../application/keyedLock.js";
import { createMessageActionCenter } from "../application/messageServices.js";
import { createObservationIngestService } from "../application/services.js";
import { pairedDeviceApprover, type ApplicationDeps } from "../application/support.js";
import type { LocalWorkbenchActor } from "../contracts/common.js";
import type { CourseSubmissionPlan } from "../contracts/course.js";
import { AppError } from "../contracts/errors.js";
import { makeActionRefId, makeCourseSubmissionDispatchId, type DeviceId } from "../contracts/ids.js";
import type { MobileAgentImageInput } from "../contracts/mobile.js";
import { contentDigest } from "../domain/action.js";
import { privatePcFileSource } from "../infrastructure/files/privatePcFileSource.js";
import type { CourseReadConnector } from "../ports/courseReadConnector.js";

export async function createGate03VisionProbe(): Promise<{ image: MobileAgentImageInput; answer: string }> {
  const { createCanvas } = await import("@napi-rs/canvas");
  const answer = randomInt(256).toString(2).padStart(8, "0");
  const canvas = createCanvas(516, 112);
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  for (const [index, bit] of Array.from(answer).entries()) {
    context.fillStyle = bit === "1" ? "#1658e6" : "#ffd326";
    context.fillRect(24 + index * 60, 32, 48, 48);
  }
  const png = await canvas.encode("png");
  return { image: { mime_type: "image/png", data: png.toString("base64") }, answer };
}

export function writeGate03RehearsalCalendar(root: string, now: string): string {
  const path = join(root, "rehearsal-calendar.ics");
  const start = Date.parse(now) + 90 * 60_000;
  const end = start + 30 * 60_000;
  const icsTime = (timestamp: number) =>
    new Date(timestamp).toISOString().replace(/[-:]|\.\d{3}/gu, "");
  writeFileSync(path, [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Pi//GATE-03 Rehearsal//EN",
    "BEGIN:VEVENT",
    "UID:gate03-rehearsal-review",
    `DTSTAMP:${icsTime(Date.parse(now))}`,
    `DTSTART:${icsTime(start)}`,
    `DTEND:${icsTime(end)}`,
    "SUMMARY:GATE-03 合成评审（reviewer@example.test）",
    "DESCRIPTION:GATE03-REHEARSAL-CALENDAR-NOTE",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n"), "utf8");
  return path;
}

export function seedGate03RehearsalMemory(facts: FactService, actor: LocalWorkbenchActor, now: string): void {
  const propose = (value: string, expires_at?: string) => facts.propose(actor, {
    kind: "preference",
    value: `合成评审偏好：${value}`,
    source_trust: "inferred",
    source_revision: 1,
    generation: 1,
    source: { source_kind: "model_inferred", source_id: "gate03-rehearsal-memory" },
    ...(expires_at === undefined ? {} : { expires_at }),
  });
  const confirmed = propose("提前准备一页摘要。");
  facts.confirm(actor, { fact_id: confirmed.fact_id, expected_revision: confirmed.revision });
  propose("准备逐字稿。");
  propose("打印两份摘要。", now);
}

export function createGate03RehearsalFixtures(
  deps: ApplicationDeps,
  actor: LocalWorkbenchActor,
  ttlMs: number,
  root: string,
  scheduleImage: Uint8Array,
) {
  const sharedPath = join(root, "shared-fixtures");
  const financePath = join(sharedPath, "财务");
  mkdirSync(financePath, { recursive: true });
  writeFileSync(join(financePath, "合成预算.csv"), "事项,金额\n收入,150\n支出,-25\n", "utf8");
  const pcFiles = privatePcFileSource([{ id: "rehearsal-files", label: "演练资料", path: sharedPath }]);
  const connector = new FakeMessageConnector({
    querySteps: [{ kind: "failed", code: "verification_unavailable" }],
  });
  const registry = new ConnectorRegistry([
    FAKE_MESSAGE_INBOUND_MANIFEST,
    FAKE_MESSAGE_REPLY_MANIFEST,
  ]);
  const { accounts, messages } = createMessageActionCenter({
    deps,
    connector,
    registry,
    channel: new FakeNotificationChannel(),
  });
  const messageAccountId = "synthetic_gate03_messages";
  accounts.connectSynthetic(actor, {
    account_id: messageAccountId,
    connector_id: connector.connector_id,
    subject: "rehearsal@example.test",
  });
  const now = deps.clock.now();
  const conversationId = "oc_gate03_rehearsal";
  const sentAt = new Date(Date.parse(now) - 5 * 60_000).toISOString();
  const documentOrigin = "https://rehearsal-docs.example.test";
  const documentId = "gate03_project_schedule";
  const documentUrl = `${documentOrigin}/docx/${documentId}`;
  const cloudDocumentReader = new FakeCloudDocumentReader({
    origin: documentOrigin,
    documents: [{
      document_id: documentId, url: documentUrl, title: "GATE-03 合成排期说明",
      content: "项目说明改到周六提交，截止时间为北京时间 18:00。",
      revision: 1, observed_at: sentAt,
    }],
  });
  const conversationReader = new FakeConversationReader({
    conversations: [{
      conversation_id: conversationId,
      title: "GATE-03 联合验收群",
      kind: "group",
      updated_at: sentAt,
    }],
    messages: [{
      conversation_id: conversationId,
      message_id: "om_gate03_rehearsal_schedule",
      sent_at: sentAt,
      sender_label: "合成项目同学",
      content: "项目说明的提交时间从周五改到周六，请按新日期更新草稿。具体截止时间见《GATE-03 合成排期说明》。",
      document_urls: [documentUrl],
      resources: [
        { kind: "file", name: "提交说明.txt", mime_type: "text/plain", data: new TextEncoder().encode("GATE03-GROUP-RESOURCE-CONTENT") },
        { kind: "image", name: "排期图.png", mime_type: "image/png", data: scheduleImage },
      ],
    }],
  });
  const originalMessageId = "gate03-original-message";
  const binding = fakeMessageInboundBinding({
    binding_id: "gate03-message-inbound",
    scope_id: messageAccountId,
  });
  createObservationIngestService(deps, registry, [binding]).ingest(binding.binding_id, {
    event_id: originalMessageId,
    event_type: "message.received",
    object_id: "gate03-synthetic-project",
    object_revision: 1,
    observed_at: now,
    body: "合成项目说明改到周六提交，可以吗？",
  });
  const messagePlan = messages.prepareReply(actor, {
    account_id: messageAccountId,
    in_reply_to_message_id: originalMessageId,
    body: "收到，周六提交合成项目说明。",
    expires_in_ms: ttlMs,
  });
  return {
    connector, messages, messagePlan, conversationReader, cloudDocumentReader, pcFiles,
    ...createCourseReceiptFixture(deps, actor, now, ttlMs),
  };
}

function createCourseReceiptFixture(deps: ApplicationDeps, actor: LocalWorkbenchActor, now: string, ttlMs: number) {
  const assignment = {
    name: "GATE-03 合成课程作业",
    submission_types: ["online_upload"],
    allowed_extensions: ["txt"],
    published: true,
  };
  const baseline = {
    remote_submission_id: "gate03-synthetic-baseline",
    workflow_state: "unsubmitted",
  };
  const fileText = "GATE-03 synthetic course attachment.";
  const files = [{
    dispatch_id: deps.ids.next("upload_dispatch"),
    remote_file_id: "gate03-synthetic-course-file",
    file: {
      name: "rehearsal-course.txt",
      byte_length: Buffer.byteLength(fileText, "utf8"),
      digest_sha256: contentDigest(fileText),
    },
  }];
  const courseAccountId = "synthetic_gate03_course";
  const courseId = "1001";
  const assignmentId = "7";
  const connectorId = "fake-course";
  const subject = "gate03-synthetic-course-student";
  const registry = new ConnectorRegistry([{
    connector_id: connectorId,
    service: "course",
    display_name: "合成课程平台",
    auth_kind: "personal_access_token",
    allowed_hosts: ["courses.example.test"],
    capabilities: ["course.read"],
    receipt_query: false,
  }]);
  const account = new ConnectorAccountService(deps, registry).connect(actor, {
    account_id: courseAccountId, connector_id: connectorId, subject,
  });
  const acknowledgment = { remote_submission_id: "gate03-synthetic-course-submission", attempt: 1 };
  let courseReadbacks = 0;
  const courseReader: CourseReadConnector = {
    connector_id: connectorId,
    async readSubject() { return { remote_user_id: subject }; },
    async readSubmission() {
      courseReadbacks += 1;
      return {
        ...acknowledgment,
        remote_course_id: courseId,
        remote_assignment_id: assignmentId,
        workflow_state: "submitted",
        submitted_at: now,
      };
    },
    async readAssignment() {
      return { ...assignment, remote_course_id: courseId, remote_assignment_id: assignmentId };
    },
    async listAssignments() {
      return {
        assignments: [{
          ...assignment,
          remote_course_id: courseId,
          remote_assignment_id: assignmentId,
          due_at: new Date(Date.parse(now) + 86_400_000).toISOString(),
        }],
        has_more: false,
      };
    },
    async listCourses() { return { courses: [{ remote_course_id: courseId, name: "GATE-03 合成课程" }], has_more: false }; },
  };
  const courseRead = new CourseReadService({ deps, connector: courseReader });
  const dispatcher = new CourseSubmissionDispatchService({
    deps, registry, lock: new KeyedLock(),
    courseRead,
    connector: {
      connector_id: connectorId,
      async submit() { throw new AppError("scope_denied"); },
    },
  });
  const courseSubmission: CourseSubmissionDeviceApprovalPort = {
    approveInTransaction() { throw new AppError("scope_denied"); },
    async dispatch() { throw new AppError("scope_denied"); },
    reconcile: (device, input) => dispatcher.reconcile(device, input),
  };
  const expiresAt = new Date(Date.parse(now) + ttlMs).toISOString();
  const coursePlan: CourseSubmissionPlan = {
    plan_id: deps.ids.next("submit_plan"),
    safe_ref: makeActionRefId(deps.ids.next("action_ref")),
    revision: 2,
    mode: "first_submission",
    account_id: courseAccountId,
    remote_course_id: courseId,
    remote_assignment_id: assignmentId,
    assignment,
    baseline,
    files,
    plan_digest: computeSubmissionPlanDigest(
      "first_submission", courseAccountId, courseId, assignmentId, assignment, baseline, undefined, files,
    ),
    state: "approved",
    created_at: now,
    updated_at: now,
  };
  return {
    coursePlan,
    courseRead,
    courseAccountId,
    courseSubmission,
    courseReadbacks: () => courseReadbacks,
    seedCourseReceipt(deviceId: DeviceId) {
      const dispatchId = makeCourseSubmissionDispatchId(deps.ids.next("submit_dispatch"));
      deps.store.transaction((tx) => {
        tx.insertCourseSubmissionPlan({
          ...coursePlan,
          approval: {
            approved_by: "local_user",
            approved_at: now,
            expires_at: expiresAt,
            approver: pairedDeviceApprover(deviceId),
            account_subject_ref: account.subject_ref,
            consent_version: account.consent_version,
            plan_revision: coursePlan.revision - 1,
            plan_digest: coursePlan.plan_digest,
            consumed_at: now,
          },
        });
        tx.insertCourseSubmissionDispatch({
          dispatch_id: dispatchId,
          revision: 2,
          plan_id: coursePlan.plan_id,
          plan_revision: coursePlan.revision,
          mode: coursePlan.mode,
          account_id: courseAccountId,
          remote_course_id: courseId,
          remote_assignment_id: assignmentId,
          plan_digest: coursePlan.plan_digest,
          approval_expires_at: expiresAt,
          files,
          state: "unknown",
          error_code: "verification_unavailable",
          recorded_at: now,
          updated_at: now,
          settled_at: now,
        });
        tx.insertCourseSubmissionAcknowledgment(dispatchId, acknowledgment);
      });
    },
  };
}
