/**
 * E1-d-23 L0：类型化 ActionHandler 与 host 派发宿主。
 *
 * 宿主只负责“锁外只读准备 → 账户锁内执行/核对”。锁键只用于串行化，
 * 不构成授权；处理器仍须在锁内重跑全部检查。本文件全部使用合成处理器
 * 与合成锁，不读取真实账户、不产生任何网络调用。
 */

import { describe, expect, it } from "vitest";
import { ActionDispatchHost } from "../../src/application/actionDispatchHost.js";
import { KeyedLock } from "../../src/application/keyedLock.js";
import type { ActionHandler } from "../../src/contracts/actionHandler.js";
import { AppError } from "../../src/contracts/errors.js";

/** 记录真正进入临界区的键与并发峰值；包装动作而不是排队时刻。 */
class RecordingLock extends KeyedLock {
  readonly keys: string[] = [];
  private active = 0;
  maxActive = 0;

  override async run<T>(key: string, action: () => Promise<T>): Promise<T> {
    return super.run(key, async () => {
      this.keys.push(key);
      this.active += 1;
      this.maxActive = Math.max(this.maxActive, this.active);
      try {
        return await action();
      } finally {
        this.active -= 1;
      }
    });
  }
}

interface SyntheticCommand {
  readonly account: string;
  readonly note: string;
}

function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function syntheticHandler(
  events: string[],
  lock: RecordingLock,
  execute?: ActionHandler<SyntheticCommand, string>["execute"],
): ActionHandler<SyntheticCommand, string> {
  return {
    action_kind: "synthetic.demo",
    capability: "social.react",
    canonicalization_version: "synthetic.demo.v1",
    parse: () => {
      events.push("parse");
      return { account: "acct-synthetic", note: "n1" };
    },
    prepare: async () => {
      // 准备必须在锁外：此时尚未有任何临界区记录。
      events.push(`prepare:${lock.keys.length === 0 ? "outside" : "inside"}`);
      return "acct-synthetic";
    },
    execute:
      execute ??
      (async (command) => {
        events.push(`execute:${command.note}`);
        return `done:${command.note}`;
      }),
  };
}

