/**
 * R6 SJTU IMAP 入口配置、窗口与隐藏密码输入。
 *
 * 只使用临时路径、合成地址与 fake TTY；不读取真实配置、密码或邮箱。
 */

import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ImapClient } from "../../src/adapters/imap/imapReadConnector.js";
import { AppError } from "../../src/contracts/errors.js";
import { readSjtuImapLaunchOptions } from "../../src/entries/personalAgentImap.js";
import {
  main,
  parseR6ImapConfig,
  parseR6ImapCliArgs,
  windowEpochSeconds,
  type R6ImapConfig,
} from "../../src/entries/r6Imap.js";
import { assertPrivateLocation } from "../../src/entries/r6Shared.js";
import {
  readPasswordHidden,
  type HiddenInput,
  type HiddenOutput,
} from "../../src/entries/ttyPassword.js";

const { createImapClient } = vi.hoisted(() => ({
  createImapClient: vi.fn<(options: unknown) => ImapClient>(),
}));
vi.mock("imapflow", () => ({
  ImapFlow: function (options: unknown) {
    return createImapClient(options);
  },
}));

const VALID = {
  data_root: "/var/tmp/pi-private",
  account_id: "sjtu-primary",
  username: "reader@example.test",
  window_start: "2026-11-07T00:00:00+08:00",
  window_end: "2026-11-13T00:00:00+08:00",
} as const;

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

