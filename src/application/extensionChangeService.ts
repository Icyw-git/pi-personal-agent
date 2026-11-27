/**
 * LATER-04：C 级人工变更审查台账。
 *
 * 只登记宿主声明的变更与只读审查意见：不构建、不部署、不启用、不改权限、
 * 不接触真实账户或凭据。手机只能预览，实际启用转本机单独处理。
 */

import { AppError } from "../contracts/errors.js";
import {
  extensionChangeDecisionInputSchema,
  extensionChangeRefSchema,
  extensionChangeSchema,
  extensionChangeStateSchema,
  type ExtensionChange,
  type ExtensionChangeDecisionResult,
  type ExtensionChangeDetail,
  type ExtensionChangeListView,
  type ExtensionChangeReviewView,
  type ExtensionChangeState,
  type ExtensionChangeSummary,
} from "../contracts/extensionChange.js";
import { parseInput } from "../contracts/schemas.js";
import {
  describeExtensionChangeReview,
  extensionChangeDigest,
  validateExtensionChangeDecision,
} from "../domain/extensionChange.js";
import {
  requireActor,
  requirePairedDeviceActor,
  runCommand,
  type ApplicationDeps,
} from "./support.js";

export class ExtensionChangeService {
  private changes = new Map<string, ExtensionChange>();
  private reviews = new Map<string, ExtensionChangeReviewView>();

  constructor(
    private readonly deps: ApplicationDeps,
    changes: unknown,
  ) {
    const parsed = parseInput(extensionChangeSchema.array(), changes);
    if (parsed.length > 64) {
      throw new AppError("invalid_request", "C 级变更条目过多");
    }
    for (const change of parsed) {
      if (this.changes.has(change.change_id)) {
        throw new AppError("invalid_request", "C 级变更标识重复");
      }
      this.changes.set(change.change_id, Object.freeze({ ...change }));
    }
    this.load();
  }

  private load(): void {
    const stored = this.deps.store.read((tx) => tx.listExtensionChanges());
    for (const record of stored) {
      let state: ExtensionChangeState;
      try {
        state = parseInput(extensionChangeStateSchema, JSON.parse(record));
      } catch {
        throw new AppError("internal_error", "C 级变更记录无效");
      }
      const change = this.changes.get(state.change.change_id);
      if (
        change === undefined ||
        extensionChangeDigest(change) !== extensionChangeDigest(state.change)
      ) {
        throw new AppError("internal_error", "C 级变更记录与声明不一致");
      }
      if (state.review === undefined) {
        continue;
      }
      if (this.reviews.has(change.change_id)) {
        throw new AppError("internal_error", "C 级变更审查记录重复");
      }
      if (state.review.change_digest !== extensionChangeDigest(change)) {
        throw new AppError("internal_error", "C 级变更审查记录无效");
      }
      // 加载期必须重跑决定自洽校验：否则被篡改的记录可以“批准但带拒绝原因”
      // 或“拒绝但无原因”，绕过写入期的规则。
      if (
        !validateExtensionChangeDecision(change, {
          change_id: change.change_id,
          expected_change_digest: state.review.change_digest,
          decision: state.review.decision,
          ...(state.review.reason === undefined
            ? {}
            : { reason: state.review.reason }),
        }).ok
      ) {
        throw new AppError("internal_error", "C 级变更审查决定不自洽");
      }
      this.reviews.set(
        change.change_id,
        describeExtensionChangeReview(
          state.review.decision,
          state.review.reason,
          state.review.decided_by,
          state.review.decided_at,
        ),
      );
    }
  }

  private persist(reviews: ReadonlyMap<string, ExtensionChangeReviewView>): void {
    const rows = [...this.changes.values()].map((change) => {
      const review = reviews.get(change.change_id);
      const state: ExtensionChangeState = {
        change,
        ...(review === undefined
          ? {}
          : {
              review: {
                change_digest: extensionChangeDigest(change),
                decision: review.status === "none" ? "reject" : review.status,
                ...(review.reason === undefined
                  ? {}
                  : { reason: review.reason }),
                decided_by: review.decided_by ?? "unknown",
                decided_at: review.decided_at ?? this.deps.clock.now(),
              },
            }),
      };
      return { changeId: change.change_id, json: JSON.stringify(state) };
    });
    this.deps.store.transaction((tx) => {
      for (const row of rows) {
        tx.saveExtensionChange(
          row.changeId,
          row.json,
          this.deps.clock.now(),
        );
      }
    });
  }

