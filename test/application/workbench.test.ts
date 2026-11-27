/**
 * R4-a L0：本机私密工作台。
 *
 * 覆盖锁定/过期/actor 绑定、私密聚合、原文查看、纠正、批准与派发，
 * 以及页面与日志的 canary 检查。全程使用合成账户、fake 连接器与临时数据根。
 */

import { afterEach, describe, expect, it } from "vitest";
import type { LocalWorkbenchActor } from "../../src/contracts/common.js";
import { AppError } from "../../src/contracts/errors.js";
import type { Commitment, InboxItem } from "../../src/contracts/entities.js";
import { AutomationService } from "../../src/application/automationService.js";
import type { PreparedAction } from "../../src/application/actionService.js";
import {
  createHarness,
  TEST_UNLOCK_CODE,
  type Harness,
  type HarnessOptions,
} from "../support/harness.js";

const ACCOUNT_ID = "synthetic_primary";
const ACCOUNT_SUBJECT = "alex@example.test";
const OTHER_ACTOR: LocalWorkbenchActor = {
  actor_id: "test-other-workbench",
  surface: "local_workbench",
  verified: true,
};

const COMMITMENT_CANARY = "CANARY-R4A-COMMITMENT-1a7c";
const FACT_CANARY = "CANARY-R4A-FACT-8b2d";
const SUBJECT_CANARY = "CANARY-R4A-SUBJECT-3e90";
const BODY_CANARY = "CANARY-R4A-BODY-6d55";
const ATTACHMENT_CANARY = "CANARY-R4A-ATTACHMENT-2c44";
const NONCE_LIKE = "nonce_";

const harnesses: Harness[] = [];

function harness(options: HarnessOptions = {}): Harness {
  const created = createHarness(options);
  harnesses.push(created);
  return created;
}

afterEach(() => {
  while (harnesses.length > 0) {
    harnesses.pop()?.cleanup();
  }
});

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

function unlock(h: Harness): void {
  h.workbench.workbench.openSession(h.actor, { code: TEST_UNLOCK_CODE });
}

function seedInbox(h: Harness): {
  readonly captured: InboxItem;
  readonly commitment: Commitment;
} {
  const captured = h.services.inbox.capturePrivate(h.actor, {
    request_id: "req-r4a-inbox-1",
    content: `标题: ${COMMITMENT_CANARY} 合成事务\n下一动作: 准备合成材料`,
  });
  const triaged = h.services.inbox.triage(h.actor, {
    inbox_item_id: captured.inbox_item_id,
    expected_revision: captured.revision,
  });
  if (triaged.candidate === undefined) {
    throw new Error("triage should create a candidate");
  }
  return { captured: triaged.inbox_item, commitment: triaged.candidate };
}

function seedFact(h: Harness): void {
  h.services.facts.propose(h.actor, {
    kind: "preference",
    value: FACT_CANARY,
    source_trust: "inferred",
    source_revision: 1,
    generation: 1,
    source: { source_id: "test-model", source_kind: "model_inferred" },
  });
}

function connectAccount(h: Harness): void {
  h.actionCenter.accounts.connectSynthetic(h.actor, {
    account_id: ACCOUNT_ID,
    subject: ACCOUNT_SUBJECT,
    connector_id: "fake-email",
  });
}

function prepareEmail(h: Harness): PreparedAction {
  return h.actionCenter.actions.prepare(h.actor, {
    account_id: ACCOUNT_ID,
    to: ["casey@example.test"],
    subject: SUBJECT_CANARY,
    body: BODY_CANARY,
    visibility: "private",
    attachments: [
      {
        file_name: `${ATTACHMENT_CANARY}.txt`,
        content_type: "text/plain",
        content: `${ATTACHMENT_CANARY} attachment body`,
      },
    ],
    expires_in_ms: 3_600_000,
  });
}

