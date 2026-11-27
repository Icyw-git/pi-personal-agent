/**
 * S1 首轮任务切片 2：合成第二课程平台适配器候选台账。
 *
 * 只登记候选声明与假响应证据摘要：不生成代码、不构建、不运行、
 * 不注册连接器、不发起网络请求。
 */

import { AppError } from "../contracts/errors.js";
import {
  courseReadAdapterCandidateSchema,
  courseReadCandidateRefSchema,
  type CourseReadAdapterCandidate,
  type CourseReadCandidateListView,
  type CourseReadCandidateRegistration,
  type CourseReadCandidateSummary,
} from "../contracts/courseReadAdapterCandidate.js";
import { parseInput } from "../contracts/schemas.js";
import {
  describeCourseReadCandidate,
  registerCourseReadCandidate,
} from "../domain/courseReadAdapterCandidate.js";
import {
  requireActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

const MAX_CANDIDATES = 32;

export class CourseReadAdapterCandidateService {
  private readonly candidates = new Map<string, CourseReadAdapterCandidate>();

  constructor(
    private readonly deps: ApplicationDeps,
    candidates: unknown,
  ) {
    const parsed = parseInput(courseReadAdapterCandidateSchema.array(), candidates);
    for (const candidate of parsed) {
      if (this.candidates.has(candidate.candidate_id)) {
        throw new AppError("invalid_request", "课程适配器候选标识重复");
      }
      this.candidates.set(
        candidate.candidate_id,
        Object.freeze({ ...candidate }),
      );
    }
  }

  /** 登记候选声明；只校验自洽，不注册连接器。 */
  register(actor: unknown, input: unknown): CourseReadCandidateRegistration {
    requireActor(actor);
    const candidate = parseInput(courseReadAdapterCandidateSchema, input);
    return runCommand(this.deps, "registerCourseReadCandidate", () => {
      if (this.candidates.has(candidate.candidate_id)) {
        throw new AppError("precondition_failed", "课程适配器候选标识重复");
      }
      if (this.candidates.size >= MAX_CANDIDATES) {
        throw new AppError("capacity_exceeded", "课程适配器候选已满");
      }
      const result = registerCourseReadCandidate(candidate);
      if (result.outcome === "rejected") {
        return result;
      }
      this.candidates.set(
        candidate.candidate_id,
        Object.freeze({ ...candidate }),
      );
      return result;
    });
  }

  /** 只读列表：不含 diff 正文、代码或假响应内容。 */
  list(actor: unknown): CourseReadCandidateListView {
    requireActor(actor);
    return runCommand(this.deps, "listCourseReadCandidates", () => {
      const summaries: CourseReadCandidateSummary[] = [...this.candidates.values()]
        .map((candidate) => describeCourseReadCandidate(candidate))
        .sort((left, right) =>
          left.candidate_id.localeCompare(right.candidate_id),
        );
      return Object.freeze({
        candidates: Object.freeze(summaries),
        total: summaries.length,
        protocol_complete: summaries.filter((item) => item.protocol_complete)
          .length,
        incomplete: summaries.filter((item) => !item.protocol_complete).length,
        runtime: "not_registered" as const,
        real_execution: "not_run" as const,
        synthetic: true as const,
      });
    });
  }

  /** 单条只读摘要；未登记 `precondition_failed`。 */
  get(actor: unknown, input: unknown): CourseReadCandidateSummary {
    requireActor(actor);
    const parsed = parseInput(courseReadCandidateRefSchema, input);
    return runCommand(this.deps, "listCourseReadCandidates", () => {
      const candidate = this.candidates.get(parsed.candidate_id);
      if (candidate === undefined) {
        throw new AppError("precondition_failed", "课程适配器候选未登记");
      }
      return describeCourseReadCandidate(candidate);
    });
  }
}
