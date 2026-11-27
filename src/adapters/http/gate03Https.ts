import { createPrivateKey, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Server, type ServerOptions } from "node:https";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { createSecureContext } from "node:tls";
import { MOBILE_SECURITY_HEADERS, MOBILE_VOICE_TRANSCRIPTION_PATH, type MobileTlsConfig } from "../../contracts/mobileHttp.js";
import type { TailscalePeer } from "../../application/tailscaleDeviceCredential.js";
import { createGate03TailscalePeerResolver, gate03TailscaleWhois } from "./gate03TailscalePeer.js";

/** The incoming authority must match the configured origin, without proxy headers. */
export function gate03Request(origin: string, incoming: IncomingMessage, signal?: AbortSignal): Request | undefined {
  const path = incoming.url;
  const method = incoming.method;
  const hosts = incoming.headersDistinct.host;
  const upload = path !== undefined && /^\/mobile\/agent\/[^/?]+\/uploads\/[\da-f-]{36}(?:\?|$)/iu.test(path);
  if (
    hosts?.length !== 1 || hosts[0] !== new URL(origin).host ||
    path === undefined || !path.startsWith("/") || path.startsWith("//") ||
    /[\\#]/u.test(path) || (method !== "GET" && method !== "HEAD" && method !== "POST" && !(upload && (method === "PUT" || method === "DELETE")))
  ) {
    return undefined;
  }
  const headers = new Headers();
  for (const name of [
    "host", "origin", "sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest", "cookie", "x-pi-csrf",
    "x-pi-enrollment", "content-type", "content-length", "if-none-match", "if-range", "accept", "range",
  ]) {
    const values = incoming.headersDistinct[name];
    if (values === undefined) continue;
    if (values.length !== 1 || values[0] === undefined) return undefined;
    headers.set(name, values[0]);
  }
  if (method === "GET" || method === "HEAD") {
    if (headers.get("content-length") !== null && headers.get("content-length") !== "0") return undefined;
    if (incoming.headers["transfer-encoding"] !== undefined) return undefined;
    return new Request(`${origin}${path}`, { method, headers, signal: signal ?? null });
  }
  const init: RequestInit & { duplex: "half" } = {
    method, headers, body: Readable.toWeb(incoming) as ReadableStream<Uint8Array>, duplex: "half", signal: signal ?? null,
  };
  return new Request(`${origin}${path}`, init);
}

type Credentials = Required<Pick<ServerOptions, "key" | "cert">>;
const MIN_TLS_VERSION = "TLSv1.2";
const PROPOSAL_REVISION_IDLE_TIMEOUT_MS = 120_000;

type TlsIssue =
  | "local_tls_paths_required"
  | "certificate_unreadable"
  | "private_key_unreadable"
  | "certificate_invalid"
  | "certificate_hostname_mismatch"
  | "certificate_not_yet_valid"
  | "certificate_expired"
  | "private_key_invalid"
  | "private_key_mismatch"
  | "tls_bundle_invalid";

export class Gate03TlsError extends Error {
  constructor(readonly code: TlsIssue) {
    super(code);
  }
}

function checkedTlsInput<T>(code: TlsIssue, read: () => T): T {
  try {
    return read();
  } catch {
    throw new Gate03TlsError(code);
  }
}

/** Read only the two explicit local files. No DNS, trust store or port access. */
export function loadGate03TlsMaterial(config: MobileTlsConfig, now = Date.now()): Credentials {
  if ([config.cert_path, config.key_path].some((path) => /^[\\/]{2}/u.test(path))) {
    throw new Gate03TlsError("local_tls_paths_required");
  }
  const cert = checkedTlsInput("certificate_unreadable", () => readFileSync(config.cert_path));
  const leaf = checkedTlsInput("certificate_invalid", () => new X509Certificate(cert));
  if (leaf.checkHost(config.rp_id, { subject: "never", partialWildcards: false }) === undefined) {
    throw new Gate03TlsError("certificate_hostname_mismatch");
  }
  if (now < leaf.validFromDate.getTime()) throw new Gate03TlsError("certificate_not_yet_valid");
  if (now >= leaf.validToDate.getTime()) throw new Gate03TlsError("certificate_expired");

  const key = checkedTlsInput("private_key_unreadable", () => readFileSync(config.key_path));
  const parsedKey = checkedTlsInput("private_key_invalid", () => createPrivateKey(key));
  if (!leaf.checkPrivateKey(parsedKey)) throw new Gate03TlsError("private_key_mismatch");
  return { cert, key };
}

export function preflightGate03Tls(config: MobileTlsConfig, now = Date.now()): void {
  const credentials = loadGate03TlsMaterial(config, now);
  checkedTlsInput("tls_bundle_invalid", () => createSecureContext({
    ...credentials, minVersion: MIN_TLS_VERSION,
  }));
}

/** Construct the TLS adapter. Only the explicit CLI listen branch binds a port. */
export function createGate03HttpsServer(
  config: MobileTlsConfig,
  credentials: Credentials,
  handle: (request: Request, peer?: TailscalePeer) => Promise<Response>,
  options?: { readonly tailscaleExecutable: string },
): Server & { closeEventStreams(): void } {
  const eventStreams = new Set<ServerResponse>();
  let eventStreamsClosing = false;
  const resolvePeer = options === undefined ? undefined
    : createGate03TailscalePeerResolver(config.bind_host, gate03TailscaleWhois(options.tailscaleExecutable));
  const server = createServer({
    ...credentials,
    minVersion: MIN_TLS_VERSION,
    maxHeaderSize: 8 * 1024,
    headersTimeout: 5_000,
    requestTimeout: 10_000,
    connectionsCheckingInterval: 1_000,
  }, (incoming, outgoing) => {
    const fail = (status: number, code: string): void => {
      outgoing.writeHead(status, {
        ...MOBILE_SECURITY_HEADERS,
        "Content-Type": "application/json; charset=utf-8",
        Connection: "close",
      });
      outgoing.end(JSON.stringify({ error: { code } }));
    };
    void (async () => {
      const connection = new AbortController();
      outgoing.once("close", () => {
        if (!outgoing.writableFinished) connection.abort();
      });
      const request = gate03Request(config.origin, incoming, connection.signal);
      if (request === undefined) {
        fail(400, "invalid_request");
        return;
      }
      const peer = resolvePeer === undefined ? undefined : await resolvePeer(incoming.socket);
      if (connection.signal.aborted) return;
      if (resolvePeer !== undefined && peer === undefined) {
        fail(403, "forbidden");
        return;
      }
      const route = new URL(request.url).pathname;
      if (request.method === "POST" && (route === MOBILE_VOICE_TRANSCRIPTION_PATH || /^\/mobile\/agent\/[^/]+\/speech$/u.test(route))) {
        outgoing.setTimeout(125_000);
      } else if (request.method === "POST" && /^\/mobile\/proactive\/[^/]+\/revise$/u.test(route)) {
        // Revision waits for Pi to return a saved proposal in this response.
        outgoing.setTimeout(PROPOSAL_REVISION_IDLE_TIMEOUT_MS);
      }
      const response = await handle(request, peer);
      if (outgoing.destroyed) {
        await response.body?.cancel();
        return;
      }
      const eventBody = response.headers.get("content-type")?.split(";", 1)[0] === "text/event-stream"
        ? response.body
        : null;
      if (eventBody !== null && eventStreamsClosing) {
        outgoing.destroy();
        await eventBody.cancel();
        return;
      }
      const streamBody = eventBody ?? (response.headers.get("accept-ranges") === "bytes" ? response.body : null);
      const bytes = streamBody === null ? Buffer.from(await response.arrayBuffer()) : undefined;
      if (outgoing.destroyed) return;
      for (const [name, value] of response.headers) {
        if (name !== "set-cookie") outgoing.setHeader(name, value);
      }
      const cookies = response.headers.getSetCookie();
      if (cookies.length > 0) outgoing.setHeader("Set-Cookie", cookies);
      // This one-device host closes each connection, including early body rejections.
      outgoing.setHeader("Connection", "close");
      outgoing.statusCode = response.status;
      if (streamBody !== null) {
        if (eventBody !== null) eventStreams.add(outgoing);
        try {
          outgoing.flushHeaders();
          await pipeline(
            Readable.fromWeb(streamBody as NodeReadableStream<Uint8Array>),
            outgoing,
          );
        } finally {
          eventStreams.delete(outgoing);
        }
      } else {
        outgoing.end(bytes);
      }
    })().catch(() => {
      if (!outgoing.destroyed && !outgoing.headersSent) fail(500, "internal_error");
      else outgoing.destroy();
    });
  });
  server.maxConnections = 12;
  server.setTimeout(10_000, (socket) => socket.destroy());
  return Object.assign(server, {
    closeEventStreams(): void {
      eventStreamsClosing = true;
      for (const stream of eventStreams) stream.destroy();
    },
  });
}
