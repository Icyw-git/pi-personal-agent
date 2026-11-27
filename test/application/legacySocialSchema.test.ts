/**
 * E1-d：旧 v16 数据根缺少 `social_react_plans.safe_ref` 的向前修复。
 *
 * 用最小旧库 fixture 复现开发期表结构，不打开生产数据根；修复只补列、回填与
 * 不变式，不回写历史迁移，也不改写既有计划内容。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_STORE_LIMITS,
  DOMAIN_DB_SCHEMA_VERSION,
} from "../../src/contracts/common.js";
import { makePlanId } from "../../src/contracts/ids.js";
import { openPrivateDomainStore } from "../../src/infrastructure/sqlite/domainStore.js";
import { JsonLineSafeLogger } from "../../src/ports/logger.js";
import { FixedClock } from "../support/harness.js";

const LEGACY_OBJECT_REF = JSON.stringify({
  object_id: "object_legacy_subject_0001",
  owner: "private-broker",
  object_kind: "account_subject",
  generation: 1,
  object_revision: 1,
  sensitivity: "private",
});

const LEGACY_TARGET = JSON.stringify({
  object_kind: "post",
  object_id: "synthetic_post_legacy",
  object_version: "post.object.v1",
});

const LEGACY_PAYLOAD = JSON.stringify({
  kind: "social.react",
  reaction: "like",
  desired_state: "present",
});

const roots: string[] = [];

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-v16-"));
  roots.push(root);
  return root;
}

afterEach(() => {
  while (roots.length > 0) {
    rmSync(roots.pop() as string, { recursive: true, force: true });
  }
});

/**
 * 写入 1..`upTo` 的完整迁移记录。
 *
 * 真实数据根会记录全部已应用版本；只写单个版本号会让缺口检测误判为损坏库。
 */
function seedMigrations(
  db: DatabaseSync,
  upTo: number,
  at: string,
): void {
  const rows = Array.from({ length: upTo }, (_, index) => index + 1)
    .map((version) => `(${version}, '${at}')`)
    .join(", ");
  db.exec(`
    CREATE TABLE schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
    INSERT INTO schema_migrations(version, applied_at) VALUES ${rows};
  `);
}

function createLegacyV16Database(root: string): string {
  const dbPath = join(root, "private-domain.sqlite");
  const db = new DatabaseSync(dbPath);
  seedMigrations(db, 16, "2026-11-10T00:00:00.000Z");
  db.exec(`
    CREATE TABLE accounts (
      account_id TEXT PRIMARY KEY
    );
    INSERT INTO accounts(account_id) VALUES ('synthetic_legacy_account');

    CREATE TABLE social_react_plans (
      plan_id TEXT PRIMARY KEY,
      revision INTEGER NOT NULL CHECK (revision >= 1),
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

    -- v24 需要 ALTER 这两张表；真实 v16 数据根由迁移 v7/v9 创建，
    -- fixture 只补最小列形态。
    CREATE TABLE course_upload_plans (
      plan_id TEXT PRIMARY KEY
    );
    INSERT INTO course_upload_plans(plan_id) VALUES ('upload_legacy_0001');
    CREATE TABLE course_submission_plans (
      plan_id TEXT PRIMARY KEY
    );
    INSERT INTO course_submission_plans(plan_id) VALUES ('submit_plan_legacy_0001');

    -- v27 需要 ALTER email_drafts；真实数据根由较早迁移创建，fixture 只补最小形态。
    CREATE TABLE email_drafts (
      draft_id TEXT PRIMARY KEY
    );

    -- v25 重建 approval_challenges 以去掉 action_plans 外键并补 subject_kind。
    -- 真实 v16 数据根由迁移 v3/v4 创建；fixture 只补最小列形态（不带外键）。
    CREATE TABLE devices (
      device_id TEXT PRIMARY KEY
    );
    INSERT INTO devices(device_id) VALUES ('device_legacy_0001');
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
      assertion_id TEXT
    );
    CREATE INDEX approval_challenges_device_idx ON approval_challenges(device_id, state);
    CREATE INDEX approval_challenges_plan_idx ON approval_challenges(plan_id);
    INSERT INTO approval_challenges
      (challenge_id, revision, device_id, plan_id, plan_revision,
       account_subject_ref_json, payload_digest_ref_json, nonce_ref_json,
       challenge_digest_ref_json, state, issued_at, expires_at, consumed_at,
       invalidated_at, assertion_id)
    VALUES ('challenge_legacy_0001', 1, 'device_legacy_0001', 'plan_legacy_0001',
            1, '{"object_id":"object_legacy_subject_0001"}',
            '{"object_id":"object_legacy_payload_0001"}',
            '{"object_id":"object_legacy_nonce_0001"}',
            '{"object_id":"object_legacy_digest_0001"}',
            'issued', '2026-11-10T00:00:00.000Z', '2026-11-10T00:05:00.000Z',
            NULL, NULL, NULL);
  `);
  const insert = db.prepare(`
    INSERT INTO social_react_plans
      (plan_id, revision, operation_id, account_id, account_subject_ref_json,
       platform, target_json, visibility, payload_json, payload_digest,
       canonicalization_version, consent_version, state, approval_json,
       expires_at, created_at, updated_at)
    VALUES (?, 1, ?, 'synthetic_legacy_account', ?, 'fake-social', ?,
            'private', ?, ?, 'social.react.v1', 1, 'prepared', NULL,
            '2026-11-16T00:00:00.000Z', '2026-11-10T00:00:00.000Z',
            '2026-11-10T00:00:00.000Z')
  `);
  for (const suffix of ["0001", "0002"]) {
    insert.run(
      `plan_legacy_${suffix}`,
      `operation_legacy_${suffix}`,
      LEGACY_OBJECT_REF,
      LEGACY_TARGET,
      LEGACY_PAYLOAD,
      "a".repeat(64),
    );
  }
  db.close();
  return dbPath;
}

