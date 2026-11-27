/**
 * NEXT-10：private Skill 内容加载边界。
 *
 * 只使用临时 SQLite、合成快照与内存文本源；不读取真实目录、不导入桌面
 * 工具/配置/认证状态、不执行 Skill 步骤。核验成功也只表示字节与清单一致，
 * private ResourceLoader 仍为空。
 */

import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { PrivateSkillBoundaryService } from "../../src/application/privateSkillBoundary.js";
import { ResourceCatalog } from "../../src/application/resourceCatalog.js";
import { AppError } from "../../src/contracts/errors.js";
import {
  privateSkillSnapshotDigest,
  type PrivateSkillSnapshotBinding,
} from "../../src/domain/privateSkill.js";
import {
  privateSkillSourceKey,
  type PrivateSkillCatalogPort,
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
const PURPOSE = "本地知识：合成边界验证";
const OTHER_PURPOSE = "本地知识：其他用途";
const FILE_PATH = "references/CANARY-PRIVATE-SKILL.md";
const SECOND_PATH = "SKILL.md";
const BODY_CANARY = "CANARY-PRIVATE-SKILL-BODY";
const FILE_ONE: PrivateSkillTextFile = {
  path: FILE_PATH,
  text: `${BODY_CANARY}-1`,
};
const FILE_TWO: PrivateSkillTextFile = {
  path: SECOND_PATH,
  text: `${BODY_CANARY}-2`,
};

function sha256(text: string): string {
  return createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}

interface ManifestFile {
  readonly path: string;
  readonly byte_length: number;
  readonly digest_sha256: string;
}

function manifest(files: readonly PrivateSkillTextFile[]): ManifestFile[] {
  return files.map((file) => ({
    path: file.path,
    byte_length: Buffer.byteLength(file.text, "utf8"),
    digest_sha256: sha256(file.text),
  }));
}

function snapshot(
  files: readonly PrivateSkillTextFile[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const declared = manifest(files);
  const base = {
    resource_id: RESOURCE_ID,
    version: VERSION,
    purpose: PURPOSE,
    egress: {
      model: "local_only",
      tool_results: "local_only",
      network: "none",
      external_write: "none",
    },
    files: declared,
    max_content_bytes: 64 * 1024,
    ...overrides,
  };
  const digest = privateSkillSnapshotDigest({
    purpose: base.purpose as string,
    egress: base.egress as PrivateSkillSnapshotBinding["egress"],
    files: base.files as ManifestFile[],
    max_content_bytes: base.max_content_bytes as number,
  });
  return {
    ...base,
    content_digest: (overrides.content_digest as string | undefined) ?? digest,
  };
}

class StaticSource implements PrivateSkillContentSource {
  calls = 0;
  private readonly files: readonly PrivateSkillTextFile[];

  constructor(files: readonly PrivateSkillTextFile[]) {
    this.files = files;
  }

  async read(): Promise<readonly PrivateSkillTextFile[]> {
    this.calls += 1;
    return this.files;
  }
}

/** 读取挂起直到显式释放；用于证明超时后名额仍被占用。 */
class GatedSource implements PrivateSkillContentSource {
  calls = 0;
  aborted = false;
  readonly started: Promise<void>;
  private readonly files: readonly PrivateSkillTextFile[];
  private readonly gate: Promise<void>;
  private markStarted!: () => void;
  private release!: () => void;

  constructor(files: readonly PrivateSkillTextFile[]) {
    this.files = files;
    this.gate = new Promise<void>((resolve) => {
      this.release = resolve;
    });
    this.started = new Promise<void>((resolve) => {
      this.markStarted = resolve;
    });
  }

  async read(signal?: AbortSignal): Promise<readonly PrivateSkillTextFile[]> {
    this.calls += 1;
    signal?.addEventListener("abort", () => {
      this.aborted = true;
    });
    this.markStarted();
    await this.gate;
    return this.files;
  }

  releaseNow(): void {
    this.release();
  }
}

const harnesses: Harness[] = [];

function harness(): Harness {
  const created = createHarness();
  harnesses.push(created);
  return created;
}

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function serviceFor(
  h: Harness,
  snapshots: unknown,
  source?: PrivateSkillContentSource,
  timeoutMs?: number,
): PrivateSkillBoundaryService {
  const ports =
    source === undefined
      ? {}
      : { sources: { [privateSkillSourceKey(RESOURCE_ID, VERSION)]: source } };
  return timeoutMs === undefined
    ? new PrivateSkillBoundaryService(h.deps, snapshots, ports)
    : new PrivateSkillBoundaryService(h.deps, snapshots, ports, timeoutMs);
}

function serviceWithCatalog(
  h: Harness,
  snapshots: unknown,
  catalog: PrivateSkillCatalogPort,
  source?: PrivateSkillContentSource,
): PrivateSkillBoundaryService {
  return new PrivateSkillBoundaryService(h.deps, snapshots, {
    catalog,
    ...(source === undefined
      ? {}
      : { sources: { [privateSkillSourceKey(RESOURCE_ID, VERSION)]: source } }),
  });
}

function catalogFor(
  files: readonly PrivateSkillTextFile[],
  overrides: Record<string, unknown> = {},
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
      ...overrides,
    },
  ]);
}

