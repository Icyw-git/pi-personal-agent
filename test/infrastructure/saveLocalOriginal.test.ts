import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { MOBILE_UPLOAD_CHUNK_BYTES } from "../../src/contracts/mobileUploads.js";
import { saveRangedLocalOriginal } from "../../src/infrastructure/files/saveLocalOriginal.js";

it("removes staged bytes when a multi-chunk file export is cancelled", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-export-cancel-")));
  try {
    const stop = new AbortController();
    const visited: number[] = [];
    await expect(saveRangedLocalOriginal(join(root, "original.bin"), {
      byte_length: MOBILE_UPLOAD_CHUNK_BYTES + 8,
      read(begin, end) {
        visited.push(begin);
        stop.abort();
        return new Uint8Array(end - begin);
      },
      verify() { throw new Error("cancelled export must not publish"); },
    }, stop.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(visited).toEqual([0]);
    expect(readdirSync(root)).toEqual([]);
  } finally {
    rmSync(root, { recursive: true });
  }
});
