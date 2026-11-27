/**
 * Canvas 上传适配器（离线）：注入伪 fetch，不连接真实 Canvas。
 */

import { describe, expect, it } from "vitest";
import {
  CanvasUploadConnector,
  type CanvasUploadFetch,
} from "../../src/adapters/canvas/canvasUploadConnector.js";
import type { CourseUploadRequest } from "../../src/ports/courseUploadConnector.js";

function request(
  overrides: Partial<CourseUploadRequest> = {},
): CourseUploadRequest {
  return {
    account_id: "canvas_real",
    remote_course_id: "93645",
    remote_assignment_id: "436977",
    file: {
      name: "社会实践报告.txt",
      byte_length: 12,
      digest_sha256: "a".repeat(64),
    },
    content: new Uint8Array(Buffer.from("hello world!", "utf8")),
    plan_digest: "b".repeat(64),
    snapshot_digest: "c".repeat(64),
    allowed_hosts: ["oc.sjtu.edu.cn"],
    ...overrides,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("CanvasUploadConnector", () => {
  it("先取上传槽再上传文件，返回远端文件 id", async () => {
    const calls: { url: string; init?: RequestInit | undefined }[] = [];
    const fetchImpl: CanvasUploadFetch = async (url, init) => {
      calls.push({ url, init });
      if (calls.length === 1) {
        return jsonResponse(200, {
          upload_url: "https://oc.sjtu.edu.cn/files/upload",
          upload_params: { key: "signed" },
        });
      }
      return jsonResponse(201, { id: 987654 });
    };
    const connector = new CanvasUploadConnector({
      accessToken: () => "token-not-logged",
      fetchImpl,
    });
    const outcome = await connector.upload(request());
    expect(outcome).toEqual({ kind: "succeeded", remote_file_id: "987654" });
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe("https://oc.sjtu.edu.cn/api/v1/courses/93645/assignments/436977/submissions/self/files");
    expect(calls[0]?.init?.headers).toEqual({
      Authorization: "Bearer token-not-logged",
    });
    expect(calls[1]?.init?.headers).toBeUndefined();
  });

  it("上传 URL 主机不在白名单时失败关闭，且不发送文件", async () => {
    let calls = 0;
    const fetchImpl: CanvasUploadFetch = async () => {
      calls += 1;
      return jsonResponse(200, {
        upload_url: "https://evil.example/upload",
        upload_params: {},
      });
    };
    const connector = new CanvasUploadConnector({
      accessToken: () => "token",
      fetchImpl,
    });
    expect(await connector.upload(request())).toEqual({
      kind: "failed",
      error_code: "connector_response_invalid",
    });
    expect(calls).toBe(1);
  });

  it("上传槽请求 5xx 或上传后响应异常时记为 unknown", async () => {
    const serverError: CanvasUploadFetch = async () => jsonResponse(503, {});
    expect(
      await new CanvasUploadConnector({
        accessToken: () => "t",
        fetchImpl: serverError,
      }).upload(request()),
    ).toEqual({ kind: "unknown", error_code: "connector_unavailable" });

    let step = 0;
    const badFile: CanvasUploadFetch = async () => {
      step += 1;
      return step === 1
        ? jsonResponse(200, {
            upload_url: "https://oc.sjtu.edu.cn/upload",
            upload_params: {},
          })
        : jsonResponse(201, { no_id: true });
    };
    expect(
      await new CanvasUploadConnector({
        accessToken: () => "t",
        fetchImpl: badFile,
      }).upload(request()),
    ).toEqual({ kind: "unknown", error_code: "connector_response_invalid" });
  });

  it("令牌为空时失败关闭且不发起请求", async () => {
    let calls = 0;
    const connector = new CanvasUploadConnector({
      accessToken: () => "",
      fetchImpl: async () => {
        calls += 1;
        return jsonResponse(500, {});
      },
    });
    expect(await connector.upload(request())).toEqual({
      kind: "failed",
      error_code: "reauth_required",
    });
    expect(calls).toBe(0);
  });
});
