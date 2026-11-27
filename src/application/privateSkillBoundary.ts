/**
 * NEXT-10：private Skill 内容加载边界。
 *
 * 本服务只做三件事：展示固定出口的只读摘要、按调用方声明的用途核验一份
 * 已登记快照的字节、以及显式拒绝任何载入请求。它不读取真实目录、不导入
 * 桌面工具/配置/认证状态，也不把内容返回给调用方或写入日志；private
 * ResourceLoader 在所有路径上都保持为空。
 */

import { AppError, toAppError } from "../contracts/errors.js";
import {
  PRIVATE_SKILL_READ_TIMEOUT_MS,
  privateSkillLoadInputSchema,
  privateSkillSnapshotsSchema,
  privateSkillVerifyInputSchema,
  type PrivateSkillBoundaryView,
  type PrivateSkillRejectionReason,
  type PrivateSkillSnapshot,
  type PrivateSkillSnapshotSummary,
  type PrivateSkillVerifyResult,
} from "../contracts/privateSkill.js";
import { parseInput } from "../contracts/schemas.js";
import {
  privateSkillSnapshotDigest,
  verifyPrivateSkillFiles,
} from "../domain/privateSkill.js";
import {
  privateSkillSourceKey,
  type PrivateSkillBoundaryPorts,
  type PrivateSkillCatalogDescriptor,
} from "../ports/privateSkill.js";
import { InflightCallRegistry } from "./inflightCalls.js";
import {
  requireActor,
  runCommand,
  runCommandAsync,
  withTimeout,
  type ApplicationDeps,
} from "./support.js";

function rejected(
  snapshot: PrivateSkillSnapshot,
  reason: PrivateSkillRejectionReason,
): PrivateSkillVerifyResult {
  return Object.freeze({
    outcome: "rejected",
    resource_id: snapshot.resource_id,
    version: snapshot.version,
    reason,
  });
}

/** 快照与目录登记必须逐项一致；顺序与摘要绑定保持一致。 */
function snapshotDiffersFromCatalog(
  snapshot: PrivateSkillSnapshot,
  catalog: PrivateSkillCatalogDescriptor,
): boolean {
  if (
    snapshot.content_digest !== catalog.content_digest ||
    snapshot.purpose !== catalog.purpose ||
    snapshot.max_content_bytes !== catalog.max_content_bytes ||
    snapshot.files.length !== catalog.files.length
  ) {
    return true;
  }
  return snapshot.files.some((file, index) => {
    const expected = catalog.files[index];
    return (
      expected === undefined ||
      file.path !== expected.path ||
      file.byte_length !== expected.byte_length ||
      file.digest_sha256 !== expected.digest_sha256
    );
  });
}

export class PrivateSkillBoundaryService {
  private readonly deps: ApplicationDeps;
  private readonly snapshots: ReadonlyMap<string, PrivateSkillSnapshot>;
  private readonly ports: PrivateSkillBoundaryPorts;
  /** 仅在宿主注入目录时为真；视图只报告布尔值，不复制目录条目。 */
  private readonly catalogBound: boolean;
  /** 仅供测试与宿主按需收紧；缺省 10 秒，超时只表示本次未完成。 */
  private readonly timeoutMs: number;
  /** 每个快照同一时刻只允许一个核验；超时或取消都等到真正结算才释放。 */
  private readonly inflight = new InflightCallRegistry(1);

  constructor(
    deps: ApplicationDeps,
    snapshots: unknown,
    ports: PrivateSkillBoundaryPorts = {},
    timeoutMs: number = PRIVATE_SKILL_READ_TIMEOUT_MS,
  ) {
    if (
      !Number.isInteger(timeoutMs) ||
      timeoutMs < 100 ||
      timeoutMs > 120_000
    ) {
      throw new AppError("invalid_request", "private Skill 读取期限无效");
    }
    this.deps = deps;
    this.ports = ports;
    this.timeoutMs = timeoutMs;
    const catalog = ports.catalog;
    this.catalogBound = catalog !== undefined;
    const entries = parseInput(privateSkillSnapshotsSchema, snapshots);
    const byKey = new Map<string, PrivateSkillSnapshot>();
    for (const entry of entries) {
      const key = privateSkillSourceKey(entry.resource_id, entry.version);
      if (byKey.has(key)) {
        throw new AppError("invalid_request", "private Skill 快照重复登记");
      }
      if (privateSkillSnapshotDigest(entry) !== entry.content_digest) {
        throw new AppError(
          "invalid_request",
          "private Skill 快照摘要与文件清单不一致",
        );
      }
      if (catalog !== undefined) {
        const registered = catalog.findPrivateSkill(
          entry.resource_id,
          entry.version,
        );
        if (registered === undefined) {
          throw new AppError(
            "invalid_request",
            "private Skill 快照未登记为 private Skill",
          );
        }
        if (snapshotDiffersFromCatalog(entry, registered)) {
          throw new AppError(
            "invalid_request",
            "private Skill 快照与目录登记不一致",
          );
        }
      }
      byKey.set(key, Object.freeze(entry));
    }
    this.snapshots = byKey;
  }

