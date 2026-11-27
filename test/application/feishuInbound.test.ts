/**
 * M1-c L0：真实飞书应用回调的持久受理。
 *
 * 覆盖幂等回执、正文不落库/不写日志、卡片批准拒绝、通道 actor 约束、
 * 加密信封、重启后仍去重，以及 v18→v20 迁移。
 */

import { afterEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import {
  DOMAIN_DB_SCHEMA_VERSION,
  type ControlPlaneActor,
} from "../../src/contracts/common.js";
import { AppError } from "../../src/contracts/errors.js";
import { openPrivateDomainStore } from "../../src/infrastructure/sqlite/domainStore.js";
import {
  createFeishuInboundService,
} from "../../src/application/services.js";
import type { FeishuInboundService } from "../../src/application/feishuInboundService.js";
import {
  FEISHU_ENCRYPT_KEY,
  FEISHU_TEST_CONFIG,
  FEISHU_TEXT_CANARY,
  FEISHU_VERIFICATION_TOKEN,
  cardActionEvent,
  encryptedEnvelope,
  openWorkbenchValue,
  textEvent,
} from "../support/feishuEventKit.js";
import { createHarness, type Harness } from "../support/harness.js";
import { downgradeApprovalChallengesToV24, downgradeEmailDraftsToV26 } from "../support/migration.js";

const APP_ACTOR: ControlPlaneActor = {
  actor_id: "feishu-app-edge",
  surface: "control_plane",
  verified: true,
  channel: "feishu_app",
};

const harnesses: Harness[] = [];

function harness(): Harness {
  const created = createHarness();
  harnesses.push(created);
  return created;
}

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

function service(
  h: Harness,
  config = FEISHU_TEST_CONFIG,
): FeishuInboundService {
  return createFeishuInboundService(h.deps, config);
}

function expectCode(action: () => unknown, code: string): AppError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    return appError;
  }
  throw new Error(`expected ${code}`);
}

function activityCodes(h: Harness, code: string): number {
  return h.store
    .read((tx) => tx.listActivity(200))
    .filter((record) => record.event_code === code).length;
}

