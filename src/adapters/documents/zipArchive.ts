import { Readable } from "node:stream";
import {
  fromBufferPromise,
  fromRandomAccessReaderPromise,
  getFileNameLowLevel,
  RandomAccessReader,
  type Entry,
  type ZipFile,
} from "yauzl";
import { AppError } from "../../contracts/errors.js";
import type {
  PrivateArchiveInput,
  PrivateArchiveListing,
  PrivateArchiveReader,
} from "../../ports/privateArchiveReader.js";
import type { PrivatePdfRangeSource } from "../../ports/privatePdfReader.js";

const MAX_LIST_ENTRIES = 500;
const MAX_SCAN_ENTRIES = 5_000;
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;

function safeArchivePath(value: string): string | undefined {
  const normalized = value
    .replace(/\\/gu, "/")
    .replace(/\/+/gu, "/")
    .replace(/^(?:\.\/)+/u, "");
  if (
    normalized === "" ||
    normalized === "." ||
    normalized.length > 1_024 ||
    normalized.startsWith("/") ||
    /^[a-z]:/iu.test(normalized) ||
    /[\u0000-\u001f\u007f]/u.test(normalized) ||
    normalized.split("/").some((part) => part === "." || part === "..")
  ) {
    return undefined;
  }
  return normalized;
}

function entryPath(entry: Entry): string {
  return getFileNameLowLevel(
    entry.generalPurposeBitFlag,
    entry.fileNameRaw,
    entry.extraFields,
    false,
  );
}

function isDirectory(path: string): boolean {
  return path.endsWith("/");
}

async function openArchive(
  input: PrivateArchiveInput,
  signal?: AbortSignal,
): Promise<ZipFile> {
  if (input instanceof Uint8Array) {
    return fromBufferPromise(Buffer.from(input), {
      autoClose: false,
      decodeStrings: false,
    });
  }
  const source = input as PrivatePdfRangeSource;
  class ArchiveRanges extends RandomAccessReader {
    override _readStreamForRange(start: number, end: number): Readable {
      return Readable.from((function* () {
        for (let offset = start; offset < end; offset += 64 * 1024) {
          signal?.throwIfAborted();
          yield Buffer.from(source.read(offset, Math.min(end, offset + 64 * 1024)));
        }
      })(), { objectMode: false });
    }
  }
  return fromRandomAccessReaderPromise(
    new ArchiveRanges(),
    source.byte_length,
    { autoClose: false, decodeStrings: false },
  );
}

async function list(
  input: PrivateArchiveInput,
  signal?: AbortSignal,
): Promise<PrivateArchiveListing> {
  const zip = await openArchive(input, signal);
  try {
    const entries: PrivateArchiveListing["entries"][number][] = [];
    let scanned = 0;
    let skippedUnsafe = 0;
    for await (const entry of zip.eachEntry()) {
      signal?.throwIfAborted();
      scanned += 1;
      const path = safeArchivePath(entryPath(entry));
      if (path === undefined) {
        skippedUnsafe += 1;
      } else if (!isDirectory(path)) {
        entries.push({
          index: entries.length + 1,
          path,
          byte_length: entry.uncompressedSize,
          compressed_length: entry.compressedSize,
          protected: entry.isEncrypted(),
        });
        if (entries.length === MAX_LIST_ENTRIES) break;
      }
      if (scanned === MAX_SCAN_ENTRIES) break;
    }
    return {
      total_entries: zip.entryCount,
      entries,
      truncated: scanned < zip.entryCount,
      skipped_unsafe: skippedUnsafe,
    };
  } finally {
    zip.close();
  }
}

async function readEntry(
  input: PrivateArchiveInput,
  index: number,
  signal?: AbortSignal,
  maxBytes = MAX_ENTRY_BYTES,
): Promise<{ readonly path: string; readonly data: Uint8Array }> {
  if (!Number.isSafeInteger(index) || index < 1 || index > MAX_LIST_ENTRIES) {
    throw new AppError("precondition_failed", "压缩包条目不存在");
  }
  const zip = await openArchive(input, signal);
  const byteLimit = Math.min(maxBytes, MAX_ENTRY_BYTES);
  try {
    let safeIndex = 0;
    let scanned = 0;
    for await (const entry of zip.eachEntry()) {
      signal?.throwIfAborted();
      scanned += 1;
      if (scanned > MAX_SCAN_ENTRIES) break;
      const path = safeArchivePath(entryPath(entry));
      if (path === undefined || isDirectory(path)) continue;
      safeIndex += 1;
      if (safeIndex !== index) continue;
      if (entry.isEncrypted()) throw new AppError("precondition_failed", "压缩包条目已加密");
      if (entry.uncompressedSize > byteLimit) {
        throw new AppError("payload_too_large", "压缩包条目超过预览上限");
      }
      const chunks: Buffer[] = [];
      let received = 0;
      for await (const chunk of await zip.openReadStreamPromise(entry) as AsyncIterable<Buffer>) {
        signal?.throwIfAborted();
        received += chunk.byteLength;
        if (received > byteLimit) {
          throw new AppError("payload_too_large", "压缩包条目超过预览上限");
        }
        chunks.push(chunk);
      }
      if (received !== entry.uncompressedSize) {
        throw new AppError("precondition_failed", "压缩包条目不完整");
      }
      return { path, data: Buffer.concat(chunks, received) };
    }
    throw new AppError("precondition_failed", "压缩包条目不存在");
  } finally {
    zip.close();
  }
}

export const readPrivateArchive: PrivateArchiveReader = { list, readEntry };
