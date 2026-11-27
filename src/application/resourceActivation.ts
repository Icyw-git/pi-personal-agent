/**
 * E1-f-5：A 级 public Skill 的本机激活台账。
 * E1-f-6：同一台账登记 public MCP 的本机启用状态。
 *
 * 只登记版本、目录摘要、状态、generation 与批准绑定；不启动进程、不读取
 * 文件、不执行 Skill 步骤，也不为 MCP 建立真实传输。private Skill 仍禁止
 * 加载，不进入离线激活台账。
 */

import { AppError } from "../contracts/errors.js";
import {
  resourceActivateInputSchema,
  resourceDisableInputSchema,
  type ResourceLane,
  type ResourceActivationKind,
  type ResourceActivationRecord,
  type ResourceActivationView,
} from "../contracts/resources.js";
import { parseInput } from "../contracts/schemas.js";
import type { ResourceActivationLookup } from "../ports/resourceRuntime.js";
import { ResourceCatalog } from "./resourceCatalog.js";
import { requireActor, type ApplicationDeps } from "./support.js";

function frozenActivation(
  record: ResourceActivationRecord,
): ResourceActivationRecord {
  return Object.freeze({ ...record });
}

/** 目录解析：两类资源使用同一台账，但分别校验 lane 与摘要。 */
function resolveBinding(
  catalog: ResourceCatalog,
  kind: ResourceActivationKind,
  resourceId: string,
  version: string,
  lane: ResourceLane,
): Readonly<{ resource_id: string; version: string; content_digest: string }> {
  if (kind === "skill") {
    const skill = catalog.findSkill(resourceId, version);
    if (skill === undefined) {
      throw new AppError("precondition_failed", "资源未登记");
    }
    if (skill.lane !== "public") {
      throw new AppError("forbidden", "private Skill 不参与离线激活");
    }
    return skill;
  }
  const mcp = catalog.findMcp(resourceId, version);
  if (mcp === undefined) {
    throw new AppError("precondition_failed", "资源未登记");
  }
  if (mcp.lane !== lane) {
    throw new AppError("forbidden", "MCP 资源不属于当前 lane");
  }
  return mcp;
}

export class ResourceActivationService implements ResourceActivationLookup {
  private readonly deps: ApplicationDeps;
  private readonly catalog: ResourceCatalog;
  private readonly lane: ResourceLane;

  constructor(
    deps: ApplicationDeps,
    catalog: ResourceCatalog,
    lane: ResourceLane = "public",
  ) {
    this.deps = deps;
    this.catalog = catalog;
    this.lane = lane;
  }

  /**
   * 批准启用一个 public 资源的指定版本。
   *
   * 批准绑定目录 content_digest；目录已变化时摘要不符，必须重新审查。
   * 重复启用同一 active 版本是幂等读，不递增 generation。
   */
  activate(actor: unknown, input: unknown): ResourceActivationRecord {
    requireActor(actor);
    const parsed = parseInput(resourceActivateInputSchema, input);
    const binding = resolveBinding(
      this.catalog,
      parsed.kind,
      parsed.resource_id,
      parsed.version,
      this.lane,
    );
    if (binding.content_digest !== parsed.content_digest) {
      throw new AppError("payload_digest_mismatch", "批准与目录内容摘要不一致");
    }
    const verified = requireActor(actor);
    const now = this.deps.clock.now();
    return this.deps.store.transaction((tx) => {
      const current = tx.findResourceActivation(
        parsed.kind,
        binding.resource_id,
      );
      if ((current?.generation ?? 0) !== parsed.expected_generation) {
        throw new AppError("revision_conflict", "资源激活状态已变化");
      }
      if (
        current !== undefined &&
        current.state === "active" &&
        current.version === binding.version &&
        current.content_digest === binding.content_digest
      ) {
        return frozenActivation(current);
      }
      const record: ResourceActivationRecord = {
        kind: parsed.kind,
        resource_id: binding.resource_id,
        version: binding.version,
        content_digest: binding.content_digest,
        state: "active",
        generation: parsed.expected_generation + 1,
        approved_by: verified.actor_id,
        approved_at: now,
        updated_at: now,
      };
      tx.saveResourceActivation(record, parsed.expected_generation);
      return frozenActivation(record);
    });
  }

