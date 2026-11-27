import { describe, expect, it } from "vitest";
import { readPrivateArchive } from "../../src/adapters/documents/zipArchive.js";
import type { PrivatePdfRangeSource } from "../../src/ports/privatePdfReader.js";
import { syntheticArchive } from "../support/zipFixtures.js";

describe("private ZIP archive reader", () => {
  it("lists only safe files and reads an entry by its stable filtered index", async () => {
    const archive = syntheticArchive();
    const listing = await readPrivateArchive.list(archive);
    expect(listing).toMatchObject({
      total_entries: 4,
      truncated: false,
      skipped_unsafe: 1,
      entries: [
        { index: 1, path: "notes/readme.md", byte_length: 20, protected: false },
        { index: 2, path: "data/rows.csv", byte_length: 19, protected: false },
      ],
    });
    const entry = await readPrivateArchive.readEntry(archive, 1);
    expect(entry.path).toBe("notes/readme.md");
    expect(Buffer.from(entry.data).toString("utf8")).toBe("# Synthetic archive\n");
    await expect(readPrivateArchive.readEntry(archive, 1, undefined, 19)).rejects.toMatchObject({ code: "payload_too_large" });
    await expect(readPrivateArchive.readEntry(archive, 3)).rejects.toThrow(/不存在/u);
  });

  it("uses random ranges for large stored archives", async () => {
    const archive = syntheticArchive();
    const reads: Array<readonly [number, number]> = [];
    const source: PrivatePdfRangeSource = {
      byte_length: archive.byteLength,
      read(begin, end) {
        reads.push([begin, end]);
        return archive.subarray(begin, end);
      },
    };
    const listing = await readPrivateArchive.list(source);
    expect(listing.entries.map(({ path }) => path)).toEqual([
      "notes/readme.md",
      "data/rows.csv",
    ]);
    expect(Buffer.from((await readPrivateArchive.readEntry(source, 2)).data).toString("utf8"))
      .toBe("name,value\nalpha,1\n");
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every(([start, end]) => start >= 0 && end > start)).toBe(true);
  });
});
