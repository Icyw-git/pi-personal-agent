/**
 * E1-f-1：离线 MCP / Skill 目录。
 *
 * 构造时只接受宿主显式提供的候选清单，完成结构校验与跨字段范围复核后冻结；
 * 没有目录扫描、自动发现、启动、文件读取或脚本执行入口。
 * 同一 `kind + resource_id + version` 只能登记一次，避免静默替换实现。
 */

import { AppError } from "../contracts/errors.js";
import {
  resourceCatalogEntrySchema,
  type CatalogResourceSummary,
  type McpRuntimeDescriptor,
  type ResourceCatalogEntry,
  type ResourceKind,
  type ResourceVersionChange,
  type ResourceVersionDiff,
  type SkillRuntimeDescriptor,
} from "../contracts/resources.js";
import { parseInput } from "../contracts/schemas.js";

type FrozenMcpEntry = Readonly<
  Omit<
    Extract<ResourceCatalogEntry, { kind: "mcp_server" }>,
    "command" | "tools" | "data_categories" | "env_keys"
  >
> & {
  readonly command?:
    | Readonly<{ absolute_path: string; args: readonly string[] }>
    | undefined;
  readonly tools: readonly string[];
  readonly data_categories: readonly string[];
  readonly env_keys: readonly string[];
};

type FrozenSkillEntry = Readonly<
  Omit<Extract<ResourceCatalogEntry, { kind: "skill" }>, "files" | "dependencies">
> & {
  readonly files: readonly Readonly<{
    path: string;
    byte_length: number;
    digest_sha256: string;
  }>[];
  readonly dependencies: readonly string[];
};

type FrozenResourceEntry = FrozenMcpEntry | FrozenSkillEntry;

function invalid(field: string): never {
  throw new AppError(
    "invalid_request",
    "资源目录项不符合范围要求",
    "none",
    [field],
  );
}

function hasDuplicates(values: readonly string[]): boolean {
  return new Set(values).size !== values.length;
}

function assertMcpScope(entry: Extract<ResourceCatalogEntry, { kind: "mcp_server" }>): void {
  if (entry.transport === "stdio") {
    if (entry.command === undefined || entry.origin !== undefined) {
      invalid("transport");
    }
  } else if (entry.origin === undefined || entry.command !== undefined) {
    invalid("transport");
  }
  if (hasDuplicates(entry.tools)) {
    invalid("tools");
  }
  if (hasDuplicates(entry.data_categories)) {
    invalid("data_categories");
  }
  if (hasDuplicates(entry.env_keys ?? [])) {
    invalid("env_keys");
  }
}

function assertSkillScope(entry: Extract<ResourceCatalogEntry, { kind: "skill" }>): void {
  const paths = entry.files.map((file) => file.path);
  if (hasDuplicates(paths)) {
    invalid("files");
  }
  const totalBytes = entry.files.reduce((sum, file) => sum + file.byte_length, 0);
  if (totalBytes > entry.max_content_bytes) {
    invalid("max_content_bytes");
  }
  if (hasDuplicates(entry.dependencies)) {
    invalid("dependencies");
  }
  if (entry.dependencies.includes(entry.resource_id)) {
    invalid("dependencies");
  }
}

function freezeEntry(entry: ResourceCatalogEntry): FrozenResourceEntry {
  if (entry.kind === "mcp_server") {
    return Object.freeze({
      ...entry,
      ...(entry.command === undefined
        ? {}
        : {
            command: Object.freeze({
              ...entry.command,
              args: Object.freeze([...entry.command.args]),
            }),
          }),
      tools: Object.freeze([...entry.tools]),
      data_categories: Object.freeze([...entry.data_categories]),
      env_keys: Object.freeze([...(entry.env_keys ?? [])]),
    });
  }
  return Object.freeze({
    ...entry,
    files: Object.freeze(entry.files.map((file) => Object.freeze({ ...file }))),
    dependencies: Object.freeze([...entry.dependencies]),
  });
}

function summarize(entry: FrozenResourceEntry): CatalogResourceSummary {
  if (entry.kind === "mcp_server") {
    return Object.freeze({
      kind: entry.kind,
      resource_id: entry.resource_id,
      version: entry.version,
      lane: entry.lane,
      review_state: "unreviewed" as const,
      content_digest: entry.content_digest,
      transport: entry.transport,
      protocol_version: entry.protocol_version,
      tool_count: entry.tools.length,
    });
  }
  return Object.freeze({
    kind: entry.kind,
    resource_id: entry.resource_id,
    version: entry.version,
    lane: entry.lane,
    review_state: "unreviewed" as const,
    content_digest: entry.content_digest,
    file_count: entry.files.length,
    total_bytes: entry.files.reduce((sum, file) => sum + file.byte_length, 0),
  });
}

