import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AppError } from "../../contracts/errors.js";
import {
  createPrivateStoreBackup,
  privateStoreBackupManifestSchema,
  stagePrivateStoreBackup,
} from "./privateStoreBackup.js";

const APPLICATION_ID = 0x50494152;

function childPath(path: string): string {
  return join(realpathSync(dirname(path)), basename(path));
}

function checkpointFile(path: string, ...separateFrom: string[]): string {
  const file = childPath(path);
  for (const directory of separateFrom) {
    const offset = relative(directory, file);
    if (!offset || (!isAbsolute(offset) && offset !== ".." && !offset.startsWith(`..${sep}`))) {
      throw new AppError("invalid_request", "恢复检查点须保存在数据、备份及核验目录之外");
    }
  }
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat !== undefined && !stat.isFile()) throw new AppError("invalid_request", "恢复检查点必须是普通文件");
  return file;
}

function applicationId(db: DatabaseSync): unknown {
  return db.prepare("PRAGMA application_id").get()?.application_id;
}

function readCheckpoint(db: DatabaseSync) {
  if (applicationId(db) !== APPLICATION_ID) {
    throw new AppError("precondition_failed", "没有有效的独立恢复检查点");
  }
  return db.prepare("SELECT source_root, revision, manifest FROM private_store_checkpoint WHERE singleton = 1").get();
}

function initializeCheckpoint(db: DatabaseSync): void {
  if (applicationId(db) === APPLICATION_ID) return;
  if (applicationId(db) !== 0 || db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get() !== undefined) {
    throw new AppError("precondition_failed", "指定文件不是本工作台的恢复检查点");
  }
  db.exec(`
    PRAGMA application_id = ${APPLICATION_ID};
    CREATE TABLE private_store_checkpoint (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      source_root TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      manifest TEXT NOT NULL
    ) STRICT;
  `);
}

export async function createCheckpointedPrivateStoreBackup(dataRoot: string, backupRoot: string, checkpointPath: string) {
  const source = realpathSync(dataRoot);
  const db = new DatabaseSync(checkpointFile(checkpointPath, source, childPath(backupRoot)));
  try {
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL; BEGIN IMMEDIATE");
    initializeCheckpoint(db);
    const current = readCheckpoint(db);
    if (current !== undefined && (typeof current.source_root !== "string" || relative(source, current.source_root) !== "")) {
      throw new AppError("precondition_failed", "该恢复检查点已绑定其他数据目录");
    }
    const manifest = await createPrivateStoreBackup(source, backupRoot);
    const revision = Number(current?.revision ?? 0) + 1;
    db.prepare(`
      INSERT INTO private_store_checkpoint(singleton, source_root, revision, manifest)
      VALUES (1, ?, ?, ?)
      ON CONFLICT(singleton) DO UPDATE SET revision = excluded.revision, manifest = excluded.manifest
    `).run(source, revision, JSON.stringify(manifest));
    db.exec("COMMIT");
    return { manifest, revision };
  } finally {
    // SQLite rolls back an uncommitted checkpoint if backup creation fails.
    db.close();
  }
}

export async function stageCheckpointedPrivateStoreBackup(
  backupRoot: string,
  stagingRoot: string,
  checkpointPath: string,
  matchCurrent = false,
) {
  const db = new DatabaseSync(
    checkpointFile(checkpointPath, realpathSync(backupRoot), childPath(stagingRoot)),
    { readOnly: true },
  );
  try {
    db.exec("PRAGMA busy_timeout = 5000; BEGIN");
    const trusted = readCheckpoint(db);
    if (typeof trusted?.manifest !== "string" || typeof trusted.revision !== "number" || typeof trusted.source_root !== "string") {
      throw new AppError("precondition_failed", "独立恢复检查点尚未登记备份");
    }
    const expected = privateStoreBackupManifestSchema.parse(JSON.parse(trusted.manifest) as unknown);
    const manifest = await stagePrivateStoreBackup(backupRoot, stagingRoot, expected, matchCurrent ? trusted.source_root : undefined);
    return { manifest, revision: trusted.revision };
  } finally {
    db.close();
  }
}