describe("M1-c 飞书应用回调受理", () => {
  it("将已认证 SDK 的单聊消息交给同一回执去重，拒绝群聊和不匹配的身份", () => {
    const h = harness();
    const inbound = service(h);
    const sdkEvent = {
      ...(textEvent().header as Record<string, unknown>),
      ...(textEvent().event as { sender: Record<string, unknown>; message: Record<string, unknown> }),
      token: undefined,
    };
    expectCode(() => inbound.handleSocketMessage(APP_ACTOR, { ...sdkEvent, app_id: "cli_other" }), "forbidden");
    expectCode(() => inbound.handleSocketMessage(APP_ACTOR, { ...sdkEvent, tenant_key: "tenant_other" }), "forbidden");
    expect(inbound.handleSocketMessage(APP_ACTOR, {
      ...sdkEvent, sender: { ...sdkEvent.sender, tenant_key: "tenant_other" },
    })).toEqual({ kind: "ignored" });
    expect(inbound.handleSocketMessage(APP_ACTOR, {
      ...sdkEvent, sender: { ...sdkEvent.sender, sender_id: { open_id: "ou_other" } },
    })).toEqual({ kind: "ignored" });
    expect(inbound.handleSocketMessage(APP_ACTOR, {
      ...sdkEvent, message: { ...sdkEvent.message, chat_type: "group" },
    })).toEqual({ kind: "ignored" });
    expect(inbound.handleSocketMessage(APP_ACTOR, {
      ...sdkEvent, message: { ...sdkEvent.message, chat_id: "oc_other" },
    })).toEqual({ kind: "ignored" });
    expect(h.store.read((tx) => tx.countFeishuEvents())).toBe(0);

    const first = inbound.handleSocketMessage(APP_ACTOR, sdkEvent);
    expect(first).toMatchObject({ kind: "receipt", receipt: { duplicate: false, disposition: "safe_notice_only" } });
    expect(inbound.handleSocketMessage(APP_ACTOR, sdkEvent)).toMatchObject({
      kind: "receipt", receipt: { duplicate: true, disposition: "safe_notice_only" },
    });
    expect(h.store.read((tx) => tx.countFeishuEvents())).toBe(1);
    expect(activityCodes(h, "feishu.safe_notice")).toBe(1);
    expect(JSON.stringify(first) + h.logLines.join("\n")).not.toContain(FEISHU_TEXT_CANARY);
  });

  it("URL 校验只回显 challenge，不写受理台账", () => {
    const h = harness();
    const result = service(h).handleCallback(
      APP_ACTOR,
      JSON.stringify({
        type: "url_verification",
        token: FEISHU_VERIFICATION_TOKEN,
        challenge: "challenge_synthetic_0001",
      }),
    );
    expect(result).toEqual({
      kind: "url_verification",
      challenge: "challenge_synthetic_0001",
    });
    expect(h.store.read((tx) => tx.countFeishuEvents())).toBe(0);
  });

  it("文本消息只落安全结论，正文与发送者引用不进入回执和日志", () => {
    const h = harness();
    const body = JSON.stringify(textEvent());
    const first = service(h).handleCallback(APP_ACTOR, body);
    expect(first.kind).toBe("receipt");
    if (first.kind !== "receipt") {
      throw new Error("expected receipt");
    }
    expect(first.receipt).toMatchObject({
      event_id: "evt_synthetic_0001",
      event_type: "im.message.receive_v1",
      message_id: "om_synthetic_message_0001",
      disposition: "safe_notice_only",
      duplicate: false,
    });
    expect(JSON.stringify(first.receipt)).not.toContain(FEISHU_TEXT_CANARY);
    expect(h.logLines.join("\n")).not.toContain(FEISHU_TEXT_CANARY);

    const stored = h.store.read((tx) =>
      tx.findFeishuEvent("evt_synthetic_0001"),
    );
    expect(stored).toBeDefined();
    expect(JSON.stringify(stored)).not.toContain(FEISHU_TEXT_CANARY);
    expect(activityCodes(h, "feishu.safe_notice")).toBe(1);

    const second = service(h).handleCallback(APP_ACTOR, body);
    expect(second).toMatchObject({
      kind: "receipt",
      receipt: {
        duplicate: true,
        created_at: first.receipt.created_at,
        disposition: "safe_notice_only",
      },
    });
    expect(h.store.read((tx) => tx.countFeishuEvents())).toBe(1);
    expect(activityCodes(h, "feishu.safe_notice")).toBe(1);
  });

  it("卡片打开只返回引用，卡片批准被拒绝且不产生批准", () => {
    const h = harness();
    const open = service(h).handleCallback(
      APP_ACTOR,
      JSON.stringify(
        cardActionEvent({ value: openWorkbenchValue("action_ref_synthetic_0001") }),
      ),
    );
    expect(open).toMatchObject({
      kind: "receipt",
      receipt: {
        disposition: "open_workbench",
        result_ref: "action_ref_synthetic_0001",
      },
    });

    const approveValue = openWorkbenchValue("action_ref_synthetic_0002");
    approveValue.action = "action.approve";
    const approve = service(h).handleCallback(
      APP_ACTOR,
      JSON.stringify(
        cardActionEvent({
          header: { event_id: "evt_synthetic_card_approve" },
          value: approveValue,
        }),
      ),
    );
    expect(approve).toMatchObject({
      kind: "receipt",
      receipt: {
        disposition: "rejected",
        safe_code: "forbidden",
      },
    });
    expect(h.store.read((tx) => tx.countApprovals())).toBe(0);
    expect(activityCodes(h, "feishu.command_rejected")).toBe(1);
    expect(h.logLines.join("\n")).toContain("feishu.command_rejected");
  });

  it("信封校验失败抛 forbidden；白名单外事件回 ignored 且不落库", () => {
    const h = harness();
    expectCode(
      () =>
        service(h).handleCallback(
          APP_ACTOR,
          JSON.stringify(textEvent({ header: { token: "wrong" } })),
        ),
      "forbidden",
    );
    expectCode(
      () =>
        service(h).handleCallback(
          APP_ACTOR,
          JSON.stringify(textEvent({ header: { app_id: "cli_other" } })),
        ),
      "forbidden",
    );
    const ignored = service(h).handleCallback(
      APP_ACTOR,
      JSON.stringify(textEvent({ chat_id: "oc_other_chat" })),
    );
    expect(ignored).toEqual({ kind: "ignored" });
    const unknown = service(h).handleCallback(
      APP_ACTOR,
      JSON.stringify(
        textEvent({
          header: {
            event_id: "evt_synthetic_other_0001",
            event_type: "im.chat.updated_v1",
          },
        }),
      ),
    );
    expect(unknown).toEqual({ kind: "ignored" });
    expect(h.store.read((tx) => tx.countFeishuEvents())).toBe(0);
  });

  it("模拟器与本机 actor 都不能调用真实回调入口", () => {
    const h = harness();
    const body = JSON.stringify(textEvent());
    expectCode(
      () => service(h).handleCallback(h.controlActor, body),
      "forbidden",
    );
    expectCode(
      () => service(h).handleCallback(h.actor, body),
      "forbidden",
    );
    expect(h.store.read((tx) => tx.countFeishuEvents())).toBe(0);
  });

  it("加密回调按注入密钥解密；错误密钥不产生回执", () => {
    const h = harness();
    const accepted = service(h).handleCallback(
      APP_ACTOR,
      encryptedEnvelope(textEvent()),
    );
    expect(accepted).toMatchObject({
      kind: "receipt",
      receipt: { disposition: "safe_notice_only" },
    });

    const wrongKey = service(h, {
      ...FEISHU_TEST_CONFIG,
      encrypt_key: "encrypt_other_0001",
    });
    expectCode(
      () =>
        wrongKey.handleCallback(
          APP_ACTOR,
          encryptedEnvelope(
            textEvent({ header: { event_id: "evt_synthetic_wrong_key" } }),
            FEISHU_ENCRYPT_KEY,
          ),
        ),
      "invalid_request",
    );
    expect(h.store.read((tx) => tx.countFeishuEvents())).toBe(1);
  });

  it("重启后同一 event_id 仍返回原受理关联", () => {
    const h = harness();
    const body = JSON.stringify(textEvent());
    const first = service(h).handleCallback(APP_ACTOR, body);
    if (first.kind !== "receipt") {
      throw new Error("expected receipt");
    }
    h.reopen();
    const second = service(h).handleCallback(APP_ACTOR, body);
    expect(second).toMatchObject({
      kind: "receipt",
      receipt: {
        duplicate: true,
        created_at: first.receipt.created_at,
      },
    });
    expect(h.store.read((tx) => tx.countFeishuEvents())).toBe(1);
  });

  it("回执只允许 feishu_app 通道读取", () => {
    const h = harness();
    service(h).handleCallback(APP_ACTOR, JSON.stringify(textEvent()));
    expectCode(
      () =>
        service(h).getEventReceipt(h.controlActor, {
          event_id: "evt_synthetic_0001",
        }),
      "forbidden",
    );
    expect(
      service(h).getEventReceipt(APP_ACTOR, {
        event_id: "evt_synthetic_0001",
      }).disposition,
    ).toBe("safe_notice_only");
    expectCode(
      () =>
        service(h).getEventReceipt(APP_ACTOR, { event_id: "evt_missing_0001" }),
      "precondition_failed",
    );
  });

  it("upgrades a v18 database with the feishu event table", () => {
    const h = harness();
    h.store.close();
    const dbPath = join(h.root, "private-domain.sqlite");
    const db = new DatabaseSync(dbPath);
    db.prepare("DELETE FROM schema_migrations WHERE version >= 19").run();
    db.exec("DROP TABLE feishu_inbound_events");
    db.exec("DROP TABLE resource_activations");
    db.exec("DROP TABLE observation_receipts");
    db.exec("DROP TABLE observation_failures");
    db.exec("DROP TABLE message_send_dispatches");
    db.exec("DROP TABLE message_send_plans");
    db.exec("DROP TABLE improvement_workspaces");
    db.exec("DROP TABLE extension_slots");
    db.exec("DROP TABLE extension_acceptances");
    db.exec("DROP TABLE extension_changes");
    db.exec("DROP TABLE workspace_patch_batches");
    db.exec("DROP TABLE suggestion_prompt_runs");
    db.exec("DROP TABLE suggestion_prompts");
    db.exec("DROP TABLE mobile_agent_upload_chunks; DROP TABLE mobile_agent_uploads");
    db.exec("DROP TABLE mobile_agent_upload_drafts");
    db.exec("DROP TABLE cloud_draft_create_plans");
    db.exec("DROP TABLE mobile_agent_artifacts");
    db.exec("DROP TABLE mobile_agent_handoffs");
    db.exec("DROP TABLE agent_delegations");
    db.exec("DROP TABLE mobile_agent_requests");
    db.exec("DROP TABLE mobile_agent_session_checkpoints");
    db.exec("DROP TABLE mobile_agent_work_items");
    // v24 的课程列、v25 的挑战主体列、v26 的课程提交主体与 v27 的草稿事务绑定
    // 也要一并回退，才能让 19–40 全部重放。
    db.exec("DROP INDEX course_upload_plans_safe_ref_idx");
    db.exec("DROP INDEX course_submission_plans_safe_ref_idx");
    db.exec("ALTER TABLE course_upload_plans DROP COLUMN safe_ref");
    db.exec("ALTER TABLE course_submission_plans DROP COLUMN safe_ref");
    downgradeApprovalChallengesToV24(db);
    downgradeEmailDraftsToV26(db);
    db.close();

    const reopened = openPrivateDomainStore({
      dataRoot: h.root,
      clock: h.clock,
      logger: h.logger,
      limits: h.limits,
    });
    reopened.close();
    const check = new DatabaseSync(dbPath);
    const version = check
      .prepare("SELECT MAX(version) AS version FROM schema_migrations")
      .get() as { readonly version: number };
    const table = check
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'feishu_inbound_events'",
      )
      .get() as { readonly name: string } | undefined;
    check.close();
    expect(version.version).toBe(DOMAIN_DB_SCHEMA_VERSION);
    expect(table?.name).toBe("feishu_inbound_events");
  });
});
