/**
 * Canvas 只读连接器 L0：固定主机、GET-only、令牌只在请求头。
 *
 * 使用 fake fetch，不访问网络；断言路径、方法、重定向策略与错误映射，
 * 并确认令牌不进入 URL、返回值或错误。
 */

import { describe, expect, it } from "vitest";
import { CanvasReadConnector } from "../../src/adapters/canvas/canvasReadConnector.js";
import { canvasManifest } from "../../src/adapters/canvas/manifest.js";
import { AppError } from "../../src/contracts/errors.js";

const TOKEN = "synthetic-canvas-token-1";

interface Recorded {
  readonly url: string;
  readonly init: RequestInit;
}

function json(
  body: unknown,
  options: { headers?: Record<string, string>; status?: number } = {},
): Response {
  return new Response(JSON.stringify(body), {
    status: options.status ?? 200,
    headers: { "content-type": "application/json", ...(options.headers ?? {}) },
  });
}

function connector(
  handler: (request: Recorded) => Response | Promise<Response>,
  overrides: { token?: string; maxResponseBytes?: number; timeoutMs?: number } = {},
): { connector: CanvasReadConnector; requests: Recorded[] } {
  const requests: Recorded[] = [];
  const instance = new CanvasReadConnector({
    accessToken: () => overrides.token ?? TOKEN,
    fetchImpl: async (url, init) => {
      const request: Recorded = {
        url: typeof url === "string" ? url : String(url),
        init: init ?? {},
      };
      requests.push(request);
      return handler(request);
    },
    ...(overrides.maxResponseBytes === undefined
      ? {}
      : { maxResponseBytes: overrides.maxResponseBytes }),
    ...(overrides.timeoutMs === undefined
      ? {}
      : { timeoutMs: overrides.timeoutMs }),
    retryDelayMs: 1,
  });
  return { connector: instance, requests };
}

async function expectCode(
  action: () => Promise<unknown>,
  code: string,
): Promise<AppError> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return error as AppError;
  }
  throw new Error(`expected ${code}`);
}

function headersOf(request: Recorded): Record<string, string> {
  return request.init.headers as Record<string, string>;
}

describe("canvas manifest", () => {
  it("declares course read/upload on the fixed SJTU host", () => {
    expect(canvasManifest.service).toBe("course");
    expect(canvasManifest.capabilities).toEqual(["course.read", "course.upload"]);
    expect(canvasManifest.allowed_hosts).toEqual(["oc.sjtu.edu.cn", "s3.jcloud.sjtu.edu.cn"]);
    expect(canvasManifest.auth_kind).toBe("personal_access_token");
  });
});