function verifyInput(purpose: string = PURPOSE) {
  return { resource_id: RESOURCE_ID, version: VERSION, purpose };
}

async function expectCode(
  action: () => Promise<unknown> | unknown,
  code: string,
): Promise<AppError> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    return appError;
  }
  throw new Error(`expected ${code}`);
}

function canariesAbsent(value: string): void {
  expect(value).not.toContain(BODY_CANARY);
  expect(value).not.toContain(FILE_PATH);
  expect(value).not.toContain(PURPOSE);
}

function constructionCode(action: () => unknown): string {
  try {
    action();
    return "unexpected_success";
  } catch (error) {
    return error instanceof AppError ? error.code : "internal_error";
  }
}

describe("private Skill 快照契约", () => {
  it("接受固定出口与匹配摘要，拒绝重复登记与摘要脱钩", () => {
    const h = harness();
    const files = [FILE_ONE];
    const good = snapshot(files);
    expect(() => serviceFor(h, [good])).not.toThrow();

    expect(() =>
      serviceFor(h, [good, snapshot(files)]),
    ).toThrowError(AppError);
    expect(() =>
      serviceFor(h, [snapshot(files, { content_digest: "a".repeat(64) })]),
    ).toThrowError(AppError);

    const digestMismatch = (() => {
      try {
        serviceFor(h, [snapshot(files, { content_digest: "a".repeat(64) })]);
      } catch (error) {
        return (error as AppError).code;
      }
      return "unexpected_success";
    })();
    expect(digestMismatch).toBe("invalid_request");
  });

  it("拒绝放宽出口、额外字段、绝对路径与目录穿越", () => {
    const h = harness();
    const files = [FILE_ONE];
    const widened = snapshot(files, {
      egress: {
        model: "local_only",
        tool_results: "local_only",
        network: "allowed",
        external_write: "none",
      },
    });
    expect(() => serviceFor(h, [widened])).toThrowError(AppError);

    expect(() =>
      serviceFor(h, [snapshot(files, { secret_import: "all" })]),
    ).toThrowError(AppError);
    expect(() =>
      serviceFor(h, [snapshot(files, { files: [{ ...manifest(files)[0], path: "C:/skills/x.md" }] })]),
    ).toThrowError(AppError);
    expect(() =>
      serviceFor(h, [snapshot(files, { files: [{ ...manifest(files)[0], path: "../x.md" }] })]),
    ).toThrowError(AppError);
  });

  it("空快照列表可用，但任何核验都失败关闭", async () => {
    const h = harness();
    const service = serviceFor(h, []);
    const view = service.describe(TEST_ACTOR);
    expect(view.configured).toBe(false);
    expect(view.loader).toBe("empty");
    await expectCode(
      () => service.verify(TEST_ACTOR, verifyInput()),
      "precondition_failed",
    );
  });

  it("只接受本机已解锁 actor", () => {
    const h = harness();
    const service = serviceFor(h, []);
    expect(() => service.describe({})).toThrowError(AppError);
    expect(() => service.requestLoad({}, verifyInput())).toThrowError(AppError);
  });
});

