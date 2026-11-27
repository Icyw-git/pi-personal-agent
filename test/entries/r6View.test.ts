/**
 * R6 本地只读查看器。
 *
 * 只使用临时数据根、合成邮件与本地配置；不读取真实账户、密码或邮箱。
 */

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_STORE_LIMITS } from "../../src/contracts/common.js";
import { AppError } from "../../src/contracts/errors.js";
import { createServices } from "../../src/application/services.js";
import {
  escapeHtml,
  main,
  parseR6ViewCliArgs,
  renderViewHtml,
  writeView,
} from "../../src/entries/r6View.js";
import { openPrivateDomainStore } from "../../src/infrastructure/sqlite/domainStore.js";
import { JsonLineSafeLogger } from "../../src/ports/logger.js";
import {
  FixedClock,
  SequentialIdGenerator,
  TEST_ACTOR,
} from "../support/harness.js";

const ACCOUNT = "sjtu-primary";
const OTHER_ACCOUNT = "other-account";

interface Fixture {
  readonly root: string;
  readonly configPath: string;
  readonly dbPath: string;
}

const roots: string[] = [];

function configFor(root: string): string {
  return JSON.stringify({
    data_root: root,
    account_id: ACCOUNT,
    username: "reader@example.test",
    window_start: "2026-11-07T00:00:00+08:00",
    window_end: "2026-11-15T00:00:00+08:00",
  });
}

function createFixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "r6-view-"));
  roots.push(root);

  const clock = new FixedClock("2026-11-14T01:00:00.000Z");
  const logger = new JsonLineSafeLogger({ sink: () => {} });
  const store = openPrivateDomainStore({ dataRoot: root, clock, logger });
  const deps = {
    store,
    clock,
    ids: new SequentialIdGenerator(),
    logger,
    limits: DEFAULT_STORE_LIMITS,
  };
  const { inbox } = createServices(deps);

  inbox.captureExternal(TEST_ACTOR, {
    request_id: "view-1",
    account_id: ACCOUNT,
    source_kind: "email",
    source_id: "100:41",
    content: "较早的邮件\nbody 41",
    content_revision: 1,
  });

  clock.advanceMs(60_000);

  inbox.captureExternal(TEST_ACTOR, {
    request_id: "view-2",
    account_id: ACCOUNT,
    source_kind: "email",
    source_id: "100:42",
    content: '较新的邮件\n<script>alert("x")</script> & done',
    content_revision: 1,
  });

  clock.advanceMs(60_000);

  inbox.captureExternal(TEST_ACTOR, {
    request_id: "view-3",
    account_id: OTHER_ACCOUNT,
    source_kind: "email",
    source_id: "200:1",
    content: "其他账户的邮件",
    content_revision: 1,
  });

  inbox.capturePrivate(TEST_ACTOR, {
    request_id: "view-4",
    content: "本地私密记录",
  });

  store.close();

  const configPath = join(root, "sjtu-imap.json");
  writeFileSync(configPath, configFor(root), "utf8");
  return { root, configPath, dbPath: join(root, "private-domain.sqlite") };
}

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function expectCode(action: () => unknown, code: string): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root !== undefined) {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

describe("R6 本地查看器", () => {
  it("只渲染指定账户的邮件，转义内容并按时间倒序", () => {
    const fixture = createFixture();
    const summary = writeView({
      configPath: fixture.configPath,
      now: "2026-11-14T03:00:00.000Z",
    });

    expect(summary).toEqual({
      view: "written",
      items: 2,
      total_items: 2,
      output_path: join(fixture.root, "r6-view.html"),
      network_attempted: false,
      content_printed: false,
    });

    const html = readFileSync(summary.output_path, "utf8");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(html).toContain("&amp; done");
    expect(html).not.toContain('<script>alert("x")</script>');
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("http://");
    expect(html).not.toContain("https://");
    expect(html).toContain("Content-Security-Policy");
    expect(html).not.toContain("其他账户的邮件");
    expect(html).not.toContain("本地私密记录");

    expect(html.indexOf("100:42")).toBeLessThan(html.indexOf("100:41"));
    expect(html).toContain("2026-11-14T01:01:00.000Z");
    expect(html).toContain("2026-11-14T01:00:00.000Z");
  });

  it("以只读方式打开，不改动私有库或数据根其他文件", () => {
    const fixture = createFixture();
    const beforeHash = sha256(fixture.dbPath);
    const beforeEntries = readdirSync(fixture.root).sort();

    writeView({ configPath: fixture.configPath });

    expect(sha256(fixture.dbPath)).toBe(beforeHash);
    const walPath = `${fixture.dbPath}-wal`;
    const shmPath = `${fixture.dbPath}-shm`;
    const expectedExtras = ["r6-view.html"];
    if (existsSync(walPath)) {
      expect(statSync(walPath).size).toBe(0);
      expectedExtras.push("private-domain.sqlite-wal");
    }
    if (existsSync(shmPath)) {
      expectedExtras.push("private-domain.sqlite-shm");
    }
    const added = readdirSync(fixture.root)
      .filter((entry) => !beforeEntries.includes(entry))
      .sort();
    expect(added).toEqual(expectedExtras.sort());
  });

  it("私有库缺失时返回 precondition_failed，不创建文件", () => {
    const root = mkdtempSync(join(tmpdir(), "r6-view-missing-"));
    roots.push(root);
    const configPath = join(root, "sjtu-imap.json");
    writeFileSync(configPath, configFor(root), "utf8");

    expectCode(() => writeView({ configPath }), "precondition_failed");
    expect(existsSync(join(root, "private-domain.sqlite"))).toBe(false);
    expect(existsSync(join(root, "r6-view.html"))).toBe(false);
  });
});

describe("R6 查看器命令行", () => {
  it("只接受一个配置文件路径", () => {
    expect(parseR6ViewCliArgs([])).toEqual({});
    expect(parseR6ViewCliArgs(["a.json"])).toEqual({ configPath: "a.json" });
    expectCode(() => parseR6ViewCliArgs(["--check"]), "invalid_request");
    expectCode(() => parseR6ViewCliArgs(["a.json", "b.json"]), "invalid_request");
  });

  it("参数错误返回 2，配置缺失返回 1", async () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await expect(main(["--bogus"])).resolves.toBe(2);
      await expect(
        main([join(tmpdir(), "r6-view-missing-config.json")]),
      ).resolves.toBe(1);
    } finally {
      stderr.mockRestore();
    }
  });

  it("成功时只输出计数与路径，不输出正文", async () => {
    const fixture = createFixture();
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await expect(main([fixture.configPath])).resolves.toBe(0);
      const printed = stdout.mock.calls.map((call) => String(call[0])).join("");
      expect(printed).toContain('"view":"written"');
      expect(printed).toContain('"items":2');
      expect(printed).not.toContain("较新的邮件");
      expect(printed).not.toContain("reader@example.test");
      expect(printed).not.toContain("alert");
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
  });
});

describe("查看器转义", () => {
  it("转义五个 HTML 特殊字符并规范换行", () => {
    expect(escapeHtml(`<&>"'\r\nnext`)).toBe(
      "&lt;&amp;&gt;&quot;&#39;\nnext",
    );
    expect(escapeHtml("a\u0000b\u0007c")).toBe("a b c");
  });

  it("空结果也生成完整页面", () => {
    const html = renderViewHtml({
      accountId: ACCOUNT,
      generatedAt: "2026-11-14T03:00:00.000Z",
      total: 0,
      items: [],
    });
    expect(html).toContain("还没有邮件收集项");
    expect(html).toContain("共 0 条");
  });
});