describe("canvas read connector", () => {
  it("reads the subject with a GET and the token only in the header", async () => {
    const { connector: canvas, requests } = connector(() =>
      json({ id: 42, name: "Synthetic User" }),
    );

    await expect(canvas.readSubject()).resolves.toEqual({
      remote_user_id: "42",
    });

    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request?.init.method).toBe("GET");
    expect(request?.init.redirect).toBe("error");
    expect(headersOf(request!).authorization).toBe(`Bearer ${TOKEN}`);
    expect(request?.url).toBe("https://oc.sjtu.edu.cn/api/v1/users/self");
    expect(request?.url).not.toContain(TOKEN);
  });

  it("lists active courses and reports the next page without following it", async () => {
    const { connector: canvas, requests } = connector(() =>
      json(
        [
          {
            id: 1001,
            name: "Synthetic Course\nA",
            course_code: "CS000",
            workflow_state: "available",
          },
          { id: "1002", name: "Synthetic Course B" },
        ],
        {
          headers: {
            link: '<https://oc.sjtu.edu.cn/api/v1/courses?page=2>; rel="next"',
          },
        },
      ),
    );

    const result = await canvas.listCourses({ max_courses: 2 });

    expect(result.has_more).toBe(true);
    expect(result.courses).toEqual([
      {
        remote_course_id: "1001",
        name: "Synthetic Course A",
        course_code: "CS000",
        workflow_state: "available",
      },
      { remote_course_id: "1002", name: "Synthetic Course B" },
    ]);
    const url = new URL(requests[0]!.url);
    expect(url.searchParams.get("enrollment_state")).toBe("active");
    expect(url.searchParams.get("per_page")).toBe("2");
    expect(url.searchParams.get("access_token")).toBeNull();
  });

  it("maps assignments and omits null optional fields", async () => {
    const { connector: canvas } = connector(() =>
      json([
        {
          id: 7,
          course_id: 1001,
          name: "Synthetic Assignment",
          due_at: null,
          points_possible: null,
          submission_types: ["online_text_entry"],
          published: true,
        },
      ]),
    );

    const result = await canvas.listAssignments({
      remote_course_id: "1001",
      max_assignments: 10,
    });

    expect(result.has_more).toBe(false);
    expect(result.assignments).toEqual([
      {
        remote_assignment_id: "7",
        remote_course_id: "1001",
        name: "Synthetic Assignment",
        submission_types: ["online_text_entry"],
        published: true,
      },
    ]);
  });

  it("follows an opaque assignment page within the requested page and item budgets", async () => {
    const endpoint = "https://oc.sjtu.edu.cn/api/v1/courses/1001/assignments";
    const assignment = (id: number) => ({ id, course_id: 1001, name: `Assignment ${id}` });
    const next = `${endpoint}?order_by=due_at&page=bookmark%3Aopaque`;
    const { connector: canvas, requests } = connector(({ url }) => new URL(url).searchParams.has("page")
      ? json([assignment(7), assignment(8), assignment(9)], {
          headers: { link: `<${endpoint}?order_by=due_at&page=another>; rel="next"` },
        })
      : json([assignment(7)], { headers: { link: `<${next}>; rel="next"` } }));

    const page = await canvas.listAssignments({
      remote_course_id: "1001", max_assignments: 2, max_pages: 2,
    });
    expect(page.assignments.map(({ remote_assignment_id }) => remote_assignment_id)).toEqual(["7", "8"]);
    expect(page.has_more).toBe(true);
    expect(requests).toHaveLength(2);
    expect(requests[1]?.url).toBe(next);
  });

  it.each([
    "https://other.example.test/api/v1/courses/1001/assignments?order_by=due_at&page=2",
    "https://oc.sjtu.edu.cn/api/v1/courses/1002/assignments?order_by=due_at&page=2",
    "https://oc.sjtu.edu.cn/api/v1/courses/1001/assignments?order_by=due_at&page=2&unexpected=value",
  ])("returns partial results without requesting a next link outside the original list (%s)", async (next) => {
    const { connector: canvas, requests } = connector(() =>
      json([{ id: 7, course_id: 1001, name: "Synthetic Assignment" }], { headers: { link: `<${next}>; rel="next"` } }));
    const result = await canvas.listAssignments({ remote_course_id: "1001", max_assignments: 10, max_pages: 5 });
    expect(result).toMatchObject({ has_more: true, assignments: [{ remote_assignment_id: "7" }] });
    expect(requests).toHaveLength(1);
  });

  it("does not request another course page once the caller stops", async () => {
    const controller = new AbortController();
    const { connector: canvas, requests } = connector(() => {
      controller.abort();
      return json([{ id: 1, name: "Synthetic Course" }], { headers: {
        link: '<https://oc.sjtu.edu.cn/api/v1/courses?enrollment_state=active&page=2>; rel="next"',
      } });
    });
    await expect(canvas.listCourses({ max_courses: 10, max_pages: 2 }, controller.signal))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(requests).toHaveLength(1);
  });

  it("reads one assignment detail with unlock/lock and allowed extensions", async () => {
    const { connector: canvas, requests } = connector(() =>
      json({
        id: 7,
        course_id: 1001,
        name: "Synthetic Assignment\nDetail",
        due_at: "2026-11-20T15:59:00Z",
        unlock_at: "2026-11-01T00:00:00Z",
        lock_at: null,
        updated_at: "2026-11-02T03:04:05Z",
        points_possible: 100,
        submission_types: ["online_upload"],
        allowed_extensions: ["pdf", "docx"],
        description: '<p>Read <strong>chapter 2</strong> &amp; submit a PDF.</p><ul><li>Analysis</li><li>Results</li></ul>'
          + '<script>CANARY-CANVAS-SCRIPT</script><a href="https://example.test/private">Guide</a>',
        published: true,
      }),
    );

    const result = await canvas.readAssignment({
      remote_course_id: "1001",
      remote_assignment_id: "7",
    });

    expect(result).toEqual({
      remote_assignment_id: "7",
      remote_course_id: "1001",
      name: "Synthetic Assignment Detail",
      due_at: "2026-11-20T15:59:00Z",
      unlock_at: "2026-11-01T00:00:00Z",
      updated_at: "2026-11-02T03:04:05Z",
      points_possible: 100,
      submission_types: ["online_upload"],
      allowed_extensions: ["pdf", "docx"],
      published: true,
    });

    const [request] = requests;
    expect(request?.init.method).toBe("GET");
    expect(request?.init.redirect).toBe("error");
    expect(headersOf(request!).authorization).toBe(`Bearer ${TOKEN}`);
    expect(request?.url).toBe(
      "https://oc.sjtu.edu.cn/api/v1/courses/1001/assignments/7",
    );
    expect(request?.url).not.toContain(TOKEN);

    const withInstructions = await canvas.readAssignment({
      remote_course_id: "1001",
      remote_assignment_id: "7",
      include_instructions: true,
    });
    expect(withInstructions).toEqual({
      ...result,
      instructions: "Read chapter 2 & submit a PDF.\nAnalysis\nResults\nGuide",
    });
    expect(requests).toHaveLength(2);
  });

  it("omits absent optional detail fields and keeps an empty extension list", async () => {
    const { connector: canvas } = connector(() =>
      json({
        id: "7",
        course_id: "1001",
        name: "Synthetic Assignment",
        submission_types: [],
        published: false,
      }),
    );

    const result = await canvas.readAssignment({
      remote_course_id: "1001",
      remote_assignment_id: "7",
      include_instructions: true,
    });

    expect(result).toEqual({
      remote_assignment_id: "7",
      remote_course_id: "1001",
      name: "Synthetic Assignment",
      submission_types: [],
      allowed_extensions: [],
      published: false,
    });
  });

  it("maps detail 404 to precondition_failed without retrying", async () => {
    const { connector: canvas, requests } = connector(() =>
      json({ error: "not found" }, { status: 404 }),
    );

    await expectCode(
      () =>
        canvas.readAssignment({
          remote_course_id: "1001",
          remote_assignment_id: "7",
        }),
      "precondition_failed",
    );
    expect(requests).toHaveLength(1);
  });

  it("maps the caller's own submission status", async () => {
    const { connector: canvas, requests } = connector(() =>
      json({
        id: 900,
        course_id: 1001,
        assignment_id: 7,
        workflow_state: "submitted",
        submitted_at: "2026-11-01T08:00:00Z",
        attempt: 1,
        late: false,
        missing: false,
        score: null,
      }),
    );

    const result = await canvas.readSubmission({
      remote_course_id: "1001",
      remote_assignment_id: "7",
    });

    expect(result).toEqual({
      remote_submission_id: "900",
      remote_course_id: "1001",
      remote_assignment_id: "7",
      workflow_state: "submitted",
      submitted_at: "2026-11-01T08:00:00Z",
      attempt: 1,
      late: false,
      missing: false,
    });
    expect(requests[0]!.url).toContain("/submissions/self");
  });

  it("fails closed on an empty token without calling the network", async () => {
    const { connector: canvas, requests } = connector(
      () => json({ id: 1 }),
      { token: "" },
    );

    await expectCode(() => canvas.readSubject(), "reauth_required");
    expect(requests).toHaveLength(0);
  });

  it("rejects invalid page sizes and course identifiers before the network", async () => {
    const { connector: canvas, requests } = connector(() => json([]));

    await expectCode(
      () => canvas.listCourses({ max_courses: 101 }),
      "invalid_request",
    );
    await expectCode(
      () => canvas.listAssignments({ remote_course_id: "", max_assignments: 1 }),
      "invalid_request",
    );
    await expectCode(
      () => canvas.listAssignments({ remote_course_id: "..", max_assignments: 1 }),
      "invalid_request",
    );
    expect(requests).toHaveLength(0);
  });

  it("maps 401/403/404 to stable codes without retrying", async () => {
    for (const [status, code] of [
      [401, "reauth_required"],
      [403, "forbidden"],
      [404, "precondition_failed"],
    ] as const) {
      const { connector: canvas, requests } = connector(() =>
        json({ error: "denied" }, { status }),
      );
      await expectCode(() => canvas.readSubject(), code);
      expect(requests).toHaveLength(1);
    }
  });

  it("retries 5xx once and then reports connector_unavailable", async () => {
    let calls = 0;
    const { connector: canvas, requests } = connector(() => {
      calls += 1;
      return json({ error: "down" }, { status: 503 });
    });

    await expectCode(() => canvas.readSubject(), "connector_unavailable");
    expect(calls).toBe(2);
    expect(requests).toHaveLength(2);
  });

  it("rejects malformed JSON and oversized responses", async () => {
    const malformed = connector(
      () => new Response("not-json", { status: 200 }),
    );
    await expectCode(() => malformed.connector.readSubject(), "connector_response_invalid");

    const oversized = connector(() => json({ id: 1, padding: "x".repeat(512) }), {
      maxResponseBytes: 64,
    });
    await expectCode(() => oversized.connector.readSubject(), "payload_too_large");
  });

  it("maps schema mismatches to connector_response_invalid", async () => {
    const { connector: canvas } = connector(() => json({ id: -1 }));
    await expectCode(() => canvas.readSubject(), "connector_response_invalid");
  });

  it("aborts on timeout and reports deadline_exceeded", async () => {
    const { connector: canvas } = connector(
      (_request) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = _request.init.signal;
          signal?.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        }),
      { timeoutMs: 5 },
    );

    await expectCode(() => canvas.readSubject(), "deadline_exceeded");
  });
});
