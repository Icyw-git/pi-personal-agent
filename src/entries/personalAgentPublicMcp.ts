import { createHash } from "node:crypto";
import type { McpFetch } from "@earendil-works/pi-mcp";
import { createPiMcpHost } from "../adapters/pi/mcpHttpsHost.js";
import { readProjectMcpServers, resolveProjectMcpEndpoint, type ProjectMcpIssue } from "../adapters/pi/projectMcpConfig.js";
import { McpTransportService } from "../application/mcpTransportService.js";
import { ResourceActivationService } from "../application/resourceActivation.js";
import { ResourceCatalog } from "../application/resourceCatalog.js";
import type { ResourceInventoryMcpEntry } from "../application/resourceInventory.js";
import { DEFAULT_STORE_LIMITS, type LocalWorkbenchActor } from "../contracts/common.js";
import { AppError } from "../contracts/errors.js";
import { mcpTransportCallInputSchema, mcpTransportRefInputSchema } from "../contracts/mcpTransport.js";
import {
  privateMcpEndpointSchema,
  publicMcpEndpointSchema,
  type PersonalAgentHostConfig,
  type PersonalAgentPrivateMcpConfig,
  type PersonalAgentPublicMcpConfig,
} from "../contracts/personalAgentHost.js";
import type { McpServerCatalogEntry, McpToolArguments, ResourceLane } from "../contracts/resources.js";
import { parseInput } from "../contracts/schemas.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { SystemClock } from "../infrastructure/systemClock.js";
import { NullSafeLogger } from "../ports/logger.js";
import { mcpTransportKey, type McpTransportHosts } from "../ports/mcpTransport.js";

export const LOCAL_PUBLIC_MCP_ACTOR: LocalWorkbenchActor = {
  actor_id: "personal-agent-local-mcp",
  surface: "local_workbench",
  verified: true,
};

type PublicMcpConfig = Pick<PersonalAgentHostConfig, "public_mcp" | "public_mcp_project_file">;
type LocalMcpConfig = PublicMcpConfig & Pick<PersonalAgentHostConfig, "data_root">;
type PrivateMcpConfig = Pick<PersonalAgentHostConfig, "private_mcp" | "private_mcp_project_file">;
type McpDeclaration = PersonalAgentPublicMcpConfig | PersonalAgentPrivateMcpConfig;
export type PrivateMcpSecretReader = (name: string) => string | undefined;

interface UnavailableProjectMcp {
  readonly lane: ResourceLane;
  readonly resource_id: string;
  readonly version: string;
  readonly project_server: string;
  readonly issue: ProjectMcpIssue;
}

