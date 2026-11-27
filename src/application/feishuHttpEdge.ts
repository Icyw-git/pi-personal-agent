/**
 * M1-c-2：飞书回调 HTTP 边缘（离线）。
 *
 * 只接收已到达进程的标准 Request：校验方法、路径、媒体类型、字节上限、
 * 签名头、时间窗与 nonce 重放，然后把可信请求交给既有的
 * FeishuInboundService。边缘不创建监听、不读证书、不访问网络，也不把
 * 请求正文、签名、nonce 或应用凭据写入日志或应答。
 *
 * 失败一律在写入前拒绝；URL verification 只回显 challenge，事件只回
 * 空成功。重复 event_id 仍由既有持久回执判重。
 */

import { AppError, isAppError } from "../contracts/errors.js";
import { FeishuEventParser } from "../adapters/feishu/feishuEventParser.js";
import {
  FEISHU_BODY_TIMEOUT_MS,
  FEISHU_EDGE_PATH,
  FEISHU_MAX_CLOCK_SKEW_MS,
  FEISHU_MAX_REPLAY_ENTRIES,
  FEISHU_NONCE_HEADER,
  FEISHU_SIGNATURE_HEADER,
  FEISHU_TIMESTAMP_HEADER,
  feishuEdgeRejectionInfo,
  type FeishuEdgeRejection,
} from "../contracts/feishuEdge.js";
import {
  MAX_FEISHU_CALLBACK_BYTES,
  type FeishuCallbackResult,
  type FeishuChannelConfig,
} from "../contracts/feishuEvent.js";
import {
  feishuSignature,
  feishuSignatureMatches,
  feishuTimestampWithinWindow,
  parseFeishuTimestamp,
} from "../domain/feishuSignature.js";
import type { FeishuInboundService } from "./feishuInboundService.js";
import type { ApplicationDeps } from "./support.js";

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;
const MAX_NONCE_LENGTH = 128;
const MAX_TIMESTAMP_HEADER_LENGTH = 128;

/** 与既有测试/模拟器一致的不透明应用 actor；只由边缘构造。 */
const EDGE_ACTOR = {
  actor_id: "feishu-app-edge",
  surface: "control_plane",
  verified: true,
  channel: "feishu_app",
} as const;

