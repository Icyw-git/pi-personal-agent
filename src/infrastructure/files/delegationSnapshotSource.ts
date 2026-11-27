import { isAbsolute, relative, resolve, sep } from "node:path";
import type { DelegationTask } from "../../contracts/agentDelegation.js";
import { AppError } from "../../contracts/errors.js";
import type { OpenDelegationSource } from "../../ports/agentDelegationRunner.js";
import { openLocalPcFile } from "./privatePcFileSource.js";

export function delegationSnapshotSources(roots: ReadonlyMap<string, string>) {
  function open(snapshotId: string, path: string, version?: string) {
    const root = roots.get(snapshotId);
    if (root === undefined || !isAbsolute(root) || isAbsolute(path)) throw new AppError("scope_denied");
    const filePath = resolve(root, path);
    const offset = relative(root, filePath);
    if (offset === "" || offset === ".." || offset.startsWith(`..${sep}`) || isAbsolute(offset)) {
      throw new AppError("scope_denied");
    }
    return openLocalPcFile(filePath, version);
  }

  const openSource: OpenDelegationSource = (id, path, version) => open(id, path, version);
  return {
    openSource,
    bindFiles(snapshotId: string, files: DelegationTask["files"]): DelegationTask["files"] {
      return files.map(({ path, lines }) => {
        const file = open(snapshotId, path);
        try { return { path, lines, version: file.version }; }
        finally { file.close(); }
      });
    },
  };
}
