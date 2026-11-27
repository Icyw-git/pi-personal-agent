/**
 * LATER-04 / S1-c 后续：B 级扩展逐项验收的离线台账。
 *
 * 只保存宿主声明的验收记录与只读就绪结论；不构建、不运行、不启动进程、
 * 不探测网络、不读凭据。C 级一律转宿主审查，手机只能查看与退回。
 */

import { AppError } from "../contracts/errors.js";
import {
  extensionAcceptanceRefSchema,
  extensionAcceptanceSchema,
  extensionAcceptanceStateSchema,
  type ExtensionAcceptance,
  type ExtensionAcceptanceListView,
  type ExtensionAcceptanceRegistration,
  type ExtensionAcceptanceState,
  type ExtensionAcceptanceTarget,
  type ExtensionAcceptanceView,
} from "../contracts/extensionAcceptance.js";
import { parseInput } from "../contracts/schemas.js";
import {
  acceptExtension,
  describeExtensionAcceptance,
  validateExtensionAcceptance,
} from "../domain/extensionAcceptance.js";
import {
  requireActor,
  requirePairedDeviceActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

interface StoredExtensionAcceptance {
  readonly state: ExtensionAcceptanceState;
  readonly json: string;
}

function matchingAcceptance(
  target: ExtensionAcceptanceTarget,
  state: ExtensionAcceptanceState | undefined,
): ExtensionAcceptance | undefined {
  if (
    state?.target.level === target.level &&
    state.target.artifact_id === target.artifact_id &&
    state.target.artifact_digest === target.artifact_digest
  ) {
    return state.acceptance;
  }
  return undefined;
}

export class ExtensionAcceptanceService {
  private readonly targets: ReadonlyMap<string, ExtensionAcceptanceTarget>;
  private readonly stored: Map<string, StoredExtensionAcceptance>;

  constructor(
    private readonly deps: ApplicationDeps,
    targets: unknown,
  ) {
    const parsed = parseInput(
      extensionAcceptanceStateSchema.pick({ target: true }).array(),
      targets,
    );
    const map = new Map<string, ExtensionAcceptanceTarget>();
    for (const entry of parsed) {
      const target = entry.target;
      if (map.has(target.slot_id)) {
        throw new AppError("invalid_request", "扩展验收槽位重复登记");
      }
      map.set(target.slot_id, Object.freeze({ ...target }));
    }
    this.targets = map;
    this.stored = this.deps.store.read((tx) => this.load(tx.listExtensionAcceptances()));
  }

  private load(rows: readonly string[]): Map<string, StoredExtensionAcceptance> {
    const stored = new Map<string, StoredExtensionAcceptance>();
    for (const json of rows) {
      let state: ExtensionAcceptanceState;
      try {
        state = parseInput(extensionAcceptanceStateSchema, JSON.parse(json));
      } catch {
        throw new AppError("internal_error", "扩展验收记录无效");
      }
      if (!this.targets.has(state.target.slot_id)) {
        throw new AppError("internal_error", "扩展验收记录与登记不一致");
      }
      if (stored.has(state.target.slot_id)) {
        throw new AppError("internal_error", "扩展验收记录重复");
      }
      // 换版后仍用原绑定目标校验持久证据；当前目标只决定就绪视图。
      if (
        state.acceptance !== undefined &&
        !validateExtensionAcceptance(state.target, state.acceptance).ok
      ) {
        throw new AppError("internal_error", "扩展验收记录未通过校验");
      }
      stored.set(state.target.slot_id, { state, json });
    }
    return stored;
  }

  private targetOf(slotId: string): ExtensionAcceptanceTarget {
    const target = this.targets.get(slotId);
    if (target === undefined) {
      throw new AppError("precondition_failed", "扩展验收槽位未登记");
    }
    return target;
  }

  /** 记录一份 B 级验收；只到“可进入本机启用审查”，不启用、不激活。 */
  record(actor: unknown, input: unknown): ExtensionAcceptanceRegistration {
    requireActor(actor);
    const acceptance = parseInput(extensionAcceptanceSchema, input);
    return runCommand(this.deps, "recordExtensionAcceptance", () => {
      const target = this.targetOf(acceptance.slot_id);
      const result = acceptExtension(target, acceptance);
      if (result.outcome === "rejected") {
        return result;
      }
      const state = { target, acceptance };
      const json = JSON.stringify(state);
      this.deps.store.transaction((tx) => {
        const current = this.load(tx.listExtensionAcceptances()).get(target.slot_id);
        if (matchingAcceptance(target, current?.state) !== undefined) {
          throw new AppError("precondition_failed", "该槽位已有验收记录");
        }
        // 只替换本实例已核对的槽位记录，避免旧实例覆盖并发登记的新验收。
        if (current?.json !== this.stored.get(target.slot_id)?.json) {
          throw new AppError("revision_conflict", "扩展验收记录已变更");
        }
        tx.saveExtensionAcceptance(target.slot_id, json, this.deps.clock.now());
      });
      this.stored.set(target.slot_id, { state, json });
      return result;
    });
  }

  private describe(target: ExtensionAcceptanceTarget): ExtensionAcceptanceView {
    return describeExtensionAcceptance(
      target,
      matchingAcceptance(target, this.stored.get(target.slot_id)?.state),
    );
  }

  /** 只读列表：只给边界、权限与 blocker，不给证据摘要或工件正文。 */
  list(actor: unknown): ExtensionAcceptanceListView {
    requireActor(actor);
    return this.listView();
  }

  /** 已配对手机只读；手机不能记录验收或自授扩权。 */
  listForDevice(actor: unknown): ExtensionAcceptanceListView {
    requirePairedDeviceActor(actor);
    return this.listView();
  }

  private listView(): ExtensionAcceptanceListView {
    return runCommand(this.deps, "listExtensionAcceptances", () => {
      const slots: ExtensionAcceptanceView[] = [...this.targets.keys()]
        .sort()
        .map((slotId) => this.describe(this.targetOrThrow(slotId)));
      return Object.freeze({
        slots: Object.freeze(slots),
        ready: slots.filter((slot) => slot.ready).length,
        pending: slots.filter(
          (slot) => slot.level === "B" && !slot.ready,
        ).length,
        requires_host_review: slots.filter(
          (slot) => slot.level === "C",
        ).length,
        real_execution: "not_run" as const,
        synthetic: true as const,
      });
    });
  }

  private targetOrThrow(slotId: string): ExtensionAcceptanceTarget {
    const target = this.targets.get(slotId);
    if (target === undefined) {
      throw new AppError("internal_error", "扩展验收槽位缺失");
    }
    return target;
  }

  /**
   * 供激活台账使用的窄查询：只有该槽位 B 级验收就绪且工件摘要一致才为 true。
   *
   * 只读已登记验收，不触发评估、不构建、不运行；未登记槽位返回 false。
   */
  isReadyForArtifact(slotId: string, artifactDigest: string): boolean {
    const target = this.targets.get(slotId);
    if (target === undefined) {
      return false;
    }
    if (target.level !== "B" || target.artifact_digest !== artifactDigest) {
      return false;
    }
    return this.describe(target).ready;
  }

  /** 单槽位只读视图；未登记 `precondition_failed`。 */
  get(actor: unknown, input: unknown): ExtensionAcceptanceView {
    requireActor(actor);
    const parsed = parseInput(extensionAcceptanceRefSchema, input);
    return runCommand(this.deps, "listExtensionAcceptances", () =>
      this.describe(this.targetOf(parsed.slot_id)),
    );
  }
}
