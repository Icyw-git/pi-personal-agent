/**
 * S1 首轮任务切片 2 L0 演示：合成第二课程平台适配器候选。
 *
 * 只登记候选声明与假响应证据摘要；不生成代码、不构建、不运行、
 * 不注册连接器、不发起网络请求。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import { isAppError } from "../contracts/errors.js";
import { CourseReadAdapterCandidateService } from "../application/courseReadAdapterCandidateService.js";
import {
  COURSE_READ_EVIDENCE_KINDS,
  COURSE_READ_PROTOCOL_METHODS,
} from "../contracts/courseReadAdapterCandidate.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { JsonLineSafeLogger } from "../ports/logger.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "demo-s1-adapter-workbench",
  surface: "local_workbench",
  verified: true,
};

const DIGEST = "a".repeat(64);

class DemoClock {
  now(): string {
    return "2026-11-17T12:30:00.000Z";
  }
}

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

function evidence(): { kind: string; digest: string }[] {
  return COURSE_READ_EVIDENCE_KINDS.map((kind) => ({ kind, digest: DIGEST }));
}

function main(): void {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-s1-adapter-"));
  const logger = new JsonLineSafeLogger({
    sink: (value) => process.stdout.write(`${value}\n`),
  });
  const store = openPrivateDomainStore({
    dataRoot: root,
    clock: new DemoClock(),
    logger,
    limits: DEFAULT_STORE_LIMITS,
  });
  try {
    const service = new CourseReadAdapterCandidateService(
      {
        store,
        clock: new DemoClock(),
        ids: new CryptoIdGenerator(),
        logger,
        limits: DEFAULT_STORE_LIMITS,
      },
      [],
    );

    const accepted = service.register(ACTOR, {
      candidate_id: "second-course-platform",
      platform_id: "synthetic-second-platform",
      channel: "synthetic",
      model_egress: "none",
      protocol: "course.read.v1",
      methods: [...COURSE_READ_PROTOCOL_METHODS],
      capabilities: ["course.read"],
      diff_digest: DIGEST,
      evidence: evidence(),
      synthetic: true,
    });
    line(
      "accepted",
      accepted.outcome === "accepted"
        ? `candidate=${accepted.candidate_id} platform=${accepted.platform_id} methods=${accepted.methods} evidence=${accepted.evidence} runtime=${accepted.runtime} grants=${accepted.grants} execution=${accepted.execution}`
        : `rejected reason=${accepted.reason}`,
    );

    const partial = service.register(ACTOR, {
      candidate_id: "partial-platform",
      platform_id: "synthetic-partial",
      channel: "synthetic",
      model_egress: "none",
      protocol: "course.read.v1",
      methods: ["readSubject", "listCourses"],
      capabilities: ["course.read"],
      diff_digest: DIGEST,
      evidence: evidence(),
      synthetic: true,
    });
    line(
      "incomplete-blocked",
      partial.outcome === "rejected"
        ? `reason=${partial.reason}`
        : "unexpected",
    );

    const writeBlocked = service.register(ACTOR, {
      candidate_id: "write-platform",
      platform_id: "synthetic-write",
      channel: "synthetic",
      model_egress: "none",
      protocol: "course.read.v1",
      methods: [...COURSE_READ_PROTOCOL_METHODS],
      capabilities: ["course.read", "course.submit"],
      diff_digest: DIGEST,
      evidence: evidence(),
      synthetic: true,
    });
    line(
      "write-blocked",
      writeBlocked.outcome === "rejected"
        ? `reason=${writeBlocked.reason}`
        : "unexpected",
    );

    const unlisted = service.register(ACTOR, {
      candidate_id: "unlisted-capability",
      platform_id: "synthetic-unlisted",
      channel: "synthetic",
      model_egress: "none",
      protocol: "course.read.v1",
      methods: [...COURSE_READ_PROTOCOL_METHODS],
      capabilities: ["course.read", "email.send"],
      diff_digest: DIGEST,
      evidence: evidence(),
      synthetic: true,
    });
    line(
      "unlisted-blocked",
      unlisted.outcome === "rejected" ? `reason=${unlisted.reason}` : "unexpected",
    );

    const noRead = service.register(ACTOR, {
      candidate_id: "no-read-capability",
      platform_id: "synthetic-no-read",
      channel: "synthetic",
      model_egress: "none",
      protocol: "course.read.v1",
      methods: [...COURSE_READ_PROTOCOL_METHODS],
      capabilities: [],
      diff_digest: DIGEST,
      evidence: evidence(),
      synthetic: true,
    });
    line(
      "read-missing-blocked",
      noRead.outcome === "rejected" ? `reason=${noRead.reason}` : "unexpected",
    );

    const view = service.list(ACTOR);
    line(
      "view",
      `total=${view.total} complete=${view.protocol_complete} incomplete=${view.incomplete} runtime=${view.runtime} real_execution=${view.real_execution}`,
    );
    line(
      "effects",
      "code_generated=0 builds=0 connector_registrations=0 network_calls=0 credential_reads=0",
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
  process.stderr.write(`s1_course_adapter_demo_failed: ${code}\n`);
  process.exitCode = 1;
}
