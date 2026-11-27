/**
 * S1 首轮任务切片 2：课程适配器候选台账。
 *
 * 只使用合成候选声明；不生成代码、不构建、不运行、不注册连接器。
 */

import { afterEach, describe, expect, it } from "vitest";
import { CourseReadAdapterCandidateService } from "../../src/application/courseReadAdapterCandidateService.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  COURSE_READ_EVIDENCE_KINDS,
  COURSE_READ_PROTOCOL_METHODS,
} from "../../src/contracts/courseReadAdapterCandidate.js";
import {
  createHarness,
  type Harness,
} from "../support/harness.js";

const DIGEST = "a".repeat(64);

function candidate(overrides: Record<string, unknown> = {}): Record<string, unknown> {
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

function codeOf(action: () => unknown): string {
  try {
    action();
    return "unexpected_success";
  } catch (error) {
    return error instanceof AppError ? error.code : "internal_error";
  }
}

describe("课程适配器候选台账", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("接受完整候选并给出只读摘要，不注册运行", () => {
    const h = createHarness();
    harness = h;
    const service = new CourseReadAdapterCandidateService(h.deps, []);
    const result = service.register(h.actor, candidate());
    expect(result).toMatchObject({
      outcome: "accepted",
      methods: 5,
      evidence: 10,
      runtime: "not_registered",
      grants: "none",
      execution: "not_run",
    });

    const view = service.list(h.actor);
    expect(view).toMatchObject({
      total: 1,
      protocol_complete: 1,
      incomplete: 0,
      runtime: "not_registered",
      real_execution: "not_run",
    });
    expect(view.candidates[0]).toMatchObject({
      candidate_id: "second-course-platform",
      protocol: "course.read.v1",
      missing_methods: [],
      runtime: "not_registered",
    });
    expect(JSON.stringify(view)).not.toContain(DIGEST);
  });

  it("白名单外能力与缺只读能力都失败关闭", () => {
    const h = createHarness();
    harness = h;
    const service = new CourseReadAdapterCandidateService(h.deps, []);
    // 未列入禁止清单的任意能力也必须拒绝，不能失败开放。
    expect(
      service.register(
        h.actor,
        candidate({ capabilities: ["course.read", "email.send"] }),
      ),
    ).toMatchObject({ outcome: "rejected", reason: "capability_not_allowed" });
    expect(
      service.register(h.actor, candidate({ capabilities: [] })),
    ).toMatchObject({ outcome: "rejected", reason: "read_capability_missing" });
    expect(service.list(h.actor).total).toBe(0);
  });

  it("缺方法、写能力与重复标识失败关闭", () => {
    const h = createHarness();
    harness = h;
    const service = new CourseReadAdapterCandidateService(h.deps, []);
    expect(
      service.register(
        h.actor,
        candidate({ methods: ["readSubject", "listCourses"] }),
      ),
    ).toMatchObject({ outcome: "rejected", reason: "method_missing" });
    expect(
      service.register(
        h.actor,
        candidate({ capabilities: ["course.read", "course.submit"] }),
      ),
    ).toMatchObject({ outcome: "rejected", reason: "capability_forbidden" });

    service.register(h.actor, candidate());
    expect(codeOf(() => service.register(h.actor, candidate()))).toBe(
      "precondition_failed",
    );
    expect(service.list(h.actor).total).toBe(1);
  });

  it("构造期重复与未登记查询失败关闭", () => {
    const h = createHarness();
    harness = h;
    expect(
      codeOf(
        () =>
          new CourseReadAdapterCandidateService(h.deps, [
            candidate(),
            candidate(),
          ]),
      ),
    ).toBe("invalid_request");

    const service = new CourseReadAdapterCandidateService(h.deps, [candidate()]);
    expect(
      codeOf(() => service.get(h.actor, { candidate_id: "missing" })),
    ).toBe("precondition_failed");
    expect(
      service.get(h.actor, { candidate_id: "second-course-platform" }),
    ).toMatchObject({ protocol_complete: true });
  });
});


describe("课程适配器候选工作台只读页", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("未装配时返回空视图，锁定页不含候选", () => {
    const h = createHarness();
    harness = h;
    const locked = h.workbench.workbench.getCourseReadCandidatePage(h.actor);
    expect(locked.body).not.toContain("second-course-platform");

    h.workbench.workbench.openSession(h.actor, {
      code: h.workbenchOptions.unlockCode,
    });
    expect(h.workbench.workbench.listCourseReadCandidates(h.actor)).toEqual({
      candidates: [],
      total: 0,
      protocol_complete: 0,
      incomplete: 0,
      runtime: "not_registered",
      real_execution: "not_run",
      synthetic: true,
    });
  });

  it("展示协议覆盖与缺口，无注册或运行入口", () => {
    const h = createHarness();
    harness = h;
    const service = new CourseReadAdapterCandidateService(h.deps, [candidate()]);
    h.applyCourseReadCandidates(service);
    h.workbench.workbench.openSession(h.actor, {
      code: h.workbenchOptions.unlockCode,
    });

    const page = h.workbench.workbench.getCourseReadCandidatePage(h.actor);
    expect(page.status).toBe(200);
    expect(page.body).toContain("second-course-platform");
    expect(page.body).toContain("course.read.v1");
    expect(page.body).toContain("协议完整");
    expect(page.body).toContain("运行时 未注册");
    expect(page.body).not.toContain(DIGEST);
    expect(page.body).not.toContain("<form");
    expect(page.body).not.toContain("<script");
  });
});