  /** 本机记录审查决定；批准只表示转人工部署。 */
  decide(actor: unknown, input: unknown): ExtensionChangeDecisionResult {
    const verified = requireActor(actor);
    const parsed = parseInput(extensionChangeDecisionInputSchema, input);
    return runCommand(this.deps, "decideExtensionChange", () => {
      const change = this.changes.get(parsed.change_id);
      if (change === undefined) {
        return Object.freeze({
          outcome: "rejected" as const,
          change_id: parsed.change_id,
          reason: "change_not_found" as const,
        });
      }
      const validation = validateExtensionChangeDecision(change, parsed);
      if (!validation.ok) {
        if (validation.reason === "change_digest_mismatch") {
          return Object.freeze({
            outcome: "rejected" as const,
            change_id: parsed.change_id,
            reason: "change_digest_mismatch" as const,
          });
        }
        // 批准不得附带拒绝原因；拒绝/需补充必须给固定原因。
        throw new AppError("invalid_request", "C 级变更审查决定不自洽");
      }
      if (this.reviews.has(change.change_id)) {
        return Object.freeze({
          outcome: "rejected" as const,
          change_id: parsed.change_id,
          reason: "already_decided" as const,
        });
      }
      const decidedAt = this.deps.clock.now();
      const review = describeExtensionChangeReview(
        parsed.decision,
        parsed.reason,
        verified.actor_id,
        decidedAt,
      );
      const next = new Map(this.reviews);
      next.set(change.change_id, review);
      this.persist(next);
      this.reviews = next;
      return Object.freeze({
        outcome: "recorded" as const,
        change_id: change.change_id,
        change_digest: extensionChangeDigest(change),
        decision: parsed.decision,
        ...(parsed.reason === undefined ? {} : { reason: parsed.reason }),
        decided_by: verified.actor_id,
        decided_at: decidedAt,
        deploy: "manual_required" as const,
        grants: "none" as const,
        execution: "not_run" as const,
        synthetic: true as const,
      });
    });
  }

  /** 只读列表：不含差异正文或逐条路径。 */
  list(actor: unknown): ExtensionChangeListView {
    requireActor(actor);
    return this.listView();
  }

  /** 已配对手机只读预览；手机不能批准或部署。 */
  listForDevice(actor: unknown): ExtensionChangeListView {
    requirePairedDeviceActor(actor);
    return this.listView();
  }

  private listView(): ExtensionChangeListView {
    return runCommand(this.deps, "listExtensionChanges", () => {
      const changes: ExtensionChangeSummary[] = [...this.changes.values()]
        .sort((left, right) => left.change_id.localeCompare(right.change_id))
        .map((change) => this.summary(change));
      return Object.freeze({
        changes: Object.freeze(changes),
        total: changes.length,
        approved_for_manual_deploy: changes.filter(
          (change) => change.decision_status === "approve_for_manual_deploy",
        ).length,
        rejected: changes.filter(
          (change) => change.decision_status === "reject",
        ).length,
        needs_more_info: changes.filter(
          (change) => change.decision_status === "needs_more_info",
        ).length,
        pending: changes.filter((change) => change.decision_status === "none")
          .length,
        approval_surface: "local_only" as const,
        real_execution: "not_run" as const,
        synthetic: true as const,
      });
    });
  }

  private summary(change: ExtensionChange): ExtensionChangeSummary {
    const review = this.reviews.get(change.change_id);
    return Object.freeze({
      change_id: change.change_id,
      change_digest: extensionChangeDigest(change),
      kind: change.kind,
      title: change.title,
      item_count: change.items.length,
      capabilities: Object.freeze([...change.capabilities]),
      requires_host_restart: change.requires_host_restart,
      requires_migration: change.requires_migration,
      requested_at: change.requested_at,
      decision_status: review?.status ?? ("none" as const),
      ...(review?.decided_at === undefined
        ? {}
        : { decided_at: review.decided_at }),
      deploy: "manual_required" as const,
      grants: "none" as const,
    });
  }

  /** 本机审查包：逐条变更路径与操作，不含差异正文。 */
  review(actor: unknown, input: unknown): ExtensionChangeDetail {
    requireActor(actor);
    return this.reviewParsed(input);
  }

  /** 已配对手机只读审查包；不能批准或部署。 */
  reviewForDevice(actor: unknown, input: unknown): ExtensionChangeDetail {
    requirePairedDeviceActor(actor);
    return this.reviewParsed(input);
  }

  private reviewParsed(input: unknown): ExtensionChangeDetail {
    const parsed = parseInput(extensionChangeRefSchema, input);
    return runCommand(this.deps, "getExtensionChangeReview", () => {
      const change = this.changes.get(parsed.change_id);
      if (change === undefined) {
        throw new AppError("precondition_failed", "C 级变更不存在");
      }
      const review =
        this.reviews.get(change.change_id) ??
        describeExtensionChangeReview("none");
      return Object.freeze({
        change_id: change.change_id,
        change_digest: extensionChangeDigest(change),
        kind: change.kind,
        title: change.title,
        diff_digest: change.diff_digest,
        build_input_digest: change.build_input_digest,
        rollback_digest: change.rollback_digest,
        items: Object.freeze(
          change.items.map((item) =>
            Object.freeze({ path: item.path, operation: item.operation }),
          ),
        ),
        capabilities: Object.freeze([...change.capabilities]),
        requires_host_restart: change.requires_host_restart,
        requires_migration: change.requires_migration,
        requested_at: change.requested_at,
        review,
        deploy: "manual_required" as const,
        grants: "none" as const,
        real_execution: "not_run" as const,
        synthetic: true as const,
      });
    });
  }
}
