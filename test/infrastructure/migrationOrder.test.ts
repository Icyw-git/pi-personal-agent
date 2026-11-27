/**
 * AUDIT-26：迁移顺序与中断恢复。
 *
 * 只使用临时库：验证迁移严格递增执行、已提交版本之上的中断可重放，
 * 以及缺口只允许补放“只新增表”的迁移。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { DOMAIN_DB_SCHEMA_VERSION } from "../../src/contracts/common.js";
import { AppError } from "../../src/contracts/errors.js";
import { migrateDomainDatabase } from "../../src/infrastructure/sqlite/migrations.js";

const NOW = "2026-11-17T00:00:00.000Z";
const roots: string[] = [];

function tempDb(): DatabaseSync {
  const root = mkdtempSync(join(tmpdir(), "pi-audit26-"));
  roots.push(root);
  return new DatabaseSync(join(root, "private-domain.sqlite"));
}

afterEach(() => {
  while (roots.length > 0) {
    rmSync(roots.pop() as string, { recursive: true, force: true });
  }
});

function versions(db: DatabaseSync): readonly number[] {
  const rows = db
    .prepare("SELECT version FROM schema_migrations ORDER BY version")
    .all() as unknown as readonly { readonly version: number }[];
  return rows.map((row) => row.version);
}

function tableExists(db: DatabaseSync, name: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name);
  return row !== undefined;
}

function codeOf(action: () => unknown): string {
  try {
    action();
    return "unexpected_success";
  } catch (error) {
    return error instanceof AppError ? error.code : "internal_error";
  }
}

describe("AUDIT-26 迁移顺序与缺口", () => {
  it("从 v64 增加提案意见栏和步骤进度栏并可重复启动", () => {
    const db = tempDb();
    migrateDomainDatabase(db, NOW);
    db.exec("ALTER TABLE suggestion_prompts DROP COLUMN revision_feedback_json;");
    db.exec("ALTER TABLE suggestion_prompts DROP COLUMN preparation_step_states_json;");
    db.prepare("DELETE FROM schema_migrations WHERE version > 64").run();
    migrateDomainDatabase(db, NOW);
    migrateDomainDatabase(db, NOW);
    expect(db.prepare("PRAGMA table_info(suggestion_prompts)").all().map(({ name }) => name))
      .toEqual(expect.arrayContaining(["revision_feedback_json", "preparation_step_states_json"]));
    expect(versions(db).at(-1)).toBe(DOMAIN_DB_SCHEMA_VERSION);
    db.close();
  });

  it("从 v63 迁移保留上传草稿正文与归属", () => {
    const db = tempDb();
    migrateDomainDatabase(db, NOW);
    db.exec("ALTER TABLE mobile_agent_upload_drafts DROP COLUMN options_json;");
    db.prepare("DELETE FROM schema_migrations WHERE version = 64").run();
    db.prepare(`INSERT INTO mobile_agent_upload_drafts (request_id, actor_key, input, updated_at)
      VALUES (?, ?, ?, ?)`).run("request_old_upload_draft", "synthetic-owner", "合成旧正文", NOW);
    migrateDomainDatabase(db, NOW);
    expect(db.prepare("SELECT request_id, actor_key, input, options_json FROM mobile_agent_upload_drafts").get()).toEqual({
      request_id: "request_old_upload_draft", actor_key: "synthetic-owner", input: "合成旧正文", options_json: null,
    });
    expect(versions(db).at(-1)).toBe(DOMAIN_DB_SCHEMA_VERSION);
    db.close();
  });

  it("全新库按版本递增执行且重复启动幂等", () => {
    const db = tempDb();
    migrateDomainDatabase(db, NOW);
    expect(versions(db)).toEqual(
      Array.from({ length: DOMAIN_DB_SCHEMA_VERSION }, (_, index) => index + 1),
    );
    // 末尾版本的表必须存在：证明增量迁移都真正执行过。
    expect(tableExists(db, "extension_slots")).toBe(true);
    expect(tableExists(db, "extension_acceptances")).toBe(true);
    expect(tableExists(db, "extension_changes")).toBe(true);
    expect(tableExists(db, "workspace_patch_batches")).toBe(true);
    expect(tableExists(db, "mobile_agent_requests")).toBe(true);
    expect(tableExists(db, "mobile_agent_handoffs")).toBe(true);
    expect(tableExists(db, "mobile_agent_artifacts")).toBe(true);
    expect(tableExists(db, "mobile_agent_work_items")).toBe(true);
    expect(tableExists(db, "mobile_agent_session_checkpoints")).toBe(true);
    expect(tableExists(db, "cloud_draft_mappings")).toBe(true);
    expect(tableExists(db, "cloud_draft_create_plans")).toBe(true);
    expect(tableExists(db, "course_submission_attachment_evidence")).toBe(true);
    expect(
      db
        .prepare("PRAGMA table_info(mobile_agent_work_items)")
        .all()
        .some(
          (column) =>
            (column as { readonly name?: unknown }).name === "workspace_id",
        ),
    ).toBe(true);
    expect(tableExists(db, "suggestion_prompts")).toBe(true);
    expect(tableExists(db, "suggestion_prompt_runs")).toBe(true);
    expect(
      db
        .prepare("PRAGMA table_info(mobile_agent_requests)")
        .all()
        .some(
          (column) =>
            (column as { readonly name?: unknown }).name ===
            "parent_request_id",
        ),
    ).toBe(true);
    const mobileRequestColumns = db
      .prepare("PRAGMA table_info(mobile_agent_requests)")
      .all()
      .map((column) => (column as { readonly name?: unknown }).name);
    expect(mobileRequestColumns).toContain("files_ref_json");
    expect(mobileRequestColumns).toContain("outputs_ref_json");
    expect(mobileRequestColumns).toContain("work_item_id");
    expect(mobileRequestColumns).toEqual(expect.arrayContaining([
      "branch_from_request_id",
      "pi_user_entry_id",
      "pi_branch_from_entry_id",
    ]));
    expect(
      db
        .prepare("PRAGMA table_info(mobile_agent_requests)")
        .all()
        .some(
          (column) =>
            (column as { readonly name?: unknown }).name ===
            "images_ref_json",
        ),
    ).toBe(true);

    migrateDomainDatabase(db, NOW);
    expect(versions(db)).toHaveLength(DOMAIN_DB_SCHEMA_VERSION);
    db.close();
  });

  it("较早数据根可补放手机 Pi 请求、对象链接与结果表", () => {
    const db = tempDb();
    migrateDomainDatabase(db, NOW);
    db.exec("DROP TABLE suggestion_prompt_runs;");
    db.exec("DROP TABLE suggestion_prompts;");
    db.exec("DROP TABLE mobile_agent_upload_chunks; DROP TABLE mobile_agent_uploads;");
    db.exec("DROP TABLE cloud_draft_mappings;");
    db.exec("DROP TABLE cloud_draft_create_plans;");
    db.exec("DROP TABLE course_submission_attachment_evidence;");
    db.exec("DROP TABLE mobile_agent_artifacts;");
    db.exec("DROP TABLE mobile_agent_handoffs;");
    db.exec("DROP TABLE agent_delegations;");
    db.exec("DROP TABLE mobile_agent_requests;");
    db.exec("DROP TABLE mobile_agent_session_checkpoints;");
    db.exec("DROP TABLE mobile_agent_work_items;");
    db.prepare(
      "DELETE FROM schema_migrations WHERE version >= 37",
    ).run();

    migrateDomainDatabase(db, NOW);

    expect(versions(db)).toHaveLength(DOMAIN_DB_SCHEMA_VERSION);
    expect(tableExists(db, "mobile_agent_requests")).toBe(true);
    expect(tableExists(db, "mobile_agent_handoffs")).toBe(true);
    expect(tableExists(db, "mobile_agent_artifacts")).toBe(true);
    expect(tableExists(db, "mobile_agent_work_items")).toBe(true);
    expect(tableExists(db, "agent_delegations")).toBe(true);
    expect(tableExists(db, "mobile_agent_session_checkpoints")).toBe(true);
    expect(tableExists(db, "cloud_draft_mappings")).toBe(true);
    expect(tableExists(db, "cloud_draft_create_plans")).toBe(true);
    expect(tableExists(db, "course_submission_attachment_evidence")).toBe(true);
    expect(tableExists(db, "suggestion_prompts")).toBe(true);
    expect(tableExists(db, "suggestion_prompt_runs")).toBe(true);
    db.close();
  });

  it("高版本已提交后重开仍补齐缺失的新增表", () => {
    const db = tempDb();
    migrateDomainDatabase(db, NOW);
    // 模拟“35 已提交、32–34 未执行”的中断窗口。
    db.prepare(
      "DELETE FROM schema_migrations WHERE version IN (32, 33, 34)",
    ).run();
    db.exec("DROP TABLE extension_slots; DROP TABLE extension_acceptances; DROP TABLE extension_changes;");

    migrateDomainDatabase(db, NOW);
    expect(versions(db)).toEqual(
      Array.from({ length: DOMAIN_DB_SCHEMA_VERSION }, (_, index) => index + 1),
    );
    expect(tableExists(db, "extension_slots")).toBe(true);
    expect(tableExists(db, "extension_acceptances")).toBe(true);
    expect(tableExists(db, "extension_changes")).toBe(true);
    db.close();
  });

  it("v41 手机请求升级时保留文档来源并允许群消息来源为空", () => {
    const db = tempDb();
    migrateDomainDatabase(db, NOW);
    db.exec("DROP TABLE mobile_agent_upload_chunks; DROP TABLE mobile_agent_uploads;");
    db.exec("ALTER TABLE mobile_agent_requests DROP COLUMN group_message_sources_ref_json");
    db.exec("ALTER TABLE mobile_agent_requests DROP COLUMN images_ref_json");
    db.exec("ALTER TABLE mobile_agent_requests DROP COLUMN files_ref_json");
    db.exec("ALTER TABLE mobile_agent_requests DROP COLUMN outputs_ref_json");
    db.exec("DROP TABLE suggestion_prompt_runs;");
    db.exec("DROP TABLE suggestion_prompts;");
    db.exec("DROP TABLE mobile_agent_session_checkpoints;");
    db.exec("DROP TABLE agent_delegations;");
    db.exec("DROP TABLE mobile_agent_work_items;");
    db.exec("DROP TABLE cloud_draft_create_plans;");
    db.exec("DROP INDEX mobile_agent_requests_work_item_created_idx;");
    db.exec("ALTER TABLE mobile_agent_requests DROP COLUMN work_item_id");
    db.prepare("DELETE FROM schema_migrations WHERE version >= 42").run();
    db.prepare(`INSERT INTO mobile_agent_requests (
      request_id, actor_key, input_ref_json, document_sources_ref_json, state, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'settled', ?, ?)`)
      .run("request_before_group_sources", "device_test", "{}", '{"object_id":"document-ref"}', NOW, NOW);

    migrateDomainDatabase(db, NOW);

    expect(db.prepare(`SELECT document_sources_ref_json, group_message_sources_ref_json
      FROM mobile_agent_requests WHERE request_id = ?`).get("request_before_group_sources")).toEqual({
      document_sources_ref_json: '{"object_id":"document-ref"}',
      group_message_sources_ref_json: null,
    });
    db.close();
  });

  it("v49 会话快照升级保留原引用并允许旧记录没有覆盖轮次", () => {
    const db = tempDb();
    migrateDomainDatabase(db, NOW);
    db.exec("DROP TABLE mobile_agent_upload_chunks; DROP TABLE mobile_agent_uploads;");
    db.exec("ALTER TABLE mobile_agent_work_items DROP COLUMN thinking_level");
    db.exec("ALTER TABLE mobile_agent_work_items DROP COLUMN model_option_id");
    db.exec("ALTER TABLE mobile_agent_session_checkpoints DROP COLUMN covered_request_id");
    db.exec("ALTER TABLE mobile_agent_session_checkpoints DROP COLUMN context_percent; ALTER TABLE mobile_agent_session_checkpoints DROP COLUMN context_compaction;");
    db.exec("DROP INDEX suggestion_prompts_previous_idx; ALTER TABLE suggestion_prompts DROP COLUMN previous_prompt_id; ALTER TABLE suggestion_prompts DROP COLUMN revision_digest;");
    db.exec("DROP TABLE cloud_draft_create_plans;");
    db.prepare("DELETE FROM schema_migrations WHERE version >= 50").run();
    db.prepare(`INSERT INTO mobile_agent_work_items (
      work_item_id, actor_key, state, revision, created_at, updated_at
    ) VALUES ('work_item_existing', 'device_test', 'open', 1, ?, ?)`).run(NOW, NOW);
    db.prepare(`INSERT INTO mobile_agent_session_checkpoints (
      work_item_id, session_id, session_format, payload_ref_json, entry_count, created_at, updated_at
    ) VALUES ('work_item_existing', 'session_existing', 'pi-session-v3', ?, 2, ?, ?)`)
      .run('{"object_id":"snapshot-ref"}', NOW, NOW);

    migrateDomainDatabase(db, NOW);

    expect(db.prepare(`SELECT payload_ref_json, covered_request_id
      FROM mobile_agent_session_checkpoints WHERE work_item_id = 'work_item_existing'`).get())
      .toEqual({ payload_ref_json: '{"object_id":"snapshot-ref"}', covered_request_id: null });
    db.close();
  });

  it("v53 升级保留已绑定的输入分块和待上传进度", () => {
    const db = tempDb();
    migrateDomainDatabase(db, NOW);
    db.exec("ALTER TABLE mobile_agent_work_items DROP COLUMN thinking_level");
    db.exec("ALTER TABLE mobile_agent_work_items DROP COLUMN model_option_id");
    db.exec("ALTER TABLE mobile_agent_uploads DROP COLUMN output_state");
    db.exec("ALTER TABLE mobile_agent_session_checkpoints DROP COLUMN context_percent; ALTER TABLE mobile_agent_session_checkpoints DROP COLUMN context_compaction;");
    db.exec("DROP INDEX suggestion_prompts_previous_idx; ALTER TABLE suggestion_prompts DROP COLUMN previous_prompt_id; ALTER TABLE suggestion_prompts DROP COLUMN revision_digest;");
    db.exec("DROP TABLE cloud_draft_create_plans;");
    db.prepare("DELETE FROM schema_migrations WHERE version >= 54").run();
    db.prepare(`INSERT INTO mobile_agent_requests (request_id, actor_key, input_ref_json, state, created_at, updated_at)
      VALUES ('request_bound', 'device_test', '{}', 'settled', ?, ?)`).run(NOW, NOW);
    const insert = db.prepare(`INSERT INTO mobile_agent_uploads
      (upload_id, request_id, actor_key, name, mime_type, byte_length, chunk_hashes_json, received_bytes, updated_at, accepted_request_id, file_index)
      VALUES (?, ?, 'device_test', '合成.bin', 'application/octet-stream', ?, '[]', 4, ?, ?, ?)`);
    insert.run("bound", "request_bound", 4, NOW, "request_bound", 1);
    insert.run("pending", "request_pending", 8, NOW, null, null);
    db.prepare("INSERT INTO mobile_agent_upload_chunks VALUES ('bound', 0, ?)").run(Buffer.from("test"));
    migrateDomainDatabase(db, NOW);
    expect(db.prepare(`SELECT upload_id, output_state, received_bytes, file_index FROM mobile_agent_uploads ORDER BY upload_id`).all())
      .toEqual([{ upload_id: "bound", output_state: null, received_bytes: 4, file_index: 1 },
        { upload_id: "pending", output_state: null, received_bytes: 4, file_index: null }]);
    expect(db.prepare("SELECT length(content) AS bytes FROM mobile_agent_upload_chunks WHERE upload_id = 'bound'").get())
      .toEqual({ bytes: 4 });
    db.close();
  });

  it("v67 升级增加轮次分支和 Pi 用户入口字段", () => {
    const db = tempDb();
    migrateDomainDatabase(db, NOW);
    db.exec(
      "DROP INDEX mobile_agent_requests_branch_source_idx; " +
      "ALTER TABLE mobile_agent_requests DROP COLUMN branch_from_request_id; " +
      "ALTER TABLE mobile_agent_requests DROP COLUMN pi_user_entry_id; " +
      "ALTER TABLE mobile_agent_requests DROP COLUMN pi_branch_from_entry_id;",
    );
    db.prepare("DELETE FROM schema_migrations WHERE version = 68").run();
    db.prepare(
      `INSERT INTO mobile_agent_requests
       (request_id, actor_key, input_ref_json, state, created_at, updated_at)
       VALUES (?, ?, ?, 'settled', ?, ?)`,
    ).run("request_before_branch_retry", "device_test", "{}", NOW, NOW);

    migrateDomainDatabase(db, NOW);

    expect(
      db.prepare(
        `SELECT branch_from_request_id, pi_user_entry_id,
                pi_branch_from_entry_id
         FROM mobile_agent_requests
         WHERE request_id = 'request_before_branch_retry'`,
      ).get(),
    ).toEqual({
      branch_from_request_id: null,
      pi_user_entry_id: null,
      pi_branch_from_entry_id: null,
    });
    expect(
      db.prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'index'
           AND name = 'mobile_agent_requests_branch_source_idx'`,
      ).get(),
    ).toEqual({ name: "mobile_agent_requests_branch_source_idx" });
    db.close();
  });

  it("缺口包含不可补放的迁移时失败关闭", () => {
    const db = tempDb();
    migrateDomainDatabase(db, NOW);
    // 删除一个历史结构迁移（v25 重建挑战表），模拟不可安全补放的缺口。
    db.prepare("DELETE FROM schema_migrations WHERE version = 25").run();
    expect(codeOf(() => migrateDomainDatabase(db, NOW))).toBe("internal_error");
    db.close();
  });

  it("未知版本记录失败关闭，不按最大版本放行", () => {
    const db = tempDb();
    migrateDomainDatabase(db, NOW);
    db.prepare("DELETE FROM schema_migrations WHERE version = 5").run();
    db.prepare(
      "INSERT INTO schema_migrations(version, applied_at) VALUES (999, ?)",
    ).run(NOW);
    expect(codeOf(() => migrateDomainDatabase(db, NOW))).toBe("internal_error");
    db.close();
  });
});