  /**
   * 只读摘要：不读取来源、不返回路径、用途正文或内容。
   *
   * `loader` 恒为 `empty`，与本服务是否核验过快照无关。
   */
  describe(actor: unknown): PrivateSkillBoundaryView {
    requireActor(actor);
    const summaries: PrivateSkillSnapshotSummary[] = [
      ...this.snapshots.values(),
    ]
      .sort(
        (left, right) =>
          left.resource_id.localeCompare(right.resource_id) ||
          left.version.localeCompare(right.version),
      )
      .map((snapshot) =>
        Object.freeze({
          resource_id: snapshot.resource_id,
          version: snapshot.version,
          file_count: snapshot.files.length,
          total_bytes: snapshot.files.reduce(
            (sum, file) => sum + file.byte_length,
            0,
          ),
          purpose_pinned: true as const,
          egress: "local_only" as const,
        }),
      );
    return Object.freeze({
      configured: summaries.length > 0,
      loader: "empty" as const,
      secret_import: "none" as const,
      desktop_discovery: "none" as const,
      catalog_bound: this.catalogBound,
      snapshot_count: summaries.length,
      snapshots: Object.freeze(summaries),
    });
  }

  /**
   * 按声明的用途核验一份快照的字节。
   *
   * 用途不符在来源读取前返回 `purpose_mismatch`；未装配来源为
   * `connector_unavailable`。成功只返回计数，内容不出本方法。
   */
  async verify(actor: unknown, input: unknown): Promise<PrivateSkillVerifyResult> {
    requireActor(actor);
    const parsed = parseInput(privateSkillVerifyInputSchema, input);
    const key = privateSkillSourceKey(parsed.resource_id, parsed.version);
    const snapshot = this.snapshots.get(key);
    if (snapshot === undefined) {
      throw new AppError("precondition_failed", "private Skill 快照未登记");
    }
    return runCommandAsync(this.deps, "verifyPrivateSkillSnapshot", async () => {
      if (snapshot.purpose !== parsed.purpose) {
        return rejected(snapshot, "purpose_mismatch");
      }
      const source = this.ports.sources?.[key];
      if (source === undefined) {
        throw new AppError("connector_unavailable");
      }
      const call = this.inflight.begin(key);
      if (call === undefined) {
        throw new AppError(
          "precondition_failed",
          "该快照核验尚未收尾，请等待结算",
        );
      }
      let pending: Promise<readonly { readonly path: string; readonly text: string }[]>;
      try {
        pending = source.read(call.signal);
      } catch (error) {
        call.finish();
        throw error;
      }
      // 上层超时或取消都不释放名额：来源真正结算后才允许下一次核验。
      void pending.then(call.finish, call.finish);
      let files: readonly { readonly path: string; readonly text: string }[];
      try {
        files = await withTimeout(pending, this.timeoutMs);
      } catch (error) {
        const appError = toAppError(error);
        if (appError.code === "deadline_exceeded") {
          call.abort();
        }
        throw appError;
      }
      const check = verifyPrivateSkillFiles(
        snapshot.files,
        files,
        snapshot.max_content_bytes,
      );
      if (!check.ok) {
        return rejected(snapshot, check.reason);
      }
      return Object.freeze({
        outcome: "verified" as const,
        resource_id: snapshot.resource_id,
        version: snapshot.version,
        purpose_pinned: true as const,
        egress: "local_only" as const,
        file_count: check.file_count,
        total_bytes: check.total_bytes,
      });
    });
  }

  /**
   * 显式载入请求：当前边界下恒为 `forbidden`。
   *
   * 参数只做结构校验；不查找来源、不读取字节、不改 ResourceLoader。
   * 只有独立验证（真实来源、用途与出口）通过后才会另批开放。
   */
  requestLoad(actor: unknown, input: unknown): never {
    requireActor(actor);
    parseInput(privateSkillLoadInputSchema, input);
    return runCommand(this.deps, "requestPrivateSkillLoad", () => {
      throw new AppError("forbidden", "private ResourceLoader 保持空");
    });
  }
}