describe("R4-a 本机私密工作台", () => {
  it("默认锁定：私密读取被拒绝，锁定页不含任何私密字段", () => {
    const h = harness();
    seedInbox(h);
    const wb = h.workbench.workbench;

    expect(wb.getSessionStatus().state).toBe("locked");
    const error = expectCode(() => wb.getSnapshot(h.actor), "unauthenticated");
    expect(error.message).not.toContain(COMMITMENT_CANARY);

    const page = wb.getPage(h.actor);
    expect(page.status).toBe(401);
    expect(page.body).not.toContain(COMMITMENT_CANARY);
    expect(page.body).not.toContain("Counts");
    expect(page.headers["Cache-Control"] ?? "").toContain("no-store");
  });

  it("解锁码错误不改变会话，并记录拒绝事件", () => {
    const h = harness();
    expectCode(
      () => h.workbench.workbench.openSession(h.actor, { code: "wrong-code" }),
      "unauthenticated",
    );
    expect(h.workbench.workbench.getSessionStatus().state).toBe("locked");
    expect(h.logLines.join("\n")).toContain("workbench.denied");
  });

  it("解锁绑定 actor；其他 actor 不能复用会话", () => {
    const h = harness();
    seedInbox(h);
    unlock(h);
    const status = h.workbench.workbench.getSessionStatus();
    expect(status.state).toBe("unlocked");
    expect(status.expires_at).toBeDefined();
    expect(h.workbench.workbench.getSnapshot(h.actor).inbox.length).toBe(1);

    expectCode(
      () => h.workbench.workbench.getSnapshot(OTHER_ACTOR),
      "actor_mismatch",
    );
    expectCode(
      () => h.workbench.workbench.lockSession(OTHER_ACTOR),
      "actor_mismatch",
    );

    h.workbench.workbench.lockSession(h.actor);
    expectCode(
      () => h.workbench.workbench.getSnapshot(h.actor),
      "unauthenticated",
    );
  });

  it("会话过期后私密读取与页面都回到锁定态", () => {
    const h = harness({ sessionTtlMs: 1_000 });
    seedInbox(h);
    unlock(h);
    h.clock.advanceMs(1_000);

    expect(h.workbench.workbench.getSessionStatus().state).toBe("expired");
    expectCode(
      () => h.workbench.workbench.getSnapshot(h.actor),
      "unauthenticated",
    );
    const page = h.workbench.workbench.getPage(h.actor);
    expect(page.status).toBe(401);
    expect(page.body).toContain("已过期");
    expect(page.body).not.toContain(COMMITMENT_CANARY);
  });

  it("进程重启后内存会话失效", () => {
    const h = harness();
    seedInbox(h);
    unlock(h);
    h.reopen();
    expect(h.workbench.workbench.getSessionStatus().state).toBe("locked");
    expectCode(
      () => h.workbench.workbench.getSnapshot(h.actor),
      "unauthenticated",
    );
  });

  it("快照展示 Today/Inbox/Commitments/Context/Actions/Activity", () => {
    const h = harness();
    seedInbox(h);
    seedFact(h);
    connectAccount(h);
    const prepared = prepareEmail(h);
    unlock(h);

    const snapshot = h.workbench.workbench.getSnapshot(h.actor);
    expect(snapshot.generated_at).toBe(h.clock.now());
    expect(snapshot.inbox[0]?.preview).toContain(COMMITMENT_CANARY);
    expect(snapshot.commitments[0]?.title).toContain(COMMITMENT_CANARY);
    expect(snapshot.context[0]?.value).toBe(FACT_CANARY);
    expect(snapshot.actions[0]?.safe_ref).toBe(prepared.view.plan.safe_ref);
    expect(snapshot.activity.length).toBeGreaterThan(0);
    expect(snapshot.counts.inbox_items).toBe(1);
    expect(snapshot.counts.action_plans).toBe(1);
    expect(snapshot.maintenance.resend_supported).toBe(false);
    expect(snapshot.maintenance.entries).toHaveLength(0);

    const page = h.workbench.workbench.getPage(h.actor);
    expect(page.status).toBe(200);
    for (const title of ["Counts", "Inbox", "Commitments", "Context", "Actions", "Maintenance", "Suggestions", "Activity"]) {
      expect(page.body).toContain(title);
    }
    expect(page.body).toContain(COMMITMENT_CANARY);
    expect(page.body).toContain(FACT_CANARY);
  });

  it("快照列出建议但不复制标题；锁定后不可读取", () => {
    const h = harness();
    new AutomationService(h.deps).register(h.actor, {
      template_id: "synthetic_watch",
      account_ids: [],
    });
    h.services.inbox.capturePrivate(h.actor, {
      request_id: "req-r10-workbench-inbox",
      content: `title: ${COMMITMENT_CANARY}`,
    });
    h.clock.advanceMs(60 * 60 * 1000);
    h.scheduler.tick(h.actor);

    expectCode(() => h.workbench.workbench.getSnapshot(h.actor), "unauthenticated");
    unlock(h);
    const snapshot = h.workbench.workbench.getSnapshot(h.actor);
    expect(snapshot.suggestions).toHaveLength(1);
    expect(snapshot.suggestions[0]?.kind).toBe("inbox_review");
    expect(snapshot.suggestions[0]?.status).toBe("proposed");
    expect(snapshot.counts.suggestions_open).toBe(1);
    expect(JSON.stringify(snapshot.suggestions)).not.toContain(COMMITMENT_CANARY);

    const page = h.workbench.workbench.getPage(h.actor);
    expect(page.status).toBe(200);
    const suggestionSection = page.body.slice(page.body.indexOf("<h2>Suggestions</h2>"), page.body.indexOf("<h2>Activity</h2>"));
    expect(suggestionSection).toContain("inbox_review");
    expect(suggestionSection).not.toContain(COMMITMENT_CANARY);
  });

  it("会话绑定的建议操作：锁定/其他 actor 拒绝，解锁后可稍后、忽略与接受", () => {
    const h = harness();
    new AutomationService(h.deps).register(h.actor, {
      template_id: "synthetic_watch",
      account_ids: [],
    });
    h.services.inbox.capturePrivate(h.actor, {
      request_id: "req-r10-wb-action-1",
      content: `title: ${COMMITMENT_CANARY} 一`,
    });
    h.services.inbox.capturePrivate(h.actor, {
      request_id: "req-r10-wb-action-2",
      content: `title: ${COMMITMENT_CANARY} 二`,
    });
    h.clock.advanceMs(60 * 60 * 1000);
    h.scheduler.tick(h.actor);
    const [first, second] = h.store.read((tx) => tx.listSuggestions(10));
    if (first === undefined || second === undefined) {
      throw new Error("suggestions missing");
    }

    expectCode(
      () =>
        h.workbench.workbench.snoozeSuggestion(h.actor, {
          suggestion_id: first.suggestion_id,
          expected_revision: first.revision,
          until: "2026-11-14T03:00:00.000Z",
        }),
      "unauthenticated",
    );

    unlock(h);
    expectCode(
      () =>
        h.workbench.workbench.dismissSuggestion(OTHER_ACTOR, {
          suggestion_id: first.suggestion_id,
          expected_revision: first.revision,
        }),
      "actor_mismatch",
    );

    const snoozed = h.workbench.workbench.snoozeSuggestion(h.actor, {
      suggestion_id: first.suggestion_id,
      expected_revision: first.revision,
      until: "2026-11-14T03:00:00.000Z",
    });
    expect(snoozed.status).toBe("snoozed");
    const dismissed = h.workbench.workbench.dismissSuggestion(h.actor, {
      suggestion_id: second.suggestion_id,
      expected_revision: second.revision,
    });
    expect(dismissed.status).toBe("dismissed");
    expect(h.workbench.workbench.getSnapshot(h.actor).counts.suggestions_open).toBe(1);

    h.clock.advanceMs(2 * 60 * 60 * 1000);
    h.scheduler.tick(h.actor);
    const [reopened] = h.store.read((tx) => tx.listSuggestions(10));
    if (reopened === undefined) {
      throw new Error("reopened missing");
    }
    expect(reopened.status).toBe("proposed");
    unlock(h);
    const accepted = h.workbench.workbench.acceptSuggestion(h.actor, {
      suggestion_id: reopened.suggestion_id,
      expected_revision: reopened.revision,
    });
    expect(accepted.suggestion.status).toBe("accepted");
    const snapshot = h.workbench.workbench.getSnapshot(h.actor);
    expect(snapshot.counts.suggestions_open).toBe(0);
    expect(
      snapshot.suggestions.some((item) => item.status === "accepted"),
    ).toBe(true);
    expect(h.store.read((tx) => tx.countInboxItems())).toBe(3);
    expect(h.connector.sent).toHaveLength(0);
  });

  it("建议表单：CSRF 令牌按会话绑定，错误/过期/旧令牌被拒绝", () => {
    const h = harness();
    new AutomationService(h.deps).register(h.actor, {
      template_id: "synthetic_watch",
      account_ids: [],
    });
    h.services.inbox.capturePrivate(h.actor, {
      request_id: "req-r10-wb-form-1",
      content: `title: ${COMMITMENT_CANARY} 表单`,
    });
    h.clock.advanceMs(60 * 60 * 1000);
    h.scheduler.tick(h.actor);

    const lockedPage = h.workbench.workbench.getPage(h.actor);
    expect(lockedPage.status).toBe(401);
    expect(lockedPage.body).not.toContain("csrf_token");
    expectCode(
      () =>
        h.workbench.workbench.submitSuggestionAction(h.actor, {
          csrf_token: "x".repeat(43),
          action: "dismiss",
          suggestion_id: "suggestion_000001",
          expected_revision: 1,
        }),
      "unauthenticated",
    );

    unlock(h);
    const page = h.workbench.workbench.getPage(h.actor);
    expect(page.status).toBe(200);
    expect(page.body).toContain('<form method="post" action="/workbench/suggestions">');
    expect(page.headers["Content-Security-Policy"] ?? "").toContain(
      "form-action 'self'",
    );
    expect(page.body).not.toContain("<script");
    const tokenMatch = /name="csrf_token" value="([^"]+)"/u.exec(page.body);
    const untilMatch = /name="until" value="([^"]+)"/u.exec(page.body);
    if (tokenMatch === null || untilMatch === null) {
      throw new Error("csrf token or snooze deadline missing");
    }
    const token = tokenMatch[1] ?? "";
    const until = untilMatch[1] ?? "";
    expect(token.length).toBeGreaterThanOrEqual(16);
    expect(until.length).toBeGreaterThan(0);

    const snapshot = h.workbench.workbench.getSnapshot(h.actor);
    expect(JSON.stringify(snapshot)).not.toContain(token);
    expect(h.logLines.join("\n")).not.toContain(token);

    const [suggestion] = h.store.read((tx) => tx.listSuggestions(10));
    if (suggestion === undefined) {
      throw new Error("suggestion missing");
    }
    expectCode(
      () =>
        h.workbench.workbench.submitSuggestionAction(h.actor, {
          csrf_token: "y".repeat(43),
          action: "dismiss",
          suggestion_id: suggestion.suggestion_id,
          expected_revision: suggestion.revision,
        }),
      "forbidden",
    );

    const snoozed = h.workbench.workbench.submitSuggestionAction(h.actor, {
      csrf_token: token,
      action: "snooze",
      suggestion_id: suggestion.suggestion_id,
      expected_revision: suggestion.revision,
      until,
    });
    expect(snoozed.action).toBe("snooze");
    expect(snoozed.suggestion.status).toBe("snoozed");
    expect(snoozed.inbox_item_id).toBeUndefined();

    const [snoozedSuggestion] = h.store.read((tx) => tx.listSuggestions(10));
    if (snoozedSuggestion === undefined) {
      throw new Error("snoozed suggestion missing");
    }
    const accepted = h.workbench.workbench.submitSuggestionAction(h.actor, {
      csrf_token: token,
      action: "accept",
      suggestion_id: snoozedSuggestion.suggestion_id,
      expected_revision: snoozedSuggestion.revision,
    });
    expect(accepted.action).toBe("accept");
    expect(accepted.suggestion.status).toBe("accepted");
    expect(accepted.inbox_item_id).toBeDefined();
    expect(h.workbench.workbench.getSnapshot(h.actor).counts.suggestions_open).toBe(0);

    h.workbench.workbench.lockSession(h.actor);
    unlock(h);
    expectCode(
      () =>
        h.workbench.workbench.submitSuggestionAction(h.actor, {
          csrf_token: token,
          action: "dismiss",
          suggestion_id: snoozedSuggestion.suggestion_id,
          expected_revision: snoozedSuggestion.revision,
        }),
      "forbidden",
    );

    h.clock.advanceMs(6 * 60 * 1000);
    expectCode(
      () =>
        h.workbench.workbench.submitSuggestionAction(h.actor, {
          csrf_token: token,
          action: "dismiss",
          suggestion_id: snoozedSuggestion.suggestion_id,
          expected_revision: snoozedSuggestion.revision,
        }),
      "unauthenticated",
    );
  });

  it("Inbox 详情返回原文，未知条目被拒绝", () => {
    const h = harness();
    const { captured } = seedInbox(h);
    unlock(h);

    const detail = h.workbench.workbench.getInboxDetail(h.actor, {
      inbox_item_id: captured.inbox_item_id,
    });
    expect(detail.content).toContain(COMMITMENT_CANARY);
    expect(detail.content).toContain("下一动作");

    expectCode(
      () =>
        h.workbench.workbench.getInboxDetail(h.actor, {
          inbox_item_id: "inbox_unknown1",
        }),
      "precondition_failed",
    );
  });

  it("通过工作台纠正事务标题", () => {
    const h = harness();
    const { commitment } = seedInbox(h);
    unlock(h);

    const updated = h.workbench.workbench.correctCommitment(h.actor, {
      commitment_id: commitment.commitment_id,
      expected_revision: commitment.revision,
      title: "纠正后的合成标题",
    });
    expect(updated.title_ref).not.toBe(commitment.title_ref);
    const snapshot = h.workbench.workbench.getSnapshot(h.actor);
    expect(snapshot.commitments[0]?.title).toBe("纠正后的合成标题");
  });

  it("行动预览返回最终载荷与挑战 nonce，批准后可派发一次", async () => {
    const h = harness();
    connectAccount(h);
    const prepared = prepareEmail(h);
    unlock(h);

    const preview = h.workbench.workbench.getActionPreview(h.actor, {
      plan_id: prepared.view.plan.plan_id,
    });
    expect(preview.view.payload.subject).toBe(SUBJECT_CANARY);
    expect(preview.view.payload.body).toBe(BODY_CANARY);
    expect(preview.approval_nonce).toBe(prepared.approval_nonce);

    const approval = h.workbench.workbench.approveAction(h.actor, {
      plan_id: prepared.view.plan.plan_id,
      expected_revision: prepared.view.plan.revision,
      nonce: preview.approval_nonce,
    });
    expect(approval.state).toBe("issued");

    const approved = h.workbench.workbench.getActionPreview(h.actor, {
      plan_id: prepared.view.plan.plan_id,
    });
    expect(approved.view.plan.execution_state).toBe("approved");

    const outcome = await h.workbench.workbench.dispatchAction(h.actor, {
      plan_id: approved.view.plan.plan_id,
      expected_revision: approved.view.plan.revision,
      approval_id: approval.approval_id,
      nonce: preview.approval_nonce,
    });
    expect(outcome.connector_called).toBe(true);
    expect(outcome.receipt.execution_state).toBe("succeeded");
    expect(h.connector.sendCount).toBe(1);

    const snapshot = h.workbench.workbench.getSnapshot(h.actor);
    expect(snapshot.actions[0]?.needs_attention).toBe(false);
    expect(snapshot.actions[0]?.verification).toBe("verified");
  });

  it("行动详情页与深链：解锁可读，锁定只返回锁定页", () => {
    const h = harness();
    connectAccount(h);
    const prepared = prepareEmail(h);
    const linkRef = prepared.view.plan.safe_ref;

    const lockedPage = h.workbench.workbench.getDeepLinkPage(h.actor, {
      link_ref: linkRef,
    });
    expect(lockedPage.status).toBe(401);
    expect(lockedPage.body).not.toContain(SUBJECT_CANARY);

    unlock(h);
    const page = h.workbench.workbench.getDeepLinkPage(h.actor, {
      link_ref: linkRef,
    });
    expect(page.status).toBe(200);
    expect(page.body).toContain(SUBJECT_CANARY);
    expect(page.body).toContain(BODY_CANARY);
    expect(page.body).toContain(ATTACHMENT_CANARY);
    expect(page.body).not.toContain(NONCE_LIKE);
    expect(page.body).not.toContain("<script");
    expect(page.body).not.toContain("http://");
    expect(page.body).not.toContain("https://");

    const detail = h.workbench.workbench.resolveDeepLink(h.actor, {
      link_ref: linkRef,
    });
    expect(detail.view.plan.plan_id).toBe(prepared.view.plan.plan_id);
    expectCode(
      () =>
        h.workbench.workbench.resolveDeepLink(h.actor, {
          link_ref: "action_ref_missing1",
        }),
      "precondition_failed",
    );
  });

  it("私密原文不进入安全日志，页面响应头禁止缓存", async () => {
    const h = harness();
    seedInbox(h);
    seedFact(h);
    connectAccount(h);
    const prepared = prepareEmail(h);
    unlock(h);
    h.workbench.workbench.getSnapshot(h.actor);

    const preview = h.workbench.workbench.getActionPreview(h.actor, {
      plan_id: prepared.view.plan.plan_id,
    });
    const approval = h.workbench.workbench.approveAction(h.actor, {
      plan_id: prepared.view.plan.plan_id,
      expected_revision: prepared.view.plan.revision,
      nonce: preview.approval_nonce,
    });
    const approved = h.workbench.workbench.getActionPreview(h.actor, {
      plan_id: prepared.view.plan.plan_id,
    });
    await h.workbench.workbench.dispatchAction(h.actor, {
      plan_id: approved.view.plan.plan_id,
      expected_revision: approved.view.plan.revision,
      approval_id: approval.approval_id,
      nonce: preview.approval_nonce,
    });

    const joined = h.logLines.join("\n");
    for (const canary of [
      COMMITMENT_CANARY,
      FACT_CANARY,
      SUBJECT_CANARY,
      BODY_CANARY,
      ATTACHMENT_CANARY,
    ]) {
      expect(joined).not.toContain(canary);
    }

    const page = h.workbench.workbench.getPage(h.actor);
    expect(page.headers["Cache-Control"] ?? "").toContain("no-store");
    expect(page.headers["Pragma"]).toBe("no-cache");
    expect(page.headers["Referrer-Policy"]).toBe("no-referrer");
    expect(page.headers["Content-Security-Policy"] ?? "").toContain(
      "default-src 'none'",
    );
    expect(page.body).not.toContain("<script");
    expect(page.body).not.toContain("<link");
  });
});