async function expectAsyncCode(
  action: () => Promise<unknown>,
  code: string,
): Promise<void> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code}`);
}

class FakeTty extends EventEmitter {
  isTTY = true;
  isRaw = false;
  readonly rawModes: boolean[] = [];
  resumed = 0;
  paused = 0;

  setRawMode(mode: boolean): void {
    this.isRaw = mode;
    this.rawModes.push(mode);
  }

  resume(): void {
    this.resumed += 1;
  }

  pause(): void {
    this.paused += 1;
  }
}

class FakeOutput implements HiddenOutput {
  readonly chunks: string[] = [];

  write(text: string): boolean {
    this.chunks.push(text);
    return true;
  }

  get rendered(): string {
    return this.chunks.join("");
  }
}

describe("R6 IMAP 配置", () => {
  it("接受偏移时间并默认读取 20 封", () => {
    const config = parseR6ImapConfig(JSON.stringify(VALID));
    expect(config.max_messages).toBe(20);
    expect(config.proxy_url).toBeUndefined();
    expect(windowEpochSeconds(config)).toEqual({
      afterEpochSeconds: Date.parse("2026-11-07T00:00:00+08:00") / 1000,
      beforeEpochSeconds: Date.parse("2026-11-13T00:00:00+08:00") / 1000,
    });
  });

  it("接受无凭据的本地代理 URL", () => {
    const config = parseR6ImapConfig(
      JSON.stringify({
        ...VALID,
        max_messages: 5,
        proxy_url: "http://127.0.0.1:10090",
      }),
    );
    expect(config.max_messages).toBe(5);
    expect(config.proxy_url).toBe("http://127.0.0.1:10090");
  });

  it("拒绝未知字段、相对路径、非地址用户名与超量条数", () => {
    expectCode(
      () => parseR6ImapConfig(JSON.stringify({ ...VALID, extra: true })),
      "invalid_request",
    );
    expectCode(
      () =>
        parseR6ImapConfig(
          JSON.stringify({ ...VALID, data_root: "./private" }),
        ),
      "invalid_request",
    );
    expectCode(
      () =>
        parseR6ImapConfig(
          JSON.stringify({ ...VALID, username: "not-an-address" }),
        ),
      "invalid_request",
    );
    expectCode(
      () =>
        parseR6ImapConfig(JSON.stringify({ ...VALID, max_messages: 21 })),
      "invalid_request",
    );
    expectCode(() => parseR6ImapConfig("{"), "invalid_request");
  });

  it("拒绝带凭据或不受支持的代理 URL", () => {
    expectCode(
      () =>
        parseR6ImapConfig(
          JSON.stringify({
            ...VALID,
            proxy_url: "http://user:pass@127.0.0.1:10090",
          }),
        ),
      "invalid_request",
    );
    expectCode(
      () =>
        parseR6ImapConfig(
          JSON.stringify({ ...VALID, proxy_url: "ftp://127.0.0.1:21" }),
        ),
      "invalid_request",
    );
  });

  it("拒绝反向或超过 8 天的窗口", () => {
    const base = parseR6ImapConfig(JSON.stringify(VALID));
    expectCode(
      () =>
        windowEpochSeconds({
          ...base,
          window_start: "2026-11-13T00:00:00+08:00",
          window_end: "2026-11-07T00:00:00+08:00",
        } as R6ImapConfig),
      "invalid_request",
    );
    expectCode(
      () =>
        windowEpochSeconds({
          ...base,
          window_end: "2026-11-16T00:00:01+08:00",
        } as R6ImapConfig),
      "invalid_request",
    );
  });
});

describe("R6 IMAP 命令行", () => {
  let root: string | undefined;

  afterEach(() => {
    createImapClient.mockReset();
    vi.restoreAllMocks();
    if (root !== undefined) {
      rmSync(root, { recursive: true, force: true });
      root = undefined;
    }
  });

  it("解析 --check 与可选配置路径", () => {
    expect(parseR6ImapCliArgs([])).toEqual({ check: false });
    expect(parseR6ImapCliArgs(["cfg.json"])).toEqual({
      check: false,
      configPath: "cfg.json",
    });
    expect(parseR6ImapCliArgs(["--check", "cfg.json"])).toEqual({
      check: true,
      configPath: "cfg.json",
    });
    expect(parseR6ImapCliArgs(["--check"])).toEqual({ check: true });
    expectCode(() => parseR6ImapCliArgs(["--check", "--check"]), "invalid_request");
    expectCode(() => parseR6ImapCliArgs(["--unknown"]), "invalid_request");
    expectCode(() => parseR6ImapCliArgs(["a", "b"]), "invalid_request");
  });

  it("工作台配置校验早于密码提示和连接器构造", async () => {
    root = mkdtempSync(join(tmpdir(), "pi-host-imap-"));
    const configPath = join(root, "profile.json");
    const dataRoot = join(root, "data");
    writeFileSync(configPath, JSON.stringify({ ...VALID, data_root: dataRoot }));
    const terminal = { input: new FakeTty(), output: new FakeOutput() };
    expectCode(() => readSjtuImapLaunchOptions([configPath], root!, terminal), "invalid_request");
    expectCode(() => readSjtuImapLaunchOptions([configPath, "--smtp-preview"], dataRoot, terminal), "invalid_request");
    const options = readSjtuImapLaunchOptions([configPath], dataRoot, terminal);
    expect(createImapClient).not.toHaveBeenCalled();
    expect(terminal.output.rendered).toBe("");
    const connector = options.openConnector();
    terminal.input.emit("data", Buffer.from("host-imap-password-canary\r"));
    await expect(connector).resolves.toMatchObject({ connector_id: "sjtu-imap-r6" });
    expect(createImapClient).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      secure: true, auth: { user: VALID.username, pass: "host-imap-password-canary" },
    }));
    expect(terminal.output.rendered).not.toContain("host-imap-password-canary");
    expect(existsSync(dataRoot)).toBe(false);
  });

  it("--check 只输出安全计划，不提示密码、不创建数据根", async () => {
    root = mkdtempSync(join(tmpdir(), "r6-imap-check-"));
    const dataRoot = join(root, "data");
    const configPath = join(root, "sjtu-imap.json");
    writeFileSync(
      configPath,
      JSON.stringify({ ...VALID, data_root: dataRoot }),
      "utf8",
    );
    const write = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);

    await expect(main(["--check", configPath])).resolves.toBe(0);
    const output = write.mock.calls.map(([chunk]) => String(chunk)).join("");
    expect(output).toContain('"config":"ok"');
    expect(output).toContain('"password_required":true');
    expect(output).toContain('"network_attempted":false');
    expect(output).toContain('"data_root_created":false');
    expect(output).not.toContain(VALID.username);
    expect(output).not.toContain(dataRoot);
    expect(existsSync(dataRoot)).toBe(false);
  });

  it("--check 对缺失配置返回 1，参数错误返回 2", async () => {
    root = mkdtempSync(join(tmpdir(), "r6-imap-check-"));
    const error = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);

    await expect(
      main(["--check", join(root, "missing.json")]),
    ).resolves.toBe(1);
    await expect(main(["--check", "a", "b"])).resolves.toBe(2);
    expect(error.mock.calls.map(([chunk]) => String(chunk)).join("")).toContain(
      "usage:",
    );
  });

  it.each(["success", "auth_rejected"] as const)(
    "GATE-05 终端密码只交给合成 IMAP 客户端（%s）",
    async (outcome) => {
      const fixtureRoot = mkdtempSync(join(tmpdir(), "r6-imap-password-"));
      root = fixtureRoot;
      const dataRoot = join(fixtureRoot, "data");
      const configPath = join(fixtureRoot, "sjtu-imap.json");
      const config = JSON.stringify({ ...VALID, data_root: dataRoot, max_messages: 1 });
      writeFileSync(configPath, config, "utf8");
      const password = "gate05-TTY-only-synthetic-password";
      const subject = "gate05-synthetic-subject";
      const body = "gate05-synthetic-body";
      const observedAt = "2026-11-08T06:00:00.000Z";
      const input = new FakeTty();
      vi.spyOn(process, "stdin", "get").mockReturnValue(input as unknown as typeof process.stdin);
      const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

      function expectNoPasswordOutsideClient() {
        expect(process.argv.some((arg) => arg.includes(password))).toBe(false);
        expect(Object.values(process.env).some((value) => value?.includes(password))).toBe(false);
        for (const entry of readdirSync(fixtureRoot, { recursive: true, withFileTypes: true })) {
          if (entry.isFile()) {
            expect(readFileSync(join(entry.parentPath, entry.name)).includes(password), entry.name).toBe(false);
          }
        }
      }

      const client = {
        authenticated: true,
        connect: vi.fn(async () => {
          expectNoPasswordOutsideClient();
          if (outcome === "auth_rejected") {
            throw Object.assign(new Error(`synthetic authentication error: ${password}`), {
              authenticationFailed: true,
            });
          }
        }),
        logout: vi.fn(async () => {}),
        mailboxOpen: vi.fn(async () => ({ path: "INBOX", uidValidity: 451n, readOnly: true, exists: 1 })),
        search: vi.fn(async () => [11]),
        fetchAll: vi.fn(async () => [{ uid: 11, internalDate: observedAt }]),
        fetchOne: vi.fn(async () => ({
          uid: 11,
          internalDate: observedAt,
          envelope: { from: [{ address: "sender@example.test" }], subject },
          bodyStructure: { part: "1", type: "text/plain" },
        })),
        download: vi.fn(async () => ({
          meta: { contentType: "text/plain" },
          content: Readable.from([body]),
        })),
      } satisfies ImapClient;
      createImapClient.mockReturnValue(client);

      const result = main([configPath]);
      expect(createImapClient).not.toHaveBeenCalled();
      input.emit("data", Buffer.from(`${password}\r`));
      await expect(result).resolves.toBe(outcome === "success" ? 0 : 1);
      expect(createImapClient).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        auth: { user: VALID.username, pass: password },
        logger: false,
        logRaw: false,
        emitLogs: false,
      }));
      expect(client.connect).toHaveBeenCalledOnce();
      expect(client.logout).toHaveBeenCalledOnce();
      expect(input.rawModes).toEqual([true, false]);
      expect(input.listenerCount("data")).toBe(0);

      const output = stdout.mock.calls.map(([chunk]) => String(chunk)).join("");
      const diagnostics = stderr.mock.calls.map(([chunk]) => String(chunk)).join("");
      if (outcome === "success") {
        expect(client.mailboxOpen).toHaveBeenCalledExactlyOnceWith("INBOX", { readOnly: true });
        expect(JSON.parse(output)).toMatchObject({ imported: 1, connection_closed: true, password_stored: false });
      } else {
        expect(client.mailboxOpen).not.toHaveBeenCalled();
        expect(client.search).not.toHaveBeenCalled();
        expect(client.download).not.toHaveBeenCalled();
        expect(output).toBe("");
        expect(diagnostics).toContain("error: reauth_required\n");
      }
      for (const value of [password, body, subject, VALID.username]) {
        expect(output + diagnostics).not.toContain(value);
      }
      expect(readFileSync(configPath, "utf8")).toBe(config);
      expectNoPasswordOutsideClient();
    },
  );
});

describe("R6 IMAP 私密路径", () => {
  let root: string | undefined;

  afterEach(() => {
    if (root !== undefined) {
      rmSync(root, { recursive: true, force: true });
      root = undefined;
    }
  });

  it("只允许仓库外或 .private-data/ 下的配置", () => {
    root = mkdtempSync(join(tmpdir(), "r6-imap-path-"));
    const repo = join(root, "repo");
    expect(() =>
      assertPrivateLocation(join(tmpdir(), "r6-imap-config.json"), repo),
    ).not.toThrow();
    expect(() =>
      assertPrivateLocation(
        join(repo, ".private-data", "r6", "sjtu-imap.json"),
        repo,
      ),
    ).not.toThrow();
    expectCode(
      () => assertPrivateLocation(join(repo, "config", "sjtu-imap.json"), repo),
      "invalid_request",
    );
  });
});

describe("隐藏密码输入", () => {
  it("不回显密码，结束后恢复终端状态", async () => {
    const input = new FakeTty();
    const output = new FakeOutput();
    const promise = readPasswordHidden("password: ", input, output);
    input.emit("data", Buffer.from("secret"));
    input.emit("data", Buffer.from("\r"));
    await expect(promise).resolves.toBe("secret");
    expect(output.rendered).toBe("password: \n");
    expect(input.rawModes).toEqual([true, false]);
    expect(input.paused).toBe(1);
    expect(input.listenerCount("data")).toBe(0);
  });

  it("支持退格与方向键转义序列，不把转义字节写进密码", async () => {
    const input = new FakeTty();
    const output = new FakeOutput();
    const promise = readPasswordHidden("password: ", input, output);
    input.emit("data", Buffer.from("secrets\u007f"));
    input.emit("data", Buffer.from("\u001b[A"));
    input.emit("data", Buffer.from("\n"));
    await expect(promise).resolves.toBe("secret");
  });

  it("Ctrl+C 取消并恢复终端状态", async () => {
    const input = new FakeTty();
    const output = new FakeOutput();
    const promise = readPasswordHidden("password: ", input, output);
    input.emit("data", Buffer.from("\u0003"));
    await expectAsyncCode(() => promise, "invalid_request");
    expect(input.rawModes).toEqual([true, false]);
    expect(input.listenerCount("data")).toBe(0);
  });

  it("非 TTY 直接拒绝，不切换 raw 模式", async () => {
    const input = new FakeTty();
    input.isTTY = false;
    const output = new FakeOutput();
    const typed = input as unknown as HiddenInput;
    await expectAsyncCode(
      () => readPasswordHidden("password: ", typed, output),
      "invalid_request",
    );
    expect(input.rawModes).toEqual([]);
    expect(output.rendered).toBe("");
  });
});
