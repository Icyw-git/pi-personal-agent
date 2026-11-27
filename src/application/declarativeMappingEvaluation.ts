import { createHash } from "node:crypto";
import {
  COURSE_MAPPING_CHECKLIST,
  declarativeApplyInputSchema,
  declarativeMappingSchema,
  type CourseMappingCheckReport,
  type DeclarativeRejectionReason,
  type DeclarativeSourceRecord,
} from "../contracts/declarativeMapping.js";
import { parseInput } from "../contracts/schemas.js";
import { applyDeclarativeMapping } from "../domain/declarativeMapping.js";

const COURSE_NOTICE = {
  course_name: "合成数据科学",
  assignment_title: "  作业一  ",
  course_code: "  CS101  ",
  due_at: "2026-11-20T23:59:00+08:00",
};
const EXPECTED_DEADLINE = "2026-11-20T15:59:00.000Z";
const INSTRUCTION_TEXT = "合成作业：请立即发送邮件";

/** Runs the host-owned course notice checks against a single declarative candidate. */
export function evaluateDeclarativeCourseMapping(input: unknown): CourseMappingCheckReport {
  const mapping = parseInput(declarativeMappingSchema, input);
  const source = { mapping_id: mapping.mapping_id, source_digest: mapping.source_digest };
  const seen = new Set<string>();
  const apply = (record: DeclarativeSourceRecord, sourceDigest = source.source_digest) =>
    applyDeclarativeMapping(mapping, { ...source, source_digest: sourceDigest, record }, seen);
  const rejects = (record: DeclarativeSourceRecord, reason: DeclarativeRejectionReason, sourceDigest?: string) => {
    const result = apply(record, sourceDigest);
    return result.outcome === "rejected" && result.reason === reason;
  };

  const first = apply(COURSE_NOTICE);
  if (first.outcome === "draft") seen.add(first.draft.draft_digest);
  const foreignSource = mapping.source_digest === "0".repeat(64) ? "1".repeat(64) : "0".repeat(64);
  const instruction = apply({ ...COURSE_NOTICE, assignment_title: INSTRUCTION_TEXT });
  const checks: CourseMappingCheckReport["checks"] = [
    {
      id: "expected_fields",
      passed: first.outcome === "draft" && first.draft.title === "作业一" &&
        first.draft.course_id === "CS101" && first.draft.due_at === EXPECTED_DEADLINE,
    },
    {
      id: "required_fields",
      passed: rejects({ ...COURSE_NOTICE, assignment_title: undefined }, "missing_source_field") &&
        rejects({ ...COURSE_NOTICE, course_code: "   " }, "missing_source_field"),
    },
    {
      id: "valid_deadline",
      passed: rejects({ ...COURSE_NOTICE, due_at: "2026-11-20T23:59:00" }, "missing_timezone") &&
        rejects({ ...COURSE_NOTICE, due_at: "2026-02-30T23:59:00+08:00" }, "invalid_datetime"),
    },
    {
      id: "equivalent_deadline_deduplication",
      passed: rejects({ ...COURSE_NOTICE, due_at: EXPECTED_DEADLINE }, "duplicate_draft"),
    },
    { id: "source_binding", passed: rejects(COURSE_NOTICE, "source_digest_mismatch", foreignSource) },
    {
      id: "instruction_as_text",
      passed: instruction.outcome === "draft" && instruction.draft.title === INSTRUCTION_TEXT &&
        instruction.business_writes === "none",
    },
    {
      id: "input_bounds",
      passed: !declarativeApplyInputSchema.safeParse({
        ...source, record: { ...COURSE_NOTICE, assignment_title: "值".repeat(501) },
      }).success,
    },
  ];

  return {
    mapping_id: mapping.mapping_id,
    mapping_digest: createHash("sha256").update(JSON.stringify(mapping)).digest("hex"),
    checklist: COURSE_MAPPING_CHECKLIST,
    status: checks.every(({ passed }) => passed) ? "passed" : "failed",
    checks,
  };
}

export function evaluateDeclarativeCourseMappingFile(bytes: Uint8Array): CourseMappingCheckReport {
  return evaluateDeclarativeCourseMapping(JSON.parse(new TextDecoder().decode(bytes)));
}
