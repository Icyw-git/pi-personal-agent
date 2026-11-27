/**
 * 合成改进工作区的候选、证据与审查决定。
 * 持久记录可由本机更新，手机只读投影可绑定到指定工作区。
 */

import { createHash } from "node:crypto";
import { AppError } from "../contracts/errors.js";
import {
  IMPROVEMENT_MAX_CANDIDATES,
  IMPROVEMENT_MAX_FILE_BYTES,
  improvementCandidateRefSchema,
  improvementCandidateSchema,
  improvementBudgetUsageInputSchema,
  improvementApprovalInputSchema,
  improvementDecisionInputSchema,
  improvementStopInputSchema,
  improvementRequestSchema,
  improvementWorkspaceSchema,
  type ImprovementApprovalResult,
  type ImprovementCandidate,
  type ImprovementCandidateDetail,
  type ImprovementCandidateListView,
  type ImprovementCandidateSummary,
  type ImprovementCourseMappingCheck,
  type ImprovementDecision,
  type ImprovementDecisionStatus,
  type ImprovementDecisionView,
  type ImprovementEvaluationStatus,
  type ImprovementRegistration,
  type ImprovementBudgetStatus,
  type ImprovementRejectionResult,
  type ImprovementRetentionCandidate,
  type ImprovementRetentionView,
  type ImprovementStop,
  type ImprovementStopReason,
  type ImprovementStopResult,
  type ImprovementRequest,
  type ImprovementWorkspace,
} from "../contracts/improvement.js";
import {
  DEFAULT_IMPROVEMENT_CHECKLIST,
  improvementChecklistDigest,
  improvementChecklistSchema,
  improvementEvidenceSchema,
  type ImprovementChecklist,
  type ImprovementEvaluationRegistration,
  type ImprovementEvidence,
} from "../contracts/improvementEvaluation.js";
import { parseInput } from "../contracts/schemas.js";
import {
  assertImprovementRequestScope,
  candidateTotalBytes,
  countDiffLines,
  validateImprovementCandidate,
} from "../domain/improvement.js";
import {
  assertImprovementChecklistScope,
  candidateArtifactDigest,
  improvementEvidenceOutcome,
  validateImprovementEvidenceShape,
} from "../domain/improvementEvaluation.js";
import { evaluateImprovementIsolation } from "../domain/improvementIsolation.js";
import {
  evaluateImprovementReview,
  improvementApprovalDigest,
  improvementApprovalExpired,
} from "../domain/improvementReview.js";
import {
  improvementIsolationEvidenceSchema,
  type ImprovementIsolationEvidence,
  type ImprovementIsolationStatus,
  type ImprovementIsolationView,
  type ImprovementIsolationRegistration,
} from "../contracts/improvementIsolation.js";
import type { DomainTransaction } from "../ports/domainStore.js";
import { evaluateDeclarativeCourseMappingFile } from "./declarativeMappingEvaluation.js";
import {
  requireActor,
  requirePairedDeviceActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";
import {
  isEmbeddedApprovalNonceAvailable,
  issueEmbeddedApprovalNonce,
} from "./approvalNonce.js";

/** §9.1：审查批准期限；到期后不得据此激活，需重新审查。 */
const IMPROVEMENT_APPROVAL_TTL_MS = 60 * 60 * 1000;

function courseMappingFile(candidate: ImprovementCandidate) {
  const file = candidate.files[0];
  return candidate.evaluation_kind === "course_mapping" && candidate.files.length === 1 &&
    file?.path.endsWith(".json") &&
    candidate.permission_delta.added.length === 0 && candidate.permission_delta.removed.length === 0 &&
    candidate.new_dependencies.length === 0 ? file : undefined;
}

function isCourseMappingCandidate(candidate: ImprovementCandidate): boolean {
  return candidate.evaluation_kind === "course_mapping";
}

function evaluateCourseMappingBytes(bytes: Uint8Array) {
  try {
    return evaluateDeclarativeCourseMappingFile(bytes);
  } catch (error) {
    if (error instanceof SyntaxError) throw new AppError("invalid_request", "课程映射候选不是有效 JSON");
    throw error;
  }
}

const stageCourseMappingSchema = improvementCandidateRefSchema.extend({
  revision: improvementCandidateSchema.shape.revision,
});

function summary(
  candidate: ImprovementCandidate,
  evaluationStatus: ImprovementEvaluationStatus,
  decisionStatus: ImprovementDecisionStatus,
  isolationStatus: ImprovementIsolationStatus,
  stoppedReason?: ImprovementStopReason | undefined,
): ImprovementCandidateSummary {
  const review = evaluateImprovementReview({
    evaluated: evaluationStatus !== "not_evaluated",
    evaluationFailed: evaluationStatus === "failed",
    isolationRecorded: isolationStatus === "verified",
    rejected: decisionStatus === "rejected",
    approved: decisionStatus === "approved",
  });
  return Object.freeze({
    candidate_id: candidate.candidate_id,
    candidate_digest: candidateArtifactDigest(candidate),
    revision: candidate.revision,
    status: "candidate" as const,
    file_count: candidate.files.length,
    total_bytes: candidateTotalBytes(candidate),
    diff_lines: countDiffLines(candidate.diff),
    permission_added: candidate.permission_delta.added.length,
    permission_removed: candidate.permission_delta.removed.length,
    new_dependency_count: candidate.new_dependencies.length,
    synthetic: true as const,
    evaluation_status: evaluationStatus,
    decision_status: decisionStatus,
    isolation_status: isolationStatus,
    review_ready: review.ready,
    review_blockers: review.blockers,
    ...(stoppedReason === undefined
      ? {}
      : { stopped_reason: stoppedReason }),
    ...(candidate.supersedes_candidate_id === undefined
      ? {}
      : { supersedes_candidate_id: candidate.supersedes_candidate_id }),
  });
}

export class ImprovementCandidateService {
  private readonly request: ImprovementRequest;
  private readonly checklist: ImprovementChecklist;
  /** 清单内容摘要：持久工作区记录该值，重启换清单即拒绝。 */
  private readonly checklistDigest: string;
  private byId = new Map<string, ImprovementCandidate>();
  private revisionKeys = new Set<string>();
  private evidenceByCandidate = new Map<string, ImprovementEvidence>();
  private evidenceIds = new Set<string>();
  private courseMappingChecks = new Map<string, ImprovementCourseMappingCheck>();
  private decisions = new Map<string, ImprovementDecision>();
  private isolation = new Map<string, ImprovementIsolationEvidence>();
  private stop: ImprovementStop | undefined;
  private persistedWorkspace: string | undefined;

  constructor(
    private readonly deps: ApplicationDeps,
    request: unknown,
    checklist: unknown = DEFAULT_IMPROVEMENT_CHECKLIST,
    snapshot?: { readonly json: string; readonly workspace: ImprovementWorkspace },
  ) {
    const parsed = parseInput(improvementRequestSchema, request);
    assertImprovementRequestScope(parsed);
    this.request = Object.freeze({ ...parsed });
    const parsedChecklist = parseInput(improvementChecklistSchema, checklist);
    assertImprovementChecklistScope(parsedChecklist);
    // §9.1：请求固定评估清单/版本与内容；注入清单不一致时失败关闭，避免按
    // 另一份清单判定。只比 ID 会让同 ID 的不同版本或不同内容静默替换目标。
    if (parsed.checklist_id !== parsedChecklist.checklist_id) {
      throw new AppError("invalid_request", "改进请求与评估清单不一致");
    }
    const checklistDigest = improvementChecklistDigest(parsedChecklist);
    if (
      (parsed.checklist_version !== undefined &&
        parsed.checklist_version !== parsedChecklist.checklist_version) ||
      (parsed.checklist_digest !== undefined &&
        parsed.checklist_digest !== checklistDigest)
    ) {
      throw new AppError("invalid_request", "改进请求与评估清单版本或内容不一致");
    }
    this.checklist = Object.freeze({
      ...parsedChecklist,
      checks: Object.freeze(
        parsedChecklist.checks.map((check) => Object.freeze({ ...check })),
      ),
    });
    this.checklistDigest = checklistDigest;

    const stored = snapshot?.json ?? deps.store.read((tx) =>
      tx.findImprovementWorkspace(parsed.request_id),
    );
    if (stored === undefined) {
      this.persist(this.byId, this.evidenceByCandidate, this.decisions, this.isolation);
    } else {
      this.load(snapshot?.workspace ?? ImprovementCandidateService.parseWorkspace(stored));
      this.persistedWorkspace = stored;
    }
  }

  static reviewWorkspace(
    deps: ApplicationDeps, requestId: string,
  ): Pick<ImprovementCandidateService, "listForDevice" | "reviewForDevice"> {
    const read = () => {
      const json = deps.store.read((tx) => tx.findImprovementWorkspace(requestId));
      if (json === undefined) throw new AppError("precondition_failed", "未找到配置的改进工作区");
      const workspace = ImprovementCandidateService.parseWorkspace(json);
      if (workspace.request.request_id !== requestId) {
        throw new AppError("internal_error", "改进工作区请求标识不一致");
      }
      return new ImprovementCandidateService(deps, workspace.request, DEFAULT_IMPROVEMENT_CHECKLIST, { json, workspace });
    };
    return {
      listForDevice: (actor) => read().listForDevice(actor),
      reviewForDevice: (actor, input) => read().reviewForDevice(actor, input),
    };
  }

  private static parseWorkspace(recordJson: string): ImprovementWorkspace {
    try {
      return parseInput(
        improvementWorkspaceSchema,
        JSON.parse(recordJson) as unknown,
      );
    } catch {
      throw new AppError("internal_error", "改进工作区记录无效");
    }
  }

  private load(workspace: ImprovementWorkspace): void {
    if (JSON.stringify(workspace.request) !== JSON.stringify(this.request)) {
      throw new AppError("precondition_failed", "改进请求与持久记录不一致");
    }
    // §9.1：持久工作区记录的清单版本/内容必须与当前注入清单一致，
    // 否则重启换清单会静默改评估目标；旧记录未固定时按请求声明核对。
    const recordedVersion =
      workspace.checklist_version ?? workspace.request.checklist_version;
    const recordedDigest =
      workspace.checklist_digest ?? workspace.request.checklist_digest;
    if (
      (recordedVersion !== undefined &&
        recordedVersion !== this.checklist.checklist_version) ||
      (recordedDigest !== undefined && recordedDigest !== this.checklistDigest)
    ) {
      throw new AppError("precondition_failed", "评估清单版本或内容已变化");
    }

    const byId = new Map<string, ImprovementCandidate>();
    const revisionKeys = new Set<string>();
    for (const candidate of workspace.candidates) {
      if (!validateImprovementCandidate(this.request, candidate).ok) {
        throw new AppError("internal_error", "改进候选持久记录无效");
      }
      const revisionKey = `${candidate.request_id}\u0000${candidate.revision}`;
      if (byId.has(candidate.candidate_id) || revisionKeys.has(revisionKey)) {
        throw new AppError("internal_error", "改进候选持久记录重复");
      }
      byId.set(candidate.candidate_id, Object.freeze({ ...candidate }));
      revisionKeys.add(revisionKey);
    }

    const evidenceByCandidate = new Map<string, ImprovementEvidence>();
    const evidenceIds = new Set<string>();
    for (const evidence of workspace.evidence) {
      const candidate = byId.get(evidence.candidate_id);
      if (
        candidate === undefined ||
        // 结构绑定有效即可加载；failed/skipped 证据必须能保留下来供审查，
        // 是否可批准由决定校验与批准入口判定。
        !validateImprovementEvidenceShape(
          candidate,
          this.checklist,
          evidence,
          this.request.toolchain_digest,
          this.request.fixture_digest,
        ).ok
      ) {
        throw new AppError("internal_error", "改进证据持久记录无效");
      }
      if (
        evidenceIds.has(evidence.evidence_id) ||
        evidenceByCandidate.has(evidence.candidate_id)
      ) {
        throw new AppError("internal_error", "改进证据持久记录重复");
      }
      evidenceIds.add(evidence.evidence_id);
      evidenceByCandidate.set(
        evidence.candidate_id,
        Object.freeze({
          ...evidence,
          checks: Object.freeze(
            evidence.checks.map((check) => Object.freeze({ ...check })),
          ),
        }),
      );
    }

    this.byId = byId;
    this.revisionKeys = revisionKeys;
    this.evidenceByCandidate = evidenceByCandidate;
    this.evidenceIds = evidenceIds;

    const courseMappingChecks = new Map<string, ImprovementCourseMappingCheck>();
    for (const check of workspace.course_mapping_checks ?? []) {
      const candidate = byId.get(check.candidate_id);
      if (candidate === undefined || check.candidate_digest !== candidateArtifactDigest(candidate) ||
        check.file_sha256 !== courseMappingFile(candidate)?.digest_sha256 || courseMappingChecks.has(check.candidate_id)) {
        throw new AppError("internal_error", "课程映射检查记录与候选不符");
      }
      courseMappingChecks.set(check.candidate_id, check);
    }
    this.courseMappingChecks = courseMappingChecks;

    // 重做链在登记时校验；加载期同样要校验，否则被篡改的记录可以让
    // `supersedes_candidate_id` 指向未拒绝的候选，或让同一旧候选有多份重做。
    const supersededTargets = new Set<string>();
    for (const candidate of byId.values()) {
      const previousId = candidate.supersedes_candidate_id;
      if (previousId === undefined) {
        continue;
      }
      const previous = byId.get(previousId);
      if (
        previous === undefined ||
        previousId === candidate.candidate_id ||
        supersededTargets.has(previousId)
      ) {
        throw new AppError("internal_error", "改进候选重做记录无效");
      }
      supersededTargets.add(previousId);
    }
    // 被替代的旧候选必须确有**拒绝**决定；只有批准（含已过期批准）不算
    // 拒绝，和登记期规则保持一致。
    for (const candidateId of supersededTargets) {
      const decision = workspace.decisions.find(
        (item) => item.candidate_id === candidateId,
      );
      if (decision?.decision !== "rejected") {
        throw new AppError("internal_error", "改进候选重做记录无效");
      }
    }

    const decisions = new Map<string, ImprovementDecision>();
    for (const decision of workspace.decisions) {
      const candidate = byId.get(decision.candidate_id);
      const evidence = evidenceByCandidate.get(decision.candidate_id);
      if (
        candidate === undefined ||
        evidence === undefined ||
        decision.candidate_digest !== candidateArtifactDigest(candidate) ||
        decision.evidence_id !== evidence.evidence_id ||
        decisions.has(decision.candidate_id)
      ) {
        throw new AppError("internal_error", "改进审查决定持久记录无效");
      }
      decisions.set(decision.candidate_id, Object.freeze({ ...decision }));
    }
    this.decisions = decisions;

    const isolation = new Map<string, ImprovementIsolationEvidence>();
    for (const record of workspace.isolation) {
      const candidate = byId.get(record.candidate_id);
      if (
        candidate === undefined ||
        !evaluateImprovementIsolation(
          candidate,
          record,
          this.request.fixture_digest,
          this.request.toolchain_digest,
        ).ok ||
        isolation.has(record.candidate_id)
      ) {
        throw new AppError("internal_error", "隔离边界证据持久记录无效");
      }
      isolation.set(record.candidate_id, Object.freeze(record));
    }
    this.isolation = isolation;

    // §9.1：批准摘要必须仍绑定当前工件/证据/隔离；被篡改或漂移的批准
    // 不能在新进程中继续生效。缺失隔离证据或评估未通过的批准同样失败关闭。
    for (const decision of decisions.values()) {
      if (decision.decision !== "approved") {
        continue;
      }
      const candidate = byId.get(decision.candidate_id);
      const evidence = evidenceByCandidate.get(decision.candidate_id);
      const isolationRecord = isolation.get(decision.candidate_id);
      const courseMappingCheck = courseMappingChecks.get(decision.candidate_id);
      if (
        candidate === undefined ||
        evidence === undefined ||
        isolationRecord === undefined ||
        // 失败证据不能支撑批准，即使摘要被伪造得刚好一致。
        !improvementEvidenceOutcome(this.checklist, evidence).passed ||
        (isCourseMappingCandidate(candidate) && courseMappingCheck === undefined) ||
        courseMappingCheck?.status === "failed" ||
        decision.approval_digest === undefined ||
        decision.approval_digest !==
          improvementApprovalDigest({
            candidate,
            evidence,
            isolation: isolationRecord,
            courseMappingCheck,
          })
      ) {
        throw new AppError("internal_error", "改进审查批准持久记录无效");
      }
    }

    if (workspace.stop !== undefined) {
      if (this.stop !== undefined) {
        throw new AppError("internal_error", "改进停止记录重复");
      }
      this.stop = Object.freeze({ ...workspace.stop });
    }
  }

  /** 工作区记录 JSON；调用方负责在事务内保存。 */
  private workspaceJson(
    byId: ReadonlyMap<string, ImprovementCandidate>,
    evidenceByCandidate: ReadonlyMap<string, ImprovementEvidence>,
    decisions: ReadonlyMap<string, ImprovementDecision>,
    isolation: ReadonlyMap<string, ImprovementIsolationEvidence>,
    stop: ImprovementStop | undefined,
    courseMappingChecks: ReadonlyMap<string, ImprovementCourseMappingCheck> = this.courseMappingChecks,
  ): string {
    const record: ImprovementWorkspace = {
      request: this.request,
      checklist_version: this.checklist.checklist_version,
      checklist_digest: this.checklistDigest,
      candidates: [...byId.values()],
      evidence: [...evidenceByCandidate.values()],
      ...(courseMappingChecks.size === 0 ? {} : { course_mapping_checks: [...courseMappingChecks.values()] }),
      decisions: [...decisions.values()],
      isolation: [...isolation.values()],
      ...(stop === undefined ? {} : { stop }),
    };
    return JSON.stringify(record);
  }

  private persist(
    byId: ReadonlyMap<string, ImprovementCandidate>,
    evidenceByCandidate: ReadonlyMap<string, ImprovementEvidence>,
    decisions: ReadonlyMap<string, ImprovementDecision>,
    isolation: ReadonlyMap<string, ImprovementIsolationEvidence>,
    stop: ImprovementStop | undefined = this.stop,
    courseMappingChecks: ReadonlyMap<string, ImprovementCourseMappingCheck> = this.courseMappingChecks,
  ): void {
    const json = this.workspaceJson(
      byId,
      evidenceByCandidate,
      decisions,
      isolation,
      stop,
      courseMappingChecks,
    );
    this.commitWorkspace(
      this.deps.clock.now(),
      () => ({ json, result: undefined }),
    );
  }

  private commitWorkspace<T>(
    now: string,
    build: (tx: DomainTransaction) => { json: string; result: T },
  ): T {
    const requestId = this.request.request_id;
    const { json, result } = this.deps.store.transaction((tx) => {
      if (tx.findImprovementWorkspace(requestId) !== this.persistedWorkspace) {
        throw new AppError("revision_conflict", "改进工作区已变化，请重新加载");
      }
      const next = build(tx);
      tx.saveImprovementWorkspace(requestId, next.json, now);
      return next;
    });
    this.persistedWorkspace = json;
    return result;
  }

  /**
   * 登记一个不可变候选。拒绝只返回固定原因且零保存；重复 id 或同一请求
   * 下重复 revision 返回 `precondition_failed`，不覆盖已登记工件。
   */
  register(actor: unknown, input: unknown): ImprovementRegistration {
    requireActor(actor);
    return this.registerCandidate(parseInput(improvementCandidateSchema, input));
  }

  stageCourseMapping(actor: unknown, input: unknown, bytes: Uint8Array) {
    requireActor(actor);
    const { candidate_id, revision } = parseInput(stageCourseMappingSchema, input);
    const [path] = this.request.allowed_files;
    if (this.request.allowed_files.length !== 1 || !path?.endsWith(".json")) {
      throw new AppError("invalid_request", "课程映射请求须指定唯一的新增 JSON 路径");
    }
    if (bytes.byteLength > IMPROVEMENT_MAX_FILE_BYTES) {
      throw new AppError("payload_too_large", "课程映射候选超过文件大小上限");
    }
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    let source: string;
    try {
      source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      throw new AppError("invalid_request", "课程映射候选须为 UTF-8");
    }
    const hasFinalNewline = source.endsWith("\n");
    const lines = source.split("\n");
    if (hasFinalNewline) lines.pop();
    const diff = [
      "--- /dev/null", `+++ b/${path}`, `@@ -0,0 +1,${lines.length} @@`,
      ...lines.map((line) => `+${line}`),
      ...(hasFinalNewline ? [] : ["\\ No newline at end of file"]),
    ].join("\n") + "\n";
    const candidate = parseInput(improvementCandidateSchema, {
      candidate_id, revision, request_id: this.request.request_id, base_digest: this.request.baseline_digest,
      status: "candidate", evaluation_kind: "course_mapping",
      files: [{ path, byte_length: bytes.byteLength, digest_sha256: sha256 }],
      diff, permission_delta: { added: [], removed: [] }, new_dependencies: [], synthetic: true,
    });
    const digest = candidateArtifactDigest(candidate);
    const existing = this.byId.get(candidate_id);
    if (existing !== undefined) {
      if (candidateArtifactDigest(existing) !== digest) throw new AppError("object_version_conflict", "候选已登记为另一版本");
      return { outcome: "reused" as const, check: this.recordCourseMappingCheck(actor, { candidate_id }, bytes) };
    }
    const check: ImprovementCourseMappingCheck = {
      ...evaluateCourseMappingBytes(bytes),
      candidate_id, candidate_digest: digest, file_sha256: sha256, checked_at: this.deps.clock.now(),
    };
    const registration = this.registerCandidate(candidate, check);
    return registration.outcome === "rejected" ? registration : { outcome: "registered" as const, check };
  }

  private registerCandidate(
    candidate: ImprovementCandidate,
    courseMappingCheck?: ImprovementCourseMappingCheck,
  ): ImprovementRegistration {
    return runCommand(this.deps, "registerImprovementCandidate", () => {
      if (candidate.evaluation_kind === "course_mapping" && courseMappingFile(candidate) === undefined) {
        throw new AppError("precondition_failed", "课程映射评估只接受不含权限或依赖变更的单文件 JSON 候选");
      }
      const validation = validateImprovementCandidate(this.request, candidate);
      if (!validation.ok) {
        return Object.freeze({
          outcome: "rejected" as const,
          candidate_id: candidate.candidate_id,
          revision: candidate.revision,
          reason: validation.reason,
        });
      }
      const revisionKey = `${candidate.request_id}\u0000${candidate.revision}`;
      // 请求已停止时先按固定原因拒绝，避免被重复检查掩盖。
      if (this.stop !== undefined) {
        return Object.freeze({
          outcome: "rejected" as const,
          candidate_id: candidate.candidate_id,
          revision: candidate.revision,
          reason: "budget_exhausted" as const,
        });
      }
      if (this.byId.has(candidate.candidate_id)) {
        throw new AppError("precondition_failed", "改进候选标识重复");
      }
      if (this.revisionKeys.has(revisionKey)) {
        throw new AppError("precondition_failed", "改进候选 revision 重复");
      }
      // §7.2：达到请求声明的轮数预算即停止，不无限生成候选。
      if (this.byId.size >= this.request.budget.max_rounds) {
        return Object.freeze({
          outcome: "rejected" as const,
          candidate_id: candidate.candidate_id,
          revision: candidate.revision,
          reason: "budget_exhausted" as const,
        });
      }
      if (this.byId.size >= IMPROVEMENT_MAX_CANDIDATES) {
        throw new AppError("capacity_exceeded", "改进候选已满");
      }
      // 重做只允许关联同一请求内**已拒绝**的旧候选；不改写旧工件。
      // 有效批准或过期批准都不算拒绝：先明确退回，才能生成重做版本，
      // 否则重做链会绕过“被替代候选已被拒绝”的语义。
      if (candidate.supersedes_candidate_id !== undefined) {
        const previous = this.byId.get(candidate.supersedes_candidate_id);
        if (previous === undefined) {
          throw new AppError("precondition_failed", "被替代候选不存在");
        }
        if (
          this.decisions.get(previous.candidate_id)?.decision !== "rejected"
        ) {
          throw new AppError("precondition_failed", "只能替代已拒绝的候选");
        }
        if (
          [...this.byId.values()].some(
            (existing) =>
              existing.supersedes_candidate_id === previous.candidate_id,
          )
        ) {
          throw new AppError("precondition_failed", "该候选已有重做版本");
        }
      }
      const nextById = new Map(this.byId);
      nextById.set(candidate.candidate_id, Object.freeze({ ...candidate }));
      const nextRevisionKeys = new Set(this.revisionKeys);
      nextRevisionKeys.add(revisionKey);
      const nextChecks = courseMappingCheck === undefined
        ? this.courseMappingChecks
        : new Map(this.courseMappingChecks).set(candidate.candidate_id, courseMappingCheck);
      this.persist(nextById, this.evidenceByCandidate, this.decisions, this.isolation, this.stop, nextChecks);
      this.byId = nextById;
      this.revisionKeys = nextRevisionKeys;
      this.courseMappingChecks = nextChecks;
      return Object.freeze({
        outcome: "accepted" as const,
        candidate_id: candidate.candidate_id,
        candidate_digest: candidateArtifactDigest(candidate),
        revision: candidate.revision,
        status: "candidate" as const,
        file_count: candidate.files.length,
        total_bytes: candidateTotalBytes(candidate),
        diff_lines: countDiffLines(candidate.diff),
        permission_added: candidate.permission_delta.added.length,
        permission_removed: candidate.permission_delta.removed.length,
        new_dependency_count: candidate.new_dependencies.length,
        synthetic: true as const,
        real_execution: "not_run" as const,
      });
    });
  }

  /**
   * 登记宿主声明的评估证据。只验证证据与候选/清单/工具链/fixture 的绑定，
   * 不执行测试、不读取报告正文；结构不符/缺项/未知检查仍拒绝。
   * 存在 failed/skipped 检查时证据照样登记（`outcome="failed"`），但候选停在
   * `failed`，不能进入审查批准；不批准、不激活。
   */
  recordEvaluation(
    actor: unknown,
    input: unknown,
  ): ImprovementEvaluationRegistration {
    requireActor(actor);
    const evidence = parseInput(improvementEvidenceSchema, input);
    return runCommand(this.deps, "recordImprovementEvaluation", () => {
      const candidate = this.byId.get(evidence.candidate_id);
      if (candidate === undefined) {
        throw new AppError("precondition_failed", "改进候选不存在");
      }
      const validation = validateImprovementEvidenceShape(
        candidate,
        this.checklist,
        evidence,
        this.request.toolchain_digest,
        this.request.fixture_digest,
      );
      if (!validation.ok) {
        return Object.freeze({
          outcome: "rejected" as const,
          evidence_id: evidence.evidence_id,
          candidate_id: evidence.candidate_id,
          reason: validation.reason,
        });
      }
      if (this.stop !== undefined) {
        throw new AppError("precondition_failed", "改进请求已停止");
      }
      if (
        this.evidenceIds.has(evidence.evidence_id) ||
        this.evidenceByCandidate.has(evidence.candidate_id)
      ) {
        throw new AppError("precondition_failed", "该候选已有评估证据");
      }
      const frozen = Object.freeze({
        ...evidence,
        checks: Object.freeze(
          evidence.checks.map((check) => Object.freeze({ ...check })),
        ),
      });
      const nextEvidenceByCandidate = new Map(this.evidenceByCandidate);
      nextEvidenceByCandidate.set(evidence.candidate_id, frozen);
      const nextEvidenceIds = new Set(this.evidenceIds);
      nextEvidenceIds.add(evidence.evidence_id);
      this.persist(this.byId, nextEvidenceByCandidate, this.decisions, this.isolation);
      this.evidenceByCandidate = nextEvidenceByCandidate;
      this.evidenceIds = nextEvidenceIds;
      const outcome = improvementEvidenceOutcome(this.checklist, evidence);
      if (!outcome.passed) {
        return Object.freeze({
          outcome: "failed" as const,
          evidence_id: evidence.evidence_id,
          candidate_id: candidate.candidate_id,
          revision: candidate.revision,
          checklist_id: this.checklist.checklist_id,
          checklist_version: this.checklist.checklist_version,
          failed_checks: outcome.failed_checks,
          skipped_checks: outcome.skipped_checks,
          evidence_source: "host_declared" as const,
          execution: "not_run" as const,
        });
      }
      return Object.freeze({
        outcome: "ready_for_review" as const,
        evidence_id: evidence.evidence_id,
        candidate_id: candidate.candidate_id,
        revision: candidate.revision,
        checklist_id: this.checklist.checklist_id,
        checklist_version: this.checklist.checklist_version,
        passed_checks: this.checklist.checks.length,
        evidence_source: "host_declared" as const,
        execution: "not_run" as const,
      });
    });
  }

  /** Evaluates the exact file registered for a synthetic mapping candidate. */
  recordCourseMappingCheck(actor: unknown, input: unknown, bytes: Uint8Array): ImprovementCourseMappingCheck {
    requireActor(actor);
    const { candidate_id } = parseInput(improvementCandidateRefSchema, input);
    return runCommand(this.deps, "recordCourseMappingCheck", () => {
      const candidate = this.byId.get(candidate_id);
      const file = candidate === undefined ? undefined : courseMappingFile(candidate);
      if (candidate === undefined || file === undefined) {
        throw new AppError("precondition_failed", "课程映射评估只接受显式声明的单文件 JSON 候选");
      }
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      if (file.byte_length !== bytes.byteLength || file.digest_sha256 !== sha256) {
        throw new AppError("object_version_conflict", "课程映射文件与登记版本不符");
      }
      const existing = this.courseMappingChecks.get(candidate_id);
      if (existing !== undefined) return structuredClone(existing);
      if (this.stop !== undefined || this.decisions.has(candidate_id)) {
        throw new AppError("precondition_failed", "候选已决定或改进请求已停止");
      }
      const report = evaluateCourseMappingBytes(bytes);
      const now = this.deps.clock.now();
      const check: ImprovementCourseMappingCheck = {
        ...report, candidate_id, candidate_digest: candidateArtifactDigest(candidate), file_sha256: sha256, checked_at: now,
      };
      const nextChecks = new Map(this.courseMappingChecks).set(candidate_id, check);
      const json = this.workspaceJson(this.byId, this.evidenceByCandidate, this.decisions, this.isolation, this.stop, nextChecks);
      this.commitWorkspace(now, () => ({ json, result: undefined }));
      this.courseMappingChecks = nextChecks;
      return structuredClone(check);
    });
  }

  /**
   * 本地拒绝一个已通过评估的候选。只写审查决定，不批准、不激活、不删除工件。
   * 必须绑定当前工件摘要与已有证据；同一候选只能拒绝一次。
   */
  rejectCandidate(actor: unknown, input: unknown): ImprovementRejectionResult {
    const verified = requireActor(actor);
    return this.rejectParsed(verified.actor_id, input);
  }

  /** 已配对手机拒绝候选；只写负向决定，不批准/激活。 */
  rejectForDevice(actor: unknown, input: unknown): ImprovementRejectionResult {
    const verified = requirePairedDeviceActor(actor);
    return this.rejectParsed(verified.actor_id, input);
  }

  /**
   * §9.1：正向审查批准。只签发审查批准，不激活、不部署、不执行候选。
   *
   * 必须已通过评估与隔离证据、尚无**有效**决定，且工件摘要与调用方一致；
   * 批准绑定联合摘要、期限与一次性 nonce，供激活侧比对。已过期的旧批准
   * 不再有效，允许按同一摘要重新审查。
   */
  approveCandidate(actor: unknown, input: unknown): ImprovementApprovalResult {
    const verified = requireActor(actor);
    return this.approveParsed(verified.actor_id, input);
  }

  /** 已配对手机批准候选；仍只签发审查批准，不激活。 */
  approveForDevice(actor: unknown, input: unknown): ImprovementApprovalResult {
    const verified = requirePairedDeviceActor(actor);
    return this.approveParsed(verified.actor_id, input);
  }

  /**
   * 有效决定：拒绝永久有效；批准只在期限内有效。
   *
   * 过期的批准仍保留在持久记录中作为历史，但这里不再返回该决定，因此
   * 审查门、列表状态与再次批准的前置判断都不会把它当成“已有决定”，
   * 避免“期限已过却永远不能再审”。`expired` 只用于内部区分。
   */
  private effectiveDecision(
    candidateId: string,
    now: string,
  ): { readonly decision?: ImprovementDecision | undefined; readonly expired: boolean } {
    const decision = this.decisions.get(candidateId);
    if (decision === undefined) {
      return { expired: false };
    }
    if (decision.decision === "approved") {
      const expiresAt = decision.expires_at;
      if (
        expiresAt === undefined ||
        improvementApprovalExpired(expiresAt, now)
      ) {
        return { decision: undefined, expired: true };
      }
    }
    return { decision, expired: false };
  }

  private approveParsed(
    actorId: string,
    input: unknown,
  ): ImprovementApprovalResult {
    const parsed = parseInput(improvementApprovalInputSchema, input);
    return runCommand(this.deps, "approveImprovementCandidate", () => {
      const candidate = this.byId.get(parsed.candidate_id);
      if (candidate === undefined) {
        throw new AppError("precondition_failed", "改进候选不存在");
      }
      if (
        candidateArtifactDigest(candidate) !== parsed.expected_candidate_digest
      ) {
        throw new AppError("precondition_failed", "候选摘要已变化");
      }
      const evidence = this.evidenceByCandidate.get(candidate.candidate_id);
      const courseMappingCheck = this.courseMappingChecks.get(candidate.candidate_id);
      if (isCourseMappingCandidate(candidate) && courseMappingCheck === undefined) {
        throw new AppError("precondition_failed", "课程映射候选尚未评估");
      }
      if (courseMappingCheck?.status === "failed") {
        throw new AppError("precondition_failed", "课程映射评估未通过");
      }
      if (evidence === undefined) {
        throw new AppError("precondition_failed", "候选尚未通过评估");
      }
      // §9.1/§9.2：存在 failed/skipped 检查的证据已登记但不能批准。
      if (!improvementEvidenceOutcome(this.checklist, evidence).passed) {
        throw new AppError("precondition_failed", "候选评估未通过");
      }
      // §9.1：隔离证据是批准前提；缺少时不能只凭评估通过放行。
      const isolation = this.isolation.get(candidate.candidate_id);
      if (isolation === undefined) {
        throw new AppError("precondition_failed", "候选缺少隔离边界证据");
      }
      if (this.stop !== undefined) {
        throw new AppError("precondition_failed", "改进请求已停止");
      }
      const now = this.deps.clock.now();
      // 已有有效决定时拒绝；只有过期的旧批准允许被新的审查批准替换。
      const existing = this.effectiveDecision(candidate.candidate_id, now);
      if (existing.decision !== undefined && !existing.expired) {
        throw new AppError("precondition_failed", "候选已有审查决定");
      }
      const approvalDigest = improvementApprovalDigest({
        candidate,
        evidence,
        isolation,
        courseMappingCheck,
      });
      // 过期批准的 nonce 不再被任何决定引用；与新 nonce、工作区记录同事务清理与写入。
      const previousNonceRef = existing.expired
        ? this.decisions.get(candidate.candidate_id)?.nonce_ref
        : undefined;
      const nextDecisions = new Map(this.decisions);
      const decision = this.commitWorkspace(now, (tx) => {
        if (previousNonceRef !== undefined) {
          tx.deleteObject(previousNonceRef);
        }
        const nonceRef = issueEmbeddedApprovalNonce(this.deps, tx, now);
        const next: ImprovementDecision = Object.freeze({
          candidate_id: candidate.candidate_id,
          candidate_digest: parsed.expected_candidate_digest,
          evidence_id: evidence.evidence_id,
          decision: "approved" as const,
          approval_digest: approvalDigest,
          expires_at: new Date(
            Date.parse(now) + IMPROVEMENT_APPROVAL_TTL_MS,
          ).toISOString(),
          nonce_ref: nonceRef,
          // §9.1：批准记录自身声明效果；激活侧按它判断，不只信回执。
          effect: "review_only" as const,
          decided_by: actorId,
          decided_at: now,
          synthetic: true as const,
        });
        nextDecisions.set(candidate.candidate_id, next);
        return {
          json: this.workspaceJson(
            this.byId,
            this.evidenceByCandidate,
            nextDecisions,
            this.isolation,
            this.stop,
          ),
          result: next,
        };
      });
      this.decisions = nextDecisions;
      return Object.freeze({
        outcome: "approved" as const,
        candidate_id: candidate.candidate_id,
        candidate_digest: decision.candidate_digest,
        evidence_id: decision.evidence_id,
        approval_digest: approvalDigest,
        expires_at: decision.expires_at as string,
        decided_by: decision.decided_by,
        decided_at: decision.decided_at,
        grants: "review_only" as const,
        activation: "not_run" as const,
        real_execution: "not_run" as const,
      });
    });
  }

  private rejectParsed(
    actorId: string,
    input: unknown,
  ): ImprovementRejectionResult {
    const parsed = parseInput(improvementDecisionInputSchema, input);
    return runCommand(this.deps, "rejectImprovementCandidate", () => {
      const candidate = this.byId.get(parsed.candidate_id);
      if (candidate === undefined) {
        throw new AppError("precondition_failed", "改进候选不存在");
      }
      if (candidateArtifactDigest(candidate) !== parsed.expected_candidate_digest) {
        throw new AppError("precondition_failed", "候选摘要已变化");
      }
      const evidence = this.evidenceByCandidate.get(candidate.candidate_id);
      if (evidence === undefined) {
        throw new AppError("precondition_failed", "候选尚未评估");
      }
      const now = this.deps.clock.now();
      // AUDIT 同口径：过期批准不再是有效决定，必须允许退回；拒绝永久有效。
      const existing = this.effectiveDecision(candidate.candidate_id, now);
      if (existing.decision !== undefined) {
        throw new AppError("precondition_failed", "候选已有审查决定");
      }
      const previousNonceRef = existing.expired
        ? this.decisions.get(candidate.candidate_id)?.nonce_ref
        : undefined;
      const decision: ImprovementDecision = Object.freeze({
        candidate_id: candidate.candidate_id,
        candidate_digest: parsed.expected_candidate_digest,
        evidence_id: evidence.evidence_id,
        decision: "rejected" as const,
        reason: parsed.reason,
        decided_by: actorId,
        decided_at: now,
        synthetic: true as const,
      });
      const nextDecisions = new Map(this.decisions);
      nextDecisions.set(candidate.candidate_id, decision);
      // 旧 nonce 清理与新决定写入在同一事务内，避免半状态。
      this.commitWorkspace(now, (tx) => {
        if (previousNonceRef !== undefined) {
          tx.deleteObject(previousNonceRef);
        }
        return {
          json: this.workspaceJson(
            this.byId,
            this.evidenceByCandidate,
            nextDecisions,
            this.isolation,
            this.stop,
          ),
          result: undefined,
        };
      });
      this.decisions = nextDecisions;
      return Object.freeze({
        outcome: "rejected" as const,
        candidate_id: candidate.candidate_id,
        candidate_digest: decision.candidate_digest,
        evidence_id: decision.evidence_id,
        reason: parsed.reason,
        decided_by: decision.decided_by,
        decided_at: decision.decided_at,
        real_execution: "not_run" as const,
      });
    });
  }

  private isolationView(candidateId: string): ImprovementIsolationView {
    const evidence = this.isolation.get(candidateId);
    if (evidence === undefined) {
      return Object.freeze({
        status: "not_recorded" as const,
        name_is_proof: false as const,
      });
    }
    return Object.freeze({
      status: "verified" as const,
      isolation_kind: evidence.isolation_kind,
      measured_at: evidence.measured_at,
      areas: Object.freeze(evidence.areas.map((area) => area.area)),
      name_is_proof: false as const,
    });
  }

  /**
   * 登记宿主实测的隔离边界证据。只接受四类边界齐全、每类 `verified_isolated`
   * 且给出实际拒绝项的声明；载体名称不参与判定。不执行测试、不启动进程。
   */
  recordIsolation(
    actor: unknown,
    input: unknown,
  ): ImprovementIsolationRegistration {
    requireActor(actor);
    const evidence = parseInput(improvementIsolationEvidenceSchema, input);
    return runCommand(this.deps, "recordImprovementIsolation", () => {
      const candidate = this.byId.get(evidence.candidate_id);
      if (candidate === undefined) {
        throw new AppError("precondition_failed", "改进候选不存在");
      }
      const validation = evaluateImprovementIsolation(
        candidate,
        evidence,
        this.request.fixture_digest,
        this.request.toolchain_digest,
      );
      if (!validation.ok) {
        return Object.freeze({
          outcome: "rejected" as const,
          evidence_id: evidence.evidence_id,
          candidate_id: evidence.candidate_id,
          reason: validation.reason,
        });
      }
      // §7.2：停止后不再接受新的证据（与 recordEvaluation 一致）。
      if (this.stop !== undefined) {
        throw new AppError("precondition_failed", "改进请求已停止");
      }
      if (this.isolation.has(evidence.candidate_id)) {
        throw new AppError("precondition_failed", "该候选已有隔离证据");
      }
      const frozen = Object.freeze({
        ...evidence,
        areas: Object.freeze(
          evidence.areas.map((area) =>
            Object.freeze({
              ...area,
              denials: Object.freeze(
                area.denials.map((denial) => Object.freeze({ ...denial })),
              ),
            }),
          ),
        ),
      });
      const nextIsolation = new Map(this.isolation);
      nextIsolation.set(evidence.candidate_id, frozen);
      this.persist(
        this.byId,
        this.evidenceByCandidate,
        this.decisions,
        nextIsolation,
      );
      this.isolation = nextIsolation;
      return Object.freeze({
        outcome: "verified" as const,
        evidence_id: evidence.evidence_id,
        candidate_id: candidate.candidate_id,
        isolation_kind: evidence.isolation_kind,
        areas: Object.freeze(evidence.areas.map((area) => area.area)),
        name_is_proof: false as const,
        execution: "not_run" as const,
      });
    });
  }


  /**
   * 登记请求级停止（§7.2：达到预算、基线漂移或用户取消时停止并展示状态）。
   *
   * 只写停止事实；不删除候选、证据或决定，也不改变既有只读审查。
   * 停止后新的候选与证据一律拒绝。
   */
  stopRequest(actor: unknown, input: unknown): ImprovementStopResult {
    const verified = requireActor(actor);
    const parsed = parseInput(improvementStopInputSchema, input);
    return runCommand(this.deps, "stopImprovementRequest", () => {
      const stoppedAt = this.deps.clock.now();
      if (this.stop !== undefined) {
        return Object.freeze({
          outcome: "already_stopped" as const,
          request_id: this.request.request_id,
          reason: this.stop.reason,
          stopped_by: this.stop.stopped_by,
          stopped_at: this.stop.stopped_at,
          preserved_candidates: this.byId.size,
          preserved_evidence: this.evidenceByCandidate.size,
          preserved_decisions: this.decisions.size,
          real_execution: "not_run" as const,
        });
      }
      const stop: ImprovementStop = Object.freeze({
        reason: parsed.reason,
        stopped_by: verified.actor_id,
        stopped_at: stoppedAt,
        synthetic: true as const,
      });
      this.persist(
        this.byId,
        this.evidenceByCandidate,
        this.decisions,
        this.isolation,
        stop,
      );
      this.stop = stop;
      return Object.freeze({
        outcome: "stopped" as const,
        request_id: this.request.request_id,
        reason: stop.reason,
        stopped_by: stop.stopped_by,
        stopped_at: stop.stopped_at,
        preserved_candidates: this.byId.size,
        preserved_evidence: this.evidenceByCandidate.size,
        preserved_decisions: this.decisions.size,
        real_execution: "not_run" as const,
      });
    });
  }

  /**
   * 只读预算状态（§7.2：达到预算即停止并展示，不无限循环）。
   *
   * 只比较调用方报告的用量与请求预算；不执行任何任务、不消耗真实预算。
   */
  budget(actor: unknown, input: unknown): ImprovementBudgetStatus {
    requireActor(actor);
    const usage = parseInput(improvementBudgetUsageInputSchema, input);
    return runCommand(this.deps, "getImprovementBudget", () => {
      const limits = this.request.budget;
      const stopReason: ImprovementStopReason | undefined =
        this.stop?.reason ??
        (usage.baseline_digest !== this.request.baseline_digest
          ? "baseline_drift"
          : usage.rounds >= limits.max_rounds
            ? "budget_rounds"
            : usage.tokens >= limits.max_tokens
              ? "budget_tokens"
              : usage.minutes >= limits.max_minutes
                ? "budget_time"
                : undefined);
      return Object.freeze({
        rounds_used: usage.rounds,
        rounds_limit: limits.max_rounds,
        tokens_used: usage.tokens,
        tokens_limit: limits.max_tokens,
        minutes_used: usage.minutes,
        minutes_limit: limits.max_minutes,
        state: stopReason === undefined ? ("open" as const) : ("stop" as const),
        ...(stopReason === undefined ? {} : { stop_reason: stopReason }),
      });
    });
  }

  /** 本地只读审查包：完整 synthetic diff 与证据结果，不含 stdout/报告正文。 */
  review(actor: unknown, input: unknown): ImprovementCandidateDetail {
    requireActor(actor);
    return this.reviewParsed(input);
  }

  /** 已配对手机只读审查包；不授予批准或决定权。 */
  reviewForDevice(actor: unknown, input: unknown): ImprovementCandidateDetail {
    requirePairedDeviceActor(actor);
    return this.reviewParsed(input);
  }

  private reviewParsed(input: unknown): ImprovementCandidateDetail {
    const parsed = parseInput(improvementCandidateRefSchema, input);
    return runCommand(this.deps, "getImprovementCandidateReview", () => {
      const candidate = this.byId.get(parsed.candidate_id);
      if (candidate === undefined) {
        throw new AppError("precondition_failed", "改进候选不存在");
      }
      const evidence = this.evidenceByCandidate.get(candidate.candidate_id);
      const courseMappingCheck = this.courseMappingChecks.get(candidate.candidate_id);
      // 过期批准不再投影为“已批准”，否则审查包会显示一个不可用的决定。
      const decision = this.effectiveDecision(
        candidate.candidate_id,
        this.deps.clock.now(),
      ).decision;
      const decisionView =
        decision === undefined
          ? Object.freeze({ status: "none" as const })
          : decision.decision === "rejected"
            ? Object.freeze({
                status: "rejected" as const,
                reason: decision.reason,
                decided_by: decision.decided_by,
                decided_at: decision.decided_at,
              })
            : Object.freeze({
                status: "approved" as const,
                approval_digest: decision.approval_digest,
                expires_at: decision.expires_at,
                ...(decision.effect === undefined
                  ? {}
                  : { effect: decision.effect }),
                ...(decision.consumed_at === undefined
                  ? {}
                  : { consumed_at: decision.consumed_at }),
                decided_by: decision.decided_by,
                decided_at: decision.decided_at,
              });
      const evaluation =
        evidence === undefined ||
          (isCourseMappingCandidate(candidate) && courseMappingCheck === undefined)
          ? Object.freeze({ status: "not_evaluated" as const })
          : (() => {
              const outcome = improvementEvidenceOutcome(
                this.checklist,
                evidence,
              );
              const courseMappingPassed =
                courseMappingCheck === undefined || courseMappingCheck.status === "passed";
              return Object.freeze({
                status: outcome.passed && courseMappingPassed
                  ? ("ready_for_review" as const)
                  : ("failed" as const),
                checklist_id: evidence.checklist_id,
                checklist_version: evidence.checklist_version,
                toolchain_digest: evidence.toolchain_digest,
                fixture_digest: evidence.fixture_digest,
                checks: Object.freeze(
                  evidence.checks.map((check) =>
                    Object.freeze({
                      check_id: check.check_id,
                      outcome: check.outcome,
                    }),
                  ),
                ),
                failed_checks: outcome.failed_checks,
                skipped_checks: outcome.skipped_checks,
                evidence_source: "host_declared" as const,
                execution: "not_run" as const,
              });
            })();
      return Object.freeze({
        request_id: candidate.request_id,
        candidate_id: candidate.candidate_id,
        candidate_digest: candidateArtifactDigest(candidate),
        revision: candidate.revision,
        base_digest: candidate.base_digest,
        status: "candidate" as const,
        files: Object.freeze(
          candidate.files.map((file) => Object.freeze({ ...file })),
        ),
        diff: candidate.diff,
        permission_delta: Object.freeze({
          added: Object.freeze([...candidate.permission_delta.added]),
          removed: Object.freeze([...candidate.permission_delta.removed]),
        }),
        new_dependencies: Object.freeze([...candidate.new_dependencies]),
        synthetic: true as const,
        ...(candidate.supersedes_candidate_id === undefined
          ? {}
          : { supersedes_candidate_id: candidate.supersedes_candidate_id }),
        ...(candidate.evaluation_kind === undefined
          ? {}
          : { evaluation_kind: candidate.evaluation_kind }),
        evaluation,
        ...(courseMappingCheck === undefined ? {} : { course_mapping_check: structuredClone(courseMappingCheck) }),
        decision: decisionView,
        isolation: this.isolationView(candidate.candidate_id),
        review: evaluateImprovementReview({
          evaluated: evidence !== undefined &&
            (!isCourseMappingCandidate(candidate) || courseMappingCheck !== undefined),
          evaluationFailed:
            evaluation.status === "failed" ||
            courseMappingCheck?.status === "failed",
          isolationRecorded: this.isolation.has(candidate.candidate_id),
          rejected: decision?.decision === "rejected",
          approved: decision?.decision === "approved",
        }),
        ...(this.stop === undefined
          ? {}
          : { stopped_reason: this.stop.reason }),
        real_execution: "not_run" as const,
      });
    });
  }

  /**
   * §10：只读复核某工件摘要的审查批准是否仍当前有效。
   *
   * 供激活器按 `approval_digest` 重新绑定，而不是只比较宿主登记的字符串：
   * 要求同一工件摘要的候选存在、有效批准未被期限或新决定取代，且 nonce
   * 对象仍可用。不写状态、不激活、不读取 diff 正文。
   */
  isApprovalCurrent(artifactDigest: string, approvalDigest: string): boolean {
    const now = this.deps.clock.now();
    for (const candidate of this.byId.values()) {
      if (candidateArtifactDigest(candidate) !== artifactDigest) {
        continue;
      }
      const { decision } = this.effectiveDecision(candidate.candidate_id, now);
      if (
        decision?.decision !== "approved" ||
        decision.approval_digest !== approvalDigest ||
        // §9.1：授权效果必须由记录自身声明；旧记录缺省即失败关闭。
        decision.effect !== "review_only" ||
        // §9.1：已消费的批准不能再授权第二次切换。
        decision.consumed_at !== undefined
      ) {
        continue;
      }
      return this.deps.store.read((tx) =>
        tx.findImprovementWorkspace(this.request.request_id) === this.persistedWorkspace &&
        isEmbeddedApprovalNonceAvailable(tx, decision),
      );
    }
    return false;
  }

  /**
   * §9.1：激活成功后消费审查批准（单次授权）。
   *
   * 只有当前有效、摘要匹配且未消费的批准才能被消费；重复消费与不匹配都
   * 返回 `precondition_failed`。消费只标记 `consumed_at`，不删除决定、
   * 不改候选或工件；nonce 对象保留到该批准被替换为止。
   */
  consumeApproval(
    actor: unknown,
    artifactDigest: string,
    approvalDigest: string,
  ): ImprovementDecisionView {
    requireActor(actor);
    return runCommand(this.deps, "consumeImprovementApproval", () => {
      const now = this.deps.clock.now();
      for (const candidate of this.byId.values()) {
        if (candidateArtifactDigest(candidate) !== artifactDigest) {
          continue;
        }
        const { decision } = this.effectiveDecision(candidate.candidate_id, now);
        if (
          decision?.decision !== "approved" ||
          decision.approval_digest !== approvalDigest ||
          // §9.1：只消费声明了授权效果的批准；旧记录须重新审查。
          decision.effect !== "review_only"
        ) {
          continue;
        }
        if (decision.consumed_at !== undefined) {
          throw new AppError("precondition_failed", "审查批准已被消费");
        }
        const consumed: ImprovementDecision = Object.freeze({
          ...decision,
          consumed_at: now,
        });
        const nextDecisions = new Map(this.decisions);
        nextDecisions.set(candidate.candidate_id, consumed);
        this.persist(this.byId, this.evidenceByCandidate, nextDecisions, this.isolation);
        this.decisions = nextDecisions;
        return Object.freeze({
          status: "approved" as const,
          approval_digest: consumed.approval_digest,
          expires_at: consumed.expires_at,
          effect: "review_only" as const,
          consumed_at: consumed.consumed_at,
          decided_by: consumed.decided_by,
          decided_at: consumed.decided_at,
        });
      }
      throw new AppError("precondition_failed", "没有可消费的审查批准");
    });
  }

  /** 只读摘要：按 revision、candidate_id 排序；不含 diff 正文或文件路径。 */
  list(actor: unknown): ImprovementCandidateListView {
    requireActor(actor);
    return this.listView();
  }

  /**
   * 候选保留摘要（§10：候选清理使用独立保留策略，不因试验失败删除）。
   *
   * 只按已登记状态派生：等待审查与已拒绝必须保留，未评估仍只允许人工清理。
   * 不删除任何候选、证据或决定，也不读文件。
   */
  retention(actor: unknown): ImprovementRetentionView {
    requireActor(actor);
    return this.retentionView();
  }

  /** 已配对手机的只读保留摘要；不授予清理权限。 */
  retentionForDevice(actor: unknown): ImprovementRetentionView {
    requirePairedDeviceActor(actor);
    return this.retentionView();
  }

  private retentionView(): ImprovementRetentionView {
    return runCommand(this.deps, "getImprovementRetention", () => {
      const now = this.deps.clock.now();
      const candidates: ImprovementRetentionCandidate[] = [...this.byId.values()]
        .sort(
          (left, right) =>
            left.revision - right.revision ||
            left.candidate_id.localeCompare(right.candidate_id),
        )
        .map((candidate) => {
          const evaluated = this.evidenceByCandidate.has(candidate.candidate_id);
          // 过期批准仍须保留作为历史证据，但不再算“已批准”状态。
          const decision = this.effectiveDecision(candidate.candidate_id, now);
          const rejected = decision.decision?.decision === "rejected";
          const approved = decision.decision?.decision === "approved";
          const isolationRecorded = this.isolation.has(candidate.candidate_id);
          // 评估失败（failed/skipped）已登记证据，但不会进入审查；单独列
          // 一种保留状态，避免与“待审查”混在一起。
          const evaluationFailed =
            evaluated && this.evaluationStatusOf(candidate.candidate_id) === "failed";
          const state = rejected
            ? ("rejected" as const)
            : approved
              ? ("approved" as const)
              : evaluationFailed
                ? ("failed" as const)
                : evaluated
                  ? ("awaiting_review" as const)
                  : ("not_evaluated" as const);
          return Object.freeze({
            candidate_id: candidate.candidate_id,
            revision: candidate.revision,
            state,
            must_keep: state !== "not_evaluated",
            evaluated,
            rejected,
            isolation_recorded: isolationRecorded,
          });
        });
      return Object.freeze({
        request_id: this.request.request_id,
        candidates: Object.freeze(candidates),
        total: candidates.length,
        awaiting_review: candidates.filter(
          (candidate) => candidate.state === "awaiting_review",
        ).length,
        approved: candidates.filter(
          (candidate) => candidate.state === "approved",
        ).length,
        rejected: candidates.filter(
          (candidate) => candidate.state === "rejected",
        ).length,
        not_evaluated: candidates.filter(
          (candidate) => candidate.state === "not_evaluated",
        ).length,
        failed: candidates.filter(
          (candidate) => candidate.state === "failed",
        ).length,
        policy: "manual_only" as const,
        auto_deleted: 0 as const,
        real_execution: "not_run" as const,
        synthetic: true as const,
      });
    });
  }

  /** 已配对手机只读摘要；不返回 diff 正文或文件路径。 */
  listForDevice(actor: unknown): ImprovementCandidateListView {
    requirePairedDeviceActor(actor);
    return this.listView();
  }

  /**
   * 评估状态：无证据 `not_evaluated`；证据全部通过 `ready_for_review`；
   * 存在 failed/skipped 检查 `failed`（已登记，但不能进入审查批准）。
   */
  private evaluationStatusOf(
    candidateId: string,
  ): ImprovementEvaluationStatus {
    const candidate = this.byId.get(candidateId);
    if (candidate === undefined) {
      throw new AppError("precondition_failed", "改进候选不存在");
    }
    const courseMappingCheck = this.courseMappingChecks.get(candidateId);
    const evidence = this.evidenceByCandidate.get(candidateId);
    if (evidence === undefined ||
      (isCourseMappingCandidate(candidate) && courseMappingCheck === undefined)) {
      return "not_evaluated";
    }
    return improvementEvidenceOutcome(this.checklist, evidence).passed &&
      courseMappingCheck?.status !== "failed"
      ? "ready_for_review"
      : "failed";
  }

  private listView(): ImprovementCandidateListView {
    return runCommand(this.deps, "listImprovementCandidates", () => {
      const now = this.deps.clock.now();
      const candidates = [...this.byId.values()]
        .sort(
          (left, right) =>
            left.revision - right.revision ||
            left.candidate_id.localeCompare(right.candidate_id),
        )
        .map((candidate) =>
          summary(
            candidate,
            this.evaluationStatusOf(candidate.candidate_id),
            // 过期批准不再计入决定状态：候选回到“待审查”，可重新批准。
            this.effectiveDecision(candidate.candidate_id, now).decision
              ?.decision ?? "none",
            this.isolation.has(candidate.candidate_id)
              ? "verified"
              : "not_recorded",
          this.stop?.reason,
          ),
        );
      const readyForReview = candidates.filter(
        (candidate) =>
          candidate.evaluation_status === "ready_for_review" &&
          candidate.decision_status === "none",
      ).length;
      const rejected = candidates.filter(
        (candidate) => candidate.decision_status === "rejected",
      ).length;
      const approved = candidates.filter(
        (candidate) => candidate.decision_status === "approved",
      ).length;
      // 失败候选单独计数，不能混入 not_evaluated（否则健康摘要口径失真）。
      const failed = candidates.filter(
        (candidate) =>
          candidate.decision_status === "none" &&
          candidate.evaluation_status === "failed",
      ).length;
      const reviewReady = candidates.filter(
        (candidate) => candidate.review_ready,
      ).length;
      const stopped = this.stop?.reason ?? ("none" as const);
      return Object.freeze({
        request_id: this.request.request_id,
        baseline_digest: this.request.baseline_digest,
        channel: "synthetic" as const,
        model_egress: "none" as const,
        candidates: Object.freeze(candidates),
        ready_for_review: readyForReview,
        review_ready: reviewReady,
        not_evaluated:
          candidates.length - readyForReview - failed - rejected - approved,
        failed,
        rejected,
        approved,
        stopped,
        real_execution: "not_run" as const,
      });
    });
  }
}