function bindMcp(
  lane: ResourceLane,
  declarations: readonly McpDeclaration[],
  project: string | undefined,
  fetch: McpFetch | undefined,
  readSecret: PrivateMcpSecretReader,
) {
  const projectServers = project !== undefined && declarations.some((entry) => "project_server" in entry)
    ? readProjectMcpServers(project) : undefined;
  const bindings: {
    entry: McpServerCatalogEntry;
    endpoint: string;
    headers: Readonly<Record<string, string>>;
    magpie_gateway_key: boolean;
    project_server?: string;
  }[] = [];
  const unavailable: UnavailableProjectMcp[] = [];
  const workbenchArguments = new Map<string, McpToolArguments>();
  const seen = new Set<string>();
  for (const declaration of declarations) {
    const { resource_id, version, protocol_version, tools, data_categories, timeout_ms, max_response_bytes } = declaration;
    const auth = "auth" in declaration ? declaration.auth : undefined;
    const fixedArguments = "workbench_arguments" in declaration
      ? structuredClone(declaration.workbench_arguments) : undefined;
    const resource = { resource_id, version, protocol_version, tools, data_categories, timeout_ms, max_response_bytes };
    const key = mcpTransportKey(resource);
    if (seen.has(key)) throw new AppError("precondition_failed", "资源标识重复");
    seen.add(key);
    const target = "endpoint" in declaration ? { endpoint: declaration.endpoint }
      : {
          ...resolveProjectMcpEndpoint(projectServers, declaration.project_server, {
            allowLoopbackHttp: lane === "private",
          }),
          project_server: declaration.project_server,
        };
    if ("issue" in target) {
      unavailable.push({
        lane,
        resource_id,
        version,
        project_server: target.project_server,
        issue: target.issue,
      });
      continue;
    }
    const url = new URL(target.endpoint);
    const endpointSchema = lane === "private"
      ? privateMcpEndpointSchema
      : publicMcpEndpointSchema;
    if (!endpointSchema.safeParse(url.href).success) {
      throw new AppError("invalid_request", "MCP 项目地址不符合当前 lane");
    }
    let headers: Readonly<Record<string, string>> = {};
    if (auth !== undefined) {
      if (lane !== "private") throw new AppError("invalid_request");
      if (url.protocol !== "https:") {
        throw new AppError("invalid_request", "MCP 网关密钥只允许通过 HTTPS 发送");
      }
      const token = readSecret(auth.token_env);
      if (token === undefined || token === "" || token.length < 8 || token.length > 256 ||
          !/^[\x21-\x7e]+$/u.test(token)) {
        throw new AppError("reauth_required", `MCP 密钥变量 ${auth.token_env} 不可用`);
      }
      headers = Object.freeze({ Authorization: `Bearer ${token}` });
    }
    const source = "project_server" in target ? { project_server: target.project_server } : {};
    const entry: McpServerCatalogEntry = {
      ...resource,
      tools: [...tools],
      data_categories: [...data_categories],
      kind: "mcp_server",
      lane,
      transport: "https",
      source: source.project_server === undefined
        ? `personal-agent-${lane}-config`
        : `pi-${lane}-project-config`,
      origin: url.origin,
      content_digest: createHash("sha256")
        .update(JSON.stringify({ ...resource, endpoint: url.href, ...source, auth, workbench_arguments: fixedArguments }))
        .digest("hex"),
    };
    bindings.push({
      entry,
      endpoint: url.href,
      headers,
      magpie_gateway_key: auth?.type === "magpie_gateway_key",
      ...source,
    });
    for (const [tool, args] of Object.entries(fixedArguments ?? {})) {
      workbenchArguments.set(`${mcpTransportKey(entry)}/${tool}`, args);
    }
  }
  const resources = new ResourceCatalog(bindings.map(({ entry }) => entry));
  const mcpTransports: McpTransportHosts = Object.fromEntries(bindings.map(({ entry, endpoint, headers, magpie_gateway_key }) => [
    mcpTransportKey(entry), createPiMcpHost(entry, endpoint, fetch, {
      allowLoopbackHttp: lane === "private",
      headers,
      preflightMagpieGatewayKey: magpie_gateway_key,
    }),
  ]));
  return { resources, mcpTransports, bindings, unavailable, workbenchArguments };
}

/** The catalog digest covers the endpoint path as well as the admitted tools and limits. */
export function bindPublicMcp(config: PublicMcpConfig, fetch?: McpFetch) {
  return bindMcp(
    "public",
    config.public_mcp ?? [],
    config.public_mcp_project_file,
    fetch,
    () => undefined,
  );
}

/** Private MCP is admitted only through this explicit host configuration. */
export function bindPrivateMcp(
  config: PrivateMcpConfig,
  fetch?: McpFetch,
  readSecret: PrivateMcpSecretReader = (name) => process.env[name],
) {
  return bindMcp(
    "private",
    config.private_mcp ?? [],
    config.private_mcp_project_file,
    fetch,
    readSecret,
  );
}

const PROJECT_MCP_ISSUE_LABELS: Record<ProjectMcpIssue, string> = {
  project_file_unavailable: "项目文件无法读取，或缺少有效的 mcpServers",
  project_server_missing: "项目文件中没有该服务",
  project_server_disabled: "该服务已在项目文件中停用",
  project_server_unsupported: "地址、认证方式或传输类型不适用于当前配置",
};

/** Explain named project references without exposing endpoints or connection material. */
export function describeProjectMcpBindings(...lanes: readonly ReturnType<typeof bindMcp>[]): string[] {
  return lanes.flatMap(({ bindings, unavailable }) => [
    ...bindings.flatMap(({ entry, project_server }) => project_server === undefined ? [] : [
      `MCP ${entry.lane} ${entry.resource_id}@${entry.version} (${JSON.stringify(project_server)})：已读取配置，连接未检测`,
    ]),
    ...unavailable.map(({ lane, resource_id, version, project_server, issue }) =>
      `MCP ${lane} ${resource_id}@${version} (${JSON.stringify(project_server)})：${PROJECT_MCP_ISSUE_LABELS[issue]}`),
  ]);
}