describe("private Skill 目录绑定", () => {
  it("接受一致的 private Skill 登记并报告 catalog_bound", async () => {
    const h = harness();
    const files = [FILE_ONE, FILE_TWO];
    const source = new StaticSource(files);
    const service = serviceWithCatalog(
      h,
      [snapshot(files)],
      catalogFor(files),
      source,
    );

    const view = service.describe(TEST_ACTOR);
    expect(view.catalog_bound).toBe(true);
    expect(view.snapshot_count).toBe(1);

    const result = await service.verify(TEST_ACTOR, verifyInput());
    expect(result).toMatchObject({
      outcome: "verified",
      file_count: 2,
      egress: "local_only",
    });
    expect(source.calls).toBe(1);
  });

  it("未登记、公开 lane、MCP 或字段漂移均在构造期拒绝", () => {
    const h = harness();
    const files = [FILE_ONE];
    const declared = snapshot(files);
    const first = manifest(files)[0]!;

    const emptyCatalog = new ResourceCatalog([]);
    expect(
      constructionCode(() =>
        serviceWithCatalog(h, [declared], emptyCatalog),
      ),
    ).toBe("invalid_request");
    expect(
      constructionCode(() =>
        serviceWithCatalog(h, [declared], catalogFor(files, { lane: "public" })),
      ),
    ).toBe("invalid_request");

    const mcpCatalog = new ResourceCatalog([
      {
        kind: "mcp_server",
        resource_id: RESOURCE_ID,
        version: VERSION,
        source: "test:mcp",
        content_digest: "a".repeat(64),
        protocol_version: "2025-06-18",
        transport: "stdio",
        command: { absolute_path: "C:/demo/tool.exe", args: [] },
        tools: ["list_items"],
        lane: "public",
        data_categories: ["demo.metadata"],
        timeout_ms: 5_000,
        max_response_bytes: 65_536,
      },
    ]);
    expect(
      constructionCode(() =>
        serviceWithCatalog(h, [declared], mcpCatalog),
      ),
    ).toBe("invalid_request");

    const drifted = [
      catalogFor(files, { purpose: OTHER_PURPOSE }),
      catalogFor(files, { max_content_bytes: 32 * 1024 }),
      catalogFor(files, {
        files: [{ ...first, byte_length: first.byte_length + 1 }],
      }),
    ];
    for (const catalog of drifted) {
      expect(
        constructionCode(() => serviceWithCatalog(h, [declared], catalog)),
      ).toBe("invalid_request");
    }
  });
});

