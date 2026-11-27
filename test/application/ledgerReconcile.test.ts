/**
 * E1-d-3：跨台账核对路由。
 *
 * 只把 unknown/未确认记录路由到各台账既有的查询式核对：
 * 邮件与 social 各查自己的台账，课程台账明确不支持；
 * 不重发、不跨台账借 id 查询，也不新增存储结构。
 */

import { afterEach, describe, expect, it } from "vitest";
import type { LocalWorkbenchActor } from "../../src/contracts/common.js";
import type { ActionApproval } from "../../src/contracts/action.js";
import { AppError } from "../../src/contracts/errors.js";
import type { SocialReactPlan } from "../../src/contracts/social.js";
import type { PreparedAction } from "../../src/application/actionService.js";
import { LedgerReconcileService } from "../../src/application/ledgerReconcileService.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import { makeDeviceId } from "../../src/contracts/ids.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_UNLOCK_CODE,
  type Harness,
  type HarnessOptions,
} from "../support/harness.js";

const EMAIL_ACCOUNT_ID = "synthetic_primary";
const SOCIAL_ACCOUNT_ID = "synthetic_social_primary";
const SOCIAL_OBJECT_ID = "synthetic_post_reconcile_0001";
const SOCIAL_OBJECT_VERSION = "post.object.v1";

const OTHER_ACTOR: LocalWorkbenchActor = {
  actor_id: "test-other-workbench",
  surface: "local_workbench",
  verified: true,
};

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

