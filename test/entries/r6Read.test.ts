/**
 * R6 入口配置与私密路径守卫。
 *
 * 只使用临时目录与合成地址；不读取真实配置、OAuth 凭据或用户主目录。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import {
  REPO_ROOT,
  assertPrivateLocation,
  parseR6Config,
  toEpochSeconds,
} from "../../src/entries/r6Read.js";

const VALID = {
  data_root: "/var/tmp/pi-private",
  account_id: "gmail-primary",
  expected_subject: "reader@example.test",
  window_start: "2026-11-07T00:00:00+08:00",
  window_end: "2026-11-15T00:00:00+08:00",
  oauth: {
    client_id: "client-123.apps.googleusercontent.com",
    callback_timeout_ms: 120000,
  },
} as const;

function withPath(dataRoot: string): unknown {
  return { ...VALID, data_root: dataRoot };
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

describe("R6 配置解析", () => {
  it("接受偏移时间与可选 client_secret", () => {
    const config = parseR6Config(
      JSON.stringify({
        ...VALID,
        oauth: { ...VALID.oauth, client_secret: "synthetic-secret" },
      }),
    );
    expect(config.account_id).toBe("gmail-primary");
    expect(config.oauth.client_secret).toBe("synthetic-secret");
    expect(toEpochSeconds(config.window_start)).toBe(
      Date.parse("2026-11-07T00:00:00+08:00") / 1000,
    );
    expect(toEpochSeconds(config.window_end)).toBe(
      Date.parse("2026-11-15T00:00:00+08:00") / 1000,
    );
  });

  it("拒绝相对 data_root、未知字段、无偏移时间与含 @ 的 account_id", () => {
    expectCode(
      () => parseR6Config(JSON.stringify(withPath("./private"))),
      "invalid_request",
    );
    expectCode(
      () => parseR6Config(JSON.stringify({ ...VALID, extra: true })),
      "invalid_request",
    );
    expectCode(
      () =>
        parseR6Config(
          JSON.stringify({ ...VALID, window_start: "2026-11-07T00:00:00" }),
        ),
      "invalid_request",
    );
    expectCode(
      () => parseR6Config(JSON.stringify({ ...VALID, account_id: "a@b.test" })),
      "invalid_request",
    );
    expectCode(
      () =>
        parseR6Config(
          JSON.stringify({ ...VALID, expected_subject: "not-an-address" }),
        ),
      "invalid_request",
    );
    expectCode(() => parseR6Config("{"), "invalid_request");
  });
});

describe("R6 私密路径守卫", () => {
  let root: string | undefined;

  afterEach(() => {
    if (root !== undefined) {
      rmSync(root, { recursive: true, force: true });
      root = undefined;
    }
  });

  it("允许仓库外的路径与 .private-data/ 下的路径", () => {
    root = mkdtempSync(join(tmpdir(), "r6-path-guard-"));
    const repo = join(root, "repo");
    const outside = join(tmpdir(), "r6-outside-config.json");
    expect(() => assertPrivateLocation(outside, repo)).not.toThrow();
    expect(
      assertPrivateLocation(join(repo, ".private-data", "r6", "gmail.json"), repo),
    ).toContain(".private-data");
  });

  it("拒绝仓库内非 .private-data 的路径", () => {
    root = mkdtempSync(join(tmpdir(), "r6-path-guard-"));
    const repo = join(root, "repo");
    expectCode(() => assertPrivateLocation(repo, repo), "invalid_request");
    expectCode(
      () => assertPrivateLocation(join(repo, "config", "gmail.json"), repo),
      "invalid_request",
    );
  });

  it("仓库默认配置路径位于 .private-data/ 下", () => {
    expect(() =>
      assertPrivateLocation(join(REPO_ROOT, ".private-data", "r6", "gmail.json")),
    ).not.toThrow();
    expectCode(
      () => assertPrivateLocation(join(REPO_ROOT, "r6-config.json")),
      "invalid_request",
    );
  });
});
