import { randomUUID } from "node:crypto";
import { lstat, open, opendir, realpath, rename, stat, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import { AppError } from "../../contracts/errors.js";
import { parseInput } from "../../contracts/schemas.js";

const MAX_FILE_BYTES = 64 * 1024;
const MAX_SEARCH_ENTRIES = 1_000;
const MAX_SEARCH_MATCHES = 40;
const workspacePath = z.string().min(1).max(4096);
const readInput = z.strictObject({ path: workspacePath });
const searchInput = z.strictObject({
  query: z.string().min(1).max(256),
  path: workspacePath.optional(),
});
const writeInput = z.strictObject({
  path: workspacePath,
  content: z.string().max(MAX_FILE_BYTES),
});

function isWithin(root: string, target: string): boolean {
  const location = relative(root, target);
  return location !== ".." && !location.startsWith(`..${sep}`) && !isAbsolute(location);
}

function unavailable(): never {
  throw new AppError("precondition_failed", "Workspace item is unavailable");
}

async function scopedPath(root: string, candidate: string): Promise<string> {
  if (isWithin(root, candidate)) {
    const actual = await realpath(candidate).catch(unavailable);
    if (isWithin(root, actual)) return actual;
  }
  throw new AppError("scope_denied", "Requested path is outside the approved workspace");
}

async function readText(path: string, signal?: AbortSignal): Promise<string> {
  const info = await stat(path).catch(unavailable);
  if (!info.isFile()) throw new AppError("invalid_request", "Expected a regular text file");
  if (info.size > MAX_FILE_BYTES) throw new AppError("payload_too_large", "Text file exceeds 64 KiB");
  signal?.throwIfAborted();
  const handle = await open(path, "r").catch(unavailable);
  const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
  let length = 0;
  try {
    while (length < buffer.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length).catch(unavailable);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
  } finally {
    await handle.close();
  }
  if (length > MAX_FILE_BYTES) throw new AppError("payload_too_large", "Text file exceeds 64 KiB");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length));
  } catch {
    throw new AppError("invalid_request", "Expected UTF-8 text");
  }
  if (text.includes("\0")) throw new AppError("invalid_request", "Expected UTF-8 text");
  return text;
}

async function searchText(root: string, start: string, query: string, signal?: AbortSignal): Promise<string> {
  const directories = [start];
  const matches: string[] = [];
  let entries = 0;
  for (const candidate of directories) {
    signal?.throwIfAborted();
    const directory = await scopedPath(root, candidate);
    for await (const entry of await opendir(directory).catch(unavailable)) {
      signal?.throwIfAborted();
      if (++entries > MAX_SEARCH_ENTRIES) {
        return [...matches, "Search stopped at the workspace entry limit."].join("\n");
      }
      const child = join(directory, entry.name);
      if (entry.isDirectory()) {
        directories.push(child);
      } else if (entry.isFile()) {
        let text: string;
        try {
          text = await readText(await scopedPath(root, child), signal);
        } catch (error) {
          if (signal?.aborted || !(error instanceof AppError)) throw error;
          continue;
        }
        for (const [index, line] of text.split(/\r?\n/u).entries()) {
          if (!line.includes(query)) continue;
          matches.push(`${relative(root, child)}:${index + 1}: ${line.slice(0, 200)}`);
          if (matches.length === MAX_SEARCH_MATCHES) {
            return [...matches, "Search stopped at the match limit."].join("\n");
          }
        }
      }
    }
  }
  return matches.length > 0 ? matches.join("\n") : "No matches.";
}

function textResult(text: string) {
  return { content: [{ type: "text" as const, text }], details: {} };
}

async function writeText(root: string, path: string, content: string, signal?: AbortSignal): Promise<string> {
  const byteLength = Buffer.byteLength(content, "utf8");
  if (byteLength > MAX_FILE_BYTES) throw new AppError("payload_too_large", "Text exceeds 64 KiB");
  if (content.includes("\0")) throw new AppError("invalid_request", "Expected UTF-8 text");

  const candidate = resolve(root, path);
  if (candidate === root || !isWithin(root, candidate)) {
    throw new AppError("scope_denied", "Requested path is outside the approved workspace");
  }
  const parent = await scopedPath(root, dirname(candidate));
  const target = join(parent, basename(candidate));
  const existing = await lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") unavailable();
    return undefined;
  });
  if (existing !== undefined) {
    await scopedPath(root, target);
    if (!existing.isFile()) throw new AppError("invalid_request", "Expected a regular text file");
  }

  // Stage in the destination directory so a failed write cannot truncate an existing file.
  signal?.throwIfAborted();
  const temporary = join(parent, `.pi-write-${randomUUID()}.tmp`);
  const mode = existing === undefined ? 0o666 : existing.mode & 0o777;
  const handle = await open(temporary, "wx", mode).catch(unavailable);
  try {
    try {
      await handle.writeFile(content, "utf8").catch(unavailable);
    } finally {
      await handle.close();
    }
    signal?.throwIfAborted();
    await rename(temporary, target).catch(unavailable);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
  return `Wrote ${byteLength} UTF-8 bytes to ${relative(root, target)}.`;
}

/** Only explicit public workspace profiles bind filesystem tools. */
export async function createWorkspaceTools(
  workspaceRoot: string,
  profile: "read-only" | "workspace-write",
): Promise<ToolDefinition[]> {
  if (!isAbsolute(workspaceRoot)) {
    throw new AppError("invalid_request", "An absolute workspace path is required");
  }
  const root = await realpath(workspaceRoot).catch(unavailable);
  if (!(await stat(root).catch(unavailable)).isDirectory()) unavailable();
  const tools: ToolDefinition[] = [
    defineTool({
      name: "read",
      label: "Read",
      description: "Read one UTF-8 text file up to 64 KiB in the approved public workspace.",
      parameters: z.toJSONSchema(readInput),
      async execute(_id, args, signal) {
        const { path } = parseInput(readInput, args);
        return textResult(await readText(await scopedPath(root, resolve(root, path)), signal));
      },
    }),
    defineTool({
      name: "search",
      label: "Search",
      description: "Search for literal text in the approved public workspace or one of its directories.",
      parameters: z.toJSONSchema(searchInput),
      async execute(_id, args, signal) {
        const { path = ".", query } = parseInput(searchInput, args);
        return textResult(await searchText(root, resolve(root, path), query, signal));
      },
    }),
  ];
  if (profile === "workspace-write") {
    tools.push(defineTool({
      name: "write",
      label: "Write",
      description: "Create or replace a UTF-8 text file up to 64 KiB in an existing approved workspace directory.",
      executionMode: "sequential",
      parameters: z.toJSONSchema(writeInput),
      async execute(_id, args, signal) {
        const { path, content } = parseInput(writeInput, args);
        return textResult(await writeText(root, path, content, signal));
      },
    }));
  }
  return tools;
}
