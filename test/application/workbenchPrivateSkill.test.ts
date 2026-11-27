/**
 * NEXT-10 切片 2：工作台 private Skill 边界入口。
 *
 * 只使用临时 SQLite、合成快照与内存文本源；不读取真实目录、不导入桌面
 * 工具/配置/认证状态，也不执行 Skill。工作表只显示计数与固定出口，
 * 校验也只返回计数或稳定拒绝原因。
 */

import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { PrivateSkillBoundaryService } from "../../src/application/privateSkillBoundary.js";
import { ResourceCatalog } from "../../src/application/resourceCatalog.js";
import { AppError } from "../../src/contracts/errors.js";
import { privateSkillSnapshotDigest } from "../../src/domain/privateSkill.js";
import {
  privateSkillSourceKey,
  type PrivateSkillContentSource,
  type PrivateSkillTextFile,
} from "../../src/ports/privateSkill.js";
import {
  createHarness,
  TEST_ACTOR,
  type Harness,
} from "../support/harness.js";

const RESOURCE_ID = "note.private";
const VERSION = "0.1.0";
const PURPOSE = "本地知识：工作台边界";
const OTHER_PURPOSE = "本地知识：其他用途";
const FILE_PATH = "references/CANARY-WORKBENCH-PRIVATE.md";
const BODY_CANARY = "CANARY-WORKBENCH-PRIVATE-BODY";
const FILE_ONE: PrivateSkillTextFile = {
  path: FILE_PATH,
  text: `${BODY_CANARY}-1`,
};

function sha256(text: string): string {
  return createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}

function manifest(files: readonly PrivateSkillTextFile[]) {
  return files.map((file) => ({
    path: file.path,
    byte_length: Buffer.byteLength(file.text, "utf8"),
    digest_sha256: sha256(file.text),
  }));
}

function snapshot(files: readonly PrivateSkillTextFile[]) {
  const base = {
    resource_id: RESOURCE_ID,
    version: VERSION,
    purpose: PURPOSE,
    egress: {
      model: "local_only" as const,
      tool_results: "local_only" as const,
      network: "none" as const,
      external_write: "none" as const,
    },
    files: manifest(files),
    max_content_bytes: 64 * 1024,
  };
  return { ...base, content_digest: privateSkillSnapshotDigest(base) };
}

class StaticSource implements PrivateSkillContentSource {
  calls = 0;

  constructor(private readonly files: readonly PrivateSkillTextFile[]) {}

  async read(): Promise<readonly PrivateSkillTextFile[]> {
    this.calls += 1;
    return this.files;
  }
}

function serviceFor(
  h: Harness,
  files: readonly PrivateSkillTextFile[],
  source: PrivateSkillContentSource,
  catalog?: ResourceCatalog,
): PrivateSkillBoundaryService {
  return new PrivateSkillBoundaryService(
    h.deps,
    [snapshot(files)],
    {
      sources: {
        [privateSkillSourceKey(RESOURCE_ID, VERSION)]: source,
      },
      ...(catalog === undefined ? {} : { catalog }),
    },
  );
}

function catalogFor(
  files: readonly PrivateSkillTextFile[],
): ResourceCatalog {
  return new ResourceCatalog([
    {
      kind: "skill",
      resource_id: RESOURCE_ID,
      version: VERSION,
      source: "test:catalog",
      content_digest: snapshot(files).content_digest,
      lane: "private",
      purpose: PURPOSE,
      files: manifest(files),
      dependencies: [],
      max_content_bytes: 64 * 1024,
    },
  ]);
}

function codeOf(action: () => unknown): string {
  try {
    action();
    return "unexpected_success";
  } catch (error) {
    return error instanceof AppError ? error.code : "internal_error";
  }
}

async function asyncCodeOf(action: () => Promise<unknown>): Promise<string> {
  try {
    await action();
    return "unexpected_success";
  } catch (error) {
    return error instanceof AppError ? error.code : "internal_error";
  }
}

function unlock(h: Harness): void {
  h.workbench.workbench.openSession(h.actor, {
    code: h.workbenchOptions.unlockCode,
  });
}

