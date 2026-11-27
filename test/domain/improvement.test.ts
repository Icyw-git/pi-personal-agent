/**
 * LATER-01：合成改进请求与候选纯规则。
 *
 * 只验证声明范围/基线/权限/依赖/预算；不读取文件、不应用 diff、不执行构建
 * 或测试。
 */

import { describe, expect, it } from "vitest";
import type {
  ImprovementCandidate,
  ImprovementRequest,
} from "../../src/contracts/improvement.js";
import {
  assertImprovementRequestScope,
  candidateTotalBytes,
  countDiffLines,
  validateImprovementCandidate,
} from "../../src/domain/improvement.js";

const BASELINE = "a".repeat(64);
const FILE_PATH = "src/adapters/fake/fakeCourseNoticeMapper.ts";
const CANARY_DIFF = "CANARY-IMPROVEMENT-DIFF";

function request(
  overrides: Partial<ImprovementRequest> = {},
): ImprovementRequest {
  return {
    request_id: "synthetic-request",
    goal: "合成字段映射",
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
    channel: "synthetic",
    model_egress: "none",
    ...overrides,
  };
}

function candidate(
  overrides: Partial<ImprovementCandidate> = {},
): ImprovementCandidate {
  return {
    candidate_id: "candidate-one",
    request_id: "synthetic-request",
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
    diff: `--- a/${FILE_PATH}\n+++ b/${FILE_PATH}\n+// ${CANARY_DIFF}\n`,
    permission_delta: { added: [], removed: [] },
    new_dependencies: [],
    synthetic: true,
    ...overrides,
  };
}

function reasonOf(
  requestValue: ImprovementRequest,
  candidateValue: ImprovementCandidate,
): string {
  const result = validateImprovementCandidate(requestValue, candidateValue);
  return result.ok ? "accepted" : result.reason;
}

describe("改进请求与候选纯规则", () => {
  it("请求允许与禁止文件不得重叠，保留能力不得出现在允许列表", () => {
    expect(() =>
      assertImprovementRequestScope(
        request({ forbidden_files: [FILE_PATH] }),
      ),
    ).toThrowError(/允许与禁止文件重叠/u);
    expect(() =>
      assertImprovementRequestScope(
        request({ allowed_files: [FILE_PATH, FILE_PATH] }),
      ),
    ).toThrowError(/文件清单重复/u);
    expect(() =>
      assertImprovementRequestScope(
        request({ allowed_new_capabilities: ["action.approve"] }),
      ),
    ).toThrowError(/能力范围无效/u);
    expect(() => assertImprovementRequestScope(request())).not.toThrow();
  });

  it("允许范围内的合成候选通过校验", () => {
    expect(reasonOf(request(), candidate())).toBe("accepted");
    expect(countDiffLines(candidate().diff)).toBe(4);
    expect(candidateTotalBytes(candidate())).toBe(120);
  });

  it("请求、基线与重复文件按固定顺序拒绝", () => {
    expect(
      reasonOf(request(), candidate({ request_id: "other-request" })),
    ).toBe("request_mismatch");
    expect(
      reasonOf(request(), candidate({ base_digest: "c".repeat(64) })),
    ).toBe("baseline_mismatch");
    expect(
      reasonOf(
        request(),
        candidate({
          files: [
            { path: FILE_PATH, byte_length: 1, digest_sha256: "b".repeat(64) },
            { path: FILE_PATH, byte_length: 2, digest_sha256: "c".repeat(64) },
          ],
        }),
      ),
    ).toBe("duplicate_file");
  });

  it("diff 触碰未声明文件或含越界路径时拒绝", () => {
    expect(
      reasonOf(
        request(),
        candidate({
          diff: "--- a/src/other.ts\n+++ b/src/other.ts\n+changed\n",
        }),
      ),
    ).toBe("diff_file_not_declared");
    expect(
      reasonOf(
        request(),
        candidate({
          diff: `--- a/${FILE_PATH}\n+++ b/../../etc/passwd\n+changed\n`,
        }),
      ),
    ).toBe("diff_path_invalid");
    // 新增/删除文件用 /dev/null，不产生额外路径要求。
    expect(
      reasonOf(
        request(),
        candidate({
          diff: `--- /dev/null\n+++ b/${FILE_PATH}\n+added\n`,
        }),
      ),
    ).toBe("accepted");
  });

  it("无前缀文件头也纳入声明检查，无法解析即拒绝", () => {
    // 无前缀：路径仍必须落在声明清单内。
    expect(
      reasonOf(
        request(),
        candidate({
          diff: `--- ${FILE_PATH}\n+++ ${FILE_PATH}\n+changed\n`,
        }),
      ),
    ).toBe("accepted");
    expect(
      reasonOf(
        request(),
        candidate({ diff: "--- src/other.ts\n+++ src/other.ts\n+changed\n" }),
      ),
    ).toBe("diff_file_not_declared");

    // 只有 `---` 没有路径：不能当作“没有改动文件”而放行。
    expect(
      reasonOf(request(), candidate({ diff: "--- \n+++ \n+changed\n" })),
    ).toBe("diff_header_unrecognized");

    // 带时间戳的文件头仍能解析出路径。
    expect(
      reasonOf(
        request(),
        candidate({
          diff: `--- a/${FILE_PATH}\t2026-11-17 00:00:00\n+++ b/${FILE_PATH}\t2026-11-17 00:00:01\n+changed\n`,
        }),
      ),
    ).toBe("accepted");
  });

  it("禁止文件、未允许文件、权限升级与新依赖均拒绝", () => {
    expect(
      reasonOf(
        request({ forbidden_files: ["secret/private.md"] }),
        candidate({
          files: [
            { path: "secret/private.md", byte_length: 1, digest_sha256: "b".repeat(64) },
          ],
        }),
      ),
    ).toBe("forbidden_file");
    expect(
      reasonOf(
        request(),
        candidate({
          files: [
            { path: "src/other.ts", byte_length: 1, digest_sha256: "b".repeat(64) },
          ],
        }),
      ),
    ).toBe("file_not_allowed");
    expect(
      reasonOf(
        request(),
        candidate({ permission_delta: { added: ["email.send"], removed: [] } }),
      ),
    ).toBe("permission_escalation");
    expect(
      reasonOf(
        request({ allowed_new_capabilities: ["email.send"] }),
        candidate({ permission_delta: { added: ["email.send"], removed: [] } }),
      ),
    ).toBe("accepted");
    expect(
      reasonOf(
        request(),
        candidate({
          permission_delta: { added: ["action.execute_approved"], removed: [] },
        }),
      ),
    ).toBe("permission_escalation");
    expect(
      reasonOf(request(), candidate({ new_dependencies: ["new-dependency"] })),
    ).toBe("dependency_requires_review");
  });

  it("超过请求轮次预算的候选拒绝", () => {
    expect(reasonOf(request(), candidate({ revision: 4 }))).toBe(
      "budget_exhausted",
    );
  });
});
