/**
 * 迁移测试专用：把 schema v25 的挑战表回退为 v24 形状。
 *
 * v25 为多台账挑战重建了 `approval_challenges`，移除 `action_plans` 外键并加入
 * `subject_kind`。SQLite 不能单独删除外键或 CHECK，只能重建；这里复制现有行，
 * 让迁移测试可以从 v24 重新重放 25。仅测试使用，不进入生产组合根。
 */

import type { DatabaseSync } from "node:sqlite";

export function downgradeApprovalChallengesToV24(db: DatabaseSync): void {
  db.exec(`
    DROP INDEX IF EXISTS approval_challenges_device_idx;
    DROP INDEX IF EXISTS approval_challenges_plan_idx;
    CREATE TABLE approval_challenges_v24 (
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
    INSERT INTO approval_challenges_v24
      (challenge_id, revision, device_id, plan_id, plan_revision,
       account_subject_ref_json, payload_digest_ref_json, nonce_ref_json,
       challenge_digest_ref_json, state, issued_at, expires_at, consumed_at,
       invalidated_at, assertion_id)
    SELECT challenge_id, revision, device_id, plan_id, plan_revision,
           account_subject_ref_json, payload_digest_ref_json, nonce_ref_json,
           challenge_digest_ref_json, state, issued_at, expires_at, consumed_at,
           invalidated_at, assertion_id
      FROM approval_challenges;
    DROP TABLE approval_challenges;
    ALTER TABLE approval_challenges_v24 RENAME TO approval_challenges;
    CREATE INDEX approval_challenges_device_idx ON approval_challenges(device_id, state);
    CREATE INDEX approval_challenges_plan_idx ON approval_challenges(plan_id);
  `);
}

/**
 * 迁移测试专用：把 schema v27 的草稿表回退为 v26 形状。
 *
 * v27 给 `email_drafts` 补了成对的可空事务绑定列与触发器。SQLite 不能删除被
 * CHECK 约束引用的列，只能重建；这里复制现有行并重建索引，让迁移测试可以从
 * v26 重新重放 27。仅测试使用，不进入生产组合根。
 */
export function downgradeEmailDraftsToV26(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE email_drafts_v26 (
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
    INSERT INTO email_drafts_v26
      (draft_id, revision, account_id, account_subject_ref_json, target_json,
       visibility, payload_ref_json, payload_digest, canonicalization_version,
       attachments_json, object_version, consent_version, preflight_json,
       created_at, updated_at)
    SELECT draft_id, revision, account_id, account_subject_ref_json, target_json,
           visibility, payload_ref_json, payload_digest, canonicalization_version,
           attachments_json, object_version, consent_version, preflight_json,
           created_at, updated_at
      FROM email_drafts;
    DROP TABLE email_drafts;
    ALTER TABLE email_drafts_v26 RENAME TO email_drafts;
    CREATE INDEX email_drafts_account_idx ON email_drafts(account_id);
    CREATE INDEX email_drafts_updated_idx ON email_drafts(updated_at);
  `);
}