function openLegacyStore(root: string) {
  const clock = new FixedClock();
  const logger = new JsonLineSafeLogger({ sink: () => {}, now: () => clock.now() });
  return openPrivateDomainStore({
    dataRoot: root,
    clock,
    logger,
    limits: DEFAULT_STORE_LIMITS,
  });
}

function createLegacyV23CourseDatabase(root: string): string {
  const dbPath = join(root, "private-domain.sqlite");
  const db = new DatabaseSync(dbPath);
  seedMigrations(db, 23, "2026-11-14T00:00:00.000Z");
  db.exec(`
    CREATE TABLE course_upload_plans (plan_id TEXT PRIMARY KEY);
    INSERT INTO course_upload_plans(plan_id) VALUES ('upload_legacy_0001');

    CREATE TABLE course_submission_plans (plan_id TEXT PRIMARY KEY);
    INSERT INTO course_submission_plans(plan_id)
      VALUES ('submit_plan_legacy_0001');

    -- v27 需要 ALTER email_drafts；真实数据根由较早迁移创建，fixture 只补最小形态。
    CREATE TABLE email_drafts (draft_id TEXT PRIMARY KEY);

    -- v25 重建 approval_challenges；fixture 只补最小列形态（不带外键）。
    CREATE TABLE devices (
      device_id TEXT PRIMARY KEY
    );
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
      assertion_id TEXT
    );
    CREATE INDEX approval_challenges_device_idx ON approval_challenges(device_id, state);
    CREATE INDEX approval_challenges_plan_idx ON approval_challenges(plan_id);
  `);
  db.close();
  return dbPath;
}

describe("E1-d-33 v24 课程 safe_ref 迁移", () => {
  it("补可空列与部分唯一索引，旧行保持 NULL 且允许重复空值", () => {
    const root = tempRoot();
    const dbPath = createLegacyV23CourseDatabase(root);

    const store = openLegacyStore(root);
    store.close();

    const db = new DatabaseSync(dbPath);
    const version = db
      .prepare("SELECT MAX(version) AS version FROM schema_migrations")
      .get() as { readonly version: number };
    const uploadColumns = db
      .prepare("PRAGMA table_info(course_upload_plans)")
      .all() as unknown as readonly {
      readonly name: string;
      readonly notnull: number;
    }[];
    const submissionColumns = db
      .prepare("PRAGMA table_info(course_submission_plans)")
      .all() as unknown as readonly {
      readonly name: string;
      readonly notnull: number;
    }[];
    const indexes = db
      .prepare(
        `SELECT name, "unique", partial FROM pragma_index_list('course_upload_plans')
         UNION ALL
         SELECT name, "unique", partial FROM pragma_index_list('course_submission_plans')`,
      )
      .all() as unknown as readonly {
      readonly name: string;
      readonly unique: number;
      readonly partial: number;
    }[];
    const legacy = db
      .prepare(
        "SELECT safe_ref FROM course_upload_plans WHERE plan_id = 'upload_legacy_0001'",
      )
      .get() as { readonly safe_ref: string | null };
    db.prepare(
      "INSERT INTO course_upload_plans(plan_id) VALUES ('upload_legacy_0002')",
    ).run();
    db.prepare(
      "UPDATE course_upload_plans SET safe_ref = 'action_ref_dup_0001' WHERE plan_id = 'upload_legacy_0001'",
    ).run();
    const duplicate = db.prepare(
      "UPDATE course_upload_plans SET safe_ref = 'action_ref_dup_0001' WHERE plan_id = 'upload_legacy_0002'",
    );
    expect(() => duplicate.run()).toThrow(/UNIQUE/u);
    db.close();

    expect(version.version).toBe(DOMAIN_DB_SCHEMA_VERSION);
    expect(uploadColumns.find((column) => column.name === "safe_ref")?.notnull).toBe(0);
    expect(
      submissionColumns.find((column) => column.name === "safe_ref")?.notnull,
    ).toBe(0);
    for (const name of [
      "course_upload_plans_safe_ref_idx",
      "course_submission_plans_safe_ref_idx",
    ]) {
      const index = indexes.find((candidate) => candidate.name === name);
      expect(index?.unique).toBe(1);
      expect(index?.partial).toBe(1);
    }
    expect(legacy.safe_ref).toBeNull();
  });
});

