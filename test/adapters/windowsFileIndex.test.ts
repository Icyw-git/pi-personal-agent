import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";
import { createWindowsFileIndexTool } from "../../src/adapters/pi/windowsFileIndex.js";

it("queries literal name fragments in a directory and marks an unavailable index for fallback", async () => {
  const read = vi.fn().mockRejectedValue(new Error("index unavailable"));
  const tool = createWindowsFileIndexTool(read);
  const result = await tool.execute("search", { query: "O'Brien_100%[a]", path: "D:\\O'Brien", limit: 3 });
  expect(read).toHaveBeenCalledWith(
    "SELECT TOP 4 System.ItemUrl FROM SystemIndex WHERE SCOPE='file:D:/O''Brien' AND System.FileName LIKE '%O''Brien[_]100[%][[]a[]]%'",
    undefined,
  );
  expect(JSON.parse(result)).toEqual({
    status: "unavailable", coverage: "indexed_only", directory: "D:\\O'Brien", elapsed_ms: expect.any(Number), files: [],
  });
});

it("cancels before querying the index", async () => {
  const read = vi.fn();
  const tool = createWindowsFileIndexTool(read);
  await expect(tool.execute("search", { query: "synthetic" }, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  expect(read).not.toHaveBeenCalled();
});

it("combines multiple literal name fragments and a file extension before limiting results", async () => {
  const read = vi.fn().mockResolvedValue([]);
  const tool = createWindowsFileIndexTool(read);
  const result = await tool.execute("search", {
    query: ["MDP", "理论 100%"], extension: ".PDF", path: "D:\\讲义", limit: 2,
  });

  expect(read).toHaveBeenCalledExactlyOnceWith(
    "SELECT TOP 3 System.ItemUrl FROM SystemIndex WHERE SCOPE='file:D:/讲义' AND System.FileName LIKE '%MDP%' AND System.FileName LIKE '%理论 100[%]%' AND System.FileExtension='.pdf'",
    undefined,
  );
  expect(JSON.parse(result)).toMatchObject({ status: "ok", coverage: "indexed_only", extension: ".pdf", files: [] });
});

it("narrows indexed content candidates with literal phrases", async () => {
  const read = vi.fn().mockResolvedValue([]);
  const tool = createWindowsFileIndexTool(read);
  const result = await tool.execute("search", {
    content: ["项目 计划", 'O"Brien'], extension: "docx", path: "D:\\资料", limit: 4,
  });

  expect(read).toHaveBeenCalledExactlyOnceWith(
    "SELECT TOP 5 System.ItemUrl FROM SystemIndex WHERE SCOPE='file:D:/资料' AND CONTAINS(System.Search.Contents, '\"项目 计划\"') AND CONTAINS(System.Search.Contents, '\"O\"\"Brien\"') AND System.FileExtension='.docx'",
    undefined,
  );
  expect(JSON.parse(result)).toMatchObject({
    status: "ok", coverage: "indexed_only", extension: ".docx", searched_content: true, files: [],
  });
});

it("requires a filename or content clue", async () => {
  const read = vi.fn();
  const tool = createWindowsFileIndexTool(read);
  await expect(tool.execute("search", {})).rejects.toMatchObject({ code: "invalid_request" });
  expect(read).not.toHaveBeenCalled();
});

it.skipIf(process.platform !== "win32")("returns only existing local files within the requested folder", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-index-test-"));
  try {
    const folder = join(root, "scope");
    const outside = join(root, "scope-other");
    mkdirSync(folder);
    mkdirSync(outside);
    const candidate = join(folder, "预算 #1.txt");
    const ambiguous = join(folder, "预算 #2.txt");
    const otherFormat = join(folder, "预算 #1.md");
    const unrelated = join(outside, "预算 #1.txt");
    writeFileSync(candidate, "synthetic");
    writeFileSync(ambiguous, "synthetic");
    writeFileSync(otherFormat, "synthetic");
    writeFileSync(unrelated, "synthetic");
    const tool = createWindowsFileIndexTool(async () => [
      pathToFileURL(candidate).href, pathToFileURL(candidate).href,
      pathToFileURL(unrelated).href, pathToFileURL(join(folder, "预算已删除.txt")).href,
      pathToFileURL(ambiguous).href + "#ambiguous",
      pathToFileURL(otherFormat).href, pathToFileURL(folder).href,
      "file://remote.example.test/share/预算.txt", "mapi://synthetic",
    ]);
    expect(JSON.parse(await tool.execute("search", { query: "预算", path: folder, extension: "TXT" }))).toEqual({
      status: "ok", coverage: "indexed_only", directory: folder, extension: ".txt", elapsed_ms: expect.any(Number),
      files: [{ path: candidate, name: "预算 #1.txt" }], limited: false,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
