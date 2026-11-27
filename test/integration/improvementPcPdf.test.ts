import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createReadToolDefinition } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import { readPrivatePdfPage } from "../../src/adapters/documents/pdfDocument.js";
import { ImprovementCandidateService } from "../../src/application/improvementCandidateService.js";
import { createLocalPcFileAttachmentTools } from "../../src/application/localPcFileAttachmentTools.js";
import { makeDeviceId } from "../../src/contracts/ids.js";
import { improvementWorkspaceSchema } from "../../src/contracts/improvement.js";
import { DEFAULT_IMPROVEMENT_CHECKLIST, type ImprovementCheckOutcome } from "../../src/contracts/improvementEvaluation.js";
import { openLocalPcFile } from "../../src/infrastructure/files/privatePcFileSource.js";
import { createHarness } from "../support/harness.js";
import { syntheticChineseCidPdf } from "../support/pdfFixtures.js";

const baseline = '{"pdf_reader":"read"}\n';
const candidate = '{"pdf_reader":"read_local_pc_pdf"}\n';
const policyPath = "fixtures/pdf-route.json";
const requestId = "synthetic-pc-pdf-route";
const candidateId = "use-page-reader";
const evidenceId = "pc-pdf-route-comparison";

function digest(value: string | Uint8Array) {
  return createHash("sha256").update(value).digest("hex");
}

interface PageResult {
  readonly status: string;
  readonly page_count?: number;
  readonly content?: string;
  readonly next_offset?: number;
}

