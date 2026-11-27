import { AsyncLocalStorage } from "node:async_hooks";
import {
  McpClient,
  McpHttpError,
  McpTimeoutError,
  StreamableHttpTransport,
  SUPPORTED_PROTOCOL_VERSIONS,
  normalizeMcpInputSchema,
  type JsonRpcMessage,
  type McpFetch,
  type McpTransportSendOptions,
} from "@earendil-works/pi-mcp";
import { AppError } from "../../contracts/errors.js";
import { MCP_TRANSPORT_START_TIMEOUT_MS } from "../../contracts/mcpTransport.js";
import type { ResourceCatalogEntry } from "../../contracts/resources.js";
import type { McpTransportHost } from "../../ports/mcpTransport.js";

type HttpsBinding = Pick<
  Extract<ResourceCatalogEntry, { kind: "mcp_server" }>,
  "resource_id" | "version" | "content_digest" | "origin" | "protocol_version"
>;

interface HttpOperation {
  readonly signal: AbortSignal | undefined;
  send?: Promise<void>;
  stream?: Promise<void>;
}

interface HttpScope {
  readonly operation: HttpOperation;
  readonly sendSignal?: AbortSignal | undefined;
}

class BoundHttpTransport extends StreamableHttpTransport {
  constructor(
    private readonly scope: AsyncLocalStorage<HttpScope>,
    private readonly expectedVersion: string,
    url: URL,
    maxMessageBytes: number,
    fetch: McpFetch,
    headers: Readonly<Record<string, string>>,
  ) {
    super({
      url,
      ...(Object.keys(headers).length === 0 ? {} : { headers: { ...headers } }),
      maxMessageBytes,
      openGetStream: false,
      reconnect: { maxRetries: 0 },
      async fetch(input, init) {
        const current = scope.getStore();
        const signals = [init?.signal, current?.operation.signal, current?.sendSignal]
          .filter((signal): signal is AbortSignal => signal != null);
        if (current === undefined) signals.push(AbortSignal.timeout(MCP_TRANSPORT_START_TIMEOUT_MS));
        const signal = AbortSignal.any(signals);
        const response = await fetch(input, {
          ...init,
          redirect: "manual",
          signal,
        });
        if (response.status >= 300 && response.status < 400) {
          await response.body?.cancel().catch(() => undefined);
          throw new AppError("scope_denied", "MCP HTTPS 响应不能重定向");
        }
        const contentType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
        if (current !== undefined && response.ok && response.body !== null && contentType === "text/event-stream") {
          // Pi parses SSE in the background after send() resolves. Track the local body until it closes.
          const stream = new TransformStream<Uint8Array, Uint8Array>();
          current.operation.stream = response.body.pipeTo(stream.writable, { signal }).catch(() => undefined);
          return new Response(stream.readable, response);
        }
        return response;
      },
    });
  }

  override setProtocolVersion(version: string): void {
    // Pi calls this after initialize and before acknowledging the negotiated version.
    if (version !== this.expectedVersion) throw new AppError("connector_response_invalid");
    super.setProtocolVersion(version);
  }

  override send(message: JsonRpcMessage, options?: McpTransportSendOptions): Promise<void> {
    const operation = this.scope.getStore()?.operation;
    // The cancellation notification must still reach the peer after the original POST aborts.
    if (operation === undefined || ("method" in message && message.method === "notifications/cancelled")) {
      return this.scope.exit(() => super.send(message, options));
    }
    const send = this.scope.run({ operation, sendSignal: options?.signal }, () => super.send(message, options));
    operation.send = send;
    return send;
  }

  async during<T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
    const operation: HttpOperation = { signal };
    try {
      return await this.scope.run({ operation }, work);
    } finally {
      // Pi may reject the RPC before fetch settles. Keep the workbench call in flight until it does.
      await operation.send?.catch(() => undefined);
      await operation.stream;
    }
  }
}

function normalizeFailure(error: unknown): never {
  if (error instanceof AppError) throw error;
  if (error instanceof McpTimeoutError) throw new AppError("deadline_exceeded");
  if (error instanceof McpHttpError) {
    if (error.status === 401) throw new AppError("reauth_required");
    if (error.status === 403) throw new AppError("scope_denied");
    if (error.status === 429) {
      throw new AppError("precondition_failed", "Magpie 网关密钥额度已用尽");
    }
    throw new AppError("connector_unavailable");
  }
  if (error instanceof TypeError) throw new AppError("connector_unavailable");
  throw new AppError("connector_response_invalid");
}

export interface PiMcpHostOptions {
  /** Private local tools such as a loopback Magpie gateway may use explicit HTTP. */
  readonly allowLoopbackHttp?: boolean | undefined;
  /** Fixed request headers resolved by the host; they are never copied into status. */
  readonly headers?: Readonly<Record<string, string>> | undefined;
  /** Confirm a Magpie gateway key before opening the MCP session. */
  readonly preflightMagpieGatewayKey?: boolean | undefined;
}