function compareSummary(left: CatalogResourceSummary, right: CatalogResourceSummary): number {
  if (left.kind !== right.kind) {
    return left.kind < right.kind ? -1 : 1;
  }
  if (left.resource_id !== right.resource_id) {
    return left.resource_id < right.resource_id ? -1 : 1;
  }
  if (left.version !== right.version) {
    return left.version < right.version ? -1 : 1;
  }
  return 0;
}

function catalogKey(entry: {
  readonly kind: ResourceCatalogEntry["kind"];
  readonly resource_id: string;
  readonly version: string;
}): string {
  return `${entry.kind}\u0000${entry.resource_id}\u0000${entry.version}`;
}

function stringDiff(
  from: readonly string[],
  to: readonly string[],
): { readonly added: readonly string[]; readonly removed: readonly string[] } {
  const fromSet = new Set(from);
  const toSet = new Set(to);
  return Object.freeze({
    added: Object.freeze(to.filter((value) => !fromSet.has(value))),
    removed: Object.freeze(from.filter((value) => !toSet.has(value))),
  });
}

function commandChanged(from: FrozenMcpEntry, to: FrozenMcpEntry): boolean {
  if (from.command === undefined || to.command === undefined) {
    return from.command !== undefined || to.command !== undefined;
  }
  return (
    from.command.absolute_path !== to.command.absolute_path ||
    from.command.args.length !== to.command.args.length ||
    from.command.args.some((arg, index) => arg !== to.command?.args[index])
  );
}

function diffMcp(
  from: FrozenMcpEntry,
  to: FrozenMcpEntry,
): readonly ResourceVersionChange[] {
  const changes: ResourceVersionChange[] = [];
  if (from.content_digest !== to.content_digest) {
    changes.push({
      code: "content_digest_changed",
      from: from.content_digest,
      to: to.content_digest,
    });
  }
  if (from.transport !== to.transport) {
    changes.push({ code: "transport_changed", from: from.transport, to: to.transport });
  }
  if (from.protocol_version !== to.protocol_version) {
    changes.push({
      code: "protocol_version_changed",
      from: from.protocol_version,
      to: to.protocol_version,
    });
  }
  if (commandChanged(from, to)) {
    changes.push({ code: "command_changed" });
  }
  if (from.origin !== to.origin) {
    changes.push({ code: "origin_changed" });
  }
  const tools = stringDiff(from.tools, to.tools);
  if (tools.added.length > 0 || tools.removed.length > 0) {
    changes.push({ code: "tools_changed", ...tools });
  }
  const environmentKeys = stringDiff(from.env_keys, to.env_keys);
  if (environmentKeys.added.length > 0 || environmentKeys.removed.length > 0) {
    changes.push({
      code: "env_keys_changed",
      added: environmentKeys.added.length,
      removed: environmentKeys.removed.length,
    });
  }
  const categories = stringDiff(from.data_categories, to.data_categories);
  if (categories.added.length > 0 || categories.removed.length > 0) {
    changes.push({ code: "data_categories_changed", ...categories });
  }
  if (from.timeout_ms !== to.timeout_ms) {
    changes.push({ code: "timeout_changed", from: from.timeout_ms, to: to.timeout_ms });
  }
  if (from.max_response_bytes !== to.max_response_bytes) {
    changes.push({
      code: "max_response_bytes_changed",
      from: from.max_response_bytes,
      to: to.max_response_bytes,
    });
  }
  return Object.freeze(changes);
}

function diffSkill(
  from: FrozenSkillEntry,
  to: FrozenSkillEntry,
): readonly ResourceVersionChange[] {
  const changes: ResourceVersionChange[] = [];
  if (from.content_digest !== to.content_digest) {
    changes.push({
      code: "content_digest_changed",
      from: from.content_digest,
      to: to.content_digest,
    });
  }
  if (from.lane !== to.lane) {
    changes.push({ code: "lane_changed", from: from.lane, to: to.lane });
  }
  if (from.purpose !== to.purpose) {
    changes.push({ code: "purpose_changed" });
  }
  const fromFiles = new Map(from.files.map((file) => [file.path, file]));
  const toFiles = new Map(to.files.map((file) => [file.path, file]));
  let added = 0;
  let modified = 0;
  for (const [path, file] of toFiles) {
    const previous = fromFiles.get(path);
    if (previous === undefined) {
      added += 1;
    } else if (
      previous.byte_length !== file.byte_length ||
      previous.digest_sha256 !== file.digest_sha256
    ) {
      modified += 1;
    }
  }
  let removed = 0;
  for (const path of fromFiles.keys()) {
    if (!toFiles.has(path)) {
      removed += 1;
    }
  }
  if (added > 0 || removed > 0 || modified > 0) {
    changes.push({ code: "files_changed", added, removed, modified });
  }
  const dependencies = stringDiff(from.dependencies, to.dependencies);
  if (dependencies.added.length > 0 || dependencies.removed.length > 0) {
    changes.push({
      code: "dependencies_changed",
      added: dependencies.added.length,
      removed: dependencies.removed.length,
    });
  }
  if (from.max_content_bytes !== to.max_content_bytes) {
    changes.push({
      code: "max_content_bytes_changed",
      from: from.max_content_bytes,
      to: to.max_content_bytes,
    });
  }
  return Object.freeze(changes);
}

