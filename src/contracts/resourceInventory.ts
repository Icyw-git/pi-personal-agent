/**
 * 宿主启动快照的资源来源清单。
 *
 * 清单只描述配置文件与 Pi 项目资源中的声明，不探测连接、不读取 Skill
 * 正文、不访问凭据，也不声称资源已经运行。
 */

export const RESOURCE_INVENTORY_SOURCES = [
  "host_model_config",
  "host_private_model_config",
  "host_resource_config",
  "pi_project_config",
  "magpie_quota_snapshot",
] as const;
export type ResourceInventorySource =
  (typeof RESOURCE_INVENTORY_SOURCES)[number];

export const RESOURCE_INVENTORY_KINDS = [
  "model",
  "quota",
  "mcp_server",
  "skill",
] as const;
export type ResourceInventoryKind =
  (typeof RESOURCE_INVENTORY_KINDS)[number];

export const RESOURCE_INVENTORY_STATUSES = [
  "configured",
  "unavailable",
] as const;
export type ResourceInventoryStatus =
  (typeof RESOURCE_INVENTORY_STATUSES)[number];

export interface ResourceInventoryItem {
  readonly kind: ResourceInventoryKind;
  readonly lane: "public" | "private";
  readonly resource_id: string;
  readonly label: string;
  readonly source: ResourceInventorySource;
  readonly status: ResourceInventoryStatus;
  readonly version?: string | undefined;
  readonly project_server?: string | undefined;
  readonly provider?: string | undefined;
  readonly default_thinking_level?: string | undefined;
  readonly default?: boolean | undefined;
  readonly tool_count?: number | undefined;
  readonly file_count?: number | undefined;
  readonly reason?: string | undefined;
}

export interface ResourceInventoryView {
  /** 清单描述下一次宿主启动，不代表当前进程的运行态。 */
  readonly scope: "next_host_start";
  readonly items: readonly ResourceInventoryItem[];
  readonly counts: Readonly<{
    total: number;
    models: number;
    quota_sources: number;
    public_mcp: number;
    private_mcp: number;
    private_skills: number;
    unavailable: number;
  }>;
  readonly connection_probe: "none";
  readonly credential_values: "none";
  readonly private_data_read: "none";
  readonly network_access: "none";
  /** 已运行宿主不热加载这些资源；保存配置后需重启。 */
  readonly apply_changes: "host_restart";
}