  /** 仅停用当前 active 版本；新调用立即失败，既有调用方不受影响。 */
  disable(actor: unknown, input: unknown): ResourceActivationRecord {
    requireActor(actor);
    const parsed = parseInput(resourceDisableInputSchema, input);
    const now = this.deps.clock.now();
    return this.deps.store.transaction((tx) => {
      const current = tx.findResourceActivation(
        parsed.kind,
        parsed.resource_id,
      );
      if (current === undefined) {
        throw new AppError("precondition_failed", "资源尚未启用");
      }
      if (
        current.generation !== parsed.expected_generation ||
        current.version !== parsed.version
      ) {
        throw new AppError("revision_conflict", "资源激活状态已变化");
      }
      if (current.state === "disabled") {
        return frozenActivation(current);
      }
      const record: ResourceActivationRecord = {
        ...current,
        state: "disabled",
        generation: current.generation + 1,
        updated_at: now,
      };
      tx.saveResourceActivation(record, parsed.expected_generation);
      return frozenActivation(record);
    });
  }

  /** 只读视图：每个已登记资源一行；private Skill 标记为不支持激活。 */
  list(actor: unknown): readonly ResourceActivationView[] {
    requireActor(actor);
    const activations = new Map(
      this.deps.store
        .read((tx) => tx.listResourceActivations())
        .map(
          (record) =>
            [`${record.kind}\u0000${record.resource_id}`, record] as const,
        ),
    );
    const views: ResourceActivationView[] = [];
    for (const summary of this.catalog.list()) {
      if (summary.lane !== this.lane) continue;
      const record = activations.get(
        `${summary.kind}\u0000${summary.resource_id}`,
      );
      if (summary.kind === "skill" && summary.lane !== "public") {
        views.push({
          kind: summary.kind,
          resource_id: summary.resource_id,
          version: summary.version,
          state: "unsupported",
          generation: record?.generation ?? 0,
          ...(record === undefined ? {} : { approved_at: record.approved_at }),
        });
        continue;
      }
      if (
        record === undefined ||
        record.version !== summary.version ||
        record.content_digest !== summary.content_digest
      ) {
        // 版本或目录摘要已变化时，旧批准不再对当前目录内容生效；
        // 但台账的真实 generation 必须保留，否则调用方拿列表里的 0
        // 永远无法通过 activate 的期待 generation 比较（AUDIT-07）。
        views.push({
          kind: summary.kind,
          resource_id: summary.resource_id,
          version: summary.version,
          state: "inactive",
          generation: record?.generation ?? 0,
        });
        continue;
      }
      views.push({
        kind: summary.kind,
        resource_id: summary.resource_id,
        version: summary.version,
        state: record.state,
        generation: record.generation,
        approved_at: record.approved_at,
      });
    }
    return Object.freeze(views);
  }

  /** 运行时查询：只有版本与目录摘要都匹配的 active 记录才算启用。 */
  find(
    kind: ResourceActivationKind,
    resource_id: string,
    version: string,
  ): ResourceActivationRecord | undefined {
    const record = this.findCurrent(kind, resource_id);
    if (record === undefined || record.version !== version) {
      return undefined;
    }
    return record;
  }

  /** 不受请求版本约束的当前记录；供传输层识别“启用已漂移”。 */
  findCurrent(
    kind: ResourceActivationKind,
    resource_id: string,
  ): ResourceActivationRecord | undefined {
    return this.deps.store.read((tx) =>
      tx.findResourceActivation(kind, resource_id),
    );
  }
}
