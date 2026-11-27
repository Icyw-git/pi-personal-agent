/**
 * NEXT-10 切片 1 L0 演示：private Skill 快照与出口边界。
 *
 * 使用临时私有库、合成快照与内存文本源；不读取真实目录、不导入桌面工具、
 * 配置或认证状态。输出只含状态、计数与固定枚举，不打印路径、用途正文或
 * 文件内容；private ResourceLoader 始终为空。
 */

import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import { isAppError } from "../contracts/errors.js";
import { PrivateSkillBoundaryService } from "../application/privateSkillBoundary.js";
import { ResourceCatalog } from "../application/resourceCatalog.js";
import { privateSkillSnapshotDigest } from "../domain/privateSkill.js";
import { privateSkillSourceKey } from "../ports/privateSkill.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { JsonLineSafeLogger } from "../ports/logger.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "demo-next10-workbench",
  surface: "local_workbench",
  verified: true,
};

const RESOURCE_ID = "note.private";
const VERSION = "0.1.0";
const PURPOSE = "本地知识：演示边界";
const OTHER_PURPOSE = "本地知识：其他用途";
const FILES = [
  { path: "SKILL.md", text: "# 合成 private Skill\n仅用于离线演示。" },
  { path: "references/notes.md", text: "合成参考文本。" },
] as const;

class DemoClock {
  private readonly current: string;

  constructor(start: string) {
    this.current = start;
  }

  now(): string {
    return this.current;
  }
}

function sha256(text: string): string {
  return createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

async function blockedCode(action: () => Promise<unknown> | unknown): Promise<string> {
  try {
    await action();
    return "unexpected_success";
  } catch (error) {
    return isAppError(error) ? error.code : "internal_error";
  }
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-next10-"));
  const logger = new JsonLineSafeLogger({
    sink: (value) => process.stdout.write(`${value}\n`),
  });
  const clock = new DemoClock("2026-11-16T18:00:00.000Z");
  const store = openPrivateDomainStore({
    dataRoot: root,
    clock,
    logger,
    limits: DEFAULT_STORE_LIMITS,
  });
  try {
    const files = FILES.map((file) => ({
      path: file.path,
      byte_length: Buffer.byteLength(file.text, "utf8"),
      digest_sha256: sha256(file.text),
    }));
    const entry = {
      resource_id: RESOURCE_ID,
      version: VERSION,
      purpose: PURPOSE,
      egress: {
        model: "local_only" as const,
        tool_results: "local_only" as const,
        network: "none" as const,
        external_write: "none" as const,
      },
      files,
      max_content_bytes: 64 * 1024,
    };
    const snapshots = [
      { ...entry, content_digest: privateSkillSnapshotDigest(entry) },
    ];
    const catalog = new ResourceCatalog([
      {
        kind: "skill",
        resource_id: RESOURCE_ID,
        version: VERSION,
        source: "demo:next10",
        content_digest: snapshots[0]!.content_digest,
        lane: "private",
        purpose: PURPOSE,
        files,
        dependencies: [],
        max_content_bytes: 64 * 1024,
      },
    ]);
    let reads = 0;
    const service = new PrivateSkillBoundaryService(
      { store, clock, ids: new CryptoIdGenerator(), logger, limits: DEFAULT_STORE_LIMITS },
      snapshots,
      {
        sources: {
          [privateSkillSourceKey(RESOURCE_ID, VERSION)]: {
            read: async () => {
              reads += 1;
              return FILES.map((file) => ({ path: file.path, text: file.text }));
            },
          },
        },
        catalog,
      },
    );

    const view = service.describe(ACTOR);
    line(
      "boundary",
      [
        `snapshots=${view.snapshot_count}`,
        `catalog_bound=${view.catalog_bound}`,
        `loader=${view.loader}`,
        `secret_import=${view.secret_import}`,
        `desktop_discovery=${view.desktop_discovery}`,
      ].join(" "),
    );
    line(
      "summary",
      `files=${view.snapshots[0]?.file_count} bytes=${view.snapshots[0]?.total_bytes} egress=${view.snapshots[0]?.egress}`,
    );

    const wrongPurpose = await service.verify(ACTOR, {
      resource_id: RESOURCE_ID,
      version: VERSION,
      purpose: OTHER_PURPOSE,
    });
    line(
      "purpose_mismatch",
      `outcome=${wrongPurpose.outcome} reads=${reads}`,
    );

    const verified = await service.verify(ACTOR, {
      resource_id: RESOURCE_ID,
      version: VERSION,
      purpose: PURPOSE,
    });
    line(
      "verified",
      `outcome=${verified.outcome} files=${"file_count" in verified ? verified.file_count : 0} reads=${reads}`,
    );

    line(
      "load_forbidden",
      `${await blockedCode(() =>
        service.requestLoad(ACTOR, {
          resource_id: RESOURCE_ID,
          version: VERSION,
          purpose: PURPOSE,
        }),
      )} reads=${reads} loader=${service.describe(ACTOR).loader}`,
    );
    line(
      "effects",
      `model_calls=0 connector_calls=0 external_effects=none secret_import=none`,
    );
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  const code = isAppError(error) ? error.code : "internal_error";
  process.stderr.write(`next10_demo_failed: ${code}\n`);
  process.exitCode = 1;
});
