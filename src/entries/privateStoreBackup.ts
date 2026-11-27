import { isAbsolute } from "node:path";
import { AppError, isAppError } from "../contracts/errors.js";
import {
  createPrivateStoreBackup,
  stagePrivateStoreBackup,
  verifyPrivateStoreBackup,
} from "../infrastructure/sqlite/privateStoreBackup.js";
import {
  createCheckpointedPrivateStoreBackup,
  stageCheckpointedPrivateStoreBackup,
} from "../infrastructure/sqlite/privateStoreCheckpoint.js";
import { assertPrivateLocation, printSummary } from "./r6Shared.js";

function privatePath(path: string): string {
  if (!isAbsolute(path)) throw new AppError("invalid_request", "请使用绝对目录路径");
  return assertPrivateLocation(path);
}

async function main(argv: readonly string[]): Promise<void> {
  const [mode, source, target, flag, checkpoint, match] = argv;
  if (mode === "verify" && source !== undefined && argv.length === 2) {
    const manifest = await verifyPrivateStoreBackup(privatePath(source));
    printSummary({ status: "verified", schema_version: manifest.schema_version, bytes: manifest.bytes });
    return;
  }
  const matchCurrent = mode === "stage" && argv.length === 6 && match === "--match-current";
  if ((mode === "create" || mode === "stage") && source !== undefined && target !== undefined &&
    (argv.length === 3 || (flag === "--checkpoint" && checkpoint !== undefined && (argv.length === 5 || matchCurrent)))) {
    const input = privatePath(source);
    const output = privatePath(target);
    const operation = mode === "create" ? createPrivateStoreBackup : stagePrivateStoreBackup;
    const authority = checkpoint === undefined ? undefined : privatePath(checkpoint);
    const checked = authority === undefined ? undefined : mode === "create"
      ? await createCheckpointedPrivateStoreBackup(input, output, authority)
      : await stageCheckpointedPrivateStoreBackup(input, output, authority, matchCurrent);
    const manifest = checked?.manifest ?? await operation(input, output);
    printSummary({
      status: mode === "create" ? "created" : "staged",
      schema_version: manifest.schema_version,
      bytes: manifest.bytes,
      ...(checked === undefined ? {} : { checkpoint_revision: checked.revision }),
      ...(matchCurrent ? { current_records_matched: true } : {}),
    });
    return;
  }
  throw new AppError("invalid_request", "用法为 privateStoreBackup.js create <数据目录> <新备份目录> [--checkpoint <文件>] | verify <备份目录> | stage <备份目录> <新核验目录> [--checkpoint <文件> [--match-current]]");
}

if (import.meta.main) {
  void main(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(`${isAppError(error) ? error.message : "未能处理私有库备份，请检查指定目录及访问权限。"}\n`);
    process.exitCode = 1;
  });
}
