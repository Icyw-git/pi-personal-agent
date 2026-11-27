import { createHash } from "node:crypto";
import {
  copyFileSync, createReadStream, lstatSync, mkdirSync, readFileSync,
  realpathSync, rmdirSync, rmSync, writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { DOMAIN_DB_SCHEMA_VERSION } from "../../contracts/common.js";
import { AppError } from "../../contracts/errors.js";
import { assertPrivateStoreMatchesCurrent } from "./privateStoreConsistency.js";

const DATABASE_NAME = "private-domain.sqlite";
const MANIFEST_NAME = "manifest.json";
export const privateStoreBackupManifestSchema = z.strictObject({
  format: z.literal("pi_private_store_v1"),
  created_at: z.iso.datetime(),
  schema_version: z.number().int().min(1).max(DOMAIN_DB_SCHEMA_VERSION),
  bytes: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
});

export type PrivateStoreBackupManifest = z.infer<typeof privateStoreBackupManifestSchema>;

function readManifest(directory: string): PrivateStoreBackupManifest {
  const file = join(directory, MANIFEST_NAME);
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new AppError("precondition_failed", "备份缺少完整性清单");
  }
  try {
    return privateStoreBackupManifestSchema.parse(JSON.parse(readFileSync(file, "utf8")) as unknown);
  } catch {
    throw new AppError("precondition_failed", "备份完整性清单无效");
  }
}

function inspectDatabase(file: string): number {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (db.prepare("PRAGMA integrity_check(1)").get()?.integrity_check !== "ok" ||
      db.prepare("PRAGMA foreign_key_check").get() !== undefined) {
      throw new AppError("precondition_failed", "备份数据库完整性检查失败");
    }
    const version = db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()?.version;
    if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1 || version > DOMAIN_DB_SCHEMA_VERSION) {
      throw new AppError("precondition_failed", "当前工作台无法核验备份的数据库版本");
    }
    return version;
  } finally {
    db.close();
  }
}

async function digest(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

function databaseFile(directory: string): string {
  const file = join(directory, DATABASE_NAME);
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new AppError("precondition_failed", "目录中缺少私有数据库文件");
  }
  return file;
}

async function createAtNewDirectory<T>(
  inputDirectory: string,
  outputDirectory: string,
  create: (directory: string) => Promise<T>,
): Promise<T> {
  const output = join(realpathSync(dirname(outputDirectory)), basename(outputDirectory));
  const fromInput = relative(realpathSync(inputDirectory), output);
  if (!fromInput || (!isAbsolute(fromInput) && fromInput !== ".." && !fromInput.startsWith(`..${sep}`))) {
    throw new AppError("invalid_request", "输出目录必须在源目录之外");
  }
  mkdirSync(output, { mode: 0o700 });
  try {
    return await create(output);
  } catch (error) {
    for (const file of [MANIFEST_NAME, DATABASE_NAME, `${DATABASE_NAME}-wal`, `${DATABASE_NAME}-shm`, `${DATABASE_NAME}-journal`]) {
      rmSync(join(output, file), { force: true });
    }
    rmdirSync(output);
    throw error;
  }
}

async function verifyDatabase(file: string, manifest: PrivateStoreBackupManifest): Promise<void> {
  if (lstatSync(file).size !== manifest.bytes || await digest(file) !== manifest.sha256) {
    throw new AppError("precondition_failed", "备份大小或摘要与完整性清单不符");
  }
  if (inspectDatabase(file) !== manifest.schema_version) {
    throw new AppError("precondition_failed", "备份数据库版本与完整性清单不符");
  }
}

export async function createPrivateStoreBackup(
  dataRoot: string,
  backupRoot: string,
): Promise<PrivateStoreBackupManifest> {
  const source = databaseFile(dataRoot);
  return createAtNewDirectory(dataRoot, backupRoot, async (output) => {
    const destination = join(output, DATABASE_NAME);
    const reader = new DatabaseSync(source, { readOnly: true });
    try {
      await backup(reader, destination);
    } finally {
      reader.close();
    }
    const db = new DatabaseSync(destination);
    try {
      db.exec("PRAGMA journal_mode = DELETE");
    } finally {
      db.close();
    }
    const manifest = privateStoreBackupManifestSchema.parse({
      format: "pi_private_store_v1",
      created_at: new Date().toISOString(),
      schema_version: inspectDatabase(destination),
      bytes: lstatSync(destination).size,
      sha256: await digest(destination),
    });
    writeFileSync(join(output, MANIFEST_NAME), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    return manifest;
  });
}

export async function verifyPrivateStoreBackup(backupRoot: string): Promise<PrivateStoreBackupManifest> {
  const manifest = readManifest(backupRoot);
  await verifyDatabase(databaseFile(backupRoot), manifest);
  return manifest;
}

export async function stagePrivateStoreBackup(
  backupRoot: string,
  stagingRoot: string,
  expectedManifest?: PrivateStoreBackupManifest,
  currentDataRoot?: string,
): Promise<PrivateStoreBackupManifest> {
  const manifest = readManifest(backupRoot);
  if (expectedManifest !== undefined && !isDeepStrictEqual(manifest, expectedManifest)) {
    throw new AppError("precondition_failed", "备份与当前恢复检查点不符");
  }
  const source = databaseFile(backupRoot);
  return createAtNewDirectory(backupRoot, stagingRoot, async (output) => {
    const destination = join(output, DATABASE_NAME);
    copyFileSync(source, destination);
    await verifyDatabase(destination, manifest);
    if (currentDataRoot !== undefined) {
      assertPrivateStoreMatchesCurrent(databaseFile(currentDataRoot), destination);
    }
    return manifest;
  });
}
