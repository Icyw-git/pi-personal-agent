/**
 * LATER-01 切片 1 L0 演示：合成改进请求与不可变候选登记。
 *
 * 只使用临时私有库、合成声明与内存登记；不读取候选文件、不应用 diff、
 * 不构建/测试、不评估、不批准、不激活。输出只含标识、计数与固定原因，
 * 不打印 diff 正文、文件内容或真实账户信息。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import { isAppError } from "../contracts/errors.js";
import { ImprovementCandidateService } from "../application/improvementCandidateService.js";
import {
  DEFAULT_IMPROVEMENT_CHECKLIST,
} from "../contracts/improvementEvaluation.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { JsonLineSafeLogger } from "../ports/logger.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "demo-later01-workbench",
  surface: "local_workbench",
  verified: true,
};

const BASELINE = "a".repeat(64);
const FILE_PATH = "src/adapters/fake/fakeCourseNoticeMapper.ts";

const REQUEST = {
  request_id: "synthetic-course-notice-map",
  goal: "为合成课程通知增加有限字段映射",
  baseline_digest: BASELINE,
  allowed_files: [FILE_PATH],
  forbidden_files: [],
  allowed_new_capabilities: [],
  budget: {
    max_rounds: 3,
    max_minutes: 20,
    max_tokens: 30_000,
    test_timeout_seconds: 60,
  },
  checklist_id: "synthetic-baseline-v1",
  toolchain_digest: "c".repeat(64),
  fixture_digest: "d".repeat(64),
  channel: "synthetic",
  model_egress: "none",
};

function candidate(
  candidate_id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    candidate_id,
    request_id: REQUEST.request_id,
    revision: 1,
    base_digest: BASELINE,
    status: "candidate",
    files: [
      {
        path: FILE_PATH,
        byte_length: 120,
        digest_sha256: "b".repeat(64),
      },
    ],
    diff: [
      `--- a/${FILE_PATH}`,
      `+++ b/${FILE_PATH}`,
      "@@ -1,1 +1,2 @@",
      "+export const field = \"course.notice\";",
    ].join("\n"),
    permission_delta: { added: [], removed: [] },
    new_dependencies: [],
    synthetic: true,
    ...overrides,
  };
}

/** 可推进的演示时钟：只用于展示批准到期后的重新审查。 */
class DemoClock {
  private current = "2026-11-16T20:00:00.000Z";

  now(): string {
    return this.current;
  }

  advanceMs(ms: number): void {
    this.current = new Date(Date.parse(this.current) + ms).toISOString();
  }
}

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

