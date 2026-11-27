/**
 * Canvas 单文件上传连接器（真实，受控）。
 *
 * 流程（官方 files API）：POST /api/v1/courses/:id/files 取得一次性
 * `upload_url` 与 `upload_params`，再把文件 POST 到该 URL。
 * 安全约束：
 * - 只允许 manifest 白名单中的精确主机；响应主机不在白名单即失败关闭；
 * - 上传 URL、签名参数、文件字节与响应正文不写日志或返回值；
 * - 不自动重试、不跟随跨主机重定向；超时/中断/回执异常一律 unknown。
 */

import type { ErrorCode } from "../../contracts/errors.js";
import type {
  CourseUploadConnector,
  CourseUploadOutcome,
  CourseUploadRequest,
} from "../../ports/courseUploadConnector.js";
import { CANVAS_CONNECTOR_ID, canvasBaseUrl } from "./manifest.js";

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_JSON_BYTES = 256 * 1024;

export type CanvasUploadFetch = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export interface CanvasUploadConnectorOptions {
  readonly accessToken: () => string | Promise<string>;
  readonly fetchImpl?: CanvasUploadFetch | undefined;
  readonly baseUrl?: string | undefined;
  readonly timeoutMs?: number | undefined;
}

interface UploadSlot {
  readonly upload_url: string;
  readonly upload_params: Record<string, string>;
}

