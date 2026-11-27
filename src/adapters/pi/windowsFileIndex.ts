import { execFile } from "node:child_process";
import { lstat } from "node:fs/promises";
import { win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import { AppError } from "../../contracts/errors.js";
import { parseInput } from "../../contracts/schemas.js";
import type { LaneToolDefinition } from "../../ports/laneRunner.js";

const LOCAL_PATH = /^[a-z]:[\\/][^:\u0000-\u001f]*$/iu;
const nameFragment = z.string().trim().min(1).max(180);
const contentFragment = z.string().trim().min(1).max(180);
const input = z.strictObject({
  query: z.union([nameFragment, z.array(nameFragment).min(1).max(6)]).optional()
    .describe("One literal filename fragment, or several fragments that must all appear in the filename."),
  content: z.union([contentFragment, z.array(contentFragment).min(1).max(4)]).optional()
    .describe("One literal phrase, or several phrases that must all appear in indexed file contents."),
  extension: z.string().trim().max(32).regex(/^\.?[^.\s\\/:*?"<>|]+$/u).optional()
    .describe("Filter by the final file extension when known, for example pdf or .xlsx."),
  path: z.string().max(4096).regex(LOCAL_PATH).optional(),
  limit: z.number().int().min(1).max(30).default(10),
});

const runFile = promisify(execFile);
const queryScript = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ((Get-Service -Name WSearch).Status -ne 'Running') { exit 1 }
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$database = New-Object System.Data.OleDb.OleDbConnection("Provider=Search.CollatorDSO;Extended Properties='Application=Windows';")
try {
  $database.Open()
  $query = $database.CreateCommand()
  $query.CommandTimeout = 2
  $query.CommandText = $env:PI_LOCAL_FILE_INDEX_QUERY
  $cursor = $query.ExecuteReader()
  try {
    $urls = @(while ($cursor.Read()) { $cursor.GetString(0) })
    ConvertTo-Json -InputObject $urls -Compress
  } finally { $cursor.Dispose() }
} finally { $database.Dispose() }
`;
type ReadIndex = (sql: string, signal?: AbortSignal) => Promise<readonly string[]>;

async function readWindowsIndex(sql: string, signal?: AbortSignal): Promise<readonly string[]> {
  const powershell = win32.join(
    process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe",
  );
  const { stdout } = await runFile(powershell, ["-NoProfile", "-NonInteractive", "-Command", queryScript], {
    env: { ...process.env, PI_LOCAL_FILE_INDEX_QUERY: sql },
    windowsHide: true,
    timeout: 4_000,
    maxBuffer: 256 * 1024,
    ...(signal === undefined ? {} : { signal }),
  });
  return z.array(z.string()).parse(JSON.parse(stdout));
}

function sqlString(value: string): string {
  return "'" + value.replaceAll("'", "''") + "'";
}

function filenamePredicate(fragment: string): string {
  const like = "%" + fragment.replace(/[%_\[\]]/gu, (char) => "[" + char + "]") + "%";
  return `System.FileName LIKE ${sqlString(like)}`;
}

function contentPredicate(fragment: string): string {
  return `CONTAINS(System.Search.Contents, ${sqlString(`"${fragment.replaceAll('"', '""')}"`)})`;
}

function indexedFilePath(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.hash !== "" || parsed.search !== "") return undefined;
    const path = fileURLToPath(parsed, { windows: true });
    return LOCAL_PATH.test(path) ? path : undefined;
  } catch {
    return undefined;
  }
}

export function createWindowsFileIndexTool(readIndex: ReadIndex = readWindowsIndex): LaneToolDefinition {
  return {
    name: "search_indexed_pc_files",
    label: "通过 Windows 索引查找文件",
    description: "Quickly find candidate local file paths using the existing Windows index. Combine remembered filename fragments or indexed content phrases and use an extension or absolute folder when known. Inspect or grep suitable hits directly. Coverage is partial. If the index is unavailable or finds no suitable match, use find or grep in the most likely directories.",
    parameters: z.toJSONSchema(input, { io: "input" }),
    async execute(_id, args, signal) {
      const startedAt = performance.now();
      const { query, content, path, extension, limit } = parseInput(input, args);
      const directory = path === undefined ? undefined : win32.normalize(path);
      const scope = "file:" + (directory?.replaceAll("\\", "/") ?? "");
      const nameFragments = query === undefined ? [] : typeof query === "string" ? [query] : query;
      const contentFragments = content === undefined ? [] : typeof content === "string" ? [content] : content;
      if (nameFragments.length === 0 && contentFragments.length === 0) {
        throw new AppError("invalid_request", "请提供文件名线索或正文线索");
      }
      const fileExtension = extension === undefined ? undefined : `.${extension.replace(/^\./u, "").toLowerCase()}`;
      const predicates = [
        `SCOPE=${sqlString(scope)}`,
        ...nameFragments.map(filenamePredicate),
        ...contentFragments.map(contentPredicate),
      ];
      if (fileExtension !== undefined) predicates.push(`System.FileExtension=${sqlString(fileExtension)}`);
      const sql = `SELECT TOP ${limit + 1} System.ItemUrl FROM SystemIndex WHERE ${predicates.join(" AND ")}`;
      signal?.throwIfAborted();
      let urls: readonly string[];
      try {
        urls = await readIndex(sql, signal);
      } catch {
        signal?.throwIfAborted();
        return JSON.stringify({
          status: "unavailable", coverage: "indexed_only", directory, extension: fileExtension,
          ...(contentFragments.length === 0 ? {} : { searched_content: true }),
          elapsed_ms: Math.round(performance.now() - startedAt), files: [],
        });
      }
      signal?.throwIfAborted();
      const candidates = new Map<string, string>();
      for (const url of urls) {
        const candidate = indexedFilePath(url);
        if (candidate === undefined) continue;
        if (fileExtension !== undefined && win32.extname(candidate).toLowerCase() !== fileExtension) continue;
        if (directory !== undefined) {
          const relative = win32.relative(directory, candidate);
          if (relative === "" || relative === ".." || relative.startsWith("..\\") || win32.isAbsolute(relative)) continue;
        }
        candidates.set(candidate.toLowerCase(), candidate);
      }
      const verified = await Promise.all([...candidates.values()].map(async (candidate) => {
        const stat = await lstat(candidate).catch(() => undefined);
        return stat?.isFile() ? { path: candidate, name: win32.basename(candidate) } : undefined;
      }));
      signal?.throwIfAborted();
      const files = verified.filter((entry) => entry !== undefined).slice(0, limit);
      return JSON.stringify({
        status: "ok", coverage: "indexed_only", directory, extension: fileExtension,
        ...(contentFragments.length === 0 ? {} : { searched_content: true }),
        elapsed_ms: Math.round(performance.now() - startedAt), files, limited: urls.length > limit,
      });
    },
  };
}