describe("工作台 private Skill 边界", () => {
  let harness: Harness | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
  });

  it("未装配时失败关闭，不伪造快照", async () => {
    harness = createHarness();
    const h = harness;
    expect(
      codeOf(() => h.workbench.workbench.getPrivateSkillBoundary(TEST_ACTOR)),
    ).toBe("unauthenticated");

    unlock(h);
    const view = h.workbench.workbench.getPrivateSkillBoundary(h.actor);
    expect(view.configured).toBe(false);
    expect(view.snapshot_count).toBe(0);
    expect(view.snapshots).toEqual([]);
    expect(view.loader).toBe("empty");
    expect(view.secret_import).toBe("none");
    expect(view.desktop_discovery).toBe("none");

    const page = h.workbench.workbench.getPrivateSkillBoundaryPage(h.actor);
    expect(page.status).toBe(200);
    expect(page.body).toContain("未装配 private Skill 边界");
    expect(page.body).not.toContain(RESOURCE_ID);
    expect(page.body).not.toContain(BODY_CANARY);

    expect(
      await asyncCodeOf(() =>
        h.workbench.workbench.verifyPrivateSkillSnapshot(h.actor, {
          resource_id: RESOURCE_ID,
          version: VERSION,
          purpose: PURPOSE,
        }),
      ),
    ).toBe("precondition_failed");
  });

  it("锁定或他人 actor 不能读取边界", () => {
    const files = [FILE_ONE];
    const h = createHarness();
    harness = h;
    h.applyPrivateSkills(serviceFor(h, files, new StaticSource(files)));

    const lockedPage = h.workbench.workbench.getPrivateSkillBoundaryPage(
      h.actor,
    );
    expect(lockedPage.body).not.toContain(RESOURCE_ID);
    expect(lockedPage.body).not.toContain(BODY_CANARY);

    unlock(h);
    expect(
      codeOf(() =>
        h.workbench.workbench.getPrivateSkillBoundary({
          ...TEST_ACTOR,
          actor_id: "other-local-workbench",
        }),
      ),
    ).toBe("actor_mismatch");
  });

  it("只显示计数与固定出口，页面和日志不含内容或路径", async () => {
    const files = [FILE_ONE];
    const source = new StaticSource(files);
    const h = createHarness();
    harness = h;
    h.applyPrivateSkills(serviceFor(h, files, source, catalogFor(files)));
    unlock(h);

    const view = h.workbench.workbench.getPrivateSkillBoundary(h.actor);
    expect(view.configured).toBe(true);
    expect(view.catalog_bound).toBe(true);
    expect(view.snapshot_count).toBe(1);
    expect(view.snapshots[0]).toMatchObject({
      resource_id: RESOURCE_ID,
      version: VERSION,
      file_count: 1,
      total_bytes: Buffer.byteLength(FILE_ONE.text, "utf8"),
      purpose_pinned: true,
      egress: "local_only",
    });

    const page = h.workbench.workbench.getPrivateSkillBoundaryPage(h.actor);
    expect(page.body).toContain(RESOURCE_ID);
    expect(page.body).toContain("目录绑定 已启用");
    expect(page.body).toContain("用途固定");
    expect(page.body).toContain("出口 local_only");
    expect(page.body).not.toContain(PURPOSE);
    expect(page.body).not.toContain(FILE_PATH);
    expect(page.body).not.toContain(BODY_CANARY);

    const verified = await h.workbench.workbench.verifyPrivateSkillSnapshot(
      h.actor,
      { resource_id: RESOURCE_ID, version: VERSION, purpose: PURPOSE },
    );
    expect(verified.outcome).toBe("verified");
    expect(source.calls).toBe(1);

    const trace = h.logLines.join("\n");
    expect(trace).not.toContain(PURPOSE);
    expect(trace).not.toContain(FILE_PATH);
    expect(trace).not.toContain(BODY_CANARY);
  });

  it("用途不符零读取，文件漂移返回稳定拒绝原因", async () => {
    const files = [FILE_ONE];
    const source = new StaticSource([{ path: FILE_ONE.path, text: "changed" }]);
    const h = createHarness();
    harness = h;
    h.applyPrivateSkills(serviceFor(h, files, source));
    unlock(h);

    const wrongPurpose = await h.workbench.workbench.verifyPrivateSkillSnapshot(
      h.actor,
      {
        resource_id: RESOURCE_ID,
        version: VERSION,
        purpose: OTHER_PURPOSE,
      },
    );
    expect(wrongPurpose.outcome).toBe("rejected");
    expect(wrongPurpose).toMatchObject({ reason: "purpose_mismatch" });
    expect(source.calls).toBe(0);

    const mismatch = await h.workbench.workbench.verifyPrivateSkillSnapshot(
      h.actor,
      { resource_id: RESOURCE_ID, version: VERSION, purpose: PURPOSE },
    );
    expect(mismatch.outcome).toBe("rejected");
    expect(mismatch).toMatchObject({ reason: "length_mismatch" });
    expect(source.calls).toBe(1);
    expect(h.logLines.join("\n")).not.toContain(BODY_CANARY);
  });
});
