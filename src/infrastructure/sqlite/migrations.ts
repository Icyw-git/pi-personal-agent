/**
 * 私有领域库迁移。
 *
 * 首版只有单机合成测试存储；迁移只前进，不自动删除既有表。
 * 遇到高于当前程序支持的版本时拒绝打开，避免旧代码误读新结构。
 */

import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { AppError, toAppError } from "../../contracts/errors.js";
import { DOMAIN_DB_SCHEMA_VERSION, SCHEMA_VERSION } from "../../contracts/common.js";

interface Migration {
  readonly version: number;
  /** 纯 SQL 迁移，或需要在事务内检查既有表结构的兼容修复。 */
  readonly up: string | ((db: DatabaseSync) => void);
  /**
   * 只新增表/索引、不改既有表结构：允许在更高版本已提交后补放。
   *
   * 缺省 `false`：一旦与已提交版本形成缺口，只允许人工核对后处理，不自动补放。
   */
  readonly additive?: boolean;
}

/**
 * E1-d：开发期旧 v16 数据根的 `social_react_plans` 可能没有 `safe_ref` 列。
 *
 * 新库由 v16 直接带该列，函数无操作；旧库补可空列、回填确定性引用，再补唯一
 * 索引与触发器。SQLite 不能给既有表补 NOT NULL，因此用触发器维持新写入不变式。
 */
function repairLegacySocialReactSafeRef(db: DatabaseSync): void {
  const columns = db
    .prepare("PRAGMA table_info(social_react_plans)")
    .all() as unknown as readonly { readonly name?: unknown }[];
  if (columns.length === 0) {
    return;
  }
  if (columns.some((column) => column.name === "safe_ref")) {
    return;
  }

  db.exec("ALTER TABLE social_react_plans ADD COLUMN safe_ref TEXT");
  const rows = db
    .prepare("SELECT plan_id FROM social_react_plans WHERE safe_ref IS NULL")
    .all() as unknown as readonly { readonly plan_id?: unknown }[];
  const update = db.prepare(
    "UPDATE social_react_plans SET safe_ref = ? WHERE plan_id = ?",
  );
  for (const row of rows) {
    if (typeof row.plan_id !== "string") {
      throw new AppError("internal_error", "旧互动计划缺少 plan_id");
    }
    update.run(legacyActionRef(row.plan_id), row.plan_id);
  }

  db.exec(`
    CREATE UNIQUE INDEX social_react_plans_safe_ref_unique
      ON social_react_plans(safe_ref);
    CREATE TRIGGER social_react_plans_safe_ref_required_insert
      BEFORE INSERT ON social_react_plans
      WHEN NEW.safe_ref IS NULL OR NEW.safe_ref = ''
    BEGIN
      SELECT RAISE(ABORT, 'social_react_plans.safe_ref required');
    END;
    CREATE TRIGGER social_react_plans_safe_ref_required_update
      BEFORE UPDATE OF safe_ref ON social_react_plans
      WHEN NEW.safe_ref IS NULL OR NEW.safe_ref = ''
    BEGIN
      SELECT RAISE(ABORT, 'social_react_plans.safe_ref required');
    END;
  `);
}

function legacyActionRef(planId: string): string {
  const digest = createHash("sha256").update(planId, "utf8").digest("hex");
  return `action_ref_legacy_${digest.slice(0, 32)}`;
}