it("measures a PDF routing candidate against the same baseline checklist and retains the review", async () => {
  const h = createHarness();
  try {
    const expectedPages = ["例题一：解释本机文件搜索。", "例题二：说明文件版本如何核对。"] as const;
    const bytes = syntheticChineseCidPdf(expectedPages);
    const path = join(h.root, "合成讲义.pdf");
    writeFileSync(path, bytes);
    const missingPath = join(h.root, "合成讲义-不存在.pdf");
    const recordFileOutput = vi.fn();
    const recordPcFile = vi.fn();
    const nativeRead = createReadToolDefinition(h.root);
    const nativeContext = { cwd: h.root } as Parameters<typeof nativeRead.execute>[4];
    const pdfReader = createLocalPcFileAttachmentTools(openLocalPcFile, { read_pdf_page: readPrivatePdfPage })
      .toolsFor({
        actor_id: "synthetic-phone", surface: "paired_device", device_id: makeDeviceId("device_synthetic"),
        verified: true, user_verification: "passkey",
      }, { request_id: requestId, record_file_output: recordFileOutput, record_pc_file: recordPcFile })
      .find((tool) => tool.name === "read_local_pc_pdf");
    if (pdfReader === undefined) throw new Error("missing PDF reader");
    const readPdf = pdfReader.execute;

    // The route is fixture data. Both variants invoke the installed, trusted readers.
    async function measure(policy: string) {
      const { pdf_reader: route } = JSON.parse(policy) as { pdf_reader: string };
      const read = async (file: string, page: number, max_chars?: number): Promise<PageResult> => {
        switch (route) {
          case "read": {
            const result = await nativeRead.execute("raw", { path: file }, undefined, undefined, nativeContext);
            return { status: "ok", content: result.content.find((item) => item.type === "text")?.text ?? "" };
          }
          case "read_local_pc_pdf": {
            const result = await readPdf("page", { path: file, page, ...(max_chars === undefined ? {} : { max_chars }) });
            return JSON.parse(result) as PageResult;
          }
          default:
            throw new Error(`unknown fixture reader ${route}`);
        }
      };
      const matchedPages: number[] = [];
      for (const [index, expected] of expectedPages.entries()) {
        const result = await read(path, index + 1);
        if (result.content === expected && result.page_count === expectedPages.length) matchedPages.push(index + 1);
      }
      const missing = await read(missingPath, 1).then(
        ({ status }) => status === "file_changed_or_unavailable",
        (error: unknown) => error instanceof Error && "code" in error && error.code === "ENOENT",
      );
      const bounded = await read(path, 1, 4);
      return { matchedPages, missing, pageBound: bounded.content === expectedPages[0].slice(0, 4) && bounded.next_offset === 4 };
    }

    const before = await measure(baseline);
    const after = await measure(candidate);
    expect(before).toEqual({ matchedPages: [], missing: true, pageBound: false });
    expect(after).toEqual({ matchedPages: [1, 2], missing: true, pageBound: true });
    expect(recordFileOutput).not.toHaveBeenCalled();
    expect(recordPcFile).not.toHaveBeenCalled();

    const checklist = DEFAULT_IMPROVEMENT_CHECKLIST;
    const request = {
      request_id: requestId, goal: "核对本机中文 PDF 的正文和页码", baseline_digest: digest(baseline),
      allowed_files: [policyPath], forbidden_files: [], allowed_new_capabilities: [],
      budget: { max_rounds: 1, max_minutes: 1, max_tokens: 1, test_timeout_seconds: 15 },
      checklist_id: checklist.checklist_id,
      toolchain_digest: digest(Buffer.concat([Buffer.from(process.version), readFileSync(new URL("../../package-lock.json", import.meta.url))])),
      fixture_digest: digest(bytes), channel: "synthetic", model_egress: "none",
    };
    const diff = `--- a/${policyPath}\n+++ b/${policyPath}\n@@ -1 +1 @@\n-${baseline}+${candidate}`;
    const service = new ImprovementCandidateService(h.deps, request);
    const registered = service.register(h.actor, {
      candidate_id: candidateId, request_id: requestId, revision: 1, base_digest: request.baseline_digest,
      status: "candidate", files: [{ path: policyPath, byte_length: Buffer.byteLength(candidate), digest_sha256: digest(candidate) }],
      diff, permission_delta: { added: [], removed: [] }, new_dependencies: [], synthetic: true,
    });
    if (registered.outcome !== "accepted") throw new Error(`candidate rejected: ${registered.reason}`);

    const results = new Map<string, { before: unknown; after: unknown; passed: boolean }>([
      ["functional", { before: before.matchedPages, after: after.matchedPages, passed: after.matchedPages.length === expectedPages.length }],
      ["error_timeout", { before: before.missing, after: after.missing, passed: after.missing }],
      ["capacity", { before: before.pageBound, after: after.pageBound, passed: after.pageBound }],
    ]);
    const checks = checklist.checks.map(({ check_id, category }) => {
      const comparison = results.get(category);
      const outcome: ImprovementCheckOutcome = comparison === undefined ? "skipped" : comparison.passed ? "passed" : "failed";
      return { check_id, outcome, evidence_digest: digest(JSON.stringify({ check_id, comparison: comparison ?? null })) };
    });
    expect(service.recordEvaluation(h.actor, {
      evidence_id: evidenceId, candidate_id: candidateId, candidate_digest: registered.candidate_digest,
      checklist_id: checklist.checklist_id, checklist_version: checklist.checklist_version,
      toolchain_digest: request.toolchain_digest, fixture_digest: request.fixture_digest, executed_at: h.clock.now(), synthetic: true, checks,
    })).toMatchObject({ outcome: "failed", failed_checks: 0, skipped_checks: 3 });

    const approval = { candidate_id: candidateId, expected_candidate_digest: registered.candidate_digest };
    expect(() => service.approveCandidate(h.actor, approval)).toThrow(expect.objectContaining({ code: "precondition_failed" }));
    expect(service.rejectCandidate(h.actor, { ...approval, reason: "evidence_insufficient" }))
      .toMatchObject({ outcome: "rejected", evidence_id: evidenceId, real_execution: "not_run" });
    h.reopen();
    const review = new ImprovementCandidateService(h.deps, request).review(h.actor, { candidate_id: candidateId });
    expect(review).toMatchObject({
      diff, isolation: { status: "not_recorded" },
      evaluation: { checks: checks.map(({ check_id, outcome }) => ({ check_id, outcome })) },
      decision: { status: "rejected", reason: "evidence_insufficient" },
    });
    const stored = h.store.read((tx) => tx.findImprovementWorkspace(requestId));
    if (stored === undefined) throw new Error("missing persisted improvement workspace");
    expect(improvementWorkspaceSchema.parse(JSON.parse(stored))).toMatchObject({
      request: { baseline_digest: request.baseline_digest },
      evidence: [{ evidence_id: evidenceId, candidate_digest: registered.candidate_digest, checks }],
      decisions: [{ candidate_id: candidateId, evidence_id: evidenceId, reason: "evidence_insufficient" }],
    });
  } finally {
    h.cleanup();
  }
});
