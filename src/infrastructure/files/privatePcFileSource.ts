import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readSync, statSync, type BigIntStats } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { AppError } from "../../contracts/errors.js";
import { MOBILE_AGENT_MAX_FILE_NAME_CHARS } from "../../contracts/mobile.js";
import type { PersonalAgentPrivatePcFolderConfig } from "../../contracts/personalAgentHost.js";
import type { PrivatePcFile, PrivatePcFileMatch, PrivatePcFileRange, PrivatePcFileSource } from "../../ports/privatePcFiles.js";
import { canonicalLocalSourcePath, NodeLocalFileSource } from "./nodeLocalFileSource.js";

const MAX_SEARCH_ENTRIES = 2_000;
const MAX_PC_PREVIEW_BYTES = 256 * 1024 * 1024;
const normalize = (value: string) => value.normalize("NFKC").toLowerCase();

function fileVersion(stat: BigIntStats): string {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
}

function modifiedAt(stat: BigIntStats): string {
  return new Date(Number(stat.mtimeMs)).toISOString();
}

function openPcFileRange(resolvePath: () => string, expectedVersion?: string, maxBytes = MAX_PC_PREVIEW_BYTES): PrivatePcFileRange {
  const path = resolvePath();
  let handle: number | undefined;
  try {
    if (!lstatSync(path).isFile()) throw new AppError("precondition_failed");
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    handle = fd;
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.size === 0n) throw new AppError("precondition_failed");
    if (stat.size > maxBytes) throw new AppError("payload_too_large");
    const byteLength = Number(stat.size);
    const version = fileVersion(stat);
    if (expectedVersion !== undefined && version !== expectedVersion) throw new AppError("precondition_failed");
    return {
      byte_length: byteLength,
      version,
      modified_at: modifiedAt(stat),
      read(begin, end) {
        if (begin < 0 || end <= begin || end > byteLength) throw new AppError("precondition_failed");
        const bytes = new Uint8Array(end - begin);
        let offset = 0;
        while (offset < bytes.length) {
          const count = readSync(fd, bytes, offset, bytes.length - offset, begin + offset);
          if (count === 0) throw new AppError("precondition_failed");
          offset += count;
        }
        return bytes;
      },
      verify() {
        try {
          if (fileVersion(statSync(resolvePath(), { bigint: true })) === version) return;
        } catch {
          // A removed or inaccessible file has the same outcome as a changed file.
        }
        throw new AppError("precondition_failed");
      },
      close() { closeSync(fd); },
    };
  } catch (error) {
    if (handle !== undefined) closeSync(handle);
    throw error instanceof AppError ? error : new AppError("precondition_failed");
  }
}

export function resolveLocalPcFilePath(path: string): string {
  if (!isAbsolute(path) || /^[\\/]{2}/u.test(path) ||
      (process.platform === "win32" && !/^[a-z]:[\\/][^:]*$/iu.test(path))) {
    throw new AppError("invalid_request", "请使用本机文件的绝对路径");
  }
  return canonicalLocalSourcePath(resolve(path));
}

export function openLocalPcFile(path: string, expectedVersion?: string): PrivatePcFileRange {
  return openPcFileRange(() => resolveLocalPcFilePath(path), expectedVersion, Number.MAX_SAFE_INTEGER);
}