const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    up: `
      CREATE TABLE objects (
        object_id TEXT PRIMARY KEY,
        object_kind TEXT NOT NULL,
        sensitivity TEXT NOT NULL,
        generation INTEGER NOT NULL CHECK (generation >= 1),
        revision INTEGER NOT NULL CHECK (revision >= 1),
        content TEXT NOT NULL,
        content_bytes INTEGER NOT NULL CHECK (content_bytes >= 0),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE inbox_items (
        inbox_item_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        generation INTEGER NOT NULL CHECK (generation >= 1),
        account_id TEXT,
        source_json TEXT NOT NULL,
        content_ref_json TEXT NOT NULL,
        content_revision INTEGER NOT NULL CHECK (content_revision >= 1),
        sensitivity TEXT NOT NULL,
        source_trust TEXT NOT NULL,
        purposes_json TEXT NOT NULL,
        state TEXT NOT NULL,
        linked_commitment_ids_json TEXT NOT NULL,
        parse_error_code TEXT,
        received_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        external_key TEXT
      );
      CREATE UNIQUE INDEX inbox_external_key_unique
        ON inbox_items(external_key)
        WHERE external_key IS NOT NULL;

      CREATE TABLE capture_requests (
        request_id TEXT PRIMARY KEY,
        input_digest TEXT NOT NULL,
        inbox_item_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (inbox_item_id) REFERENCES inbox_items(inbox_item_id) ON DELETE CASCADE
      );

      CREATE TABLE commitments (
        commitment_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        generation INTEGER NOT NULL CHECK (generation >= 1),
        title_ref_json TEXT NOT NULL,
        kind TEXT NOT NULL,
        state TEXT NOT NULL,
        account_ids_json TEXT NOT NULL,
        source_refs_json TEXT NOT NULL,
        project_ref_json TEXT,
        due_at TEXT,
        due_timezone TEXT,
        due_confirmation TEXT NOT NULL,
        next_action_ref_json TEXT,
        waiting_for_ref_json TEXT,
        follow_up_at TEXT,
        completion_evidence_json TEXT,
        linked_inbox_item_ids_json TEXT NOT NULL,
        field_origins_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE facts (
        fact_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        generation INTEGER NOT NULL CHECK (generation >= 1),
        kind TEXT NOT NULL,
        value_ref_json TEXT NOT NULL,
        explicitness TEXT NOT NULL,
        state TEXT NOT NULL,
        sensitivity TEXT NOT NULL,
        source_trust TEXT NOT NULL,
        account_id TEXT,
        scope_json TEXT NOT NULL,
        allowed_purposes_json TEXT NOT NULL,
        source_refs_json TEXT NOT NULL,
        observed_at TEXT NOT NULL,
        confirmed_at TEXT,
        expires_at TEXT
      );

      CREATE TABLE tombstones (
        tombstone_id TEXT PRIMARY KEY,
        target_kind TEXT NOT NULL,
        target_id TEXT NOT NULL,
        target_generation INTEGER NOT NULL CHECK (target_generation >= 1),
        minimum_source_revision INTEGER NOT NULL CHECK (minimum_source_revision >= 1),
        consent_version INTEGER NOT NULL CHECK (consent_version >= 1),
        mode TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX tombstones_target_idx ON tombstones(target_kind, target_id);

      CREATE TABLE search_docs (
        entity_kind TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        generation INTEGER NOT NULL CHECK (generation >= 1),
        text TEXT NOT NULL,
        PRIMARY KEY (entity_kind, entity_id)
      );

      CREATE TABLE activity (
        event_id TEXT PRIMARY KEY,
        occurred_at TEXT NOT NULL,
        event_code TEXT NOT NULL,
        target_kind TEXT NOT NULL,
        target_id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK (revision >= 0),
        generation INTEGER NOT NULL CHECK (generation >= 0)
      );
    `,
  },
  {
    version: 2,
    up: `
      CREATE TABLE accounts (
        account_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        generation INTEGER NOT NULL CHECK (generation >= 1),
        service TEXT NOT NULL,
        connector_id TEXT NOT NULL,
        subject_ref_json TEXT NOT NULL,
        subject_fingerprint_ref_json TEXT NOT NULL,
        state TEXT NOT NULL,
        scopes_json TEXT NOT NULL,
        consent_version INTEGER NOT NULL CHECK (consent_version >= 1),
        last_verified_at TEXT,
        health TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE action_plans (
        plan_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        operation_id TEXT NOT NULL UNIQUE,
        safe_ref TEXT NOT NULL UNIQUE,
        action_type TEXT NOT NULL,
        account_id TEXT NOT NULL,
        account_subject_ref_json TEXT NOT NULL,
        target_json TEXT NOT NULL,
        visibility TEXT NOT NULL,
        payload_ref_json TEXT NOT NULL,
        payload_digest_ref_json TEXT NOT NULL,
        canonicalization_version TEXT NOT NULL,
        attachments_json TEXT NOT NULL,
        object_version TEXT NOT NULL,
        preconditions_json TEXT NOT NULL,
        policy_version INTEGER NOT NULL CHECK (policy_version >= 1),
        consent_version INTEGER NOT NULL CHECK (consent_version >= 1),
        execution_state TEXT NOT NULL,
        not_before TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        approval_nonce_ref_json TEXT NOT NULL,
        approval_id TEXT,
        commitment_id TEXT,
        commitment_revision INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (account_id) REFERENCES accounts(account_id)
      );
      CREATE INDEX action_plans_account_idx ON action_plans(account_id);
      CREATE INDEX action_plans_state_idx ON action_plans(execution_state);

      CREATE TABLE action_approvals (
        approval_id TEXT PRIMARY KEY,
        plan_id TEXT NOT NULL UNIQUE,
        plan_revision INTEGER NOT NULL,
        account_subject_ref_json TEXT NOT NULL,
        canonicalization_version TEXT NOT NULL,
        payload_digest_ref_json TEXT NOT NULL,
        policy_version INTEGER NOT NULL,
        consent_version INTEGER NOT NULL,
        approver_json TEXT NOT NULL,
        user_verification_ref_json TEXT NOT NULL,
        challenge_binding_ref_json TEXT NOT NULL,
        nonce_ref_json TEXT NOT NULL,
        state TEXT NOT NULL,
        issued_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        consumed_at TEXT,
        FOREIGN KEY (plan_id) REFERENCES action_plans(plan_id) ON DELETE CASCADE
      );

      CREATE TABLE dispatch_intents (
        intent_id TEXT PRIMARY KEY,
        operation_id TEXT NOT NULL UNIQUE,
        plan_id TEXT NOT NULL,
        plan_revision INTEGER NOT NULL,
        approval_id TEXT NOT NULL,
        payload_digest_ref_json TEXT NOT NULL,
        account_id TEXT NOT NULL,
        object_version TEXT NOT NULL,
        recorded_at TEXT NOT NULL,
        FOREIGN KEY (plan_id) REFERENCES action_plans(plan_id) ON DELETE CASCADE
      );

      CREATE TABLE action_receipts (
        receipt_id TEXT PRIMARY KEY,
        plan_id TEXT NOT NULL UNIQUE,
        operation_id TEXT NOT NULL UNIQUE,
        execution_state TEXT NOT NULL,
        execution_code TEXT NOT NULL,
        remote_receipt_ref_json TEXT,
        executed_at TEXT,
        verification TEXT NOT NULL,
        verification_method TEXT,
        verified_object_version TEXT,
        last_observed_at TEXT,
        reconcile_attempts INTEGER NOT NULL DEFAULT 0 CHECK (reconcile_attempts >= 0),
        next_reconcile_at TEXT,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (plan_id) REFERENCES action_plans(plan_id) ON DELETE CASCADE
      );

      CREATE TABLE notification_outbox (
        outbox_id TEXT PRIMARY KEY,
        delivery_id TEXT NOT NULL UNIQUE,
        source_kind TEXT NOT NULL,
        source_id TEXT NOT NULL,
        source_revision INTEGER NOT NULL,
        recipient TEXT NOT NULL,
        template_id TEXT NOT NULL,
        safe_args_json TEXT NOT NULL,
        state TEXT NOT NULL,
        control_persisted_at TEXT,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX notification_outbox_state_idx ON notification_outbox(state);

      CREATE TABLE deliveries (
        delivery_id TEXT PRIMARY KEY,
        source_kind TEXT NOT NULL,
        source_id TEXT NOT NULL,
        source_revision INTEGER NOT NULL,
        recipient TEXT NOT NULL,
        template_id TEXT NOT NULL,
        safe_args_json TEXT NOT NULL,
        state TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        next_retry_at TEXT,
        expires_at TEXT NOT NULL,
        last_error_code TEXT,
        supersedes_delivery_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX deliveries_source_idx ON deliveries(source_kind, source_id);
    `,
  },
  {
    version: 3,
    up: `
      CREATE TABLE devices (
        device_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        state TEXT NOT NULL,
        label TEXT NOT NULL,
        credential_ref_json TEXT,
        paired_by TEXT NOT NULL,
        paired_at TEXT NOT NULL,
        last_verified_at TEXT,
        frozen_at TEXT,
        revoked_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE automation_policies (
        policy_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        template_id TEXT NOT NULL,
        state TEXT NOT NULL,
        account_ids_json TEXT NOT NULL,
        paused_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      -- 只存受理结论与不透明引用；飞书消息正文、标题和发件人永不落库。
      CREATE TABLE feishu_messages (
        message_id TEXT PRIMARY KEY,
        disposition TEXT NOT NULL,
        command TEXT,
        safe_code TEXT,
        result_ref TEXT,
        duplicate INTEGER NOT NULL CHECK (duplicate IN (0, 1)),
        created_at TEXT NOT NULL
      );
      CREATE INDEX feishu_messages_created_idx ON feishu_messages(created_at);
    `,
  },
  {
    version: 4,
    up: `
      -- R4-b：设备配对、合成凭据与手机批准挑战。
      ALTER TABLE devices ADD COLUMN node_id TEXT;
      ALTER TABLE action_approvals ADD COLUMN device_id TEXT;

      CREATE TABLE device_pairings (
        pairing_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        device_id TEXT NOT NULL UNIQUE,
        code_digest_ref_json TEXT NOT NULL,
        code_expires_at TEXT NOT NULL,
        attempts INTEGER NOT NULL CHECK (attempts >= 0),
        max_attempts INTEGER NOT NULL CHECK (max_attempts >= 1),
        state TEXT NOT NULL,
        consumed_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE CASCADE
      );
      CREATE INDEX device_pairings_state_idx ON device_pairings(state);

      -- 挑战只存摘要引用与绑定对象；批准时与 action_approvals 在同一事务消费。
      CREATE TABLE approval_challenges (
        challenge_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        device_id TEXT NOT NULL,
        plan_id TEXT NOT NULL,
        plan_revision INTEGER NOT NULL,
        account_subject_ref_json TEXT NOT NULL,
        payload_digest_ref_json TEXT NOT NULL,
        nonce_ref_json TEXT NOT NULL,
        challenge_digest_ref_json TEXT NOT NULL,
        state TEXT NOT NULL,
        issued_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        consumed_at TEXT,
        invalidated_at TEXT,
        assertion_id TEXT,
        FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE CASCADE,
        FOREIGN KEY (plan_id) REFERENCES action_plans(plan_id) ON DELETE CASCADE
      );
      CREATE INDEX approval_challenges_device_idx ON approval_challenges(device_id, state);
      CREATE INDEX approval_challenges_plan_idx ON approval_challenges(plan_id);
    `,
  },
  {
    version: 5,
    up: `
      -- R7：本地邮件草稿。只保存规范化载荷引用与本地预检结果，不是远端草稿。
      CREATE TABLE email_drafts (
        draft_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        account_id TEXT NOT NULL,
        account_subject_ref_json TEXT NOT NULL,
        target_json TEXT NOT NULL,
        visibility TEXT NOT NULL,
        payload_ref_json TEXT NOT NULL,
        payload_digest TEXT NOT NULL,
        canonicalization_version TEXT NOT NULL,
        attachments_json TEXT NOT NULL,
        object_version TEXT NOT NULL,
        consent_version INTEGER NOT NULL CHECK (consent_version >= 1),
        preflight_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (account_id) REFERENCES accounts(account_id)
      );
      CREATE INDEX email_drafts_account_idx ON email_drafts(account_id);
      CREATE INDEX email_drafts_updated_idx ON email_drafts(updated_at);
    `,
  },
  {
    version: 6,
    up: `
      -- 凭据元数据：秘密在 OS 凭据保险库，表内只保存引用与能力范围。
      CREATE TABLE credential_metadata (
        credential_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        connector_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        scopes_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        expires_at TEXT,
        FOREIGN KEY (account_id) REFERENCES accounts(account_id)
      );
      CREATE UNIQUE INDEX credential_binding_unique
        ON credential_metadata(account_id, connector_id, kind);
      CREATE INDEX credential_account_idx ON credential_metadata(account_id);
    `,
  },
  {
    version: 7,
    up: `
      -- R8：课程上传计划。只保存安全快照与摘要，不保存路径、文件字节或远端内容。
      CREATE TABLE course_upload_plans (
        plan_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        account_id TEXT NOT NULL,
        remote_course_id TEXT NOT NULL,
        remote_assignment_id TEXT NOT NULL,
        assignment_json TEXT NOT NULL,
        files_json TEXT NOT NULL,
        total_bytes INTEGER NOT NULL CHECK (total_bytes >= 0),
        snapshot_digest TEXT NOT NULL,
        plan_digest TEXT NOT NULL,
        state TEXT NOT NULL,
        approval_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (account_id) REFERENCES accounts(account_id)
      );
      CREATE INDEX course_upload_plans_account_idx
        ON course_upload_plans(account_id);
      CREATE INDEX course_upload_plans_updated_idx
        ON course_upload_plans(updated_at);
    `,
  },
  {
    version: 8,
    up: `
      -- R8 切片 4：单文件上传派发记录。意图先于调用写入；不保存上传 URL、
      -- 签名参数、响应正文或文件字节。
      CREATE TABLE course_upload_dispatches (
        dispatch_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        plan_id TEXT NOT NULL,
        plan_revision INTEGER NOT NULL CHECK (plan_revision >= 1),
        file_index INTEGER NOT NULL CHECK (file_index >= 0),
        file_json TEXT NOT NULL,
        account_id TEXT NOT NULL,
        remote_course_id TEXT NOT NULL,
        remote_assignment_id TEXT NOT NULL,
        plan_digest TEXT NOT NULL,
        snapshot_digest TEXT NOT NULL,
        approval_expires_at TEXT NOT NULL,
        state TEXT NOT NULL,
        remote_file_id TEXT,
        error_code TEXT,
        recorded_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        settled_at TEXT,
        FOREIGN KEY (plan_id) REFERENCES course_upload_plans(plan_id)
      );
      CREATE UNIQUE INDEX course_upload_dispatches_plan_file_unique
        ON course_upload_dispatches(plan_id, file_index);
      CREATE INDEX course_upload_dispatches_plan_idx
        ON course_upload_dispatches(plan_id);
      CREATE INDEX course_upload_dispatches_state_idx
        ON course_upload_dispatches(state);
    `,
  },
  {
    version: 9,
    up: `
      -- R8 切片 5：提交最终预览/批准与单次提交派发。只保存安全作业字段、
      -- 已成功上传的远端文件引用和提交回执，不保存正文、路径或响应原文。
      CREATE TABLE course_submission_plans (
        plan_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        account_id TEXT NOT NULL,
        remote_course_id TEXT NOT NULL,
        remote_assignment_id TEXT NOT NULL,
        assignment_json TEXT NOT NULL,
        baseline_json TEXT NOT NULL,
        files_json TEXT NOT NULL,
        plan_digest TEXT NOT NULL,
        state TEXT NOT NULL,
        approval_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX course_submission_plans_state_idx
        ON course_submission_plans(state);

      CREATE TABLE course_submission_dispatches (
        dispatch_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        plan_id TEXT NOT NULL UNIQUE,
        plan_revision INTEGER NOT NULL CHECK (plan_revision >= 1),
        account_id TEXT NOT NULL,
        remote_course_id TEXT NOT NULL,
        remote_assignment_id TEXT NOT NULL,
        plan_digest TEXT NOT NULL,
        approval_expires_at TEXT NOT NULL,
        files_json TEXT NOT NULL,
        state TEXT NOT NULL,
        remote_submission_id TEXT,
        attempt INTEGER CHECK (attempt IS NULL OR attempt >= 0),
        workflow_state TEXT,
        submitted_at TEXT,
        error_code TEXT,
        recorded_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        settled_at TEXT,
        FOREIGN KEY (plan_id) REFERENCES course_submission_plans(plan_id)
      );
      CREATE INDEX course_submission_dispatches_state_idx
        ON course_submission_dispatches(state);
    `,
  },
  {
    version: 10,
    up: `
      -- R8 切片 6：重交作为独立模式，显式保存被替代的远端提交。
      -- 既有行默认为首次提交，不推断覆盖关系。
      ALTER TABLE course_submission_plans
        ADD COLUMN mode TEXT NOT NULL DEFAULT 'first_submission';
      ALTER TABLE course_submission_plans ADD COLUMN supersedes_json TEXT;

      ALTER TABLE course_submission_dispatches
        ADD COLUMN mode TEXT NOT NULL DEFAULT 'first_submission';
      ALTER TABLE course_submission_dispatches ADD COLUMN supersedes_json TEXT;
    `,
  },
  {
    version: 11,
    up: `
      -- R7 切片 3：由本地草稿生成的发送计划固定来源草稿修订与摘要。
      -- 直接准备的计划保持 NULL；草稿修订或丢弃不会改写既有计划。
      ALTER TABLE action_plans ADD COLUMN draft_id TEXT;
      ALTER TABLE action_plans ADD COLUMN draft_revision INTEGER;
      ALTER TABLE action_plans ADD COLUMN draft_payload_digest TEXT;
      CREATE INDEX action_plans_draft_idx
        ON action_plans(draft_id, draft_revision);
    `,
  },
  {
    version: 12,
    up: `
      -- R10 首切片：有界调度 occurrence 与只读建议。
      -- occurrence 以 (policy_id, occurrence_start) 唯一，重启后不会重复处理同一计划窗口；
      -- suggestion 只存类型、不透明对象引用和去重键，不存标题、正文或账户标识。
      CREATE TABLE automation_occurrences (
        occurrence_id TEXT PRIMARY KEY,
        policy_id TEXT NOT NULL,
        occurrence_start TEXT NOT NULL,
        status TEXT NOT NULL,
        suggestion_count INTEGER NOT NULL CHECK (suggestion_count >= 0),
        created_at TEXT NOT NULL,
        UNIQUE(policy_id, occurrence_start),
        FOREIGN KEY (policy_id) REFERENCES automation_policies(policy_id) ON DELETE CASCADE
      );
      CREATE INDEX automation_occurrences_created_idx
        ON automation_occurrences(created_at);

      CREATE TABLE suggestions (
        suggestion_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        policy_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        subject_kind TEXT NOT NULL,
        subject_id TEXT NOT NULL,
        subject_revision INTEGER NOT NULL CHECK (subject_revision >= 1),
        dedupe_key TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL,
        snooze_until TEXT,
        proposed_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (policy_id) REFERENCES automation_policies(policy_id) ON DELETE CASCADE
      );
      CREATE INDEX suggestions_status_idx
        ON suggestions(status, proposed_at);
    `,
  },
  {
    version: 13,
    up: `
      -- R10 切片 6：策略级调度配置；NULL 表示回退到宿主 profile。
      ALTER TABLE automation_policies ADD COLUMN schedule_json TEXT;
    `,
  },
  {
    version: 14,
    up: `
      -- R2 补齐：投影批准跨重启持久化，正文与摘要仍只在私有对象库。
      CREATE TABLE projection_grants (
        projection_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        state TEXT NOT NULL,
        target_provider_id TEXT NOT NULL,
        target_session_id TEXT,
        approved_by_json TEXT,
        field_policy_json TEXT NOT NULL,
        source_refs_json TEXT NOT NULL,
        payload_ref_json TEXT NOT NULL,
        digest_ref_json TEXT NOT NULL,
        canonicalization_version TEXT NOT NULL,
        purpose TEXT NOT NULL,
        snapshot_json TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX projection_grants_state_idx
        ON projection_grants(state, expires_at);
    `,
  },
  {
    version: 15,
    up: `
      -- R10 切片 9：投递回执台账（首切片只允许本地工作台接收人）。
      CREATE TABLE delivery_acks (
        delivery_id TEXT NOT NULL,
        recipient TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        acked_at TEXT NOT NULL,
        PRIMARY KEY (delivery_id, recipient),
        FOREIGN KEY (delivery_id) REFERENCES deliveries(delivery_id) ON DELETE CASCADE
      );
    `,
  },
  {
    version: 16,
    up: `
      -- R9 L0：合成互动反应计划与派发/回执。
      -- 计划绑定目标对象 id、对象版本、公开范围与目标状态；unreact 是新计划。
      CREATE TABLE social_react_plans (
        plan_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        safe_ref TEXT NOT NULL UNIQUE,
        operation_id TEXT NOT NULL UNIQUE,
        account_id TEXT NOT NULL,
        account_subject_ref_json TEXT NOT NULL,
        platform TEXT NOT NULL,
        target_json TEXT NOT NULL,
        visibility TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        payload_digest TEXT NOT NULL,
        canonicalization_version TEXT NOT NULL,
        consent_version INTEGER NOT NULL,
        state TEXT NOT NULL,
        approval_json TEXT,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (account_id) REFERENCES accounts(account_id)
      );
      CREATE INDEX social_react_plans_account_idx
        ON social_react_plans(account_id, updated_at);
      CREATE INDEX social_react_plans_state_idx
        ON social_react_plans(state, updated_at);

      CREATE TABLE social_react_dispatches (
        dispatch_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        plan_id TEXT NOT NULL UNIQUE,
        plan_revision INTEGER NOT NULL,
        operation_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        payload_digest TEXT NOT NULL,
        target_json TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        state TEXT NOT NULL,
        execution_code TEXT NOT NULL,
        verification TEXT NOT NULL,
        remote_object_version TEXT,
        observed_state TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (plan_id) REFERENCES social_react_plans(plan_id)
      );
      CREATE INDEX social_react_dispatches_state_idx
        ON social_react_dispatches(state, updated_at);
    `,
  },
  {
    version: 17,
    up: `
      -- M1-b：真实 WebAuthn 注册的一次性挑战；断言批准继续使用 approval_challenges。
      CREATE TABLE webauthn_registration_challenges (
        challenge_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        device_id TEXT NOT NULL,
        challenge TEXT NOT NULL,
        origin TEXT NOT NULL,
        rp_id TEXT NOT NULL,
        state TEXT NOT NULL,
        issued_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        consumed_at TEXT,
        FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE CASCADE
      );
      CREATE INDEX webauthn_registration_challenges_device_idx
        ON webauthn_registration_challenges(device_id, state, expires_at);
    `,
  },
  {
    version: 18,
    up: `
      -- M1-b：已注册设备的一次性登录挑战；消费后才签发手机 HTTP 会话。
      CREATE TABLE webauthn_login_challenges (
        challenge_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        device_id TEXT NOT NULL,
        challenge TEXT NOT NULL,
        origin TEXT NOT NULL,
        rp_id TEXT NOT NULL,
        state TEXT NOT NULL,
        issued_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        consumed_at TEXT,
        FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE CASCADE
      );
      CREATE INDEX webauthn_login_challenges_device_idx
        ON webauthn_login_challenges(device_id, state, expires_at);
    `,
  },
  {
    version: 19,
    up: `
      -- M1-c：真实飞书应用回调的持久受理；只存结论与不透明引用。
      -- 消息正文、标题、发送者显示名和附件信息不落库。
      CREATE TABLE feishu_inbound_events (
        event_id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        message_id TEXT,
        disposition TEXT NOT NULL,
        safe_code TEXT,
        result_ref TEXT,
        duplicate INTEGER NOT NULL CHECK (duplicate IN (0, 1)),
        created_at TEXT NOT NULL
      );
      CREATE INDEX feishu_inbound_events_created_idx
        ON feishu_inbound_events(created_at);
    `,
  },
  {
    version: 20,
    up: repairLegacySocialReactSafeRef,
  },
  {
    version: 21,
    up: `
      -- E1-f-5：A 级 public Skill 的本机激活台账。
      -- 只保存版本、目录摘要、状态、generation 与批准绑定；不保存内容或路径。
      CREATE TABLE resource_activations (
        kind TEXT NOT NULL CHECK (kind IN ('skill')),
        resource_id TEXT NOT NULL,
        version TEXT NOT NULL,
        content_digest TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('active', 'disabled')),
        generation INTEGER NOT NULL CHECK (generation >= 1),
        approved_by TEXT NOT NULL,
        approved_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (kind, resource_id)
      );
      CREATE INDEX resource_activations_updated_idx
        ON resource_activations(updated_at);
    `,
  },
  {
    version: 22,
    up: `
      -- E1-e-1：入站观察的持久受理事实。
      -- 正文只在 objects/inbox_items；这里只存来源绑定、事件身份、版本与摘要。
      CREATE TABLE observation_receipts (
        connector_id TEXT NOT NULL,
        source_kind TEXT NOT NULL CHECK (source_kind IN ('email', 'course', 'message')),
        scope_kind TEXT NOT NULL CHECK (scope_kind IN ('account', 'tenant')),
        scope_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        object_id TEXT NOT NULL,
        object_revision INTEGER NOT NULL CHECK (object_revision >= 1),
        observed_at TEXT NOT NULL,
        payload_digest TEXT NOT NULL,
        body_ref_json TEXT NOT NULL,
        inbox_item_id TEXT NOT NULL,
        sensitivity TEXT NOT NULL,
        source_trust TEXT NOT NULL,
        received_at TEXT NOT NULL,
        PRIMARY KEY (connector_id, scope_kind, scope_id, event_id),
        FOREIGN KEY (inbox_item_id) REFERENCES inbox_items(inbox_item_id) ON DELETE CASCADE
      );
      CREATE INDEX observation_receipts_object_idx
        ON observation_receipts(connector_id, scope_kind, scope_id, object_id, object_revision);
      CREATE INDEX observation_receipts_received_idx
        ON observation_receipts(received_at);
    `,
  },
  {
    version: 23,
    up: `
      -- E1-f-6：public MCP 与 public Skill 共用本机激活台账。
      -- SQLite 不能修改既有 CHECK，只能重建表；只复制既有行，不改状态或 generation。
      CREATE TABLE resource_activations_v23 (
        kind TEXT NOT NULL CHECK (kind IN ('skill', 'mcp_server')),
        resource_id TEXT NOT NULL,
        version TEXT NOT NULL,
        content_digest TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('active', 'disabled')),
        generation INTEGER NOT NULL CHECK (generation >= 1),
        approved_by TEXT NOT NULL,
        approved_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (kind, resource_id)
      );
      INSERT INTO resource_activations_v23
        (kind, resource_id, version, content_digest, state, generation,
         approved_by, approved_at, updated_at)
      SELECT kind, resource_id, version, content_digest, state, generation,
             approved_by, approved_at, updated_at
        FROM resource_activations;
      DROP TABLE resource_activations;
      ALTER TABLE resource_activations_v23 RENAME TO resource_activations;
      CREATE INDEX resource_activations_updated_idx
        ON resource_activations(updated_at);
    `,
  },
  {
    version: 24,
    up: `
      -- E1-d-33：课程台账的不透明安全引用。
      -- 只加列与部分唯一索引；旧行保持 NULL，深链失败关闭，不回填猜测值。
      ALTER TABLE course_upload_plans ADD COLUMN safe_ref TEXT;
      ALTER TABLE course_submission_plans ADD COLUMN safe_ref TEXT;
      CREATE UNIQUE INDEX course_upload_plans_safe_ref_idx
        ON course_upload_plans(safe_ref) WHERE safe_ref IS NOT NULL;
      CREATE UNIQUE INDEX course_submission_plans_safe_ref_idx
        ON course_submission_plans(safe_ref) WHERE safe_ref IS NOT NULL;
    `,
  },
  {
    version: 25,
    up: `
      -- NEXT-03：挑战表服务多个动作台账，不再只绑定 action_plans。
      -- SQLite 不能删除外键，只能重建表；旧行明确记为 email_action，
      -- 不根据 plan_id 猜测其他台账，也不回填不存在的 social 计划。
      CREATE TABLE approval_challenges_v25 (
        challenge_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        subject_kind TEXT NOT NULL CHECK (subject_kind IN ('email_action', 'social_react')),
        device_id TEXT NOT NULL,
        plan_id TEXT NOT NULL,
        plan_revision INTEGER NOT NULL,
        account_subject_ref_json TEXT NOT NULL,
        payload_digest_ref_json TEXT NOT NULL,
        nonce_ref_json TEXT NOT NULL,
        challenge_digest_ref_json TEXT NOT NULL,
        state TEXT NOT NULL,
        issued_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        consumed_at TEXT,
        invalidated_at TEXT,
        assertion_id TEXT,
        FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE CASCADE
      );
      INSERT INTO approval_challenges_v25
        (challenge_id, revision, subject_kind, device_id, plan_id, plan_revision,
         account_subject_ref_json, payload_digest_ref_json, nonce_ref_json,
         challenge_digest_ref_json, state, issued_at, expires_at, consumed_at,
         invalidated_at, assertion_id)
      SELECT challenge_id, revision, 'email_action', device_id, plan_id, plan_revision,
             account_subject_ref_json, payload_digest_ref_json, nonce_ref_json,
             challenge_digest_ref_json, state, issued_at, expires_at, consumed_at,
             invalidated_at, assertion_id
        FROM approval_challenges;
      DROP TABLE approval_challenges;
      ALTER TABLE approval_challenges_v25 RENAME TO approval_challenges;
      CREATE INDEX approval_challenges_device_idx ON approval_challenges(device_id, state);
      CREATE INDEX approval_challenges_plan_idx ON approval_challenges(subject_kind, plan_id);
    `,
  },
  {
    version: 26,
    up: `
      -- NEXT-03：课程提交加入设备批准挑战主体。
      -- SQLite 不能直接修改 CHECK，只能重建表；旧行原样保留 subject_kind，
      -- 不回填课程计划，也不把上传台账混入提交主体。
      CREATE TABLE approval_challenges_v26 (
        challenge_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        subject_kind TEXT NOT NULL CHECK (subject_kind IN ('email_action', 'social_react', 'course_submission')),
        device_id TEXT NOT NULL,
        plan_id TEXT NOT NULL,
        plan_revision INTEGER NOT NULL,
        account_subject_ref_json TEXT NOT NULL,
        payload_digest_ref_json TEXT NOT NULL,
        nonce_ref_json TEXT NOT NULL,
        challenge_digest_ref_json TEXT NOT NULL,
        state TEXT NOT NULL,
        issued_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        consumed_at TEXT,
        invalidated_at TEXT,
        assertion_id TEXT,
        FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE CASCADE
      );
      INSERT INTO approval_challenges_v26
        (challenge_id, revision, subject_kind, device_id, plan_id, plan_revision,
         account_subject_ref_json, payload_digest_ref_json, nonce_ref_json,
         challenge_digest_ref_json, state, issued_at, expires_at, consumed_at,
         invalidated_at, assertion_id)
      SELECT challenge_id, revision, subject_kind, device_id, plan_id, plan_revision,
             account_subject_ref_json, payload_digest_ref_json, nonce_ref_json,
             challenge_digest_ref_json, state, issued_at, expires_at, consumed_at,
             invalidated_at, assertion_id
        FROM approval_challenges;
      DROP TABLE approval_challenges;
      ALTER TABLE approval_challenges_v26 RENAME TO approval_challenges;
      CREATE INDEX approval_challenges_device_idx ON approval_challenges(device_id, state);
      CREATE INDEX approval_challenges_plan_idx ON approval_challenges(subject_kind, plan_id);
    `,
  },
  {
    version: 27,
    up: `
      -- NEXT-04：本地草稿可绑定已确认事务，保留来源可追溯。
      -- 旧行保持 NULL；绑定必须成对出现，由触发器维持不变式。
      ALTER TABLE email_drafts ADD COLUMN commitment_id TEXT;
      ALTER TABLE email_drafts ADD COLUMN commitment_revision INTEGER
        CHECK (commitment_revision IS NULL OR commitment_revision >= 1);
      CREATE INDEX email_drafts_commitment_idx ON email_drafts(commitment_id)
        WHERE commitment_id IS NOT NULL;
      CREATE TRIGGER email_drafts_commitment_pair_insert
      BEFORE INSERT ON email_drafts
      WHEN (NEW.commitment_id IS NULL) <> (NEW.commitment_revision IS NULL)
      BEGIN
        SELECT RAISE(ABORT, 'email_drafts.commitment binding incomplete');
      END;
      CREATE TRIGGER email_drafts_commitment_pair_update
      BEFORE UPDATE OF commitment_id, commitment_revision ON email_drafts
      WHEN (NEW.commitment_id IS NULL) <> (NEW.commitment_revision IS NULL)
      BEGIN
        SELECT RAISE(ABORT, 'email_drafts.commitment binding incomplete');
      END;
    `,
  },
  {
    version: 28,
    up: `
      -- NEXT-07：入站处理失败的持久台账与死信状态。
      -- 键与受理回执一致，使用上游事件身份；不存正文、收件人或远端响应。
      CREATE TABLE observation_failures (
        binding_id TEXT NOT NULL,
        connector_id TEXT NOT NULL,
        source_kind TEXT NOT NULL CHECK (source_kind IN ('email', 'course', 'message')),
        scope_kind TEXT NOT NULL CHECK (scope_kind IN ('account', 'tenant')),
        scope_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        object_id TEXT NOT NULL,
        code TEXT NOT NULL,
        attempts INTEGER NOT NULL CHECK (attempts >= 1),
        state TEXT NOT NULL CHECK (state IN ('retrying', 'dead_letter')),
        first_failed_at TEXT NOT NULL,
        last_failed_at TEXT NOT NULL,
        dead_lettered_at TEXT,
        PRIMARY KEY (connector_id, scope_kind, scope_id, event_id),
        CHECK ((state = 'dead_letter') = (dead_lettered_at IS NOT NULL))
      );
      CREATE INDEX observation_failures_state_idx
        ON observation_failures(state, last_failed_at);
    `,
  },
  {
    version: 29,
    up: `
      -- NEXT-11：合成消息发送计划与派发/回执。
      -- 计划绑定目标会话 id/版本、私密范围与 final payload 的 private 对象引用；
      -- 正文只存在于对象内容，表内不含正文。
      CREATE TABLE message_send_plans (
        plan_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        safe_ref TEXT NOT NULL UNIQUE,
        operation_id TEXT NOT NULL UNIQUE,
        account_id TEXT NOT NULL,
        account_subject_ref_json TEXT NOT NULL,
        platform TEXT NOT NULL,
        target_json TEXT NOT NULL,
        visibility TEXT NOT NULL,
        payload_ref_json TEXT NOT NULL,
        payload_digest TEXT NOT NULL,
        canonicalization_version TEXT NOT NULL,
        consent_version INTEGER NOT NULL,
        state TEXT NOT NULL,
        approval_json TEXT,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (account_id) REFERENCES accounts(account_id)
      );
      CREATE INDEX message_send_plans_account_idx
        ON message_send_plans(account_id, updated_at);
      CREATE INDEX message_send_plans_state_idx
        ON message_send_plans(state, updated_at);

      CREATE TABLE message_send_dispatches (
        dispatch_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        plan_id TEXT NOT NULL UNIQUE,
        plan_revision INTEGER NOT NULL,
        operation_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        payload_digest TEXT NOT NULL,
        target_json TEXT NOT NULL,
        payload_ref_json TEXT NOT NULL,
        state TEXT NOT NULL,
        execution_code TEXT NOT NULL,
        verification TEXT NOT NULL,
        remote_message_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (plan_id) REFERENCES message_send_plans(plan_id)
      );
      CREATE INDEX message_send_dispatches_state_idx
        ON message_send_dispatches(state, updated_at);
    `,
  },
  {
    version: 30,
    up: `
      -- NEXT-11：消息发送加入设备批准挑战主体。
      -- SQLite 不能直接修改 CHECK，只能重建表；旧行原样保留 subject_kind，
      -- 不为既有消息计划回填挑战，也不把邮件/social/课程挑战混入消息主体。
      CREATE TABLE approval_challenges_v30 (
        challenge_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        subject_kind TEXT NOT NULL CHECK (subject_kind IN ('email_action', 'social_react', 'course_submission', 'message_send')),
        device_id TEXT NOT NULL,
        plan_id TEXT NOT NULL,
        plan_revision INTEGER NOT NULL,
        account_subject_ref_json TEXT NOT NULL,
        payload_digest_ref_json TEXT NOT NULL,
        nonce_ref_json TEXT NOT NULL,
        challenge_digest_ref_json TEXT NOT NULL,
        state TEXT NOT NULL,
        issued_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        consumed_at TEXT,
        invalidated_at TEXT,
        assertion_id TEXT,
        FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE CASCADE
      );
      INSERT INTO approval_challenges_v30
        (challenge_id, revision, subject_kind, device_id, plan_id, plan_revision,
         account_subject_ref_json, payload_digest_ref_json, nonce_ref_json,
         challenge_digest_ref_json, state, issued_at, expires_at, consumed_at,
         invalidated_at, assertion_id)
      SELECT challenge_id, revision, subject_kind, device_id, plan_id, plan_revision,
             account_subject_ref_json, payload_digest_ref_json, nonce_ref_json,
             challenge_digest_ref_json, state, issued_at, expires_at, consumed_at,
             invalidated_at, assertion_id
        FROM approval_challenges;
      DROP TABLE approval_challenges;
      ALTER TABLE approval_challenges_v30 RENAME TO approval_challenges;
      CREATE INDEX approval_challenges_device_idx ON approval_challenges(device_id, state);
      CREATE INDEX approval_challenges_plan_idx ON approval_challenges(subject_kind, plan_id);
    `,
  },
  {
    version: 31,
    up: `
      -- LATER-01：合成改进请求/候选/证据的持久工作区。
      -- 整条 JSON 只含合成声明与摘要；不存真实正文、账户或证据报告。
      CREATE TABLE improvement_workspaces (
        request_id TEXT PRIMARY KEY,
        record_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 32,
    additive: true,
    up: `
      -- LATER-03：A 级扩展槽位的权威快照与有界意图历史。
      -- 一行一个槽位；generation 参与 CAS，旧行不回填。
      CREATE TABLE extension_slots (
        slot_id TEXT PRIMARY KEY,
        record_json TEXT NOT NULL,
        generation INTEGER NOT NULL CHECK (generation >= 1),
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 33,
    additive: true,
    up: `
      -- LATER-04：B 级扩展的逐项验收记录（每槽位一份）。
      -- 只存合成声明与摘要；不存工件正文、凭据或运行输出。
      CREATE TABLE extension_acceptances (
        slot_id TEXT PRIMARY KEY,
        record_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 34,
    additive: true,
    up: `
      -- LATER-04：C 级人工变更审查记录（每条一份）。
      -- 只存合成声明与摘要；不存差异正文、凭据或部署产物。
      CREATE TABLE extension_changes (
        change_id TEXT PRIMARY KEY,
        record_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 35,
    additive: true,
    up: `
      -- S1 切片 6：工作区补丁应用日志（每批一份）。
      -- 只存路径、前后摘要与阶段；不存文件字节或用户内容。
      CREATE TABLE workspace_patch_batches (
        batch_id TEXT PRIMARY KEY,
        record_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 36,
    additive: true,
    up: `
      -- AUDIT-28：槽位状态并发控制版本。
      -- generation 只表达版本选择；停用/结算/任务固定不改变它，
      -- 因此需要独立的 revision 列做 CAS，避免旧实例覆盖整行。
      ALTER TABLE extension_slots ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 37,
    additive: true,
    up: `
      -- NEXT-01：已配对手机私密 Pi 请求的持久元数据。
      -- 原文与答复只通过 objects 中的私有引用读取，不复制到本表。
      CREATE TABLE mobile_agent_requests (
        request_id TEXT PRIMARY KEY,
        actor_key TEXT NOT NULL,
        input_ref_json TEXT NOT NULL,
        state TEXT NOT NULL,
        run_id TEXT,
        response_ref_json TEXT,
        active_input_mode TEXT,
        error_code TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX mobile_agent_requests_actor_created_idx
        ON mobile_agent_requests(actor_key, created_at DESC, request_id DESC);
    `,
  },
  {
    version: 38,
    additive: true,
    up: `
      -- NEXT-01：Pi 答复到既有私密对象预览的类型化链接。
      -- 只保存宿主校验过的类型、对象标识、revision 与台账，不复制正文。
      CREATE TABLE mobile_agent_handoffs (
        request_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        object_id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        ledger TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (request_id) REFERENCES mobile_agent_requests(request_id) ON DELETE CASCADE
      );
    `,
  },
  {
    version: 39,
    additive: true,
    up: `
      -- NEXT-11：宿主记录 private Pi 本次请求实际创建的私密对象。
      -- 只保存类型、对象标识、revision 与台账，不接收模型自报链接，
      -- 也不复制对象正文。
      CREATE TABLE mobile_agent_artifacts (
        request_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        object_id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        ledger TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (request_id, kind, object_id),
        FOREIGN KEY (request_id) REFERENCES mobile_agent_requests(request_id) ON DELETE CASCADE
      );
      CREATE INDEX mobile_agent_artifacts_request_created_idx
        ON mobile_agent_artifacts(request_id, created_at ASC, object_id ASC);
    `,
  },
  {
    version: 40,
    additive: false,
    up: `
      -- NEXT-11：手机可从已完成请求继续追问；子请求只保存父请求标识，
      -- 前文正文仍按需从私密对象读取，不复制到请求元数据。
      ALTER TABLE mobile_agent_requests ADD COLUMN parent_request_id TEXT;
    `,
  },
  {
    version: 41,
    additive: false,
    up: `
      ALTER TABLE mobile_agent_requests ADD COLUMN document_sources_ref_json TEXT;
    `,
  },
  {
    version: 42,
    additive: false,
    up: `
      ALTER TABLE mobile_agent_requests ADD COLUMN group_message_sources_ref_json TEXT;
    `,
  },
  {
    version: 43,
    additive: true,
    up: `
      -- NEXT-06：有界主动调研产生的手机可批准提案。
      -- 每个具体事项 revision 只登记一条；来源建议失效后不再展示。
      CREATE TABLE suggestion_prompts (
        prompt_id TEXT PRIMARY KEY,
        suggestion_id TEXT NOT NULL,
        suggestion_revision INTEGER NOT NULL CHECK (suggestion_revision >= 1),
        kind TEXT NOT NULL,
        time_bucket TEXT NOT NULL CHECK (time_bucket IN ('today', 'next_3_days', 'later', 'attention')),
        ordinal INTEGER NOT NULL CHECK (ordinal = 1),
        title TEXT NOT NULL,
        overview TEXT NOT NULL,
        facts_json TEXT NOT NULL,
        action_steps_json TEXT NOT NULL,
        prompt TEXT NOT NULL,
        request_id TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved')),
        created_at TEXT NOT NULL,
        approved_at TEXT,
        UNIQUE (suggestion_id, suggestion_revision, ordinal),
        FOREIGN KEY (suggestion_id) REFERENCES suggestions(suggestion_id) ON DELETE CASCADE
      );
      CREATE INDEX suggestion_prompts_source_idx
        ON suggestion_prompts(suggestion_id, suggestion_revision, ordinal);
      -- 同一建议 revision 只调研一次；失败也记一条，避免每个 tick 重复调用 Pi。
      CREATE TABLE suggestion_prompt_runs (
        suggestion_id TEXT NOT NULL,
        suggestion_revision INTEGER NOT NULL CHECK (suggestion_revision >= 1),
        status TEXT NOT NULL CHECK (status IN ('completed', 'failed')),
        prompt_count INTEGER NOT NULL CHECK (prompt_count IN (0, 1)),
        created_at TEXT NOT NULL,
        PRIMARY KEY (suggestion_id, suggestion_revision),
        FOREIGN KEY (suggestion_id) REFERENCES suggestions(suggestion_id) ON DELETE CASCADE
      );
    `,
  },
  {
    version: 44,
    additive: false,
    up: `
      -- NEXT-01：手机请求可附带有界图片；字节保存在私密对象中，
      -- 请求元数据只保存对象引用。
      ALTER TABLE mobile_agent_requests ADD COLUMN images_ref_json TEXT;
    `,
  },
  {
    version: 45,
    additive: false,
    up: `
      -- NEXT-01：非图片附件与 Pi 生成的私密文件/图片。
      -- 字节保存在私密对象中，请求元数据只保存对象引用。
      ALTER TABLE mobile_agent_requests ADD COLUMN files_ref_json TEXT;
      ALTER TABLE mobile_agent_requests ADD COLUMN outputs_ref_json TEXT;
    `,
  },
  {
    version: 46,
    additive: true,
    up: `-- New suggestion kinds use the existing text columns. Record the reader compatibility boundary.`,
  },
  {
    version: 47,
    additive: false,
    up: `
      ALTER TABLE suggestion_prompts ADD COLUMN snoozed_until TEXT;
      ALTER TABLE suggestion_prompts ADD COLUMN dismissed_at TEXT;
    `,
  },
  {
    version: 48,
    additive: false,
    up: `
      -- Pi 原生会话跨请求恢复。WorkItem 拥有业务生命周期，
      -- checkpoint 只引用私密对象中的 Pi header + entries。
      CREATE TABLE mobile_agent_work_items (
        work_item_id TEXT PRIMARY KEY,
        actor_key TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('active', 'open', 'forgotten')),
        session_id TEXT UNIQUE,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX mobile_agent_work_items_actor_updated_idx
        ON mobile_agent_work_items(actor_key, updated_at DESC, work_item_id DESC);

      CREATE TABLE mobile_agent_session_checkpoints (
        work_item_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        session_format TEXT NOT NULL CHECK (session_format = 'pi-session-v3'),
        payload_ref_json TEXT NOT NULL,
        entry_count INTEGER NOT NULL CHECK (entry_count >= 0),
        leaf_entry_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (work_item_id)
          REFERENCES mobile_agent_work_items(work_item_id) ON DELETE CASCADE
      );

      ALTER TABLE mobile_agent_requests ADD COLUMN work_item_id TEXT;
      CREATE INDEX mobile_agent_requests_work_item_created_idx
        ON mobile_agent_requests(work_item_id, created_at ASC, request_id ASC);
    `,
  },
  {
    version: 49,
    additive: false,
    up: `
      -- Pi Session cwd 在会话创建后固定。每个 WorkItem 绑定一个宿主登记的
      -- 不透明工作区身份；旧记录留空，由首次续问惰性绑定当前工作区。
      ALTER TABLE mobile_agent_work_items ADD COLUMN workspace_id TEXT;
    `,
  },
  {
    version: 50,
    additive: false,
    up: `
      ALTER TABLE mobile_agent_session_checkpoints ADD COLUMN covered_request_id TEXT;
    `,
  },
  {
    version: 51,
    additive: false,
    // Older readers do not recognize the pc_pdf artifact kind.
    up: "SELECT 1;",
  },
  {
    version: 52,
    additive: false,
    // Older readers do not recognize the pc_workbook artifact kind.
    up: "SELECT 1;",
  },
  {
    version: 53,
    additive: false,
    up: `
      CREATE TABLE mobile_agent_uploads (
        upload_id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL,
        actor_key TEXT NOT NULL,
        name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        byte_length INTEGER NOT NULL,
        chunk_hashes_json TEXT NOT NULL,
        received_bytes INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        accepted_request_id TEXT REFERENCES mobile_agent_requests(request_id) ON DELETE CASCADE,
        file_index INTEGER,
        CHECK (received_bytes BETWEEN 0 AND byte_length),
        CHECK ((accepted_request_id IS NULL AND file_index IS NULL) OR
          (accepted_request_id = request_id AND file_index IS NOT NULL AND file_index > 0 AND received_bytes = byte_length)),
        UNIQUE (accepted_request_id, file_index)
      );
      CREATE INDEX mobile_agent_uploads_pending_idx ON mobile_agent_uploads(request_id, actor_key)
        WHERE accepted_request_id IS NULL;
      CREATE TABLE mobile_agent_upload_chunks (
        upload_id TEXT NOT NULL REFERENCES mobile_agent_uploads(upload_id) ON DELETE CASCADE,
        chunk_index INTEGER NOT NULL,
        content BLOB NOT NULL,
        PRIMARY KEY (upload_id, chunk_index)
      ) WITHOUT ROWID;
    `,
  },
  {
    version: 54,
    additive: false,
    up: `ALTER TABLE mobile_agent_uploads ADD COLUMN output_state TEXT
      CHECK (output_state IS NULL OR (output_state IN ('writing', 'ready') AND accepted_request_id IS NULL));`,
  },
  {
    version: 55,
    additive: false,
    up: `
      -- WorkItem 保存宿主登记的模型选项与 Pi 推理强度；旧行首次续问时
      -- 回退到当前宿主默认值。
      ALTER TABLE mobile_agent_work_items ADD COLUMN model_option_id TEXT;
      ALTER TABLE mobile_agent_work_items ADD COLUMN thinking_level TEXT
        CHECK (thinking_level IS NULL OR thinking_level IN
          ('off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'));
    `,
  },
  {
    version: 56,
    additive: false,
    up: `
      ALTER TABLE suggestion_prompts ADD COLUMN previous_prompt_id TEXT;
      ALTER TABLE suggestion_prompts ADD COLUMN revision_digest TEXT;
      CREATE UNIQUE INDEX suggestion_prompts_previous_idx
        ON suggestion_prompts(previous_prompt_id) WHERE previous_prompt_id IS NOT NULL;
    `,
  },
  {
    version: 57,
    additive: false,
    up: `
      ALTER TABLE mobile_agent_session_checkpoints ADD COLUMN context_percent INTEGER
        CHECK (context_percent BETWEEN 0 AND 100);
      ALTER TABLE mobile_agent_session_checkpoints ADD COLUMN context_compaction TEXT
        CHECK (context_compaction IN ('compacted', 'failed'));
    `,
  },
  {
    version: 58,
    additive: true,
    up: `
      CREATE TABLE IF NOT EXISTS course_submission_acknowledgments (
        dispatch_id TEXT PRIMARY KEY REFERENCES course_submission_dispatches(dispatch_id) ON DELETE CASCADE,
        remote_submission_id TEXT NOT NULL,
        attempt INTEGER NOT NULL CHECK (attempt BETWEEN 0 AND 1000)
      );
    `,
  },
  {
    version: 59,
    additive: true,
    up: `
      CREATE TABLE IF NOT EXISTS mobile_agent_attachment_reuse (
        request_id TEXT PRIMARY KEY REFERENCES mobile_agent_requests(request_id) ON DELETE CASCADE,
        source_request_id TEXT NOT NULL REFERENCES mobile_agent_requests(request_id),
        CHECK (request_id <> source_request_id)
      );
    `,
  },
  {
    version: 60,
    additive: true,
    up: `
      CREATE TABLE IF NOT EXISTS cloud_draft_mappings (
        cloud_draft_id TEXT PRIMARY KEY,
        local_draft_id TEXT NOT NULL,
        remote_ref_digest TEXT NOT NULL UNIQUE,
        record_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 61,
    additive: true,
    up: `
      CREATE TABLE IF NOT EXISTS cloud_draft_create_plans (
        plan_id TEXT PRIMARY KEY,
        operation_id TEXT NOT NULL UNIQUE,
        account_id TEXT NOT NULL,
        local_draft_id TEXT NOT NULL,
        record_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX cloud_draft_create_account_idx
        ON cloud_draft_create_plans(account_id);
      CREATE INDEX cloud_draft_create_draft_idx
        ON cloud_draft_create_plans(local_draft_id);
    `,
  },
  {
    version: 62,
    additive: true,
    up: `
      CREATE TABLE IF NOT EXISTS course_submission_attachment_evidence (
        dispatch_id TEXT PRIMARY KEY REFERENCES course_submission_acknowledgments(dispatch_id) ON DELETE CASCADE,
        attachment_set_digest TEXT NOT NULL CHECK (length(attachment_set_digest) = 64)
      );
    `,
  },
  {
    version: 63,
    additive: true,
    up: `
      CREATE TABLE IF NOT EXISTS mobile_agent_upload_drafts (
        request_id TEXT NOT NULL,
        actor_key TEXT NOT NULL,
        parent_request_id TEXT REFERENCES mobile_agent_requests(request_id) ON DELETE CASCADE,
        input TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (request_id, actor_key)
      );
      CREATE INDEX IF NOT EXISTS mobile_agent_upload_drafts_age_idx
        ON mobile_agent_upload_drafts(updated_at);
    `,
  },
  {
    version: 64,
    additive: true,
    up: (db) => {
      const columns = db.prepare("PRAGMA table_info(mobile_agent_upload_drafts)").all();
      if (!columns.some(({ name }) => name === "options_json")) {
        db.exec("ALTER TABLE mobile_agent_upload_drafts ADD COLUMN options_json TEXT;");
      }
    },
  },
  {
    version: 65,
    additive: true,
    up: (db) => {
      const columns = db.prepare("PRAGMA table_info(suggestion_prompts)").all();
      if (!columns.some(({ name }) => name === "revision_feedback_json")) {
        db.exec("ALTER TABLE suggestion_prompts ADD COLUMN revision_feedback_json TEXT;");
      }
    },
  },
  {
    version: 66,
    additive: true,
    up: (db) => {
      const columns = db.prepare("PRAGMA table_info(suggestion_prompts)").all();
      if (!columns.some(({ name }) => name === "preparation_step_states_json")) {
        db.exec("ALTER TABLE suggestion_prompts ADD COLUMN preparation_step_states_json TEXT;");
      }
    },
  },
  {
    version: 67,
    additive: true,
    up: `
      CREATE TABLE IF NOT EXISTS agent_delegations (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL REFERENCES mobile_agent_requests(request_id) ON DELETE CASCADE,
        work_item_id TEXT NOT NULL REFERENCES mobile_agent_work_items(work_item_id) ON DELETE CASCADE,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        run_key TEXT UNIQUE,
        record_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS agent_delegations_request_idx ON agent_delegations(request_id);
      CREATE INDEX IF NOT EXISTS agent_delegations_work_item_idx ON agent_delegations(work_item_id);
      CREATE TRIGGER IF NOT EXISTS agent_delegations_work_item_forget
        AFTER UPDATE OF state ON mobile_agent_work_items
        WHEN NEW.state = 'forgotten'
        BEGIN
          DELETE FROM agent_delegations WHERE work_item_id = NEW.work_item_id;
        END;
    `,
  },
  {
    version: 68,
    additive: true,
    up: (db) => {
      const columns = db
        .prepare("PRAGMA table_info(mobile_agent_requests)")
        .all()
        .map(({ name }) => name);
      if (!columns.includes("branch_from_request_id")) {
        db.exec(
          "ALTER TABLE mobile_agent_requests ADD COLUMN branch_from_request_id TEXT;",
        );
      }
      if (!columns.includes("pi_user_entry_id")) {
        db.exec(
          "ALTER TABLE mobile_agent_requests ADD COLUMN pi_user_entry_id TEXT;",
        );
      }
      if (!columns.includes("pi_branch_from_entry_id")) {
        db.exec(
          "ALTER TABLE mobile_agent_requests ADD COLUMN pi_branch_from_entry_id TEXT;",
        );
      }
      db.exec(`
      CREATE INDEX IF NOT EXISTS mobile_agent_requests_branch_source_idx
        ON mobile_agent_requests(branch_from_request_id)
        WHERE branch_from_request_id IS NOT NULL;
      `);
    },
  },
  {
    version: 69,
    additive: true,
    up: `
      CREATE TABLE IF NOT EXISTS health_improvement_incidents (
        incident_id TEXT PRIMARY KEY,
        signal_key TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK (revision >= 1),
        record_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (signal_key, revision)
      );
      CREATE INDEX IF NOT EXISTS health_improvement_incidents_signal_idx
        ON health_improvement_incidents(signal_key, revision DESC);
      CREATE INDEX IF NOT EXISTS health_improvement_incidents_updated_idx
        ON health_improvement_incidents(updated_at);
    `,
  },
];

export function migrateDomainDatabase(db: DatabaseSync, now: string): void {
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    const applied = new Set<number>();
    const rows = db
      .prepare("SELECT version FROM schema_migrations")
      .all() as unknown as readonly { readonly version?: unknown }[];
    for (const row of rows) {
      if (typeof row.version === "number") {
        applied.add(row.version);
      }
    }
    const current =
      applied.size === 0 ? 0 : Math.max(...applied);

    if (current > DOMAIN_DB_SCHEMA_VERSION) {
      throw new AppError("internal_error", "数据库版本高于当前程序支持范围");
    }

    // 迁移必须严格递增执行；声明表按版本排序，不依赖书写顺序。
    const ordered = [...MIGRATIONS].sort(
      (left, right) => left.version - right.version,
    );
    const byVersion = new Map(ordered.map((item) => [item.version, item]));

    // 已提交版本以下的缺口仅补放可幂等执行的增量迁移，
    // 其余必须人工核对，不能把最大版本当成完整迁移。
    const missing: Migration[] = [];
    for (let version = 1; version <= current; version += 1) {
      if (applied.has(version)) {
        continue;
      }
      const migration = byVersion.get(version);
      if (migration === undefined) {
        throw new AppError("internal_error", "数据库迁移记录存在未知版本");
      }
      if (migration.additive !== true) {
        throw new AppError(
          "internal_error",
          "数据库迁移存在非补放缺口，需人工核对",
        );
      }
      missing.push(migration);
    }

    const pending = [
      ...missing,
      ...ordered.filter((item) => item.version > current),
    ];
    for (const migration of pending) {
      db.exec("BEGIN IMMEDIATE");
      try {
        if (typeof migration.up === "string") {
          db.exec(migration.up);
        } else {
          migration.up(db);
        }
        db.prepare(
          "INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)",
        ).run(migration.version, now);
        db.exec("COMMIT");
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // 保留原始迁移错误。
        }
        throw error;
      }
    }

    const metaStatement = db.prepare(
      "INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    );
    metaStatement.run("domain_schema_version", String(DOMAIN_DB_SCHEMA_VERSION));
    metaStatement.run("contract_schema_version", SCHEMA_VERSION);
  } catch (error) {
    throw toAppError(error);
  }
}
