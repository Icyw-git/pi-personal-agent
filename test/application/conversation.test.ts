import { afterEach, describe, expect, it } from "vitest";
import { AppError } from "../../src/contracts/errors.js";
import type { SafeRunEvent } from "../../src/contracts/lane.js";
import {
  createRuntimeServices,
  type AgentRuntimeServices,
} from "../../src/application/services.js";
import { createHarness, type Harness } from "../support/harness.js";
import { FakeLaneSessionFactory } from "../support/fakeLane.js";

const CANARY = "CANARY-PRIVATE-7f3a";

async function expectCode(
  action: () => Promise<unknown>,
  code: string,
): Promise<AppError> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe(code);
    return error as AppError;
  }
  throw new Error(`expected ${code}`);
}

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

interface Fixture {
  readonly harness: Harness;
  readonly factory: FakeLaneSessionFactory;
  readonly events: SafeRunEvent[];
  readonly runtime: AgentRuntimeServices;
}

describe("R2 conversation lane", () => {
  let fixture: Fixture | undefined;

  afterEach(async () => {
    await fixture?.runtime.conversation.close();
    fixture?.harness.cleanup();
    fixture = undefined;
  });

  function setup(): Fixture {
    const harness = createHarness();
    const factory = new FakeLaneSessionFactory();
    const events: SafeRunEvent[] = [];
    const runtime = createRuntimeServices(
      {
        store: harness.store,
        clock: harness.clock,
        ids: harness.ids,
        logger: harness.logger,
        limits: harness.limits,
      },
      factory,
      { emit: (event) => events.push(event) },
    );
    fixture = { harness, factory, events, runtime };
    return fixture;
  }

  function submitInput(
    requestId: string,
    lane: "public" | "private",
    input: string,
    sessionId?: string,
  ): Record<string, unknown> {
    return {
      request_id: requestId,
      lane,
      origin: "workbench",
      purpose: "semantic_summary",
      input,
      ...(sessionId === undefined ? {} : { session_id: sessionId }),
    };
  }

  it("private 请求只开内存私密会话，文本不进安全状态、事件和日志", async () => {
    const { harness, factory, events, runtime } = setup();
    factory.privatePrompt = (input, session) => {
      session.emitDelta("摘要");
      session.commit(`摘要：${input}`);
      session.emit({ type: "settled", aborted: false });
    };

    const result = await runtime.conversation.submit(
      submitInput("req-private", "private", `整理 ${CANARY}`),
      { actor: harness.actor },
    );
    expect(result.run.runner_kind).toBe("private-pi");
    expect(result.run.profile_id).toBe(factory.private_profile_id);
    expect(result.run.state).toBe("settled");
    expect(factory.openPrivateCalls).toBe(1);
    expect(factory.openPublicCalls).toBe(0);
    expect(factory.openProjectionCalls).toBe(0);
    expect(factory.privateNativeFileTools).toEqual([undefined]);
    expect(factory.lastPrivate.diagnostics().persisted).toBe(false);

    const privateText = runtime.conversation.getPrivateRunText(
      harness.actor,
      "req-private",
    );
    expect(privateText.text).toContain(CANARY);

    const status = runtime.conversation.getSafeRunStatus({
      request_id: "req-private",
    });
    expect(status.has_authoritative_text).toBe(true);
    expect(status.request_state).toBe("settled");

    const exposed = JSON.stringify({
      status,
      run: result.run,
      request: result.request,
      events,
      logs: harness.logLines,
    });
    expect(exposed).not.toContain(CANARY);
    expect(exposed).not.toContain("摘要");
    expect(harness.logLines.length).toBeGreaterThan(0);
  });

  it("同一 session_id 复用 public 会话，且不创建 private 会话", async () => {
    const { harness, factory, runtime } = setup();

    await runtime.conversation.submit(
      submitInput("req-pub-1", "public", "hello", "sess-public-1"),
      { actor: harness.actor },
    );
    await runtime.conversation.submit(
      submitInput("req-pub-2", "public", "again", "sess-public-1"),
      { actor: harness.actor },
    );
    expect(factory.openPublicCalls).toBe(1);
    expect(factory.openPrivateCalls).toBe(0);
    expect(factory.lastPublic.inputs).toEqual(["hello", "again"]);

    await runtime.conversation.submit(
      submitInput("req-pub-3", "public", "fresh"),
      { actor: harness.actor },
    );
    expect(factory.openPublicCalls).toBe(2);
  });

  it("请求标识按 lane/purpose/input/session 幂等，不同输入返回冲突", async () => {
    const { harness, factory, runtime } = setup();

    const first = await runtime.conversation.submit(
      submitInput("req-dup", "private", "同一请求"),
      { actor: harness.actor },
    );
    const replay = await runtime.conversation.submit(
      submitInput("req-dup", "private", "同一请求"),
      { actor: harness.actor },
    );
    expect(replay.run.run_id).toBe(first.run.run_id);
    expect(factory.openPrivateCalls).toBe(1);

    await expectCode(
      () =>
        runtime.conversation.submit(
          submitInput("req-dup", "private", "不同输入"),
          { actor: harness.actor },
        ),
      "request_id_conflict",
    );
  });

  it("并发重投同一请求只打开一次私密会话", async () => {
    const { harness, factory, runtime } = setup();
    let release: (() => void) | undefined;
    factory.privatePrompt = (_input, session) =>
      new Promise<void>((resolve) => {
        release = () => {
          session.commit("合成答复");
          session.finish(false);
          resolve();
        };
      });

    const first = runtime.conversation.submit(
      submitInput("req-concurrent", "private", "同一条并发请求"),
      { actor: harness.actor },
    );
    const replay = runtime.conversation.submit(
      submitInput("req-concurrent", "private", "同一条并发请求"),
      { actor: harness.actor },
    );
    await flush();
    expect(factory.openPrivateCalls).toBe(1);
    release?.();
    const [firstResult, replayResult] = await Promise.all([first, replay]);
    expect(replayResult.run.run_id).toBe(firstResult.run.run_id);
    expect(factory.lastPrivate.inputs).toEqual(["同一条并发请求"]);
  });

  it("其他 actor 不能读取、补充或停止同一请求", async () => {
    const { harness, runtime } = setup();
    const otherActor = {
      actor_id: "other-local-workbench",
      surface: "local_workbench" as const,
      verified: true as const,
    };
    await runtime.conversation.submit(
      submitInput("req-owned", "private", "只属于原 actor"),
      { actor: harness.actor },
    );
    expect(() =>
      runtime.conversation.getPrivateRunText(otherActor, "req-owned"),
    ).toThrow(expect.objectContaining({ code: "actor_mismatch" }));
    await expect(
      runtime.conversation.steer({ request_id: "req-owned", text: "追加" }, otherActor),
    ).rejects.toMatchObject({ code: "actor_mismatch" });
    await expect(
      runtime.conversation.abort({ request_id: "req-owned" }, otherActor),
    ).rejects.toMatchObject({ code: "actor_mismatch" });
  });

  it("本地模型失败映射为 local_model_unavailable，且 cloud 调用为 0", async () => {
    const { harness, factory, events, runtime } = setup();
    factory.privatePrompt = () => {
      throw new Error(`provider exploded ${CANARY}`);
    };

    const error = await expectCode(
      () =>
        runtime.conversation.submit(
          submitInput("req-local-down", "private", `处理 ${CANARY}`),
          { actor: harness.actor },
        ),
      "local_model_unavailable",
    );
    expect(error.message).not.toContain(CANARY);
    expect(factory.openPublicCalls).toBe(0);
    expect(factory.openPrivateCalls).toBe(1);

    const status = runtime.conversation.getSafeRunStatus({
      request_id: "req-local-down",
    });
    expect(status.state).toBe("failed");
    expect(status.request_state).toBe("needs_review");
    expect(status.error_code).toBe("local_model_unavailable");
    expect(status.has_authoritative_text).toBe(false);
    expect(events.at(-1)?.error_code).toBe("local_model_unavailable");
    expect(JSON.stringify({ status, events, logs: harness.logLines })).not.toContain(
      CANARY,
    );
  });

  it("delta 只做即时视图，message_committed 才是权威文本", async () => {
    const { harness, factory, runtime } = setup();
    const deltas: string[] = [];
    const committed: string[] = [];
    let resets = 0;
    factory.privatePrompt = (input, session) => {
      session.emit({ type: "message_started" });
      session.emitDelta("片");
      session.emitDelta("段");
      session.commit(`完整：${input}`);
      session.emit({ type: "settled", aborted: false });
    };

    await runtime.conversation.submit(
      submitInput("req-delta", "private", `输入 ${CANARY}`),
      {
        actor: harness.actor,
        onResponseReset: () => {
          resets += 1;
        },
        onDelta: (delta) => deltas.push(delta),
        onResponseCommitted: (text) => committed.push(text),
      },
    );

    expect(resets).toBe(1);
    expect(deltas).toEqual(["片", "段"]);
    expect(committed).toEqual([`完整：输入 ${CANARY}`]);
    expect(
      runtime.conversation.getPrivateRunText(harness.actor, "req-delta").text,
    ).toBe(`完整：输入 ${CANARY}`);
  });

  it("agent_end 不结束 run，retry 计数后仍等 agent_settled", async () => {
    const { harness, factory, runtime } = setup();
    const retries: Array<{
      readonly attempt: number;
      readonly max_attempts?: number | undefined;
      readonly delay_ms?: number | undefined;
    }> = [];
    factory.privatePrompt = (_input, session) => {
      session.emit({ type: "agent_ended", will_retry: true });
      expect(
        runtime.conversation.getSafeRunStatus({ request_id: "req-retry" }).state,
      ).toBe("active");

      session.emit({
        type: "retry",
        retry: { attempt: 1, max_attempts: 3, delay_ms: 2000 },
      });
      const afterRetry = runtime.conversation.getSafeRunStatus({
        request_id: "req-retry",
      });
      expect(afterRetry.state).toBe("active");
      expect(afterRetry.retry_count).toBe(1);

      session.emit({ type: "agent_ended", will_retry: false });
      expect(
        runtime.conversation.getSafeRunStatus({ request_id: "req-retry" }).state,
      ).toBe("active");

      session.commit("重试成功");
      session.emit({ type: "settled", aborted: false });
    };

    const result = await runtime.conversation.submit(
      submitInput("req-retry", "private", "重试场景"),
      {
        actor: harness.actor,
        onRetry: (retry) => retries.push(retry),
      },
    );
    expect(result.run.state).toBe("settled");
    expect(result.run.retry_count).toBe(1);
    expect(retries).toEqual([{
      attempt: 1,
      max_attempts: 3,
      delay_ms: 2000,
    }]);
  });

  it("把 Pi 的排队变更折叠为只含数量的安全事件", async () => {
    const { harness, factory, runtime } = setup();
    const queues: Array<{ steering: number; follow_up: number }> = [];
    factory.privatePrompt = (_input, session) => {
      session.emit({
        type: "input_queue",
        queue: { steering: 1, follow_up: 2 },
      });
      session.commit("已收到补充");
      session.finish(false);
    };

    await runtime.conversation.submit(
      submitInput("req-input-queue", "private", "排队场景"),
      {
        actor: harness.actor,
        onInputQueue: (queue) => queues.push(queue),
      },
    );

    expect(queues).toEqual([{ steering: 1, follow_up: 2 }]);
  });

  it("活跃 run 必须显式 steer/follow-up，abort 后进入 cancelled", async () => {
    const { harness, factory, runtime } = setup();
    factory.privatePrompt = () => {};

    const pending = runtime.conversation.submit(
      submitInput("req-live", "private", "长任务"),
      { actor: harness.actor },
    );
    await flush();

    const status = runtime.conversation.getSafeRunStatus({ request_id: "req-live" });
    expect(status.state).toBe("active");

    const steered = await runtime.conversation.steer(
      { request_id: "req-live", text: "补充方向" },
      harness.actor,
    );
    expect(steered.active_input_mode).toBe("steer");
    const followed = await runtime.conversation.followUp(
      { request_id: "req-live", text: "之后再做" },
      harness.actor,
    );
    expect(followed.active_input_mode).toBe("follow_up");
    expect(factory.lastPrivate.steerInputs).toEqual(["补充方向"]);
    expect(factory.lastPrivate.followUpInputs).toEqual(["之后再做"]);

    expect(
      runtime.conversation.clearQueuedInput(
        { request_id: "req-live" },
        harness.actor,
      ),
    ).toEqual({ steering: 1, follow_up: 1 });
    expect(factory.lastPrivate.steerInputs).toEqual([]);
    expect(factory.lastPrivate.followUpInputs).toEqual([]);
    expect(
      runtime.conversation.getSafeRunStatus({ request_id: "req-live" })
        .active_input_mode,
    ).toBeUndefined();
    expect(runtime.conversation.getSafeRunStatus({ request_id: "req-live" }).state).toBe(
      "active",
    );

    await runtime.conversation.steer(
      { request_id: "req-live", text: "停止前最后一条" },
      harness.actor,
    );
    await runtime.conversation.abort({ request_id: "req-live" }, harness.actor);
    const result = await pending;
    expect(result.run.state).toBe("cancelled");
    expect(factory.lastPrivate.steerInputs).toEqual([]);
    expect(
      runtime.conversation.getSafeRunStatus({ request_id: "req-live" }).request_state,
    ).toBe("cancelled");

    await expectCode(
      () =>
        runtime.conversation.steer(
          { request_id: "req-live", text: "太晚了" },
          harness.actor,
        ),
      "precondition_failed",
    );
  });

  it("cancels dependent Pi runs through their caller's signal", async () => {
    const { harness, factory, runtime } = setup();
    factory.privatePrompt = () => {};
    const options = { actor: harness.actor };
    await expect(runtime.conversation.submit(
      submitInput("req-cancelled-before-start", "private", "尚未开始的调研"),
      { ...options, signal: AbortSignal.abort() },
    )).rejects.toMatchObject({ name: "AbortError" });
    expect(factory.openPrivateCalls).toBe(0);

    const controller = new AbortController();
    const running = runtime.conversation.submit(
      submitInput("req-dependent-research", "private", "调研提案"),
      { ...options, signal: controller.signal },
    );
    await flush();
    expect(factory.lastPrivate.isActive()).toBe(true);
    controller.abort();
    expect(await running).toMatchObject({ run: { state: "cancelled" }, request: { state: "cancelled" } });
    expect(factory.lastPrivate.isActive()).toBe(false);
  });

  it("非法 lane、额外字段和超长输入在受理前被拒绝", async () => {
    const { harness, factory, runtime } = setup();

    await expectCode(
      () =>
        runtime.conversation.submit(
          {
            request_id: "req-bad-lane",
            lane: "projection",
            origin: "workbench",
            purpose: "context_use",
            input: "x",
          },
          { actor: harness.actor },
        ),
      "invalid_request",
    );
    await expectCode(
      () =>
        runtime.conversation.submit(
          {
            ...submitInput("req-extra", "public", "x"),
            unexpected: "field",
          },
          { actor: harness.actor },
        ),
      "invalid_request",
    );
    await expectCode(
      () =>
        runtime.conversation.submit(
          submitInput("req-long", "public", "x".repeat(32_001)),
          { actor: harness.actor },
        ),
      "invalid_request",
    );
    expect(factory.openPrivateCalls).toBe(0);
    expect(factory.openPublicCalls).toBe(0);
  });

  it("run 记录只带模型配置 id，不带 prompt 或响应", async () => {
    const { harness, factory, runtime } = setup();
    factory.privatePrompt = (input, session) => {
      session.commit(`私密响应 ${input}`);
      session.emit({ type: "settled", aborted: false });
    };
    factory.publicPrompt = (input, session) => {
      session.commit(`公共响应 ${input}`);
      session.emit({ type: "settled", aborted: false });
    };

    const privateRun = await runtime.conversation.submit(
      submitInput("req-model-private", "private", CANARY),
      { actor: harness.actor },
    );
    expect(privateRun.run.model_config_id).toBe("fake-local/fake-local-model");
    expect(JSON.stringify(privateRun.run)).not.toContain(CANARY);

    const publicRun = await runtime.conversation.submit(
      submitInput("req-model-public", "public", "hello"),
      { actor: harness.actor },
    );
    expect(publicRun.run.model_config_id).toBe("fake-cloud/fake-cloud-model");
  });

  it("close 取消活跃 run 并释放会话；关闭后拒绝新请求", async () => {
    const { harness, factory, runtime } = setup();
    factory.privatePrompt = () => {};

    const pending = runtime.conversation.submit(
      submitInput("req-close", "private", "尚未完成"),
      { actor: harness.actor },
    );
    await flush();

    await runtime.conversation.close();
    const result = await pending;
    expect(result.run.state).toBe("cancelled");
    expect(factory.lastPrivate.disposedState).toBe(true);

    await expectCode(
      () =>
        runtime.conversation.submit(
          submitInput("req-after-close", "private", "关闭后"),
          { actor: harness.actor },
        ),
      "shutdown_degraded",
    );
  });
});
