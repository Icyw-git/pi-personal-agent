/**
 * R5-a L0：类型化 IPC 边界。
 *
 * 覆盖传输认证、通道方向、方法白名单、严格载荷、字节上限、期限、
 * 幂等/冲突、降权命令 0 连接器调用、runner 通道隔离与 canary 不出现在
 * 响应或日志中。全程使用合成账户、fake 连接器和临时数据根。
 */

import { afterEach, describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import {
  DEFAULT_IPC_LIMITS,
  IPC_PROTOCOL_VERSION,
  type IpcMethod,
  type IpcRequestEnvelope,
} from "../../src/contracts/ipc.js";
import type {
  IpcClient,
  PrivateSemanticBackend,
} from "../../src/ports/ipc.js";
import {
  createPrivateBrokerUnit,
  createPrivateRunnerUnit,
  type PrivateBrokerUnit,
  type PrivateRunnerUnit,
} from "../../src/entries/units.js";
import { InMemoryIpcHub } from "../../src/adapters/ipc/inMemoryIpc.js";
import { CONTROL_BROKER_AUTHENTICATOR } from "../../src/application/ipcSupport.js";
import {
  createHarness,
  type Harness,
} from "../support/harness.js";

const ACCOUNT_ID = "synthetic_ipc";
const ACCOUNT_SUBJECT = "ipc@example.test";
const SUBJECT_CANARY = "CANARY-R5-SUBJECT-4f7a";
const BODY_CANARY = "CANARY-R5-BODY-2b91";
const ATTACHMENT_CANARY = "CANARY-R5-ATTACHMENT-8c33";
const CONTROL_PEER = "control-plane-1";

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

async function expectAsyncCode(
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

interface BrokerFixture {
  readonly h: Harness;
  readonly broker: PrivateBrokerUnit;
  readonly control: IpcClient;
  readonly planId: string;
}

function connectAccount(h: Harness): void {
  h.actionCenter.accounts.connectSynthetic(h.actor, {
    account_id: ACCOUNT_ID,
    subject: ACCOUNT_SUBJECT,
    connector_id: "fake-email",
  });
}

function prepareEmail(h: Harness): string {
  const prepared = h.actionCenter.actions.prepare(h.actor, {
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
  return prepared.view.plan.plan_id;
}

async function startBrokerFixture(): Promise<BrokerFixture> {
  const h = harness();
  connectAccount(h);
  const planId = prepareEmail(h);
  const broker = createPrivateBrokerUnit({
    deps: h.deps,
    actionCenter: h.actionCenter,
  });
  await broker.unit.start();
  return {
    h,
    broker,
    control: broker.hub.connect({
      peer_id: CONTROL_PEER,
      surface: "control_plane",
    }),
    planId,
  };
}

function envelope(
  method: IpcMethod,
  payload: Readonly<Record<string, unknown>>,
  overrides: Partial<IpcRequestEnvelope> = {},
): IpcRequestEnvelope {
  return {
    protocol_version: IPC_PROTOCOL_VERSION,
    request_id: "req-0001",
    method,
    deadline_at: "2026-11-14T00:00:10.000Z",
    payload,
    ...overrides,
  };
}

function runnerEnvelope(
  method: IpcMethod,
  requestId: string,
): IpcRequestEnvelope {
  return envelope(method, { request_id: requestId }, { request_id: requestId });
}

function pauseCommand(
  requestId: string,
  targetOverrides: Readonly<Record<string, unknown>> = {},
): IpcRequestEnvelope {
  return envelope(
    "account.pause",
    {
      command: "account.pause",
      target: { kind: "account", id: ACCOUNT_ID, ...targetOverrides },
    },
    { request_id: requestId },
  );
}

describe("control_broker 通道", () => {
  it("安全状态只返回随机引用和状态，canary 不进入响应或日志", async () => {
    const fixture = await startBrokerFixture();
    const client = fixture.broker.connectControl(CONTROL_PEER);
    const status = await client.getActionStatus("req-status-1", {
      plan_id: fixture.planId,
    });

    expect(status.execution_state).toBe("awaiting_approval");
    expect(status.action_ref.startsWith("action_ref_")).toBe(true);
    expect(status.needs_attention).toBe(false);
    const serialized = JSON.stringify(status);
    expect(serialized).not.toContain(SUBJECT_CANARY);
    expect(serialized).not.toContain(BODY_CANARY);
    expect(serialized).not.toContain(ATTACHMENT_CANARY);

    const logs = fixture.h.logLines.join("\n");
    expect(logs).not.toContain(SUBJECT_CANARY);
    expect(logs).not.toContain(BODY_CANARY);
    expect(logs).not.toContain(ATTACHMENT_CANARY);
    expect(logs).toContain("ipc.started");
  });

  it("拒绝未知方法与载荷自报身份", async () => {
    const fixture = await startBrokerFixture();
    const unknown = await fixture.control.call(
      envelope("store.execute" as unknown as IpcMethod, { sql: "select 1" }),
    );
    expect(unknown.ok).toBe(false);
    expect(unknown.ok ? "" : unknown.code).toBe("invalid_request");

    const smuggled = await fixture.control.call(
      envelope("action.get_safe_status", {
        plan_id: fixture.planId,
        actor: { surface: "control_plane" },
      }),
    );
    expect(smuggled.ok).toBe(false);
    expect(smuggled.ok ? "" : smuggled.code).toBe("invalid_request");
  });

  it("拒绝错误协议版本与错误 surface", async () => {
    const fixture = await startBrokerFixture();
    const mismatch = await fixture.control.call(
      envelope(
        "action.get_safe_status",
        { plan_id: fixture.planId },
        { protocol_version: 999 },
      ),
    );
    expect(mismatch.ok).toBe(false);
    expect(mismatch.ok ? "" : mismatch.code).toBe(
      "unsupported_protocol_version",
    );

    expectCode(
      () =>
        fixture.broker.hub.connect({
          peer_id: "public-1",
          surface: "public_pi_runner",
        }),
      "forbidden",
    );
    expectCode(
      () =>
        fixture.broker.hub.connect({
          peer_id: "runner-1",
          surface: "private_pi_runner",
        }),
      "forbidden",
    );
  });

  it("认证失败时不进入业务处理", async () => {
    const h = harness();
    let handled = 0;
    const hub = new InMemoryIpcHub({
      channel: "control_broker",
      authenticate: {
        authenticate: () => {
          throw new AppError("unauthenticated");
        },
      },
      handler: () => {
        handled += 1;
        return { unexpected: true };
      },
      now: () => h.clock.now(),
      limits: DEFAULT_IPC_LIMITS,
      logger: h.logger,
    });
    hub.start();
    const client = hub.connect({
      peer_id: "peer-unknown",
      surface: "control_plane",
    });
    const response = await client.call(
      envelope("workbench.get_deep_link_status", { link_ref: "link-1" }),
    );
    expect(response.ok).toBe(false);
    expect(response.ok ? "" : response.code).toBe("unauthenticated");
    expect(handled).toBe(0);
  });

  it("拒绝超过字节上限的请求与响应", async () => {
    const fixture = await startBrokerFixture();
    await expectAsyncCode(
      () =>
        fixture.control.call(
          envelope("action.get_safe_status", {
            plan_id: fixture.planId,
            padding: "x".repeat(DEFAULT_IPC_LIMITS.max_request_bytes),
          }),
        ),
      "payload_too_large",
    );

    const h = fixture.h;
    const hub = new InMemoryIpcHub({
      channel: "control_broker",
      authenticate: CONTROL_BROKER_AUTHENTICATOR,
      handler: () => ({ blob: "y".repeat(4_096) }),
      now: () => h.clock.now(),
      limits: { ...DEFAULT_IPC_LIMITS, max_response_bytes: 512 },
      logger: h.logger,
    });
    hub.start();
    const client = hub.connect({
      peer_id: CONTROL_PEER,
      surface: "control_plane",
    });
    const response = await client.call(
      envelope("workbench.get_deep_link_status", { link_ref: "link-1" }),
    );
    expect(response.ok).toBe(false);
    expect(response.ok ? "" : response.code).toBe("payload_too_large");
  });

  it("过期或过长的 deadline 不执行方法", async () => {
    const fixture = await startBrokerFixture();
    const expired = await fixture.control.call(
      envelope(
        "action.get_safe_status",
        { plan_id: fixture.planId },
        { deadline_at: "2026-11-13T23:59:59.000Z" },
      ),
    );
    expect(expired.ok).toBe(false);
    expect(expired.ok ? "" : expired.code).toBe("deadline_exceeded");

    const tooFar = await fixture.control.call(
      envelope(
        "action.get_safe_status",
        { plan_id: fixture.planId },
        { deadline_at: "2026-11-14T01:00:00.000Z" },
      ),
    );
    expect(tooFar.ok).toBe(false);
    expect(tooFar.ok ? "" : tooFar.code).toBe("invalid_request");
  });

  it("同一 request_id 同一载荷返回缓存结果，载荷漂移返回冲突", async () => {
    const fixture = await startBrokerFixture();

    const first = await fixture.control.call(pauseCommand("req-pause-1"));
    expect(first.ok).toBe(true);
    const firstRevision = first.ok
      ? (first.result as { readonly revision: number }).revision
      : -1;
    expect(firstRevision).toBeGreaterThan(0);

    const replay = await fixture.control.call(pauseCommand("req-pause-1"));
    expect(replay.ok).toBe(true);
    expect(replay.ok ? replay.result.revision : -1).toBe(firstRevision);

    const conflict = await fixture.control.call(
      pauseCommand("req-pause-1", { expected_revision: 999 }),
    );
    expect(conflict.ok).toBe(false);
    expect(conflict.ok ? "" : conflict.code).toBe("request_id_conflict");
    expect(fixture.h.connector.sendCount).toBe(0);
  });

  it("降权命令生效且 0 次连接器调用；增权命令返回 forbidden", async () => {
    const fixture = await startBrokerFixture();
    const client = fixture.broker.connectControl(CONTROL_PEER);

    const applied = await client.applyControlCommand("req-pause-2", {
      command: "account.pause",
      target: { kind: "account", id: ACCOUNT_ID },
    });
    expect(applied.kind).toBe("applied");
    expect(fixture.h.connector.sendCount).toBe(0);
    expect(fixture.h.store.read((tx) => tx.findAccount(ACCOUNT_ID))?.state).toBe(
      "paused",
    );

    const elevation = await fixture.control.call(
      envelope(
        "account.pause",
        {
          command: "account.resume",
          target: { kind: "account", id: ACCOUNT_ID },
        },
        { request_id: "req-elevation-1" },
      ),
    );
    expect(elevation.ok).toBe(false);
    expect(elevation.ok ? "" : elevation.code).toBe("forbidden");
    expect(fixture.h.store.read((tx) => tx.findAccount(ACCOUNT_ID))?.state).toBe(
      "paused",
    );

    // 两个降权命令也不能借 method/payload 不一致互换；拒绝后再核对状态未变。
    const mismatch = await fixture.control.call(
      envelope(
        "account.pause",
        {
          command: "device.freeze",
          target: { kind: "device", id: "device_000001" },
        },
        { request_id: "req-mismatch-1" },
      ),
    );
    expect(mismatch.ok).toBe(false);
    expect(mismatch.ok ? "" : mismatch.code).toBe("invalid_request");
    expect(fixture.h.store.read((tx) => tx.findAccount(ACCOUNT_ID))?.state).toBe(
      "paused",
    );
    expect(fixture.h.connector.sendCount).toBe(0);
  });
});

describe("broker_private_runner 通道", () => {
  const backend: PrivateSemanticBackend = {
    getSafeStatus: (requestId) => ({
      request_id: requestId,
      state: "active",
      has_authoritative_text: true,
      retry_count: 0,
    }),
    abort: async (requestId) => ({
      request_id: requestId,
      state: "cancelled",
    }),
  };

  async function startRunner(): Promise<{
    readonly h: Harness;
    readonly runner: PrivateRunnerUnit;
  }> {
    const h = harness();
    const runner = createPrivateRunnerUnit({
      clock: h.clock,
      backend,
      logger: h.logger,
    });
    await runner.unit.start();
    return { h, runner };
  }

  it("control plane 不能连接或调用 private runner 通道", async () => {
    const { h, runner } = await startRunner();
    expectCode(
      () =>
        runner.hub.connect({
          peer_id: "control-plane-1",
          surface: "control_plane",
        }),
      "forbidden",
    );

    await expectAsyncCode(
      () =>
        runner.gateway.handle(
          {
            peer_id: "control-plane-1",
            surface: "control_plane",
            actor: h.controlActor,
          },
          runnerEnvelope("semantic.get_safe_status", "req-run-1"),
        ),
      "unauthenticated",
    );
  });

  it("broker 可读取安全状态与中止，响应不含正文", async () => {
    const { runner } = await startRunner();
    const brokerPeer = runner.hub.connect({
      peer_id: "private-broker-1",
      surface: "private_broker",
    });

    const status = await brokerPeer.call(
      envelope("semantic.get_safe_status", { request_id: "req-run-1" }),
    );
    expect(status.ok).toBe(true);
    if (status.ok) {
      expect(status.result.state).toBe("active");
      expect(status.result.has_authoritative_text).toBe(true);
      expect("text" in status.result).toBe(false);
    }

    const aborted = await brokerPeer.call(
      runnerEnvelope("semantic.abort", "req-run-2"),
    );
    expect(aborted.ok).toBe(true);
    expect(aborted.ok ? aborted.result.state : "").toBe("cancelled");

    const crossChannel = await brokerPeer.call(
      envelope("action.get_safe_status", { plan_id: "plan_000001" }),
    );
    expect(crossChannel.ok).toBe(false);
    expect(crossChannel.ok ? "" : crossChannel.code).toBe("invalid_request");
  });
});