function isAllowedUrl(raw: string, allowedHosts: readonly string[]): boolean {
  try {
    const url = new URL(raw);
    return (
      url.protocol === "https:" &&
      allowedHosts.includes(url.hostname) &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
}

async function readJson(
  response: Response,
): Promise<Record<string, unknown> | undefined> {
  try {
    const text = await response.text();
    if (text.length > MAX_JSON_BYTES) {
      return undefined;
    }
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function slotFromObject(
  body: Record<string, unknown> | undefined,
  allowedHosts: readonly string[],
): UploadSlot | undefined {
  if (body === undefined) {
    return undefined;
  }
  const uploadUrl = body.upload_url;
  const uploadParams = body.upload_params;
  if (
    typeof uploadUrl !== "string" ||
    !isAllowedUrl(uploadUrl, allowedHosts) ||
    typeof uploadParams !== "object" ||
    uploadParams === null
  ) {
    return undefined;
  }
  const params: Record<string, string> = {};
  for (const [key, value] of Object.entries(uploadParams)) {
    if (typeof value === "string") {
      params[key] = value;
    }
  }
  return { upload_url: uploadUrl, upload_params: params };
}

function errorCodeForStatus(status: number): ErrorCode {
  if (status === 401 || status === 403) {
    return "forbidden";
  }
  if (status === 404) {
    return "precondition_failed";
  }
  if (status === 422) {
    return "invalid_request";
  }
  return "connector_unavailable";
}

export class CanvasUploadConnector implements CourseUploadConnector {
  readonly connector_id = CANVAS_CONNECTOR_ID;
  private readonly accessToken: () => string | Promise<string>;
  private readonly fetchImpl: CanvasUploadFetch;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(options: CanvasUploadConnectorOptions) {
    this.accessToken = options.accessToken;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.baseUrl = options.baseUrl ?? canvasBaseUrl();
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /**
   * 只请求上传槽，不上传文件字节；用于诊断主机白名单或权限问题。
   * 返回值只含分类与主机名，不含 upload_url/签名参数。
   */
  async probeSlot(request: CourseUploadRequest): Promise<
    | { readonly kind: "ok"; readonly upload_host: string }
    | { readonly kind: "host_denied"; readonly upload_host: string }
    | { readonly kind: "http"; readonly status: number }
    | { readonly kind: "unknown" }
  > {
    const token = await this.accessToken();
    if (token.length === 0) {
      return { kind: "unknown" };
    }
    const form = new FormData();
    form.append("name", request.file.name);
    form.append("size", String(request.file.byte_length));
    let response: Response;
    try {
      response = await this.fetchImpl(
        this.slotUrl(request),
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
          body: form,
          redirect: "error",
          signal: AbortSignal.timeout(this.timeoutMs),
        },
      );
    } catch {
      return { kind: "unknown" };
    }
    if (!response.ok) {
      return { kind: "http", status: response.status };
    }
    const body = await readJson(response);
    const rawUrl = body?.upload_url;
    if (typeof rawUrl !== "string") {
      return { kind: "unknown" };
    }
    let host = "";
    try {
      host = new URL(rawUrl).hostname;
    } catch {
      return { kind: "unknown" };
    }
    return isAllowedUrl(rawUrl, request.allowed_hosts)
      ? { kind: "ok", upload_host: host }
      : { kind: "host_denied", upload_host: host };
  }

  private slotUrl(request: CourseUploadRequest): string {
    return `${this.baseUrl}/api/v1/courses/${encodeURIComponent(
      request.remote_course_id,
    )}/assignments/${encodeURIComponent(
      request.remote_assignment_id,
    )}/submissions/self/files`;
  }

  async upload(request: CourseUploadRequest): Promise<CourseUploadOutcome> {
    const token = await this.accessToken();
    if (token.length === 0) {
      return { kind: "failed", error_code: "reauth_required" };
    }
    const slotForm = new FormData();
    slotForm.append("name", request.file.name);
    slotForm.append("size", String(request.file.byte_length));

    let slotResponse: Response;
    try {
      slotResponse = await this.fetchImpl(
        `${this.baseUrl}/api/v1/courses/${encodeURIComponent(
          request.remote_course_id,
        )}/assignments/${encodeURIComponent(request.remote_assignment_id)}/submissions/self/files`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
          body: slotForm,
          redirect: "error",
          signal: AbortSignal.timeout(this.timeoutMs),
        },
      );
    } catch {
      // 请求失败时无法证明远端是否创建了上传槽；保守记为 unknown。
      return { kind: "unknown", error_code: "connector_unavailable" };
    }

    if (!slotResponse.ok) {
      const code = errorCodeForStatus(slotResponse.status);
      return slotResponse.status >= 500
        ? { kind: "unknown", error_code: code }
        : { kind: "failed", error_code: code };
    }

    const slot = slotFromObject(
      await readJson(slotResponse),
      request.allowed_hosts,
    );
    if (slot === undefined) {
      // 上传 URL 主机越界或结构异常：字节尚未发出，失败关闭。
      // 用不同错误码与 HTTP 403 区分，便于安全诊断（不记录 URL/参数）。
      return { kind: "failed", error_code: "connector_response_invalid" };
    }

    const uploadForm = new FormData();
    for (const [key, value] of Object.entries(slot.upload_params)) {
      uploadForm.append(key, value);
    }
    uploadForm.append(
      "file",
      new Blob([Buffer.from(request.content)], { type: "application/octet-stream" }),
      request.file.name,
    );

    let uploadResponse: Response;
    try {
      uploadResponse = await this.fetchImpl(slot.upload_url, {
        method: "POST",
        body: uploadForm,
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      return { kind: "unknown", error_code: "connector_unavailable" };
    }

    if (uploadResponse.status >= 300 && uploadResponse.status < 400) {
      // Canvas 允许 3xx 完成后 GET Location 取文件对象；只允许白名单主机。
      const location = uploadResponse.headers.get("location");
      if (location === null || !isAllowedUrl(location, request.allowed_hosts)) {
        return { kind: "unknown", error_code: "verification_unavailable" };
      }
      let finalResponse: Response;
      try {
        finalResponse = await this.fetchImpl(location, {
          method: "GET",
          redirect: "error",
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch {
        return { kind: "unknown", error_code: "connector_unavailable" };
      }
      if (!finalResponse.ok) {
        return { kind: "unknown", error_code: "verification_unavailable" };
      }
      const body = await readJson(finalResponse);
      const id = body?.id;
      if (
        (typeof id !== "string" && typeof id !== "number") ||
        String(id).length === 0 ||
        String(id).length > 256
      ) {
        return { kind: "unknown", error_code: "connector_response_invalid" };
      }
      return { kind: "succeeded", remote_file_id: String(id) };
    }
    if (!uploadResponse.ok) {
      const code = errorCodeForStatus(uploadResponse.status);
      return uploadResponse.status >= 500
        ? { kind: "unknown", error_code: code }
        : { kind: "failed", error_code: code };
    }

    const body = await readJson(uploadResponse);
    const remoteId = body?.id;
    if (
      (typeof remoteId !== "string" && typeof remoteId !== "number") ||
      String(remoteId).length === 0 ||
      String(remoteId).length > 256
    ) {
      return { kind: "unknown", error_code: "connector_response_invalid" };
    }
    return { kind: "succeeded", remote_file_id: String(remoteId) };
  }
}