function main(): void {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-later01-"));
  const demoClock = new DemoClock();
  const logger = new JsonLineSafeLogger({
    sink: (value) => process.stdout.write(`${value}\n`),
  });
  const store = openPrivateDomainStore({
    dataRoot: root,
    clock: demoClock,
    logger,
    limits: DEFAULT_STORE_LIMITS,
  });
  try {
    const service = new ImprovementCandidateService(
      {
        store,
        clock: demoClock,
        ids: new CryptoIdGenerator(),
        logger,
        limits: DEFAULT_STORE_LIMITS,
      },
      REQUEST,
    );
    line(
      "request",
      `id=${REQUEST.request_id} channel=synthetic model_egress=none allowed_files=${REQUEST.allowed_files.length} max_rounds=${REQUEST.budget.max_rounds}`,
    );

    const accepted = service.register(ACTOR, candidate("candidate-ok"));
    if (accepted.outcome !== "accepted") {
      throw new Error("expected accepted candidate");
    }
    line(
      "accepted",
      [
        `candidate=${accepted.candidate_id}`,
        `revision=${accepted.revision}`,
        `files=${accepted.file_count}`,
        `bytes=${accepted.total_bytes}`,
        `diff_lines=${accepted.diff_lines}`,
        `permissions=${accepted.permission_added}/${accepted.permission_removed}`,
        `deps=${accepted.new_dependency_count}`,
        `real_execution=${accepted.real_execution}`,
      ].join(" "),
    );

    const rejected = service.register(
      ACTOR,
      candidate("candidate-escalates", {
        permission_delta: { added: ["action.approve"], removed: [] },
      }),
    );
    line(
      "rejected",
      `candidate=${rejected.candidate_id} reason=${rejected.outcome === "rejected" ? rejected.reason : "unexpected"}`,
    );

    const undeclared = service.register(
      ACTOR,
      candidate("candidate-undeclared", {
        diff: [
          "--- a/src/other.ts",
          "+++ b/src/other.ts",
          "+changed",
        ].join("\n"),
      }),
    );
    line(
      "diff-undeclared",
      `reason=${undeclared.outcome === "rejected" ? undeclared.reason : "unexpected"}`,
    );

    const evaluation = service.recordEvaluation(ACTOR, {
      evidence_id: "evidence-ok",
      candidate_id: accepted.candidate_id,
      candidate_digest: accepted.candidate_digest,
      checklist_id: DEFAULT_IMPROVEMENT_CHECKLIST.checklist_id,
      checklist_version: DEFAULT_IMPROVEMENT_CHECKLIST.checklist_version,
      toolchain_digest: "c".repeat(64),
      fixture_digest: "d".repeat(64),
      executed_at: "2026-11-16T20:00:00.000Z",
      synthetic: true,
      checks: DEFAULT_IMPROVEMENT_CHECKLIST.checks.map((check) => ({
        check_id: check.check_id,
        outcome: "passed" as const,
        evidence_digest: "e".repeat(64),
      })),
    });
    if (evaluation.outcome !== "ready_for_review") {
      throw new Error("expected ready_for_review");
    }
    line(
      "evaluation",
      [
        `outcome=${evaluation.outcome}`,
        `passed=${evaluation.passed_checks}`,
        `checklist=${evaluation.checklist_id}@${evaluation.checklist_version}`,
        `evidence_source=${evaluation.evidence_source}`,
        `execution=${evaluation.execution}`,
      ].join(" "),
    );

    const isolation = service.recordIsolation(ACTOR, {
      evidence_id: "isolation-ok",
      candidate_id: accepted.candidate_id,
      candidate_digest: accepted.candidate_digest,
      isolation_kind: "container",
      artifact_digest: accepted.candidate_digest,
      toolchain_digest: "c".repeat(64),
      fixture_digest: "d".repeat(64),
      measured_at: "2026-11-16T20:00:00.000Z",
      synthetic: true,
      areas: (
        ["filesystem", "network", "credentials", "process"] as const
      ).map((area) => ({
        area,
        level: "verified_isolated" as const,
        evidence_digest: "e".repeat(64),
        denials: [
          {
            surface:
              area === "network"
                ? ("connect" as const)
                : area === "process"
                  ? ("spawn" as const)
                  : ("read" as const),
            allowed: false as const,
            evidence_digest: "f".repeat(64),
          },
        ],
      })),
    });
    if (isolation.outcome !== "verified") {
      throw new Error("expected verified isolation");
    }
    line(
      "isolation",
      `outcome=${isolation.outcome} kind=${isolation.isolation_kind} areas=${isolation.areas.join(",")} name_is_proof=${isolation.name_is_proof} execution=${isolation.execution}`,
    );

    const wrongToolchain = service.recordIsolation(ACTOR, {
      evidence_id: "isolation-wrong-toolchain",
      candidate_id: accepted.candidate_id,
      candidate_digest: accepted.candidate_digest,
      isolation_kind: "container",
      artifact_digest: accepted.candidate_digest,
      toolchain_digest: "9".repeat(64),
      fixture_digest: "d".repeat(64),
      measured_at: "2026-11-16T20:00:00.000Z",
      synthetic: true,
      areas: (
        ["filesystem", "network", "credentials", "process"] as const
      ).map((area) => ({
        area,
        level: "verified_isolated" as const,
        evidence_digest: "e".repeat(64),
        denials: [
          {
            surface:
              area === "network"
                ? ("connect" as const)
                : area === "process"
                  ? ("spawn" as const)
                  : ("read" as const),
            allowed: false as const,
            evidence_digest: "f".repeat(64),
          },
        ],
      })),
    });
    line(
      "isolation-toolchain",
      wrongToolchain.outcome === "rejected"
        ? `reason=${wrongToolchain.reason}`
        : "unexpected",
    );

    const approval = service.approveCandidate(ACTOR, {
      candidate_id: accepted.candidate_id,
      expected_candidate_digest: accepted.candidate_digest,
    });
    line(
      "approval",
      [
        `outcome=${approval.outcome}`,
        `approval_digest=${approval.approval_digest.slice(0, 12)}…`,
        `expires_at=${approval.expires_at}`,
        `grants=${approval.grants}`,
        `activation=${approval.activation}`,
        `real_execution=${approval.real_execution}`,
      ].join(" "),
    );

    let duplicateDecision = "unexpected";
    try {
      service.approveCandidate(ACTOR, {
        candidate_id: accepted.candidate_id,
        expected_candidate_digest: accepted.candidate_digest,
      });
    } catch (error) {
      duplicateDecision = isAppError(error) ? error.code : "internal_error";
    }
    line("approval-duplicate", `code=${duplicateDecision}`);

    // §9.1：越过 1 小时批准期限后，旧批准不再计为有效决定，可重新审查。
    demoClock.advanceMs(60 * 60 * 1000 + 1);
    const expiredView = service.list(ACTOR);
    line(
      "approval-expired",
      `approved=${expiredView.approved} ready=${expiredView.ready_for_review} decision=${expiredView.candidates[0]?.decision_status ?? "none"}`,
    );
    const reapproved = service.approveCandidate(ACTOR, {
      candidate_id: accepted.candidate_id,
      expected_candidate_digest: accepted.candidate_digest,
    });
    line(
      "approval-renewed",
      `outcome=${reapproved.outcome} expires_at=${reapproved.expires_at} grants=${reapproved.grants}`,
    );

    const budget = service.budget(ACTOR, {
      rounds: 3,
      tokens: 0,
      minutes: 0,
      baseline_digest: BASELINE,
    });
    line(
      "budget",
      `state=${budget.state} reason=${budget.stop_reason ?? "none"} rounds=${budget.rounds_used}/${budget.rounds_limit} tokens=${budget.tokens_used}/${budget.tokens_limit} minutes=${budget.minutes_used}/${budget.minutes_limit}`,
    );

    const stopped = service.stopRequest(ACTOR, { reason: "budget_rounds" });
    line(
      "stopped",
      `outcome=${stopped.outcome} reason=${stopped.reason} preserved=${stopped.preserved_candidates}/${stopped.preserved_evidence}/${stopped.preserved_decisions} real_execution=${stopped.real_execution}`,
    );

    const afterStop = service.register(ACTOR, candidate("candidate-late"));
    line(
      "stopped-blocked",
      afterStop.outcome === "rejected"
        ? `reason=${afterStop.reason}`
        : "unexpected",
    );

    // 停止后隔离证据也不得再登记：它同样推进评估链。
    const isolationAfterStop = (() => {
      try {
        service.recordIsolation(ACTOR, {
          evidence_id: "isolation-after-stop",
          candidate_id: accepted.candidate_id,
          candidate_digest: accepted.candidate_digest,
          isolation_kind: "container",
          artifact_digest: accepted.candidate_digest,
          toolchain_digest: "c".repeat(64),
          fixture_digest: "d".repeat(64),
          measured_at: "2026-11-16T20:00:00.000Z",
          synthetic: true,
          areas: (
            ["filesystem", "network", "credentials", "process"] as const
          ).map((area) => ({
            area,
            level: "verified_isolated" as const,
            evidence_digest: "e".repeat(64),
            denials: [
              {
                surface:
                  area === "network"
                    ? ("connect" as const)
                    : area === "process"
                      ? ("spawn" as const)
                      : ("read" as const),
                allowed: false as const,
                evidence_digest: "f".repeat(64),
              },
            ],
          })),
        });
        return "unexpected";
      } catch (error: unknown) {
        return `code=${isAppError(error) ? error.code : "internal_error"}`;
      }
    })();
    line("isolation-after-stop", isolationAfterStop);

    const retention = service.retention(ACTOR);
    line(
      "retention",
      `total=${retention.total} awaiting=${retention.awaiting_review} approved=${retention.approved} rejected=${retention.rejected} not_evaluated=${retention.not_evaluated} policy=${retention.policy} auto_deleted=${retention.auto_deleted}`,
    );

    const view = service.list(ACTOR);
    line(
      "view",
      `request=${view.request_id} candidates=${view.candidates.length} ready=${view.ready_for_review} approved=${view.approved} rejected=${view.rejected} not_evaluated=${view.not_evaluated} stopped=${view.stopped} channel=${view.channel} model_egress=${view.model_egress} real_execution=${view.real_execution}`,
    );
    line(
      "effects",
      "file_reads=0 diff_applied=0 builds=0 tests_run=0 evaluation_runs=0 evidence_recorded=1 approvals=2 activations=0",
    );
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error: unknown) {
  const code = isAppError(error) ? error.code : "internal_error";
  process.stderr.write(`later01_demo_failed: ${code}\n`);
  process.exitCode = 1;
}