function searchPrefix(path: string | undefined): string {
  if (path === undefined) return "";
  const segments = path.split(/[\\/]/u);
  if (segments.some((segment) =>
    segment === "" || segment.startsWith(".") || segment.endsWith(".") ||
    segment.trim() !== segment || /[<>:"|?*\u0000-\u001f\u007f]/u.test(segment))) {
    throw new AppError("invalid_request", "请使用共享目录内的相对路径");
  }
  return join(...segments);
}

export function privatePcFileSource(config: readonly PersonalAgentPrivatePcFolderConfig[]): PrivatePcFileSource {
  const files = new NodeLocalFileSource();
  const folders = new Map(config.map(({ id, path, label }) => [id, { id, root: resolve(path), label: label ?? basename(path) }]));
  const folderLabels = [...folders.values()].map(({ id, label }) => ({ id, label }));

  function filePath(file: PrivatePcFile): string {
    const folder = folders.get(file.folder_id);
    if (folder === undefined) throw new AppError("precondition_failed");
    const path = resolve(folder.root, file.relative_path);
    const inside = relative(folder.root, path);
    if (inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
      throw new AppError("precondition_failed");
    }
    return canonicalLocalSourcePath(path);
  }

  return {
    folders: folderLabels,
    search(query, limit, folderId, relativePath, acceptName) {
      const sought = normalize(query);
      const words = sought.split(/\s+/u).filter(Boolean);
      const matches: { file: PrivatePcFile; rank: number }[] = [];
      const prefix = searchPrefix(relativePath);
      const configured = [...folders.values()];
      const pending = configured
        .filter((folder) => folderId === undefined || folder.id === folderId)
        .map((folder) => ({ folder, prefix, isSearchRoot: true }));
      const partialReasons = new Set<"scan_limit" | "result_limit" | "unavailable">();
      let scanned = 0;
      let unavailableFolders = 0;
      const addMatch = (folder: { id: string; label: string }, path: string, name: string) => {
        if (name.length > MOBILE_AGENT_MAX_FILE_NAME_CHARS || name.trim() !== name ||
            /[\\\u0000-\u001f\u007f]/u.test(name)) return;
        if (acceptName?.(name) === false) return;
        const searchable = normalize(folder.label + " " + path);
        if (!words.every((word) => searchable.includes(word))) return;
        const normalizedName = normalize(name);
        const rank = normalizedName === sought ? 0 : words.every((word) => normalizedName.includes(word)) ? 1 : 2;
        matches.push({ file: { folder_id: folder.id, folder_label: folder.label, relative_path: path, name }, rank });
      };
      for (const { folder, prefix, isSearchRoot } of pending) {
        if (scanned >= MAX_SEARCH_ENTRIES) { partialReasons.add("scan_limit"); break; }
        try {
          const current = canonicalLocalSourcePath(join(folder.root, prefix));
          if (isSearchRoot && relativePath !== undefined && lstatSync(current).isFile()) {
            addMatch(folder, prefix, basename(current));
            continue;
          }
          const directory = opendirSync(current);
          try {
            for (;;) {
              const entry = directory.readSync();
              if (entry === null) break;
              if (scanned >= MAX_SEARCH_ENTRIES) { partialReasons.add("scan_limit"); break; }
              scanned++;
              if (entry.name.startsWith(".")) continue;
              const relativePath = join(prefix, entry.name);
              if (entry.isDirectory()) {
                pending.push({ folder, prefix: relativePath, isSearchRoot: false });
              } else if (entry.isFile()) {
                addMatch(folder, relativePath, entry.name);
              }
            }
          } finally {
            directory.closeSync();
          }
        } catch {
          if (isSearchRoot) unavailableFolders++;
          partialReasons.add("unavailable");
        }
      }
      matches.sort((left, right) => left.rank - right.rank || left.file.relative_path.localeCompare(right.file.relative_path));
      if (matches.length > limit) partialReasons.add("result_limit");
      const selected: PrivatePcFileMatch[] = [];
      for (const { file } of matches.slice(0, limit)) {
        try {
          const stat = statSync(filePath(file), { bigint: true });
          if (!stat.isFile()) {
            partialReasons.add("unavailable");
            continue;
          }
          selected.push({ ...file, byte_length: Number(stat.size), modified_at: modifiedAt(stat), version: fileVersion(stat) });
        } catch {
          partialReasons.add("unavailable");
        }
      }
      return {
        matches: selected,
        partial: partialReasons.size > 0,
        partial_reasons: [...partialReasons],
        folders: folderLabels,
        unavailable_folders: unavailableFolders,
      };
    },
    snapshot: (file, maxBytes) => files.snapshot(filePath(file), maxBytes),
    read: (file, version, maxBytes) => files.read(filePath(file), version, maxBytes),
    openRange: (file, expectedVersion) => openPcFileRange(() => filePath(file), expectedVersion),
  };
}