function isAllowedEndpoint(url: URL, bindingOrigin: string | undefined, options: PiMcpHostOptions): boolean {
  if (
    url.origin !== (bindingOrigin === undefined ? "" : new URL(bindingOrigin).origin) ||
    url.username !== "" || url.password !== "" || url.hash !== ""
  ) {
    return false;
  }
  if (url.protocol === "https:") return true;
  return options.allowLoopbackHttp === true && url.protocol === "http:" &&
    ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
}

async function preflightMagpieGatewayKey(
  origin: string,
  authorization: string | undefined,
  fetch: McpFetch,
  signal: AbortSignal,
): Promise<void> {
  if (authorization === undefined) throw new AppError("reauth_required");
  let response: Response;
  try {
    response = await fetch(new URL("/v1/magpie/limit", origin), {
      method: "GET",
      redirect: "manual",
      headers: {
        accept: "application/json",
        authorization,
      },
      signal,
    });
  } catch {
    if (signal.aborted) throw new AppError("deadline_exceeded");
    throw new AppError("connector_unavailable");
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => undefined);
    throw new AppError("scope_denied", "Magpie 网关密钥预检不能重定向");
  }
  if (response.status === 401) throw new AppError("reauth_required");
  if (response.status === 403) throw new AppError("scope_denied");
  if (response.status === 429) {
    throw new AppError("precondition_failed", "Magpie 网关密钥额度已用尽");
  }
  if (!response.ok) throw new AppError("connector_unavailable");
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new AppError("connector_response_invalid");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new AppError("connector_response_invalid");
  }
}

/** Bind a reviewed endpoint to the existing MCP lifecycle using Pi's MCP client. */
export function createPiMcpHost(
  binding: HttpsBinding,
  endpoint: string,
  fetch: McpFetch = globalThis.fetch,
  options: PiMcpHostOptions = {},
): McpTransportHost {
  const url = URL.parse(endpoint);
  if (url === null || !isAllowedEndpoint(url, binding.origin, options)) {
    throw new AppError("invalid_request", "MCP 地址必须属于已登记的 origin");
  }
  const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.find((version) => version === binding.protocol_version);
  if (protocolVersion === undefined) throw new AppError("invalid_request", "Pi 不支持登记的 MCP 协议版本");
  const { resource_id, version, content_digest } = binding;

  return {
    async start(config) {
      if (config.resource_id !== resource_id || config.version !== version || config.content_digest !== content_digest) {
        throw new AppError("precondition_failed", "MCP HTTPS 地址与启用版本不匹配");
      }
      const client = new McpClient({
        name: "pi-personal-agent",
        version: "1",
        protocolVersion,
        requestTimeoutMs: MCP_TRANSPORT_START_TIMEOUT_MS,
      });
      // JSON escapes can expand a byte to six characters. The service separately caps decoded text.
      const maxMessageBytes = config.max_response_bytes * 6 + 4096;
      const startupSignal = AbortSignal.timeout(MCP_TRANSPORT_START_TIMEOUT_MS);
      let transport: BoundHttpTransport;
      try {
        if (options.preflightMagpieGatewayKey === true) {
          await preflightMagpieGatewayKey(
            url.origin,
            options.headers?.authorization ?? options.headers?.Authorization,
            fetch,
            startupSignal,
          );
        }
        transport = new BoundHttpTransport(
          new AsyncLocalStorage(),
          protocolVersion,
          url,
          maxMessageBytes,
          fetch,
          options.headers ?? {},
        );
        await transport.during(startupSignal, () => client.connect(transport));
      } catch (error) {
        if (startupSignal.aborted) throw new AppError("deadline_exceeded");
        normalizeFailure(error);
      }

      return {
        async listTools(signal) {
          try {
            const allowed = new Set(config.tools);
            const tools = await transport.during(signal, () => client.listTools({
              ...(signal === undefined ? {} : { signal }),
              timeoutMs: config.timeout_ms,
            }));
            return tools
              .filter((tool) => allowed.has(tool.name))
              .map((tool) => ({
                name: tool.name,
                ...(tool.title === undefined ? {} : { title: tool.title }),
                ...(tool.description === undefined
                  ? {}
                  : { description: tool.description }),
                input_schema: normalizeMcpInputSchema(tool.inputSchema),
              }));
          } catch (error) {
            normalizeFailure(error);
          }
        },
        async call(request, signal) {
          try {
            const result = await transport.during(signal, () => client.callTool(request.tool, request.arguments, {
              ...(signal === undefined ? {} : { signal }), timeoutMs: config.timeout_ms,
            }));
            if (result.isError) throw new AppError("connector_response_invalid");
            const parts = result.content.map((part) => {
              if (part.type !== "text") throw new AppError("connector_response_invalid");
              return part.text;
            });
            return { content: parts.join("\n") };
          } catch (error) {
            normalizeFailure(error);
          }
        },
        stop: () => client.close(),
      };
    },
  };
}

/** Public HTTPS resources keep the narrower constructor used by existing callers. */
export function createPiMcpHttpsHost(
  binding: HttpsBinding,
  endpoint: string,
  fetch: McpFetch = globalThis.fetch,
): McpTransportHost {
  return createPiMcpHost(binding, endpoint, fetch);
}
