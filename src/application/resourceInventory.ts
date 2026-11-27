import type {
  ResourceInventoryItem,
  ResourceInventoryView,
} from "../contracts/resourceInventory.js";

export interface ResourceInventoryMcpEntry {
  readonly lane: "public" | "private";
  readonly resource_id: string;
  readonly version: string;
  readonly project_server?: string | undefined;
  readonly tool_count: number;
  readonly status: "configured" | "unavailable";
  readonly reason?: string | undefined;
}

export interface ResourceInventoryInput {
  readonly models: readonly Readonly<{
    lane: "public" | "private";
    model_id: string;
    label: string;
    provider: string;
    default: boolean;
    default_thinking_level: string;
  }>[];
  readonly quota?: Readonly<{
    provider: string;
  }> | undefined;
  readonly mcp: readonly ResourceInventoryMcpEntry[];
  readonly private_skills: readonly Readonly<{
    resource_id: string;
    version: string;
    file_count: number;
  }>[];
}

function compareItems(
  left: ResourceInventoryItem,
  right: ResourceInventoryItem,
): number {
  const laneRank = { public: 0, private: 1 } as const;
  const kindRank = {
    model: 0,
    quota: 1,
    mcp_server: 2,
    skill: 3,
  } as const;
  for (const [a, b] of [
    [laneRank[left.lane], laneRank[right.lane]],
    [kindRank[left.kind], kindRank[right.kind]],
    [left.resource_id, right.resource_id],
    [left.version ?? "", right.version ?? ""],
  ] as const) {
    if (a !== b) return a < b ? -1 : 1;
  }
  return 0;
}

/** Build a safe description of what the next host start will assemble. */
export function buildResourceInventory(
  input: ResourceInventoryInput,
): ResourceInventoryView {
  const items: ResourceInventoryItem[] = [...input.models.map((model): ResourceInventoryItem => ({
    kind: "model",
    lane: model.lane,
    resource_id: model.model_id,
    label: model.label,
    source: model.lane === "public"
      ? "host_model_config"
      : "host_private_model_config",
    status: "configured",
    provider: model.provider,
    default: model.default,
    default_thinking_level: model.default_thinking_level,
  })), ...(input.quota === undefined ? [] : [{
    kind: "quota" as const,
    lane: "public" as const,
    resource_id: "magpie.public_quota",
    label: "Magpie 公开额度快照",
    source: "magpie_quota_snapshot" as const,
    status: "configured" as const,
    provider: input.quota.provider,
  }]), ...input.mcp.map((entry): ResourceInventoryItem => ({
    kind: "mcp_server",
    lane: entry.lane,
    resource_id: entry.resource_id,
    label: entry.resource_id,
    source: entry.project_server === undefined
      ? "host_resource_config"
      : "pi_project_config",
    status: entry.status,
    version: entry.version,
    ...(entry.project_server === undefined
      ? {}
      : { project_server: entry.project_server }),
    tool_count: entry.tool_count,
    ...(entry.reason === undefined ? {} : { reason: entry.reason }),
  })), ...input.private_skills.map((entry): ResourceInventoryItem => ({
    kind: "skill",
    lane: "private",
    resource_id: entry.resource_id,
    label: entry.resource_id,
    source: "host_resource_config",
    status: "configured",
    version: entry.version,
    file_count: entry.file_count,
  }))].sort(compareItems);

  const count = (
    predicate: (item: ResourceInventoryItem) => boolean,
  ): number => items.filter(predicate).length;
  return Object.freeze({
    scope: "next_host_start" as const,
    items: Object.freeze(items),
    counts: Object.freeze({
      total: items.length,
      models: count((item) => item.kind === "model"),
      quota_sources: count((item) => item.kind === "quota"),
      public_mcp: count((item) =>
        item.kind === "mcp_server" && item.lane === "public"),
      private_mcp: count((item) =>
        item.kind === "mcp_server" && item.lane === "private"),
      private_skills: count((item) => item.kind === "skill"),
      unavailable: count((item) => item.status === "unavailable"),
    }),
    connection_probe: "none" as const,
    credential_values: "none" as const,
    private_data_read: "none" as const,
    network_access: "none" as const,
    apply_changes: "host_restart" as const,
  });
}