describe("private Skill 只读视图与核验", () => {
  it("视图只含计数与固定出口，不泄露路径、用途或内容", () => {
    const h = harness();
    const files = [FILE_ONE, FILE_TWO];
    const service = serviceFor(h, [snapshot(files)]);
    const view = service.describe(TEST_ACTOR);
    expect(view).toEqual({
      configured: true,
      loader: "empty",
      secret_import: "none",
      desktop_discovery: "none",
      catalog_bound: false,
      snapshot_count: 1,
      snapshots: [
        {
          resource_id: RESOURCE_ID,
          version: VERSION,
          file_count: 2,
          total_bytes:
            Buffer.byteLength(FILE_ONE.text, "utf8") +
            Buffer.byteLength(FILE_TWO.text, "utf8"),
          purpose_pinned: true,
          egress: "local_only",
        },
      ],
    });
    canariesAbsent(JSON.stringify(view));
  });

  it("用途不符时零读取返回 purpose_mismatch", async () => {
    const h = harness();
    const files = [FILE_ONE];
    const source = new StaticSource(files);
    const service = serviceFor(h, [snapshot(files)], source);

    const result = await service.verify(TEST_ACTOR, verifyInput(OTHER_PURPOSE));
    expect(result).toEqual({
      outcome: "rejected",
      resource_id: RESOURCE_ID,
      version: VERSION,
      reason: "purpose_mismatch",
    });
    expect(source.calls).toBe(0);
  });

  it("未装配来源或未登记快照都失败关闭", async () => {
    const h = harness();
    const files = [FILE_ONE];
    const unassembled = serviceFor(h, [snapshot(files)]);
    await expectCode(
      () => unassembled.verify(TEST_ACTOR, verifyInput()),
      "connector_unavailable",
    );

    const source = new StaticSource(files);
    const other = serviceFor(
      h,
      [snapshot(files, { resource_id: "note.other" })],
      source,
    );
    await expectCode(
      () => other.verify(TEST_ACTOR, verifyInput()),
      "precondition_failed",
    );
    expect(source.calls).toBe(0);
  });

  it("核验成功只返回计数，正文与路径不进入结果或日志", async () => {
    const h = harness();
    const files = [FILE_ONE, FILE_TWO];
    const service = serviceFor(h, [snapshot(files)], new StaticSource(files));
    const result = await service.verify(TEST_ACTOR, verifyInput());
    expect(result).toEqual({
      outcome: "verified",
      resource_id: RESOURCE_ID,
      version: VERSION,
      purpose_pinned: true,
      egress: "local_only",
      file_count: 2,
      total_bytes:
        Buffer.byteLength(FILE_ONE.text, "utf8") +
        Buffer.byteLength(FILE_TWO.text, "utf8"),
    });
    canariesAbsent(JSON.stringify(result));
    canariesAbsent(h.logLines.join("\n"));
  });

  it("文件不一致按固定顺序拒绝", async () => {
    const h = harness();
    const files = [FILE_ONE, FILE_TWO];
    const cases: readonly [PrivateSkillTextFile[], string][] = [
      [[...files, { path: FILE_PATH, text: "x" }], "duplicate_file"],
      [[FILE_ONE], "missing_file"],
      [
        [...files, { path: "extra/CANARY.md", text: "extra" }],
        "unexpected_file",
      ],
      [[{ ...FILE_ONE, text: `${BODY_CANARY}-1x` }, FILE_TWO], "length_mismatch"],
      [[{ ...FILE_ONE, text: "X".repeat(FILE_ONE.text.length) }, FILE_TWO], "digest_mismatch"],
    ];
    for (const [sourceFiles, reason] of cases) {
      const service = serviceFor(
        h,
        [snapshot(files)],
        new StaticSource(sourceFiles),
      );
      const result = await service.verify(TEST_ACTOR, verifyInput());
      expect(result).toMatchObject({ outcome: "rejected", reason });
    }
  });

  it("累计内容超过上限时拒绝", async () => {
    const h = harness();
    const files = [
      { path: FILE_PATH, text: "123456" },
      { path: SECOND_PATH, text: "abcdef" },
    ];
    const service = serviceFor(
      h,
      [snapshot(files, { max_content_bytes: 10 })],
      new StaticSource(files),
    );
    const result = await service.verify(TEST_ACTOR, verifyInput());
    expect(result).toMatchObject({
      outcome: "rejected",
      reason: "content_too_large",
    });
  });

  it("显式载入请求恒为 forbidden，零读取且不改视图", () => {
    const h = harness();
    const files = [FILE_ONE];
    const source = new StaticSource(files);
    const service = serviceFor(h, [snapshot(files)], source);
    expect(() => service.requestLoad(TEST_ACTOR, verifyInput())).toThrowError(
      AppError,
    );
    expect(source.calls).toBe(0);
    expect(service.describe(TEST_ACTOR).loader).toBe("empty");
    const logs = h.logLines.join("\n");
    expect(logs).toContain("requestPrivateSkillLoad");
    expect(logs).toContain("forbidden");
    canariesAbsent(logs);
  });

  it("超时后名额保留到来源结算，迟到结果不输出内容", async () => {
    const h = harness();
    const files = [FILE_ONE];
    const source = new GatedSource(files);
    const service = serviceFor(h, [snapshot(files)], source, 120);

    const first = service.verify(TEST_ACTOR, verifyInput());
    await source.started;
    await expectCode(() => first, "deadline_exceeded");
    expect(source.aborted).toBe(true);
    expect(source.calls).toBe(1);

    await expectCode(
      () => service.verify(TEST_ACTOR, verifyInput()),
      "precondition_failed",
    );
    expect(source.calls).toBe(1);

    source.releaseNow();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = await service.verify(TEST_ACTOR, verifyInput());
    expect(second).toMatchObject({ outcome: "verified", file_count: 1 });
    expect(source.calls).toBe(2);
    canariesAbsent(JSON.stringify(second));
  });

  it("读取期限必须是有界整数", () => {
    const h = harness();
    const files = [FILE_ONE];
    for (const timeout of [0, 99, 120_001, 1.5, Number.NaN]) {
      expect(() => serviceFor(h, [snapshot(files)], undefined, timeout)).toThrowError(
        AppError,
      );
    }
  });
});
