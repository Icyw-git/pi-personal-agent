import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { CanvasReadConnector, type CanvasFetch } from "../../src/adapters/canvas/canvasReadConnector.js";
import { CANVAS_CONNECTOR_ID, CANVAS_HOST, canvasManifest } from "../../src/adapters/canvas/manifest.js";
import { ConnectorAccountService } from "../../src/application/connectorAccountService.js";
import { ConnectorRegistry } from "../../src/application/connectorRegistry.js";
import { CourseReadService } from "../../src/application/courseReadService.js";
import { createHarness, TEST_ACTOR } from "../support/harness.js";

const ACCOUNT = "canvas-synthetic-evidence";
const DISPATCH = "upload_dispatch_canvas_evidence";
const PLAN = "upload_plan_canvas_evidence";
const TOKEN = "SYNTHETIC-CANVAS-EVIDENCE-TOKEN";
const SIGNATURE = "SYNTHETIC-DOWNLOAD-SIGNATURE";
const content = Buffer.from("synthetic upload evidence");
const file = {
  name: "fixture.pdf", byte_length: content.length, digest_sha256: createHash("sha256").update(content).digest("hex"),
};

it.each(["verified", "digest changed", "wrong metadata", "unapproved storage", "credential query"] as const)(
  "checks only the named historical Canvas upload (%s)",
  async (scenario) => {
    const h = createHarness();
    const calls: { host: string; path: string; method: string | undefined; token: string | null }[] = [];
    const fetchImpl: CanvasFetch = async (input, init) => {
      const url = new URL(input);
      calls.push({
        host: url.hostname, path: url.pathname, method: init?.method,
        token: new Headers(init?.headers).get("authorization"),
      });
      if (url.pathname === "/api/v1/users/self") return Response.json({ id: 42 });
      if (url.pathname === "/api/v1/courses/1001/assignments/7") {
        return Response.json({ id: 7, course_id: 1001, name: "Synthetic evidence assignment" });
      }
      if (url.pathname === "/api/v1/files/601") {
        return Response.json({
          id: scenario === "wrong metadata" ? 602 : 601,
          size: content.length,
          url: `https://${CANVAS_HOST}/files/601/download?verifier=${SIGNATURE}`,
        });
      }
      if (url.pathname === "/files/601/download") {
        expect(init?.redirect).toBe("manual");
        const host = scenario === "unapproved storage" ? "storage.example.test" : "s3.jcloud.sjtu.edu.cn";
        const query = scenario === "credential query" ? "access_token=synthetic-value" : `signature=${SIGNATURE}`;
        return new Response(null, {
          status: 302,
          headers: { location: `https://${host}/fixture?${query}` },
        });
      }
      expect(init?.redirect).toBe("error");
      const payload = scenario === "digest changed" ? Buffer.alloc(content.length, 88) : content;
      return new Response(new Uint8Array(payload));
    };
    try {
      new ConnectorAccountService(h.deps, new ConnectorRegistry([canvasManifest])).connect(TEST_ACTOR, {
        account_id: ACCOUNT, connector_id: CANVAS_CONNECTOR_ID, subject: "42",
      });
      const now = h.clock.now();
      const binding = {
        account_id: ACCOUNT, remote_course_id: "1001", remote_assignment_id: "7",
        plan_digest: "a".repeat(64), snapshot_digest: "b".repeat(64),
      };
      h.store.transaction((tx) => {
        tx.insertCourseUploadPlan({
          ...binding, plan_id: PLAN, revision: 1,
          assignment: {
            name: "Synthetic evidence assignment", submission_types: ["online_upload"],
            allowed_extensions: ["pdf"], published: true,
          },
          files: [file], total_bytes: file.byte_length, state: "approved", created_at: now, updated_at: now,
        });
        tx.insertCourseUploadDispatch({
          ...binding, dispatch_id: DISPATCH, revision: 2, plan_id: PLAN, plan_revision: 1, file_index: 0,
          file, approval_expires_at: now, state: "succeeded", remote_file_id: "601", recorded_at: now, updated_at: now,
        });
      });
      const service = new CourseReadService({
        deps: h.deps, connector: new CanvasReadConnector({ accessToken: () => TOKEN, fetchImpl }),
      });
      await expect(service.verifyUploadedFile(TEST_ACTOR, { account_id: "other-account", dispatch_id: DISPATCH }))
        .rejects.toMatchObject({ code: "precondition_failed" });
      expect(calls).toHaveLength(0);

      const verify = service.verifyUploadedFile(TEST_ACTOR, { account_id: ACCOUNT, dispatch_id: DISPATCH });
      if (scenario === "verified") {
        const result = await verify;
        expect(result).toMatchObject({
          dispatch_id: DISPATCH, remote_file_id: "601", remote_course_id: "1001", remote_assignment_id: "7",
          byte_length: content.length, digest_sha256: file.digest_sha256, verification: "verified", remote_write: false,
        });
        expect(JSON.stringify(result)).not.toContain(SIGNATURE);
      } else {
        await expect(verify).rejects.toMatchObject({
          code: scenario === "unapproved storage" || scenario === "credential query"
            ? "scope_denied" : "verification_mismatch",
        });
      }
      expect(calls.slice(0, 3).map(({ path }) => path)).toEqual([
        "/api/v1/users/self", "/api/v1/courses/1001/assignments/7", "/api/v1/files/601",
      ]);
      expect(calls.every(({ method }) => method === "GET")).toBe(true);
      expect(calls.filter(({ host }) => host === CANVAS_HOST).every(({ token }) => token === `Bearer ${TOKEN}`)).toBe(true);
      expect(calls.filter(({ host }) => host !== CANVAS_HOST)).toEqual(
        scenario === "verified" || scenario === "digest changed"
          ? [{ host: "s3.jcloud.sjtu.edu.cn", path: "/fixture", token: null, method: "GET" }]
          : [],
      );
      expect(calls).toHaveLength(scenario === "wrong metadata" ? 3
        : scenario === "unapproved storage" || scenario === "credential query" ? 4 : 5);
      expect(h.store.read((tx) => tx.listCourseUploadDispatches())).toHaveLength(1);
      expect(h.logLines.join("\n")).not.toContain(SIGNATURE);
      expect(h.logLines.join("\n")).not.toContain(TOKEN);
    } finally {
      h.cleanup();
    }
  },
);