describe("ActionDispatchHost", () => {
  it("锁外准备后按账户进入临界区执行", async () => {
    const events: string[] = [];
    const lock = new RecordingLock();
    const host = new ActionDispatchHost(lock);
    const handler = syntheticHandler(events, lock);
    const command = handler.parse("actor", {});

    await expect(host.dispatch(handler, command)).resolves.toBe("done:n1");
    expect(events).toEqual(["parse", "prepare:outside", "execute:n1"]);
    expect(lock.keys).toEqual(["acct-synthetic"]);
  });

  it("同键派发串行且执行失败后释放队列", async () => {
    const lock = new RecordingLock();
    const host = new ActionDispatchHost(lock);
    const gate = deferred();
    let calls = 0;
    const handler: ActionHandler<SyntheticCommand, string> = {
      action_kind: "synthetic.demo",
      capability: "social.react",
      canonicalization_version: "synthetic.demo.v1",
      parse: () => ({ account: "acct-synthetic", note: "n1" }),
      prepare: async () => "acct-synthetic",
      execute: async () => {
        calls += 1;
        if (calls === 1) {
          await gate.promise;
          throw new AppError("precondition_failed", "合成失败");
        }
        return "second";
      },
    };
    const command = handler.parse("actor", {});

    const first = host.dispatch(handler, command);
    const second = host.dispatch(handler, command);
    await flush();
    expect(lock.keys).toEqual(["acct-synthetic"]);
    gate.resolve();
    await expect(first).rejects.toMatchObject({ code: "precondition_failed" });
    await expect(second).resolves.toBe("second");
    expect(lock.keys).toEqual(["acct-synthetic", "acct-synthetic"]);
    expect(lock.maxActive).toBe(1);
    expect(lock.pendingKeys).toBe(0);
  });

  it("上层超时后底层写未结算前，同账户新写被拒绝", async () => {
    const lock = new RecordingLock();
    const host = new ActionDispatchHost(lock);
    const gate = deferred();
    let calls = 0;
    const handler: ActionHandler<SyntheticCommand, string> = {
      action_kind: "synthetic.demo",
      capability: "social.react",
      canonicalization_version: "synthetic.demo.v1",
      parse: () => ({ account: "acct-synthetic", note: "n1" }),
      prepare: async () => "acct-synthetic",
      execute: async () => {
        calls += 1;
        if (calls === 1) {
          await gate.promise;
          return "first";
        }
        return "second";
      },
    };
    const command = handler.parse("actor", {});

    // 第一次写挂起；模拟“上层放弃等待”但底层仍在途。
    const first = host.dispatch(handler, command);
    await flush();
    expect(host.hasUnsettledWrite("acct-synthetic")).toBe(true);

    // 同账户新写被拒绝，不与尚未结算的外部写重叠。
    await expect(host.dispatch(handler, command)).rejects.toMatchObject({
      code: "precondition_failed",
    });
    expect(calls).toBe(1);

    // 底层结算后释放占位，后续写可正常执行。
    gate.resolve();
    await expect(first).resolves.toBe("first");
    expect(host.hasUnsettledWrite("acct-synthetic")).toBe(false);
    await expect(host.dispatch(handler, command)).resolves.toBe("second");
  });

  it("共用账户锁的宿主允许预检期间排队，获得锁后复查底层在途写", async () => {
    const lock = new RecordingLock();
    const firstHost = new ActionDispatchHost(lock);
    const secondHost = new ActionDispatchHost(lock);
    const preflightStarted = deferred();
    const preflight = deferred();
    const connector = deferred();
    const command = { account: "acct-synthetic", note: "n1" };
    const first = syntheticHandler([], lock, async (_, trackWrite) => {
      preflightStarted.resolve();
      await preflight.promise;
      trackWrite(connector.promise);
      return "unknown";
    });
    const events: string[] = [];
    const second = syntheticHandler(events, lock);

    const started = firstHost.dispatch(first, command);
    await preflightStarted.promise;
    const queued = expect(secondHost.dispatch(second, command)).rejects.toMatchObject({
      code: "precondition_failed",
    });
    await flush();
    preflight.resolve();
    await expect(started).resolves.toBe("unknown");
    await queued;
    expect(lock.keys).toEqual([command.account, command.account]);
    expect(events).toEqual(["prepare:inside"]);

    connector.resolve();
    await connector.promise;
    await expect(secondHost.dispatch(second, command)).resolves.toBe("done:n1");
  });

  it("不同账户可并行", async () => {
    const lock = new RecordingLock();
    const host = new ActionDispatchHost(lock);
    const gate = deferred();
    const handler: ActionHandler<SyntheticCommand, string> = {
      action_kind: "synthetic.demo",
      capability: "social.react",
      canonicalization_version: "synthetic.demo.v1",
      parse: () => ({ account: "unused", note: "n1" }),
      prepare: async (command) => command.account,
      execute: async (command) => {
        await gate.promise;
        return command.account;
      },
    };

    const first = host.dispatch(handler, { account: "acct-a", note: "a" });
    const second = host.dispatch(handler, { account: "acct-b", note: "b" });
    await flush();
    expect(lock.maxActive).toBe(2);
    gate.resolve();
    await expect(first).resolves.toBe("acct-a");
    await expect(second).resolves.toBe("acct-b");
  });

  it("缺少 execute 时明确拒绝且不进入临界区", async () => {
    const lock = new RecordingLock();
    const host = new ActionDispatchHost(lock);
    let prepared = 0;
    const handler: ActionHandler<SyntheticCommand, string> = {
      action_kind: "synthetic.demo",
      capability: "social.react",
      canonicalization_version: "synthetic.demo.v1",
      parse: () => ({ account: "acct-synthetic", note: "n1" }),
      prepare: async () => {
        prepared += 1;
        return "acct-synthetic";
      },
    };

    await expect(
      host.dispatch(handler, { account: "acct-synthetic", note: "n1" }),
    ).rejects.toMatchObject({ code: "precondition_failed" });
    expect(prepared).toBe(0);
    expect(lock.keys).toEqual([]);
  });

  it("核对在同一账户临界区内只读执行", async () => {
    const lock = new RecordingLock();
    const host = new ActionDispatchHost(lock);
    const calls: string[] = [];
    const handler: ActionHandler<SyntheticCommand, string> = {
      action_kind: "synthetic.demo",
      capability: "social.react",
      canonicalization_version: "synthetic.demo.v1",
      parse: () => ({ account: "acct-synthetic", note: "n1" }),
      prepare: async () => "acct-synthetic",
      execute: async () => {
        calls.push("execute");
        return "execute";
      },
      query: async (command) => {
        calls.push(`query:${command.note}`);
        return "queried";
      },
    };

    await expect(
      host.query(handler, { account: "acct-synthetic", note: "n1" }),
    ).resolves.toBe("queried");
    expect(calls).toEqual(["query:n1"]);
    expect(lock.keys).toEqual(["acct-synthetic"]);
  });

  it("缺少 query 时明确拒绝且不读取计划", async () => {
    const lock = new RecordingLock();
    const host = new ActionDispatchHost(lock);
    let prepared = 0;
    const handler: ActionHandler<SyntheticCommand, string> = {
      action_kind: "synthetic.demo",
      capability: "social.react",
      canonicalization_version: "synthetic.demo.v1",
      parse: () => ({ account: "acct-synthetic", note: "n1" }),
      prepare: async () => {
        prepared += 1;
        return "acct-synthetic";
      },
      execute: async () => "done",
    };

    await expect(
      host.query(handler, { account: "acct-synthetic", note: "n1" }),
    ).rejects.toMatchObject({ code: "precondition_failed" });
    expect(prepared).toBe(0);
    expect(lock.keys).toEqual([]);
  });
});
