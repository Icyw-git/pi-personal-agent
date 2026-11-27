/**
 * 本地文件快照适配器：只读普通文件、拒绝链接/目录/空文件、检测变化。
 */

import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import { NodeLocalFileSource } from "../../src/infrastructure/files/nodeLocalFileSource.js";

const roots: string[] = [];

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "pi-file-source-test-"));
  roots.push(root);
  return root;
}

afterEach(() => {
  while (roots.length > 0) {
    rmSync(roots.pop()!, { recursive: true, force: true });
  }
});

const symlinkSupport = (() => {
  const root = tempRoot();
  try {
    writeFileSync(join(root, "target"), "x");
    symlinkSync(join(root, "target"), join(root, "link"), "file");
    return true;
  } catch {
    return false;
  }
})();

describe("NodeLocalFileSource", () => {
  it("returns name, byte length and SHA-256 without the path", () => {
    const root = tempRoot();
    const path = join(root, "synthetic-notes.txt");
    writeFileSync(path, "synthetic content");
    const snapshot = new NodeLocalFileSource().snapshot(path, 1024);
    expect(snapshot).toEqual({
      name: "synthetic-notes.txt",
      byte_length: 17,
      digest_sha256: createHash("sha256")
        .update("synthetic content")
        .digest("hex"),
    });
    expect(JSON.stringify(snapshot)).not.toContain(root);
  });

  it("changes the digest when the file content changes", () => {
    const root = tempRoot();
    const path = join(root, "changing.txt");
    const source = new NodeLocalFileSource();
    writeFileSync(path, "version one");
    const first = source.snapshot(path, 1024);
    writeFileSync(path, "version two");
    const second = source.snapshot(path, 1024);
    expect(second.byte_length).toBe(first.byte_length);
    expect(second.digest_sha256).not.toBe(first.digest_sha256);
  });

  it("rejects missing files, directories and empty files", () => {
    const root = tempRoot();
    const source = new NodeLocalFileSource();
    expect(() => source.snapshot(join(root, "absent"), 1024)).toThrow(AppError);
    const directory = join(root, "folder");
    mkdirSync(directory);
    expect(() => source.snapshot(directory, 1024)).toThrow(AppError);
    const empty = join(root, "empty.txt");
    writeFileSync(empty, "");
    expect(() => source.snapshot(empty, 1024)).toThrow(AppError);
  });

  it("rejects files larger than the per-file limit", () => {
    const root = tempRoot();
    const path = join(root, "large.bin");
    writeFileSync(path, "0123456789");
    expect(() => new NodeLocalFileSource().snapshot(path, 9)).toThrow(AppError);
  });

  it.skipIf(!symlinkSupport)("rejects symbolic links", () => {
    const root = tempRoot();
    const target = join(root, "target.txt");
    const link = join(root, "link.txt");
    writeFileSync(target, "synthetic");
    symlinkSync(target, link, "file");
    expect(() => new NodeLocalFileSource().snapshot(link, 1024)).toThrow(
      AppError,
    );
  });
});
