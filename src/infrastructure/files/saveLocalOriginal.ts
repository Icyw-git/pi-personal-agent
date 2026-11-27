import { closeSync, linkSync, mkdtempSync, openSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { AppError } from "../../contracts/errors.js";
import { MOBILE_UPLOAD_CHUNK_BYTES } from "../../contracts/mobileUploads.js";
import type { PrivatePdfRangeSource } from "../../ports/privatePdfReader.js";
import { canonicalLocalSourcePath } from "./nodeLocalFileSource.js";

function stageLocalOriginal(destination: string) {
  if (!isAbsolute(destination) || /^[\\/]{2}/u.test(destination) ||
      (process.platform === "win32" && !/^[a-z]:[\\/][^:]*$/iu.test(destination))) {
    throw new AppError("invalid_request", "请指定本机文件的绝对路径");
  }
  const directory = canonicalLocalSourcePath(dirname(destination));
  const target = join(directory, basename(destination));
  const temporary = mkdtempSync(join(directory, ".pi-result-"));
  const staged = join(temporary, "original");
  let fd: number;
  try {
    fd = openSync(staged, "wx", 0o600);
  } catch (error) {
    rmdirSync(temporary);
    throw error;
  }
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    closeSync(fd);
  };
  return {
    write: (bytes: Uint8Array) => writeFileSync(fd, bytes),
    publish() {
      close();
      try {
        linkSync(staged, target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
          throw new AppError("precondition_failed", "目标文件已存在");
        }
        throw error;
      }
    },
    dispose() {
      close();
      unlinkSync(staged);
      rmdirSync(temporary);
    },
  };
}

export function saveLocalOriginal(destination: string, pieces: Iterable<Uint8Array>): void {
  const staged = stageLocalOriginal(destination);
  try {
    for (const piece of pieces) staged.write(piece);
    staged.publish();
  } finally {
    staged.dispose();
  }
}

export async function saveRangedLocalOriginal(
  destination: string,
  source: PrivatePdfRangeSource & { verify(): void },
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const staged = stageLocalOriginal(destination);
  try {
    for (let offset = 0; offset < source.byte_length; offset += MOBILE_UPLOAD_CHUNK_BYTES) {
      const end = Math.min(offset + MOBILE_UPLOAD_CHUNK_BYTES, source.byte_length);
      const bytes = source.read(offset, end);
      if (bytes.byteLength !== end - offset) throw new AppError("precondition_failed", "附件字节不完整");
      staged.write(bytes);
      if (end < source.byte_length) await setImmediate(undefined, { signal });
    }
    source.verify();
    signal?.throwIfAborted();
    staged.publish();
  } finally {
    staged.dispose();
  }
}
