/**
 * R5-a L0：四个部署单元组合根、健康与有界关闭。
 *
 * 只验证同进程装配和生命周期；不证明 OS 用户、ACL、命名管道或网络隔离。
 */

import { afterEach, describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import {
  createControlPlaneUnit,
  createPrivateBrokerUnit,
  createPrivateRunnerUnit,
  createPublicRunnerUnit,
} from "../../src/entries/units.js";
import type { PrivateSemanticBackend } from "../../src/ports/ipc.js";
import { createHarness, type Harness } from "../support/harness.js";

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

const backend: PrivateSemanticBackend = {
  getSafeStatus: (requestId) => ({
    request_id: requestId,
    state: "active",
    has_authoritative_text: false,
  }),
  abort: async (requestId) => ({ request_id: requestId, state: "cancelled" }),
};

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

describe("部署单元组合根", () => {
  it("四个单元分别报告健康，关闭后拒绝新调用", async () => {
    const h = harness();
    const broker = createPrivateBrokerUnit({
      deps: h.deps,
      actionCenter: h.actionCenter,
    });
    const runner = createPrivateRunnerUnit({
      clock: h.clock,
      backend,
      logger: h.logger,
    });

    await broker.unit.start();
    await runner.unit.start();
    const controlClient = broker.connectControl("control-plane-1");
    const controlUnit = createControlPlaneUnit({
      clock: h.clock,
      broker: controlClient,
    });
    const publicUnit = createPublicRunnerUnit({
      clock: h.clock,
      sessionsConfigured: true,
      modelVerified: false,
    });
    await controlUnit.start();
    await publicUnit.start();

    expect(broker.unit.health().state).toBe("ready");
    expect(runner.unit.health().state).toBe("ready");
    expect(controlUnit.health().state).toBe("ready");
    expect(publicUnit.health().state).toBe("degraded");
    expect(publicUnit.health().accepting).toBe(true);
    expect(
      publicUnit.health().components.find((entry) => entry.name === "model"),
    ).toEqual({ name: "model", state: "unavailable" });

    const controlShutdown = await controlUnit.shutdown();
    const publicShutdown = await publicUnit.shutdown();
    const runnerShutdown = await runner.unit.shutdown();
    const brokerShutdown = await broker.unit.shutdown();

    expect(controlShutdown.clean).toBe(true);
    expect(publicShutdown.clean).toBe(true);
    expect(runnerShutdown.clean).toBe(true);
    expect(brokerShutdown.clean).toBe(true);
    expect(controlUnit.health().state).toBe("stopped");
    expect(publicUnit.health().state).toBe("stopped");
    expect(runner.unit.health().state).toBe("stopped");
    expect(broker.unit.health().state).toBe("stopped");
    expect(controlUnit.health().accepting).toBe(false);

    await expectAsyncCode(
      () =>
        controlClient.getActionStatus("req-after-stop", {
          plan_id: "plan_000001",
        }),
      "precondition_failed",
    );
  });

  it("启动前报告 stopped，启动后重复 start 不重复打开通道", async () => {
    const h = harness();
    const broker = createPrivateBrokerUnit({
      deps: h.deps,
      actionCenter: h.actionCenter,
    });

    expect(broker.unit.health().state).toBe("stopped");
    expect(broker.unit.health().accepting).toBe(false);
    expect(broker.hub.isOpen()).toBe(false);

    await broker.unit.start();
    await broker.unit.start();
    expect(broker.unit.health().state).toBe("ready");
    expect(broker.hub.isOpen()).toBe(true);

    const first = await broker.unit.shutdown();
    const second = await broker.unit.shutdown();
    expect(first.clean).toBe(true);
    expect(second.clean).toBe(true);
    expect(broker.hub.isOpen()).toBe(false);
  });

  it("opens the same unapproved action through a fresh broker after reopening the synthetic database", async () => {
    const h = harness();
    const accountId = "synthetic_b6";
    h.actionCenter.accounts.connectSynthetic(h.actor, {
      account_id: accountId,
      subject: "b6-fixture@example.test",
      connector_id: "fake-email",
    });
    const canary = "CANARY-R5B-B6-SYNTHETIC-BODY";
    const { view } = h.actionCenter.actions.prepare(h.actor, {
      account_id: accountId,
      to: ["recipient@example.test"],
      subject: "Synthetic restart check",
      body: canary,
      visibility: "private",
      expires_in_ms: 3_600_000,
    });

    async function readAndClose() {
      const broker = createPrivateBrokerUnit({ deps: h.deps, actionCenter: h.actionCenter });
      await broker.unit.start();
      try {
        const control = broker.connectControl("b6-test-control");
        return await control.getActionStatus("b6-status-only", { plan_id: view.plan.plan_id });
      } finally {
        expect(await broker.unit.shutdown()).toMatchObject({ clean: true, timed_out: [], failed: [] });
        expect(broker.hub.isOpen()).toBe(false);
      }
    }

    const before = await readAndClose();
    h.reopen();
    const after = await readAndClose();

    expect(after).toEqual(before);
    expect(after).toMatchObject({ action_ref: view.plan.safe_ref, execution_state: "awaiting_approval" });
    expect(JSON.stringify(after)).not.toContain(canary);
    expect(h.connector.sendCount).toBe(0);
    expect(h.connector.queryCount).toBe(0);
  });
});
