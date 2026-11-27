import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { AppError } from "../../contracts/errors.js";

function identifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function readSchema(db: DatabaseSync) {
  return db.prepare(`
    SELECT type, name, tbl_name, sql
    FROM sqlite_schema
    WHERE name NOT GLOB 'sqlite_*'
    ORDER BY type, name
  `).all();
}

function sameRows(current: DatabaseSync, staged: DatabaseSync, table: string): boolean {
  const key = current.prepare("SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk")
    .all(table)
    .map(({ name }) => identifier(String(name)) + " COLLATE BINARY");
  const sql = `SELECT * FROM ${identifier(table)} ORDER BY ${key.length === 0 ? "rowid" : key.join(", ")}`;
  const currentRows = current.prepare(sql);
  const stagedRows = staged.prepare(sql);
  currentRows.setReadBigInts(true);
  stagedRows.setReadBigInts(true);
  const other = stagedRows.iterate();
  try {
    for (const row of currentRows.iterate()) {
      const next = other.next();
      if (next.done || !isDeepStrictEqual(row, next.value)) return false;
    }
    return other.next().done === true;
  } finally {
    other.return?.();
  }
}

/** Compare the committed records, independently of how SQLite laid out the pages. */
export function assertPrivateStoreMatchesCurrent(currentFile: string, stagedFile: string): void {
  const current = new DatabaseSync(currentFile, { readOnly: true });
  try {
    const staged = new DatabaseSync(stagedFile, { readOnly: true });
    try {
      current.exec("PRAGMA busy_timeout = 5000; BEGIN");
      staged.exec("BEGIN");
      const schema = readSchema(current);
      const matches = isDeepStrictEqual(schema, readSchema(staged)) &&
        schema.every(({ type, name }) => type !== "table" || sameRows(current, staged, String(name)));
      if (!matches) throw new AppError("precondition_failed", "当前私有库与备份的记录不同，请核对备份之后的变更");
    } finally {
      staged.close();
    }
  } finally {
    current.close();
  }
}