describe("E1-d 旧 v16 social_react_plans 兼容", () => {
  it("补列并回填确定性的 safe_ref，保留既有计划", () => {
    const root = tempRoot();
    const dbPath = createLegacyV16Database(root);

    const store = openLegacyStore(root);
    const plans = store.read((tx) => tx.listSocialReactPlans());
    store.close();

    expect(plans).toHaveLength(2);
    const refs = plans.map((plan) => plan.safe_ref);
    expect(refs.every((ref) => ref.startsWith("action_ref_legacy_"))).toBe(true);
    expect(new Set(refs).size).toBe(2);
    expect(plans.map((plan) => plan.state)).toEqual(["prepared", "prepared"]);

    const db = new DatabaseSync(dbPath);
    const version = db
      .prepare("SELECT MAX(version) AS version FROM schema_migrations")
      .get() as { readonly version: number };
    const columns = db
      .prepare("PRAGMA table_info(social_react_plans)")
      .all() as unknown as readonly {
      readonly name: string;
      readonly notnull: number;
    }[];
    const indexes = db
      .prepare("PRAGMA index_list(social_react_plans)")
      .all() as unknown as readonly {
      readonly name: string;
      readonly unique: number;
    }[];
    const first = db
      .prepare("SELECT safe_ref FROM social_react_plans WHERE plan_id = 'plan_legacy_0001'")
      .get() as { readonly safe_ref: string };
    const legacyChallenge = db
      .prepare(
        "SELECT subject_kind FROM approval_challenges WHERE challenge_id = 'challenge_legacy_0001'",
      )
      .get() as { readonly subject_kind: string };
    db.close();

    expect(version.version).toBe(DOMAIN_DB_SCHEMA_VERSION);
    // v25 只把旧挑战明确记为邮件主体，不按 plan_id 猜测其他台账。
    expect(legacyChallenge.subject_kind).toBe("email_action");
    // 旧库只能补可空列；新写入不变式由迁移创建的触发器维持。
    expect(columns.find((column) => column.name === "safe_ref")?.notnull).toBe(0);
    expect(
      indexes.some(
        (index) =>
          index.unique === 1 && index.name === "social_react_plans_safe_ref_unique",
      ),
    ).toBe(true);
    expect(first.safe_ref).toBe(
      plans.find((plan) => plan.plan_id === makePlanId("plan_legacy_0001"))?.safe_ref,
    );
  });

  it("重启后引用稳定，重复与非法规避写入被拒绝", () => {
    const root = tempRoot();
    const dbPath = createLegacyV16Database(root);

    const first = openLegacyStore(root);
    const before = first
      .read((tx) => tx.findSocialReactPlan(makePlanId("plan_legacy_0001")))
      ?.safe_ref;
    first.close();
    if (before === undefined) {
      throw new Error("missing migrated safe_ref");
    }
    const second = openLegacyStore(root);
    const after = second
      .read((tx) => tx.findSocialReactPlan(makePlanId("plan_legacy_0001")))
      ?.safe_ref;
    second.close();
    expect(after).toBe(before);

    const db = new DatabaseSync(dbPath);
    const duplicate = db
      .prepare(
        "UPDATE social_react_plans SET safe_ref = ? WHERE plan_id = 'plan_legacy_0002'",
      );
    expect(() => duplicate.run(before)).toThrow(/UNIQUE/u);
    const cleared = db.prepare(
      "UPDATE social_react_plans SET safe_ref = NULL WHERE plan_id = 'plan_legacy_0002'",
    );
    expect(() => cleared.run()).toThrow(/safe_ref required/u);
    db.close();
  });

  it("新库仍使用 v16 的 NOT NULL 与唯一约束", () => {
    const root = tempRoot();
    const store = openLegacyStore(root);
    store.close();

    const db = new DatabaseSync(join(root, "private-domain.sqlite"));
    const version = db
      .prepare("SELECT MAX(version) AS version FROM schema_migrations")
      .get() as { readonly version: number };
    const columns = db
      .prepare("PRAGMA table_info(social_react_plans)")
      .all() as unknown as readonly {
      readonly name: string;
      readonly notnull: number;
    }[];
    const triggers = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'social_react_plans_safe_ref%'",
      )
      .all() as unknown as readonly { readonly name: string }[];
    db.close();

    expect(version.version).toBe(DOMAIN_DB_SCHEMA_VERSION);
    expect(columns.find((column) => column.name === "safe_ref")?.notnull).toBe(1);
    expect(triggers).toEqual([]);
  });
});