async function expectCode(
  action: () => Promise<unknown>,
  code: string,
): Promise<AppError> {
  try {
    await action();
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

function connectEmail(h: Harness): void {
  h.actionCenter.accounts.connectSynthetic(TEST_ACTOR, {
    account_id: EMAIL_ACCOUNT_ID,
    subject: "alex@example.test",
    connector_id: "fake-email",
  });
}

function connectSocial(h: Harness): void {
  h.social.accounts.connectSynthetic(TEST_ACTOR, {
    account_id: SOCIAL_ACCOUNT_ID,
    subject: "social@example.test",
    connector_id: "fake-social",
  });
}

interface ApprovedEmail {
  readonly prepared: PreparedAction;
  readonly approval: ActionApproval;
}

function prepareApprovedEmail(h: Harness): ApprovedEmail {
  const prepared = h.actionCenter.actions.prepare(TEST_ACTOR, {
    account_id: EMAIL_ACCOUNT_ID,
    to: ["casey@example.test"],
    subject: "合成邮件：核对路由",
    body: "合成正文，不含真实个人信息。",
    visibility: "private",
    attachments: [],
    expires_in_ms: 3_600_000,
  });
  const approval = h.actionCenter.actions.approve(TEST_ACTOR, {
    plan_id: prepared.view.plan.plan_id,
    expected_revision: prepared.view.plan.revision,
    nonce: prepared.approval_nonce,
  });
  return { prepared, approval };
}

async function dispatchUnknownEmail(h: Harness): Promise<string> {
  h.connector.queueSend({ kind: "hang" });
  const { prepared, approval } = prepareApprovedEmail(h);
  const outcome = await h.actionCenter.actions.dispatch(TEST_ACTOR, {
    plan_id: prepared.view.plan.plan_id,
    expected_revision: approval.plan_revision + 1,
    approval_id: approval.approval_id,
    nonce: prepared.approval_nonce,
  });
  expect(outcome.plan.execution_state).toBe("unknown");
  expect(h.connector.sendCount).toBe(1);
  return prepared.view.plan.plan_id;
}

function prepareApprovedSocial(h: Harness): SocialReactPlan {
  const prepared = h.social.reactions.prepare(TEST_ACTOR, {
    account_id: SOCIAL_ACCOUNT_ID,
    platform: "fake-social",
    object_kind: "post",
    object_id: SOCIAL_OBJECT_ID,
    object_version: SOCIAL_OBJECT_VERSION,
    visibility: "private",
    reaction: "like",
    desired_state: "present",
    expires_in_ms: 600_000,
  });
  return h.social.reactions.approve(TEST_ACTOR, {
    plan_id: prepared.plan_id,
    expected_revision: prepared.revision,
  });
}

async function dispatchUnknownSocial(h: Harness): Promise<string> {
  h.socialConnector.queueReact({ kind: "hang" });
  const approved = prepareApprovedSocial(h);
  const outcome = await h.social.reactions.dispatch(TEST_ACTOR, {
    plan_id: approved.plan_id,
    expected_revision: approved.revision,
  });
  expect(outcome.plan.state).toBe("unknown");
  expect(h.socialConnector.reactCount).toBe(1);
  return approved.plan_id;
}

describe("E1-d-3 跨台账核对：邮件", () => {
  it("unknown 邮件只查询一次并收敛为 verified，不重发", async () => {
    const h = harness({ connectorTimeoutMs: 25 });
    connectEmail(h);
    const planId = await dispatchUnknownEmail(h);
    unlock(h);

    h.connector.queueQuery({ kind: "found" });
    const result = await h.workbench.workbench.reconcileLedgerItem(TEST_ACTOR, {
      ledger: "email_action",
      record_id: planId,
    });

    expect(result.outcome).toBe("reconciled");
    if (result.outcome !== "reconciled") {
      throw new Error("expected reconciled result");
    }
    expect(result.ledger).toBe("email_action");
    expect(result.record_id).toBe(planId);
    expect(result.state).toBe("succeeded");
    expect(result.verification).toBe("verified");
    expect(h.connector.sendCount).toBe(1);
    expect(h.connector.queryCount).toBe(1);
    expect(h.socialConnector.reactCount).toBe(0);
    expect(h.socialConnector.queryCount).toBe(0);
  });
});

describe("E1-d-3 跨台账核对：social", () => {
  it("unknown 互动只查询目标状态，不重复 react，结果不含目标对象", async () => {
    const h = harness({ connectorTimeoutMs: 25 });
    connectSocial(h);
    const planId = await dispatchUnknownSocial(h);
    unlock(h);

    h.socialConnector.queueQuery({ kind: "found", state: "present" });
    const result = await h.workbench.workbench.reconcileLedgerItem(TEST_ACTOR, {
      ledger: "social_react",
      record_id: planId,
    });

    expect(result.outcome).toBe("reconciled");
    if (result.outcome !== "reconciled") {
      throw new Error("expected reconciled result");
    }
    expect(result.ledger).toBe("social_react");
    expect(result.state).toBe("succeeded");
    expect(result.verification).toBe("verified");
    expect(h.socialConnector.reactCount).toBe(1);
    expect(h.socialConnector.queryCount).toBe(1);
    expect(h.connector.queryCount).toBe(0);

    // 路由结果只暴露台账自己的安全状态，不复制目标对象或载荷。
    expect(Object.keys(result).sort()).toEqual(
      [
        "execution_code",
        "ledger",
        "notification",
        "outcome",
        "record_id",
        "state",
        "updated_at",
        "verification",
      ].sort(),
    );
    expect(JSON.stringify(result)).not.toContain(SOCIAL_OBJECT_ID);
  });

  it("未注入 social 核对器时明确返回 unsupported", async () => {
    const h = harness();
    const router = new LedgerReconcileService(h.deps, h.actionCenter.actions);
    const result = await router.reconcile(TEST_ACTOR, {
      ledger: "social_react",
      record_id: "plan_000001",
    });
    expect(result.outcome).toBe("unsupported");
    if (result.outcome !== "unsupported") {
      throw new Error("expected unsupported result");
    }
    expect(result.reason).toBe("social_reconciler_unavailable");
    expect(h.socialConnector.reactCount).toBe(0);
    expect(h.socialConnector.queryCount).toBe(0);
  });
});

describe("E1-d-3 跨台账核对：不支持的台账", () => {
  it("课程上传与提交明确 unsupported，且不调用任何连接器", async () => {
    const h = harness();
    unlock(h);

    for (const ledger of ["course_upload", "course_submission"] as const) {
      const result = await h.workbench.workbench.reconcileLedgerItem(
        TEST_ACTOR,
        { ledger, record_id: "plan_000001" },
      );
      expect(result.outcome).toBe("unsupported");
      if (result.outcome !== "unsupported") {
        throw new Error("expected unsupported result");
      }
      expect(result.ledger).toBe(ledger);
      expect(result.reason).toBe("no_unified_reconcile");
    }

    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
    expect(h.socialConnector.reactCount).toBe(0);
    expect(h.socialConnector.queryCount).toBe(0);
  });

  it("用 social 台账查询邮件计划 id 时拒绝，不跨台账查询", async () => {
    const h = harness({ connectorTimeoutMs: 25 });
    connectEmail(h);
    const planId = await dispatchUnknownEmail(h);
    unlock(h);

    await expectCode(
      () =>
        h.workbench.workbench.reconcileLedgerItem(TEST_ACTOR, {
          ledger: "social_react",
          record_id: planId,
        }),
      "precondition_failed",
    );
    expect(h.connector.queryCount).toBe(0);
    expect(h.socialConnector.queryCount).toBe(0);
  });
});

describe("E1-d-6 手机设备核对", () => {
  const deviceActor = pairedDeviceActor(
    makeDeviceId("device_synthetic_e1d6_01"),
  );

  it("已配对设备可核对邮件，只查询一次且不重发", async () => {
    const h = harness({ connectorTimeoutMs: 25 });
    connectEmail(h);
    const planId = await dispatchUnknownEmail(h);

    h.connector.queueQuery({ kind: "found" });
    const result = await h.workbench.mobileLedger.reconcile(deviceActor, {
      ledger: "email_action",
      record_id: planId,
    });

    expect(result.outcome).toBe("reconciled");
    if (result.outcome !== "reconciled") {
      throw new Error("expected reconciled result");
    }
    expect(result.state).toBe("succeeded");
    expect(result.verification).toBe("verified");
    expect(h.connector.sendCount).toBe(1);
    expect(h.connector.queryCount).toBe(1);
    expect(h.socialConnector.reactCount).toBe(0);
    expect(h.socialConnector.queryCount).toBe(0);
  });

  it("已配对设备可核对 social，只查询目标状态且不重复 react", async () => {
    const h = harness({ connectorTimeoutMs: 25 });
    connectSocial(h);
    const planId = await dispatchUnknownSocial(h);

    h.socialConnector.queueQuery({ kind: "found", state: "present" });
    const result = await h.workbench.mobileLedger.reconcile(deviceActor, {
      ledger: "social_react",
      record_id: planId,
    });

    expect(result.outcome).toBe("reconciled");
    if (result.outcome !== "reconciled") {
      throw new Error("expected reconciled result");
    }
    expect(result.state).toBe("succeeded");
    expect(result.verification).toBe("verified");
    expect(h.socialConnector.reactCount).toBe(1);
    expect(h.socialConnector.queryCount).toBe(1);
    expect(h.connector.queryCount).toBe(0);
    expect(JSON.stringify(result)).not.toContain(SOCIAL_OBJECT_ID);
  });

  it("课程台账与低敏控制面 actor 仍被拒绝", async () => {
    const h = harness();

    const courses = await h.workbench.mobileLedger.reconcile(deviceActor, {
      ledger: "course_upload",
      record_id: "plan_000001",
    });
    expect(courses.outcome).toBe("unsupported");
    if (courses.outcome !== "unsupported") {
      throw new Error("expected unsupported result");
    }
    expect(courses.reason).toBe("no_unified_reconcile");

    await expectCode(
      () =>
        h.workbench.mobileLedger.reconcile(
          {
            actor_id: "feishu-control",
            surface: "control_plane",
            verified: true,
            channel: "feishu_app",
          },
          { ledger: "email_action", record_id: "plan_000001" },
        ),
      "forbidden",
    );
    expect(h.connector.queryCount).toBe(0);
    expect(h.socialConnector.queryCount).toBe(0);
  });
});

describe("E1-d-3 跨台账核对：输入与身份边界", () => {
  it("未知台账或带控制字符的 record_id 返回 invalid_request", async () => {
    const h = harness();
    unlock(h);

    await expectCode(
      () =>
        h.workbench.workbench.reconcileLedgerItem(TEST_ACTOR, {
          ledger: "unknown_ledger",
          record_id: "plan_000001",
        }),
      "invalid_request",
    );
    await expectCode(
      () =>
        h.workbench.workbench.reconcileLedgerItem(TEST_ACTOR, {
          ledger: "email_action",
          record_id: "plan\u0000_000001",
        }),
      "invalid_request",
    );
  });

  it("未解锁时返回 unauthenticated，其他 actor 返回 actor_mismatch", async () => {
    const h = harness();
    await expectCode(
      () =>
        h.workbench.workbench.reconcileLedgerItem(TEST_ACTOR, {
          ledger: "email_action",
          record_id: "plan_000001",
        }),
      "unauthenticated",
    );

    unlock(h);
    await expectCode(
      () =>
        h.workbench.workbench.reconcileLedgerItem(OTHER_ACTOR, {
          ledger: "email_action",
          record_id: "plan_000001",
        }),
      "actor_mismatch",
    );
  });
});