/** Safe inventory input: names, versions and counts only. */
export function inventoryMcpEntries(
  ...lanes: readonly ReturnType<typeof bindMcp>[]
): readonly ResourceInventoryMcpEntry[] {
  return lanes.flatMap(({ bindings, unavailable }) => [
    ...bindings.map(({ entry, project_server }) => ({
      lane: entry.lane,
      resource_id: entry.resource_id,
      version: entry.version,
      ...(project_server === undefined ? {} : { project_server }),
      tool_count: entry.tools.length,
      status: "configured" as const,
    })),
    ...unavailable.map((entry) => ({
      lane: entry.lane,
      resource_id: entry.resource_id,
      version: entry.version,
      project_server: entry.project_server,
      tool_count: 0,
      status: "unavailable" as const,
      reason: entry.issue,
    })),
  ]);
}

interface LocalMcpContext extends ReturnType<typeof bindPublicMcp> {
  readonly activations: ResourceActivationService;
  readonly transports: McpTransportService;
}

/** One local command owns its connections and closes them before releasing the store. */
export async function withLocalPublicMcp<T>(
  config: LocalMcpConfig,
  fetch: McpFetch | undefined,
  work: (context: LocalMcpContext) => Promise<T>,
): Promise<T> {
  const bindings = bindPublicMcp(config, fetch);
  const clock = new SystemClock();
  const logger = new NullSafeLogger();
  const store = openPrivateDomainStore({ dataRoot: config.data_root, clock, logger });
  const deps = { store, clock, logger, ids: new CryptoIdGenerator(), limits: DEFAULT_STORE_LIMITS };
  const activations = new ResourceActivationService(deps, bindings.resources);
  const transports = new McpTransportService(
    deps,
    bindings.resources,
    bindings.mcpTransports,
    activations,
    { lane: "public" },
  );
  try {
    return await work({ ...bindings, activations, transports });
  } finally {
    try {
      await transports.stopAll(LOCAL_PUBLIC_MCP_ACTOR);
    } finally {
      store.close();
    }
  }
}

function readArguments(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new AppError("invalid_request", "MCP 工具参数必须是 JSON 对象");
  }
}

/** The local terminal can operate one reviewed public resource, independently of the phone listener. */
export async function runPublicMcpCommand(
  config: LocalMcpConfig,
  args: readonly string[],
  fetch?: McpFetch,
) {
  const [command, id, version, tool, argsJson = "{}", ...extra] = args;
  switch (command) {
    case "list":
      if (args.length === 1) break;
      throw new AppError("invalid_request");
    case "enable":
    case "disable":
      if (args.length === 3) break;
      throw new AppError("invalid_request");
    case "call":
      if (tool !== undefined && extra.length === 0) break;
      throw new AppError("invalid_request");
    default:
      throw new AppError("invalid_request", "MCP 命令必须是 list、enable、disable 或 call");
  }
  const ref = command === "list" ? undefined : parseInput(mcpTransportRefInputSchema, { resource_id: id, version });
  const call = command === "call" ? parseInput(mcpTransportCallInputSchema, {
    ...ref, tool, arguments: readArguments(argsJson),
  }) : undefined;
  return withLocalPublicMcp(config, fetch, async ({ resources, bindings, unavailable, activations, transports }) => {
    const actor = LOCAL_PUBLIC_MCP_ACTOR;
    if (ref === undefined) {
      const states = activations.list(actor);
      return [
        ...bindings.map(({ entry, endpoint, project_server }) => ({
          ...states.find((state) => state.resource_id === entry.resource_id && state.version === entry.version),
          endpoint,
          ...(project_server === undefined ? {} : { project_server }),
          protocol_version: entry.protocol_version,
          tools: entry.tools,
          data_categories: entry.data_categories,
        })),
        ...unavailable.map((entry) => ({ ...entry, state: "unavailable" as const })),
      ];
    }

    const current = activations.findCurrent("mcp_server", ref.resource_id);
    const activation = { ...ref, kind: "mcp_server" } as const;
    if (command === "disable") {
      if (current === undefined) throw new AppError("precondition_failed", "资源尚未启用");
      return activations.disable(actor, { ...activation, expected_generation: current.generation });
    }

    const resource = resources.findMcp(ref.resource_id, ref.version);
    if (resource === undefined) {
      const missing = unavailable.find((entry) => entry.resource_id === ref.resource_id && entry.version === ref.version);
      throw new AppError("precondition_failed", missing === undefined ? "资源未登记" : "项目 MCP 服务当前不可用");
    }
    if (call === undefined) {
      return activations.activate(actor, {
        ...activation,
        content_digest: resource.content_digest,
        expected_generation: current?.generation ?? 0,
      });
    }
    if (!resource.tools.includes(call.tool)) throw new AppError("scope_denied", "工具不在目录白名单内");
    await transports.start(actor, ref);
    return transports.callTool(actor, call);
  });
}
