/**
 * S1 首轮任务（§9.3）：A 级声明式字段映射的离线解释器。
 *
 * 只登记宿主显式给出的映射并应用白名单变换：不执行表达式、不访问网络、
 * 不读取正文、不创建 Commitment 或任何业务表记录。
 */

import { AppError } from "../contracts/errors.js";
import {
  DECLARATIVE_MAX_DRAFT_CACHE,
  DECLARATIVE_MAX_MAPPINGS,
  declarativeApplyInputSchema,
  declarativeMappingRefSchema,
  declarativeMappingSchema,
  type DeclarativeApplyResult,
  type DeclarativeMapping,
  type DeclarativeMappingListView,
  type DeclarativeMappingView,
  type DeclarativeTargetField,
} from "../contracts/declarativeMapping.js";
import { parseInput } from "../contracts/schemas.js";
import { applyDeclarativeMapping } from "../domain/declarativeMapping.js";
import {
  requireActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

interface MappingState {
  readonly mapping: DeclarativeMapping;
  readonly drafts: Set<string>;
  duplicates: number;
  rejected: number;
  /** 去重缓存已达上限：后续新草稿不再收录，既有摘要仍保留。 */
  cacheFull?: boolean;
}

export class DeclarativeMappingService {
  private readonly states = new Map<string, MappingState>();

  constructor(
    private readonly deps: ApplicationDeps,
    mappings: unknown,
  ) {
    const parsed = parseInput(declarativeMappingSchema.array(), mappings);
    // AUDIT-44：构造期就应用已声明的 32 条上限，不静默截断。
    if (parsed.length > DECLARATIVE_MAX_MAPPINGS) {
      throw new AppError("invalid_request", "声明式映射数量超过上限");
    }
    for (const mapping of parsed) {
      if (this.states.has(mapping.mapping_id)) {
        throw new AppError("invalid_request", "声明式映射标识重复");
      }
      this.states.set(mapping.mapping_id, {
        mapping: Object.freeze({
          ...mapping,
          fields: Object.freeze(mapping.fields.map((field) => Object.freeze({ ...field }))),
        }),
        drafts: new Set<string>(),
        duplicates: 0,
        rejected: 0,
      });
    }
  }

  private stateOf(mappingId: string): MappingState {
    const state = this.states.get(mappingId);
    if (state === undefined) {
      throw new AppError("precondition_failed", "声明式映射未登记");
    }
    return state;
  }

  /** 应用一次映射：只产出候选草稿，不写业务表。 */
  apply(actor: unknown, input: unknown): DeclarativeApplyResult {
    requireActor(actor);
    const parsed = parseInput(declarativeApplyInputSchema, input);
    return runCommand(this.deps, "applyDeclarativeMapping", () => {
      const state = this.stateOf(parsed.mapping_id);
      const result = applyDeclarativeMapping(
        state.mapping,
        parsed,
        state.drafts,
      );
      if (result.outcome === "rejected") {
        if (result.reason === "duplicate_draft") {
          state.duplicates += 1;
        } else {
          state.rejected += 1;
        }
        return result;
      }
      // AUDIT-44：缓存有界。满额后不再收录新摘要，但保留既有摘要，
      // 避免淘汰后同一草稿被再次接受；计数已反映拒绝，不静默放行。
      if (state.drafts.size < DECLARATIVE_MAX_DRAFT_CACHE) {
        state.drafts.add(result.draft.draft_digest);
      } else {
        state.cacheFull = true;
      }
      return result;
    });
  }

  /** 只读列表：只含目标字段、草稿/重复/拒绝计数。 */
  list(actor: unknown): DeclarativeMappingListView {
    requireActor(actor);
    return runCommand(this.deps, "listDeclarativeMappings", () => {
      const mappings: DeclarativeMappingView[] = [...this.states.values()]
        .map((state) => this.view(state))
        .sort((left, right) =>
          left.mapping_id.localeCompare(right.mapping_id),
        );
      return Object.freeze({
        mappings: Object.freeze(mappings),
        total: mappings.length,
        drafts: mappings.reduce((total, item) => total + item.drafts, 0),
        duplicates: mappings.reduce((total, item) => total + item.duplicates, 0),
        rejected: mappings.reduce((total, item) => total + item.rejected, 0),
        business_writes: "none" as const,
        real_execution: "not_run" as const,
        synthetic: true as const,
      });
    });
  }

  /** 单条只读视图；未登记 `precondition_failed`。 */
  get(actor: unknown, input: unknown): DeclarativeMappingView {
    requireActor(actor);
    const parsed = parseInput(declarativeMappingRefSchema, input);
    return runCommand(this.deps, "listDeclarativeMappings", () =>
      this.view(this.stateOf(parsed.mapping_id)),
    );
  }

  private view(state: MappingState): DeclarativeMappingView {
    const targets: DeclarativeTargetField[] = state.mapping.fields.map(
      (field) => field.target,
    );
    return Object.freeze({
      mapping_id: state.mapping.mapping_id,
      channel: "synthetic" as const,
      model_egress: "none" as const,
      source_ref: state.mapping.source_ref,
      targets: Object.freeze(targets),
      drafts: state.drafts.size,
      duplicates: state.duplicates,
      rejected: state.rejected,
      draft_cache_full: state.cacheFull === true,
      grants: "none" as const,
    });
  }
}
