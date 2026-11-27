import { readFileSync } from "node:fs";
import { validateMcpServerConfig } from "@earendil-works/pi-mcp";
import { z } from "zod";
import {
  privateMcpEndpointSchema,
  publicMcpEndpointSchema,
} from "../../contracts/personalAgentHost.js";

const projectFileSchema = z.object({ mcpServers: z.record(z.string(), z.unknown()) });

export type ProjectMcpIssue = "project_file_unavailable" | "project_server_missing" |
  "project_server_disabled" | "project_server_unsupported";

/** Read the supplied project file without loading Pi's global config, extensions or environment. */
export function readProjectMcpServers(path: string): Readonly<Record<string, unknown>> | undefined {
  try {
    const input: unknown = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/u, ""));
    const parsed = projectFileSchema.safeParse(input);
    return parsed.success ? parsed.data.mcpServers : undefined;
  } catch {
    return undefined;
  }
}

export function resolveProjectMcpEndpoint(
  servers: ReturnType<typeof readProjectMcpServers>,
  name: string,
  options: { readonly allowLoopbackHttp?: boolean } = {},
):
  { endpoint: string } | { issue: ProjectMcpIssue } {
  if (servers === undefined) return { issue: "project_file_unavailable" };
  if (!Object.hasOwn(servers, name)) return { issue: "project_server_missing" };
  const raw = servers[name];
  if (typeof raw === "object" && raw !== null && "enabled" in raw && raw.enabled === false) {
    return { issue: "project_server_disabled" };
  }
  const server = validateMcpServerConfig(name, raw);
  if (server.kind !== "http") return { issue: "project_server_unsupported" };
  const { url, headers, oauth, auth, command } = server.config;
  const endpointSchema = options.allowLoopbackHttp === true
    ? privateMcpEndpointSchema
    : publicMcpEndpointSchema;
  const endpoint = endpointSchema.safeParse(url);
  if (!endpoint.success || (headers !== undefined && Object.keys(headers).length > 0) ||
      oauth !== undefined || auth !== undefined || command !== undefined) {
    return { issue: "project_server_unsupported" };
  }
  return { endpoint: endpoint.data };
}
