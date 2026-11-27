/**
 * 本地普通文件快照。
 *
 * 只读取用户显式点名的文件；拒绝符号链接、目录和空文件，读取时再次
 * 检查句柄类型并统计实际字节，避免把检查与读取之间的替换当作同一版本。
 * 返回结果只含基本名、长度和 SHA-256，不包含路径。
 */

import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from "node:fs";
import { basename, relative } from "node:path";
import type { CourseFileSnapshot } from "../../contracts/course.js";
import { AppError } from "../../contracts/errors.js";
import type {
  CourseFilePayloadSource,
  LocalFileSource,
} from "../../ports/localFileSource.js";

const CHUNK_BYTES = 64 * 1024;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;

/** For sources that grant a specific local path and disallow redirects in parent directories. */
export function canonicalLocalSourcePath(path: string): string {
  try {
    const real = realpathSync.native(path);
    if (relative(path, real) === "") return real;
  } catch {
    // Missing, inaccessible and redirected paths have the same outward error.
  }
  throw new AppError("precondition_failed", "本机来源不可用");
}

function safeName(path: string): string {
  const name = basename(path);
  if (
    name.length === 0 ||
    name.length > 255 ||
    CONTROL_CHARACTER_PATTERN.test(name)
  ) {
    throw new AppError("invalid_request", "文件名无效");
  }
  return name;
}

export class NodeLocalFileSource
  implements LocalFileSource, CourseFilePayloadSource
{
  snapshot(path: string, maxBytes: number): CourseFileSnapshot {
    let stat;
    try {
      stat = lstatSync(path);
    } catch {
      throw new AppError("precondition_failed", "文件不可读");
    }
    if (stat.isSymbolicLink()) {
      throw new AppError("precondition_failed", "不接受符号链接");
    }
    if (!stat.isFile()) {
      throw new AppError("precondition_failed", "不是普通文件");
    }
    if (stat.size === 0) {
      throw new AppError("invalid_request", "文件为空");
    }
    if (stat.size > maxBytes) {
      throw new AppError("payload_too_large", "文件超过允许大小");
    }

    const name = safeName(path);
    const hash = createHash("sha256");
    let total = 0;
    let fd: number;
    try {
      // POSIX 上 O_NOFOLLOW 拒绝检查与打开之间被替换成符号链接；
      // Windows 若不支持该标志则为 0，仍由前面的 lstat 与句柄复核兜底。
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    } catch {
      throw new AppError("precondition_failed", "文件不可读");
    }
    try {
      if (!fstatSync(fd).isFile()) {
        throw new AppError("precondition_failed", "不是普通文件");
      }
      const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
      for (;;) {
        const read = readSync(fd, buffer, 0, buffer.length, null);
        if (read === 0) {
          break;
        }
        total += read;
        if (total > maxBytes) {
          throw new AppError("payload_too_large", "文件超过允许大小");
        }
        hash.update(buffer.subarray(0, read));
      }
    } catch (error) {
      throw error instanceof AppError
        ? error
        : new AppError("precondition_failed", "文件不可读");
    } finally {
      closeSync(fd);
    }
    if (total === 0) {
      throw new AppError("invalid_request", "文件为空");
    }
    return {
      name,
      byte_length: total,
      digest_sha256: hash.digest("hex"),
    };
  }

  /**
   * 重新读取并核对批准快照后才返回字节；长度或摘要漂移时不返回任何内容。
   * 这是派发前最后一次本地校验，仍不能替代远端幂等或结果核验。
   */
  read(
    path: string,
    expected: CourseFileSnapshot,
    maxBytes: number,
  ): Uint8Array {
    let stat;
    try {
      stat = lstatSync(path);
    } catch {
      throw new AppError("precondition_failed", "文件不可读");
    }
    if (stat.isSymbolicLink()) {
      throw new AppError("precondition_failed", "不接受符号链接");
    }
    if (!stat.isFile()) {
      throw new AppError("precondition_failed", "不是普通文件");
    }
    if (stat.size === 0) {
      throw new AppError("invalid_request", "文件为空");
    }
    if (stat.size > maxBytes) {
      throw new AppError("payload_too_large", "文件超过允许大小");
    }
    if (
      !Number.isInteger(expected.byte_length) ||
      expected.byte_length < 1 ||
      expected.byte_length > maxBytes
    ) {
      throw new AppError("precondition_failed", "批准的文件长度无效");
    }

    const name = safeName(path);
    if (name !== expected.name) {
      throw new AppError("precondition_failed", "文件名与批准计划不一致");
    }

    let fd: number;
    try {
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    } catch {
      throw new AppError("precondition_failed", "文件不可读");
    }
    try {
      if (!fstatSync(fd).isFile()) {
        throw new AppError("precondition_failed", "不是普通文件");
      }
      const hash = createHash("sha256");
      const chunks: Buffer[] = [];
      let total = 0;
      const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
      for (;;) {
        const read = readSync(fd, buffer, 0, buffer.length, null);
        if (read === 0) {
          break;
        }
        total += read;
        if (total > maxBytes) {
          throw new AppError("payload_too_large", "文件超过允许大小");
        }
        const chunk = Buffer.from(buffer.subarray(0, read));
        chunks.push(chunk);
        hash.update(chunk);
      }
      if (total !== expected.byte_length) {
        throw new AppError("precondition_failed", "文件长度与批准计划不一致");
      }
      if (hash.digest("hex") !== expected.digest_sha256) {
        throw new AppError("precondition_failed", "文件内容与批准计划不一致");
      }
      return Buffer.concat(chunks, total);
    } catch (error) {
      throw error instanceof AppError
        ? error
        : new AppError("precondition_failed", "文件不可读");
    } finally {
      closeSync(fd);
    }
  }
}
