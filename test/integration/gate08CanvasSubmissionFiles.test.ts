import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { CanvasReadConnector, type CanvasFetch } from "../../src/adapters/canvas/canvasReadConnector.js";
import { CANVAS_CONNECTOR_ID, CANVAS_HOST, canvasManifest } from "../../src/adapters/canvas/manifest.js";
import { ConnectorAccountService } from "../../src/application/connectorAccountService.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { CourseReadService } from "../../src/application/courseReadService.js";
import { makeCourseSubmissionDispatchId } from "../../src/contracts/ids.js";
import { classifyCourseSubmissionSend } from "../../src/domain/courseSubmissionOutcome.js";
import { createHarness, TEST_ACTOR } from "../support/harness.js";

const ACCOUNT = "synthetic-submission-files";
const PLAN = "submit_plan_canvas_files";
const DISPATCH = makeCourseSubmissionDispatchId("submit_dispatch_canvas_files");
const TOKEN = "SYNTHETIC-SUBMISSION-FILE-READ-TOKEN";
const filesById = new Map([
  ["701", Buffer.from("first synthetic file")],
  ["702", Buffer.from("the longer second synthetic file")],
]);
const approvedFiles = [...filesById.values()].map((bytes, index) => ({
  dispatch_id: `upload_dispatch_synthetic_${index}`,
  remote_file_id: String(600 + index),
  file: {
    name: `fixture-${index}.pdf`, byte_length: bytes.length, digest_sha256: createHash("sha256").update(bytes).digest("hex"),
  },
}));

it.each(["matching", "replaced bytes", "new attempt", "different attachment set", "legacy acknowledgment"] as const)(
  "verifies bytes of copied Canvas submission files against the approved originals (%s)",
  async (scenario) => {
    const h = createHarness();
    const calls: string[] = [];
    const now = h.clock.now();
    const fetchImpl: CanvasFetch = async (input, init) => {
      const url = new URL(input);
      expect(url.hostname).toBe(CANVAS_HOST);
      expect(init?.method).toBe("GET");
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
      calls.push(url.pathname);
      if (url.pathname === "/api/v1/users/self") return Response.json({ id: 42 });
      if (url.pathname === "/api/v1/courses/1001/assignments/7/submissions/self") {
        return Response.json({
          id: 500, assignment_id: 7, workflow_state: "submitted", submitted_at: now,
          attempt: scenario === "new attempt" ? 2 : 1,
          attachments: [{ id: scenario === "different attachment set" ? 703 : 702 }, { id: 701 }],
        });
      }
      const id = url.pathname.match(/\/files\/(\d+)/u)?.[1];
      const bytes = id === undefined ? undefined : filesById.get(id);
      if (bytes === undefined) throw new Error("unexpected file request");
      if (url.pathname === `/api/v1/files/${id}`) {
        return Response.json({ id, size: bytes.length, url: `https://${CANVAS_HOST}/files/${id}/download` });
      }
      return new Response(new Uint8Array(scenario === "replaced bytes" ? Buffer.alloc(bytes.length, 88) : bytes));
    };
    try {
      const account = new ConnectorAccountService(h.deps, new ConnectorRegistry([canvasManifest])).connect(TEST_ACTOR, {
        account_id: ACCOUNT, connector_id: CANVAS_CONNECTOR_ID, subject: "42",
      });
      const binding = {
        account_id: ACCOUNT, remote_course_id: "1001", remote_assignment_id: "7",
        mode: "first_submission" as const, plan_digest: "a".repeat(64), files: approvedFiles,
      };
      const send = classifyCourseSubmissionSend({
        kind: "succeeded", remote_submission_id: "500", attempt: 1,
        ...(scenario === "legacy acknowledgment" ? {} : { attachment_ids: ["701", "702"] }),
      });
      if (send.kind !== "verify") throw new Error("missing synthetic acknowledgment");
      h.store.transaction((tx) => {
        tx.insertCourseSubmissionPlan({
          ...binding, plan_id: PLAN, revision: 2, state: "approved", created_at: now, updated_at: now,
          assignment: { name: "Synthetic assignment", submission_types: ["online_upload"], allowed_extensions: ["pdf"], published: true },
          baseline: { remote_submission_id: "500", workflow_state: "unsubmitted" },
          approval: {
            approved_by: "local_user", approved_at: now, expires_at: now, consumed_at: now,
            account_subject_ref: account.subject_ref, plan_revision: 2, plan_digest: binding.plan_digest,
          },
        });
        tx.insertCourseSubmissionDispatch({
          ...binding, dispatch_id: DISPATCH, revision: 2, plan_id: PLAN, plan_revision: 2,
          state: "succeeded", remote_submission_id: "500", attempt: 1, workflow_state: "submitted",
          submitted_at: now, approval_expires_at: now, recorded_at: now, updated_at: now, settled_at: now,
        });
        tx.insertCourseSubmissionAcknowledgment(DISPATCH, send);
      });
      const service = new CourseReadService({
        deps: h.deps, connector: new CanvasReadConnector({ accessToken: () => TOKEN, fetchImpl }),
      });
      const verify = service.verifySubmittedFiles(TEST_ACTOR, { account_id: ACCOUNT, dispatch_id: DISPATCH });
      if (scenario === "matching") {
        expect(await verify).toMatchObject({
          dispatch_id: DISPATCH, file_count: 2, verification: "verified", remote_submission_id: "500", attempt: 1,
          remote_write: false,
        });
      } else {
        await expect(verify).rejects.toMatchObject({
          code: scenario === "legacy acknowledgment" ? "precondition_failed" : "verification_mismatch",
        });
      }
      const readback = ["/api/v1/users/self", "/api/v1/courses/1001/assignments/7/submissions/self"];
      const secondFile = ["/api/v1/files/702", "/files/702/download"];
      expect(calls).toEqual(scenario === "legacy acknowledgment" ? []
        : scenario === "matching" ? [...readback, ...secondFile, "/api/v1/files/701", "/files/701/download"]
        : scenario === "replaced bytes" ? [...readback, ...secondFile] : readback
      );
      expect(h.store.read((tx) => tx.findCourseSubmissionDispatch(DISPATCH))).toMatchObject({ state: "succeeded", revision: 2 });
    } finally {
      h.cleanup();
    }
  },
);