export interface FeishuHttpEdgeOptions {
  readonly deps: ApplicationDeps;
  readonly config: FeishuChannelConfig;
  readonly inbound: FeishuInboundService;
  /** 必须是宿主在应用后台登记的同一路径。 */
  readonly path?: string | undefined;
  readonly maxClockSkewMs?: number | undefined;
  readonly maxReplayEntries?: number | undefined;
  /** AUDIT-55：正文总读取期限；缺省 5 秒。 */
  readonly bodyTimeoutMs?: number | undefined;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function ack(): Response {
  return json({ code: 0, msg: "success" });
}

function rejection(reason: FeishuEdgeRejection): Response {
  const info = feishuEdgeRejectionInfo(reason);
  return json({ code: info.status, msg: info.reason }, info.status);
}

function nonceIsValid(value: string): boolean {
  return (
    value.length >= 1 &&
    value.length <= MAX_NONCE_LENGTH &&
    !CONTROL_CHARACTER_PATTERN.test(value)
  );
}

function mediaTypeIsJson(value: string | null): boolean {
  return (
    value !== null &&
    value.split(";")[0]?.trim().toLowerCase() === "application/json"
  );
}

/** 拒绝前尽力释放未读正文；取消失败不影响拒绝结果。 */
async function discardBody(request: Request): Promise<void> {
  try {
    await request.body?.cancel();
  } catch {
    // 正文已被消费或底层已断开，无需再次处理。
  }
}

/**
 * 按块累计读取正文，超过上限立即取消，避免先缓冲完整超限正文。
 * 读取失败视为客户端未完整送达，统一归为格式错误而不是内部错误。
 *
 * AUDIT-55：`reader.read()` 本身可以无限等待，因此另加总读取期限；超期取消
 * 读取并返回稳定失败码，而不是让连接长期挂起。
 */
async function readBodyCapped(
  request: Request,
  deadlineMs: number,
  stopSignal: AbortSignal,
): Promise<Uint8Array | undefined> {
  const stream = request.body;
  if (stream === null) {
    return new Uint8Array(0);
  }
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let expired = false;
  const cancelRead = (): void => { void reader.cancel().catch(() => undefined); };
  const timer = setTimeout(() => {
    expired = true;
    cancelRead();
  }, deadlineMs);
  stopSignal.addEventListener("abort", cancelRead, { once: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (stopSignal.aborted) return undefined;
      if (expired) throw new AppError("deadline_exceeded", "飞书回调正文读取超期");
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > MAX_FEISHU_CALLBACK_BYTES) {
        throw new AppError("payload_too_large");
      }
      chunks.push(value);
    }
  } catch (error) {
    cancelRead();
    if (error instanceof AppError) {
      throw error;
    }
    throw new AppError("invalid_request", "飞书回调正文读取失败");
  } finally {
    clearTimeout(timer);
    stopSignal.removeEventListener("abort", cancelRead);
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export class FeishuHttpEdge {
  private readonly deps: ApplicationDeps;
  private readonly config: FeishuChannelConfig;
  private readonly inbound: FeishuInboundService;
  private readonly parser: FeishuEventParser;
  private readonly path: string;
  private readonly maxClockSkewMs: number;
  private readonly maxReplayEntries: number;
  /** AUDIT-55：正文总读取期限。 */
  private readonly bodyTimeoutMs: number;
  private readonly stopController = new AbortController();
  /** nonce → 失效时刻（毫秒）；仅在时间窗内尽力抑制重放。 */
  private readonly seenNonces = new Map<string, number>();

  constructor(options: FeishuHttpEdgeOptions) {
    const maxClockSkewMs = options.maxClockSkewMs ?? FEISHU_MAX_CLOCK_SKEW_MS;
    if (!Number.isSafeInteger(maxClockSkewMs) || maxClockSkewMs <= 0) {
      throw new AppError("invalid_request", "飞书边缘时间窗配置无效");
    }
    const maxReplayEntries =
      options.maxReplayEntries ?? FEISHU_MAX_REPLAY_ENTRIES;
    if (!Number.isSafeInteger(maxReplayEntries) || maxReplayEntries <= 0) {
      throw new AppError("invalid_request", "飞书边缘重放缓存配置无效");
    }
    const path = options.path ?? FEISHU_EDGE_PATH;
    if (
      !path.startsWith("/") ||
      path.includes("?") ||
      path.includes("#") ||
      CONTROL_CHARACTER_PATTERN.test(path)
    ) {
      throw new AppError("invalid_request", "飞书边缘路径配置无效");
    }
    this.deps = options.deps;
    this.config = options.config;
    this.inbound = options.inbound;
    this.parser = new FeishuEventParser(options.config);
    this.path = path;
    const bodyTimeoutMs = options.bodyTimeoutMs ?? FEISHU_BODY_TIMEOUT_MS;
    if (
      !Number.isSafeInteger(bodyTimeoutMs) ||
      bodyTimeoutMs < 1 ||
      bodyTimeoutMs > 30_000
    ) {
      throw new AppError("invalid_request", "飞书边缘正文读取期限无效");
    }
    this.maxClockSkewMs = maxClockSkewMs;
    this.maxReplayEntries = maxReplayEntries;
    this.bodyTimeoutMs = bodyTimeoutMs;
  }

  /** 只由宿主调用。旧实例停用后不能恢复受理。 */
  stop(): void {
    this.stopController.abort();
    this.seenNonces.clear();
  }

  async handle(request: Request): Promise<Response> {
    const stopSignal = this.stopController.signal;
    if (stopSignal.aborted) return this.reject("not_found");
    if (request.method.toUpperCase() !== "POST") {
      return this.reject("method_not_allowed");
    }
    let pathname: string;
    try {
      pathname = new URL(request.url).pathname;
    } catch {
      return this.reject("not_found");
    }
    if (pathname !== this.path) {
      return this.reject("not_found");
    }
    if (!mediaTypeIsJson(request.headers.get("content-type"))) {
      return this.reject("unsupported_media_type");
    }

    const declared = request.headers.get("content-length");
    if (declared !== null) {
      const length = Number(declared);
      if (!Number.isSafeInteger(length) || length < 0) {
        return this.reject("invalid_payload");
      }
      if (length > MAX_FEISHU_CALLBACK_BYTES) {
        await discardBody(request);
        return this.reject("payload_too_large");
      }
    }

    let bytes: Uint8Array | undefined;
    try {
      bytes = await readBodyCapped(request, this.bodyTimeoutMs, stopSignal);
    } catch (error) {
      if (stopSignal.aborted) return this.reject("not_found");
      return this.reject(
        this.rejectionFor(isAppError(error) ? error : undefined),
      );
    }
    if (stopSignal.aborted || bytes === undefined) return this.reject("not_found");
    let body: string;
    try {
      body = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return this.reject("invalid_payload");
    }

    const signature = this.checkSignature(request, body);
    if (signature.rejection !== undefined) {
      if (signature.rejection === "signature_required" &&
          [FEISHU_TIMESTAMP_HEADER, FEISHU_NONCE_HEADER, FEISHU_SIGNATURE_HEADER]
            .every((name) => !request.headers.has(name))) {
        try {
          const challenge = this.parser.parseEncryptedUrlVerification(body);
          if (challenge !== undefined) return json({ challenge });
        } catch {
          // Malformed ciphertext and wrong verification tokens share the same rejection.
        }
      }
      return this.reject(signature.rejection);
    }

    let result: FeishuCallbackResult;
    try {
      // 解析器是唯一解码入口：它接受原始字符串并负责 JSON、加密信封与白名单。
      result = this.inbound.handleCallback(EDGE_ACTOR, body);
    } catch (error) {
      const appError = isAppError(error) ? error : undefined;
      return this.reject(this.rejectionFor(appError));
    }
    // AUDIT-49：持久受理成功后才登记 nonce。事务失败时上面已返回错误，
    // 不会走到这里，因此同一签名请求可重投；提交后 ack 丢失的重投会进入
    // 既有事件去重并得到 duplicate，不会重复受理。
    if (signature.nonce !== undefined && signature.expiresAtMs !== undefined) {
      this.evictOldestNonce();
      this.seenNonces.set(signature.nonce, signature.expiresAtMs);
    }
    if (result.kind === "url_verification") {
      return json({ challenge: result.challenge });
    }
    return ack();
  }

  /**
   * 未配置 Encrypt Key 时不要求签名（官方行为），信封仍由 Verification Token
   * 校验；配置后事件必须提供三个签名头，且落在时间窗内、nonce 未见过。
   *
   * AUDIT-49：这里只**判重**，不登记。登记必须等持久受理提交成功之后再
   * 进行；否则受理事务失败时同一签名请求会被永久判成重放，飞书重投永远
   * 无法确认。返回值额外给出可登记的非ce与失效时刻。
   */
  private checkSignature(
    request: Request,
    body: string,
  ): {
    readonly rejection?: FeishuEdgeRejection | undefined;
    readonly nonce?: string | undefined;
    readonly expiresAtMs?: number | undefined;
  } {
    const encryptKey = this.config.encrypt_key;
    if (encryptKey === undefined) {
      return {};
    }
    const timestampText = request.headers.get(FEISHU_TIMESTAMP_HEADER);
    const nonce = request.headers.get(FEISHU_NONCE_HEADER);
    const signature = request.headers.get(FEISHU_SIGNATURE_HEADER);
    if (timestampText === null || nonce === null || signature === null) {
      return { rejection: "signature_required" };
    }
    if (timestampText.length === 0 || timestampText.length > MAX_TIMESTAMP_HEADER_LENGTH ||
        CONTROL_CHARACTER_PATTERN.test(timestampText) || !nonceIsValid(nonce)) {
      return { rejection: "invalid_signature" };
    }
    const expected = feishuSignature(timestampText, nonce, encryptKey, body);
    if (!feishuSignatureMatches(signature, expected)) {
      return { rejection: "invalid_signature" };
    }
    const timestampSeconds = parseFeishuTimestamp(timestampText);
    let timestampMs: number | undefined;
    try {
      timestampMs = timestampSeconds === undefined
        ? this.parser.parseEncryptedCardCreatedAtMs(body)
        : timestampSeconds * 1000;
    } catch {
      return { rejection: "invalid_signature" };
    }
    if (timestampMs === undefined) {
      return { rejection: "invalid_signature" };
    }
    const nowMs = Date.parse(this.deps.clock.now());
    // 本地时钟不可解析属于运行环境故障，不能伪装成客户端过期请求。
    if (!Number.isFinite(nowMs)) {
      return { rejection: "internal_error" };
    }
    if (
      !feishuTimestampWithinWindow(
        timestampMs,
        nowMs,
        this.maxClockSkewMs,
      )
    ) {
      return { rejection: "stale_request" };
    }
    this.pruneExpiredNonces(nowMs);
    if (this.seenNonces.has(nonce)) {
      return { rejection: "replayed_request" };
    }
    // 判重通过：把登记交给调用方，等持久受理提交成功后再写入。
    return {
      nonce,
      expiresAtMs: timestampMs + this.maxClockSkewMs,
    };
  }

  private pruneExpiredNonces(nowMs: number): void {
    for (const [nonce, expiresAtMs] of this.seenNonces) {
      if (expiresAtMs <= nowMs) {
        this.seenNonces.delete(nonce);
      }
    }
  }

  /** 尽力而为：容量已满时淘汰最早条目；不是持久或跨进程重放台账。 */
  private evictOldestNonce(): void {
    while (this.seenNonces.size >= this.maxReplayEntries) {
      const oldest = this.seenNonces.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.seenNonces.delete(oldest);
    }
  }

  private rejectionFor(error: AppError | undefined): FeishuEdgeRejection {
    switch (error?.code) {
      case "payload_too_large":
        return "payload_too_large";
      case "forbidden":
        return "forbidden";
      case "invalid_request":
        return "invalid_payload";
      // AUDIT-55：正文读取超期是客户端未完整送达，按请求格式失败处理，
      // 不伪装成内部错误。
      case "deadline_exceeded":
        return "invalid_payload";
      default:
        return "internal_error";
    }
  }

  private reject(reason: FeishuEdgeRejection): Response {
    const info = feishuEdgeRejectionInfo(reason);
    this.deps.logger.warn("feishu.edge_rejected", {
      code: info.code,
      count: 1,
    });
    return rejection(reason);
  }
}