export class ResourceCatalog {
  private readonly entries = new Map<string, FrozenResourceEntry>();

  constructor(candidates: readonly unknown[] = []) {
    for (const candidate of candidates) {
      const entry = parseInput(resourceCatalogEntrySchema, candidate);
      if (entry.kind === "mcp_server") {
        assertMcpScope(entry);
      } else {
        assertSkillScope(entry);
      }
      const key = catalogKey(entry);
      if (this.entries.has(key)) {
        throw new AppError("precondition_failed", "资源标识重复");
      }
      this.entries.set(key, freezeEntry(entry));
    }
  }

  list(): readonly CatalogResourceSummary[] {
    return Object.freeze(
      [...this.entries.values()].map(summarize).sort(compareSummary),
    );
  }

  /** 运行时描述符：只暴露 lane、工具白名单、超时/响应上限，不含命令或 origin。 */
  findMcp(resource_id: string, version: string): McpRuntimeDescriptor | undefined {
    const entry = this.entries.get(
      catalogKey({ kind: "mcp_server", resource_id, version }),
    );
    if (entry === undefined || entry.kind !== "mcp_server") {
      return undefined;
    }
    return Object.freeze({
      resource_id: entry.resource_id,
      version: entry.version,
      lane: entry.lane,
      content_digest: entry.content_digest,
      tools: entry.tools,
      env_keys: entry.env_keys,
      timeout_ms: entry.timeout_ms,
      max_response_bytes: entry.max_response_bytes,
    });
  }

  /** 运行时描述符：只暴露用途与逐文件摘要/长度，不含来源或依赖。 */
  findSkill(resource_id: string, version: string): SkillRuntimeDescriptor | undefined {
    const entry = this.entries.get(
      catalogKey({ kind: "skill", resource_id, version }),
    );
    if (entry === undefined || entry.kind !== "skill") {
      return undefined;
    }
    return Object.freeze({
      resource_id: entry.resource_id,
      version: entry.version,
      lane: entry.lane,
      content_digest: entry.content_digest,
      purpose: entry.purpose,
      files: entry.files,
    });
  }

  /**
   * NEXT-10：只读 private Skill 目录描述符。
   *
   * 仅当同一 `kind + resource_id + version` 已登记且 `lane="private"` 时返回；
   * 不返回来源、依赖或任何文件内容，也不代表允许加载。
   */
  findPrivateSkill(
    resource_id: string,
    version: string,
  ):
    | {
        readonly resource_id: string;
        readonly version: string;
        readonly content_digest: string;
        readonly purpose: string;
        readonly files: readonly Readonly<{
          path: string;
          byte_length: number;
          digest_sha256: string;
        }>[];
        readonly max_content_bytes: number;
      }
    | undefined {
    const entry = this.entries.get(
      catalogKey({ kind: "skill", resource_id, version }),
    );
    if (
      entry === undefined ||
      entry.kind !== "skill" ||
      entry.lane !== "private"
    ) {
      return undefined;
    }
    return Object.freeze({
      resource_id: entry.resource_id,
      version: entry.version,
      content_digest: entry.content_digest,
      purpose: entry.purpose,
      files: entry.files,
      max_content_bytes: entry.max_content_bytes,
    });
  }

  /**
   * E1-f-3：比较同一资源的两个已登记版本。
   *
   * 只读、无副作用；命令/origin/用途正文/文件路径/依赖标识不进入结果。
   * 差异存在只表示需要重新审查，不表示任何版本已获准启用。
   */
  diff(
    kind: ResourceKind,
    resource_id: string,
    fromVersion: string,
    toVersion: string,
  ): ResourceVersionDiff {
    if (fromVersion === toVersion) {
      throw new AppError(
        "invalid_request",
        "需要两个不同的版本",
        "none",
        ["to_version"],
      );
    }
    const from = this.entries.get(
      catalogKey({ kind, resource_id, version: fromVersion }),
    );
    const to = this.entries.get(
      catalogKey({ kind, resource_id, version: toVersion }),
    );
    if (from === undefined || to === undefined) {
      throw new AppError("precondition_failed", "资源版本未登记");
    }
    let changes: readonly ResourceVersionChange[];
    if (kind === "mcp_server") {
      if (from.kind !== "mcp_server" || to.kind !== "mcp_server") {
        throw new AppError("precondition_failed", "资源版本未登记");
      }
      changes = diffMcp(from, to);
    } else {
      if (from.kind !== "skill" || to.kind !== "skill") {
        throw new AppError("precondition_failed", "资源版本未登记");
      }
      changes = diffSkill(from, to);
    }
    return Object.freeze({
      kind,
      resource_id,
      from_version: fromVersion,
      to_version: toVersion,
      content_changed: from.content_digest !== to.content_digest,
      review_required: changes.length > 0,
      changes,
    });
  }
}
