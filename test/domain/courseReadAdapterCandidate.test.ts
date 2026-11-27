/**
 * S1 首轮任务切片 2：课程适配器候选纯规则。
 *
 * 只比较声明与摘要；不生成代码、不构建、不运行、不注册连接器。
 */

import { describe, expect, it } from "vitest";
import {
  describeCourseReadCandidate,
  registerCourseReadCandidate,
  validateCourseReadCandidate,
} from "../../src/domain/courseReadAdapterCandidate.js";
import {
  COURSE_READ_EVIDENCE_KINDS,
  COURSE_READ_PROTOCOL_METHODS,
  type CourseReadAdapterCandidate,
} from "../../src/contracts/courseReadAdapterCandidate.js";

const DIGEST = "a".repeat(64);

function candidate(
  overrides: Partial<CourseReadAdapterCandidate> = {},
): CourseReadAdapterCandidate {
  return {
    candidate_id: "second-course-platform",
    platform_id: "synthetic-second-platform",
    channel: "synthetic",
    model_egress: "none",
    protocol: "course.read.v1",
    methods: [...COURSE_READ_PROTOCOL_METHODS],
    capabilities: ["course.read"],
    diff_digest: DIGEST,
    evidence: COURSE_READ_EVIDENCE_KINDS.map((kind) => ({
      kind,
      digest: DIGEST,
    })),
    synthetic: true,
    ...overrides,
  };
}

function reasonOf(
  result: ReturnType<typeof validateCourseReadCandidate>,
): string {
  return result.ok ? "ok" : result.reason;
}

describe("课程适配器候选纯规则", () => {
  it("五类方法与十类证据齐全时接受，但不注册运行", () => {
    const result = registerCourseReadCandidate(candidate());
    expect(result).toMatchObject({
      outcome: "accepted",
      methods: 5,
      evidence: 10,
      runtime: "not_registered",
      grants: "none",
      execution: "not_run",
    });
  });

  it("缺方法或方法不在协议内都拒绝", () => {
    expect(
      reasonOf(
        validateCourseReadCandidate(
          candidate({ methods: ["readSubject", "listCourses"] }),
        ),
      ),
    ).toBe("method_missing");
    expect(
      reasonOf(
        validateCourseReadCandidate(
          candidate({
            methods: [
              "readSubject",
              "listCourses",
              "listAssignments",
              "readAssignment",
              "readSubmission",
              "writeCourse" as never,
            ],
          }),
        ),
      ),
    ).toBe("method_not_in_protocol");
  });

  it("重复方法与重复证据分别拒绝", () => {
    expect(
      reasonOf(
        validateCourseReadCandidate(
          candidate({
            methods: ["readSubject", "readSubject"],
          }),
        ),
      ),
    ).toBe("duplicate_method");
    const duplicated = candidate();
    duplicated.evidence = [duplicated.evidence[0]!, duplicated.evidence[0]!];
    expect(reasonOf(validateCourseReadCandidate(duplicated))).toBe(
      "duplicate_evidence",
    );
  });

  it("写能力、网络直连、秘密与 shell 都拒绝", () => {
    for (const capability of [
      "course.write",
      "course.submit",
      "course.upload",
      "network.any",
      "secret.read",
      "shell",
    ]) {
      expect(
        reasonOf(
          validateCourseReadCandidate(
            candidate({ capabilities: ["course.read", capability] }),
          ),
        ),
      ).toBe("capability_forbidden");
    }
  });

  it("缺少错误证据时不完整", () => {
    const partial = candidate();
    partial.evidence = partial.evidence.filter(
      (item) => !item.kind.startsWith("error_"),
    );
    expect(reasonOf(validateCourseReadCandidate(partial))).toBe(
      "evidence_missing",
    );
    const summary = describeCourseReadCandidate(partial);
    expect(summary.protocol_complete).toBe(false);
    expect(summary.runtime).toBe("not_registered");
  });
});
