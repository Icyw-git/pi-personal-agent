/**
 * NEXT-10：private Skill 快照的纯规则。
 *
 * 聚合摘要把文件清单（路径、字节数、SHA-256）按固定顺序绑定为
 * `content_digest`；核验按固定顺序检查重复、缺失、长度、摘要、总量与多余
 * 文件，只返回稳定拒绝原因，不保留或输出文件内容。
 */

import { createHash } from "node:crypto";
import type { PrivateSkillRejectionReason } from "../contracts/privateSkill.js";

export interface PrivateSkillManifestFile {
  readonly path: string;
  readonly byte_length: number;
  readonly digest_sha256: string;
}

export interface PrivateSkillTextFile {
  readonly path: string;
  readonly text: string;
}

/** 聚合摘要绑定的全部字段；用途或出口变化必须得到新的摘要。 */
export interface PrivateSkillSnapshotBinding {
  readonly purpose: string;
  readonly egress: {
    readonly model: string;
    readonly tool_results: string;
    readonly network: string;
    readonly external_write: string;
  };
  readonly files: readonly PrivateSkillManifestFile[];
  readonly max_content_bytes: number;
}

export type PrivateSkillFileCheck =
  | { readonly ok: true; readonly file_count: number; readonly total_bytes: number }
  | { readonly ok: false; readonly reason: PrivateSkillRejectionReason };

/**
 * 快照聚合摘要，绑定用途、出口、内容上限与文件清单。
 *
 * 规范形式固定为：
 * `[purpose, [egress.model, egress.tool_results, egress.network,
 *   egress.external_write], max_content_bytes,
 *   [[path, byte_length, digest], ...]]`
 * 的 JSON 序列化后取 SHA-256。宿主登记快照时必须用同一函数计算；服务
 * 构造期复核，避免清单与声明脱钩。
 */
export function privateSkillSnapshotDigest(
  snapshot: PrivateSkillSnapshotBinding,
): string {
  const parts = [
    snapshot.purpose,
    [
      snapshot.egress.model,
      snapshot.egress.tool_results,
      snapshot.egress.network,
      snapshot.egress.external_write,
    ],
    snapshot.max_content_bytes,
    snapshot.files.map((file) => [
      file.path,
      file.byte_length,
      file.digest_sha256,
    ]),
  ];
  return createHash("sha256")
    .update(JSON.stringify(parts), "utf8")
    .digest("hex");
}

/**
 * 检查来源文本是否精确匹配清单。
 *
 * 顺序固定：重复 → 缺失 → 长度 → 摘要 → 累计超限 → 多余。任一失败立即
 * 返回，不继续读取或比较后续内容。
 */
export function verifyPrivateSkillFiles(
  manifest: readonly PrivateSkillManifestFile[],
  files: readonly PrivateSkillTextFile[],
  maxContentBytes: number,
): PrivateSkillFileCheck {
  const byPath = new Map<string, PrivateSkillTextFile>();
  for (const file of files) {
    if (byPath.has(file.path)) {
      return { ok: false, reason: "duplicate_file" };
    }
    byPath.set(file.path, file);
  }

  const expected = new Set<string>();
  let totalBytes = 0;
  for (const file of manifest) {
    expected.add(file.path);
    const source = byPath.get(file.path);
    if (source === undefined) {
      return { ok: false, reason: "missing_file" };
    }
    const bytes = Buffer.from(source.text, "utf8");
    if (bytes.length !== file.byte_length) {
      return { ok: false, reason: "length_mismatch" };
    }
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== file.digest_sha256) {
      return { ok: false, reason: "digest_mismatch" };
    }
    totalBytes += bytes.length;
    if (totalBytes > maxContentBytes) {
      return { ok: false, reason: "content_too_large" };
    }
  }

  for (const path of byPath.keys()) {
    if (!expected.has(path)) {
      return { ok: false, reason: "unexpected_file" };
    }
  }

  return { ok: true, file_count: manifest.length, total_bytes: totalBytes };
}
