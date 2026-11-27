import { afterEach, describe, expect, it, vi } from "vitest";
import { AutomationService } from "../../src/application/automationService.js";
import { createCalendarSuggestionSource, type ReadCalendarSuggestions } from "../../src/application/calendarSuggestionSource.js";
import { ProactiveSuggestionService } from "../../src/application/proactiveSuggestionService.js";
import { SchedulerService } from "../../src/application/schedulerService.js";
import { createMobileAgentRequestService, createRuntimeServices } from "../../src/application/services.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import type { PairedDeviceActor } from "../../src/contracts/common.js";
import type { InboxItem } from "../../src/contracts/entities.js";
import { AppError } from "../../src/contracts/errors.js";
import { revokeDevice } from "../../src/domain/device.js";
import {
  createHarness,
  TEST_ACTOR,
  TEST_SCHEDULER_PROFILE,
  TEST_UNLOCK_CODE,
  type Harness,
} from "../support/harness.js";
import { FakeLaneSessionFactory } from "../support/fakeLane.js";

interface Fixture {
  readonly harness: Harness;
  readonly factory: FakeLaneSessionFactory;
  readonly service: ProactiveSuggestionService;
  readonly requests: ReturnType<typeof createMobileAgentRequestService>;
  readonly actor: PairedDeviceActor;
  readonly close: () => Promise<void>;
}

const fixtures: Fixture[] = [];

afterEach(async () => {
  while (fixtures.length > 0) {
    await fixtures.pop()?.close();
  }
});

function setup(readCalendar?: ReadCalendarSuggestions): Fixture {
  const harness = createHarness({
    start: "2026-11-22T01:00:00.000Z",
  });
  const factory = new FakeLaneSessionFactory();
  const runtime = createRuntimeServices(harness.deps, factory);
  harness.workbench.workbench.openSession(TEST_ACTOR, {
    code: TEST_UNLOCK_CODE,
  });
  const pairing = harness.workbench.workbench.beginDevicePairing(TEST_ACTOR, {
    label: "主动提案测试手机",
  });
  const completed = harness.workbench.workbench.completeDevicePairing(
    TEST_ACTOR,
    {
      pairing_id: pairing.pairing_id,
      code: pairing.pairing_code,
      node_id: "proactive-suggestion-phone",
    },
  );
  const service = new ProactiveSuggestionService({
    deps: harness.deps,
    conversation: runtime.conversation,
    ...(readCalendar === undefined ? {} : { readCalendar }),
    readOnlyTools: () => [],
  });
  const fixture = {
    harness,
    factory,
    service,
    requests: createMobileAgentRequestService({ deps: harness.deps, conversation: runtime.conversation }),
    actor: pairedDeviceActor(completed.device_id),
    close: async () => {
      await runtime.conversation.close();
      harness.cleanup();
    },
  };
  fixtures.push(fixture);
  return fixture;
}

function seedSuggestion(fixture: Fixture): InboxItem {
  const item = fixture.harness.services.inbox.capturePrivate(TEST_ACTOR, {
    request_id: "proactive-source-request",
    content: "项目群确认周五提交，需要核对最新日期。",
  });
  new AutomationService(fixture.harness.deps).register(TEST_ACTOR, {
    template_id: "synthetic_watch",
    account_ids: [],
  });
  fixture.harness.clock.advanceMs(60 * 60 * 1000);
  const tick = fixture.harness.scheduler.tick(TEST_ACTOR);
  expect(tick.produced).toBe(1);
  return item;
}

function recordProposal(
  fixture: Fixture,
  proposal: {
    readonly title: string;
    readonly overview: string;
    readonly facts: readonly string[];
    readonly action_steps: readonly string[];
    readonly prompt: string;
  },
): void {
  fixture.factory.privatePrompt = async (_input, session) => {
    const tool = session.tools.find(
      (candidate) => candidate.name === "record_proactive_prompts",
    );
    if (tool === undefined) throw new Error("missing proactive tool");
    await tool.execute("proposal-call", { proposal });
    session.commit("已记录提案");
    session.finish(false);
  };
}

describe("主动提案调研", () => {
  it("先调研截止时间更近的日程，即使远期日程登记得更晚", async () => {
    const occurrence = (uid: string, start: string) => ({
      uid, event: { title: `合成日程 ${uid}`, start, end: start, all_day: false },
    });
    const occurrences = [occurrence("near", "2026-11-22T05:00:00Z")];
    const readCalendar = createCalendarSuggestionSource(() => ({
      status: "ok", partial: false, events: occurrences,
    }), "synthetic", "Asia/Shanghai", 14);
    const fixture = setup(readCalendar);
    const { harness, actor, service, factory } = fixture;
    const { templateId } = TEST_SCHEDULER_PROFILE;
    new AutomationService(harness.deps).register(TEST_ACTOR, { template_id: templateId, account_ids: [] });
    const scheduler = new SchedulerService({
      deps: harness.deps,
      inbox: harness.services.inbox,
      profiles: [TEST_SCHEDULER_PROFILE],
      calendar: { templateId, read: readCalendar, only: true },
    });
    harness.clock.advanceMs(60 * 60_000);
    expect(scheduler.tick(TEST_ACTOR).produced).toBe(1);
    const [near] = scheduler.listSuggestions(TEST_ACTOR);

    occurrences.push(occurrence("later", "2026-12-01T07:00:00Z"));
    harness.clock.advanceMs(60 * 60_000);
    expect(scheduler.tick(TEST_ACTOR).produced).toBe(1);
    const [later] = scheduler.listSuggestions(TEST_ACTOR);
    expect(later?.suggestion_id).not.toBe(near?.suggestion_id);

    recordProposal(fixture, {
      title: "准备合成日程", overview: "先整理会前材料。",
      facts: ["日历已有对应事项。"], action_steps: ["整理材料。"], prompt: "整理这条日程的材料。",
    });
    expect(await service.runOnce(actor)).toMatchObject({ suggestion_id: near?.suggestion_id, status: "completed" });
    expect(await service.runOnce(actor)).toMatchObject({ suggestion_id: later?.suggestion_id, status: "completed" });
    expect(await service.runOnce(actor)).toBeUndefined();
    expect(factory.openPrivateCalls).toBe(2);
  });

  it("按具体事项保存结构化概览、已核实事实、行动步骤和可批准请求", async () => {
    const fixture = setup();
    const source = seedSuggestion(fixture);
    recordProposal(fixture, {
      title: "核对项目提交日期",
      overview: "项目群确认周五提交，当前草稿仍写周四，需要先统一日期。",
      facts: ["项目群最新消息写周五提交。", "本地草稿仍写周四。"],
      action_steps: [
        "核对群聊中的最新提交日期。",
        "修改本地草稿并生成待批准预览。",
        "发送前由我在最终预览中确认。",
      ],
      prompt: "核对项目群最新提交日期，把草稿更新到周五并准备发送预览。",
    });

    const result = await fixture.service.runOnce(fixture.actor);
    expect(result).toMatchObject({
      status: "completed",
      prompt_count: 1,
    });
    expect(fixture.factory.openPrivateCalls).toBe(1);
    expect(fixture.factory.lastPrivate.diagnostics().tool_names).toEqual([
      "record_proactive_prompts",
    ]);

    const proposals = fixture.service.listPrompts(fixture.actor);
    expect(proposals).toHaveLength(1);
    expect(fixture.service.listPrompts(fixture.actor, 20)).toHaveLength(1);
    expect(proposals[0]).toMatchObject({
      kind: "inbox_review",
      time_bucket: "attention",
      status: "proposed",
      title: "核对项目提交日期",
      overview: "项目群确认周五提交，当前草稿仍写周四，需要先统一日期。",
      facts: ["项目群最新消息写周五提交。", "本地草稿仍写周四。"],
      action_steps: [
        "核对群聊中的最新提交日期。",
        "修改本地草稿并生成待批准预览。",
        "发送前由我在最终预览中确认。",
      ],
      prompt: "核对项目群最新提交日期，把草稿更新到周五并准备发送预览。",
    });
    expect(proposals[0]?.request_id).toMatch(/^request_/u);

    expect(await fixture.service.runOnce(fixture.actor)).toBeUndefined();
    expect(fixture.factory.openPrivateCalls).toBe(1);

    expect(fixture.service.decidePrompt(fixture.actor, proposals[0]!.prompt_id, "snooze")).toEqual({ status: "snoozed" });
    expect(fixture.service.listPrompts(fixture.actor)).toHaveLength(0);
    fixture.harness.clock.advanceMs(60 * 60_000);
    expect(fixture.service.listPrompts(fixture.actor)[0]?.prompt_id).toBe(proposals[0]?.prompt_id);
    expect(await fixture.service.runOnce(fixture.actor)).toBeUndefined();
    expect(fixture.factory.openPrivateCalls).toBe(1);

    const promptId = proposals[0]!.prompt_id;
    const store = fixture.harness.store;
    const approve = () => fixture.service.approvePrompt(fixture.actor, promptId, fixture.requests);
    const originalTransaction = store.transaction.bind(store);
    const failApproval = vi.spyOn(store, "transaction").mockImplementationOnce((fn) => originalTransaction((tx) => {
      vi.spyOn(tx, "markSuggestionPromptApproved").mockImplementationOnce(() => {
        expect(tx.findMobileAgentRequest(proposals[0]!.request_id)).toBeDefined();
        throw new AppError("revision_conflict");
      });
      return fn(tx);
    }));
    try {
      expect(approve).toThrow(expect.objectContaining({ code: "revision_conflict" }));
    } finally {
      failApproval.mockRestore();
    }
    expect(store.read((tx) => tx.listMobileAgentRequests())).toEqual([]);
    expect(fixture.service.getPrompt(fixture.actor, promptId).status).toBe("proposed");
    expect(fixture.factory.openPrivateCalls).toBe(1);

    fixture.factory.privatePrompt = (_input, session) => {
      expect(fixture.service.getPrompt(fixture.actor, promptId).status).toBe("approved");
      session.commit("合成准备完成");
      session.finish(false);
    };
    expect(approve().request_id).toBe(proposals[0]?.request_id);
    expect(approve().request_id).toBe(proposals[0]?.request_id);
    await vi.waitFor(() => expect(fixture.requests.get(fixture.actor, proposals[0]!.request_id).state).toBe("settled"));
    expect(fixture.factory.openPrivateCalls).toBe(2);
    expect(fixture.service.listPrompts(fixture.actor)).toHaveLength(0);

    fixture.harness.services.inbox.dismissForDevice(fixture.actor, {
      inbox_item_id: source.inbox_item_id,
      expected_revision: source.revision,
    });
    expect(fixture.service.listPrompts(fixture.actor)).toHaveLength(0);
  });

  it("恢复旧宿主已受理的短准备请求，补记批准且不再次运行 Pi", async () => {
    const fixture = setup();
    seedSuggestion(fixture);
    recordProposal(fixture, {
      title: "核对项目日期",
      overview: "准备合成日程提纲。",
      facts: ["项目周五提交。"],
      action_steps: ["整理提纲。"],
      prompt: "准备合成提纲。",
    });
    await fixture.service.runOnce(fixture.actor);
    const [proposal] = fixture.service.listPrompts(fixture.actor);
    if (proposal === undefined) throw new Error("missing synthetic proposal");
    fixture.factory.privatePrompt = (_input, session) => {
      session.commit("已准备旧版提纲");
      session.finish(false);
    };
    fixture.requests.submit(fixture.actor, { request_id: proposal.request_id, input: proposal.prompt });
    await vi.waitFor(() => expect(fixture.requests.get(fixture.actor, proposal.request_id).state).toBe("settled"));
    expect(fixture.service.getPrompt(fixture.actor, proposal.prompt_id).status).toBe("proposed");

    const restored = fixture.service.approvePrompt(fixture.actor, proposal.prompt_id, fixture.requests);
    expect(restored).toMatchObject({ request_id: proposal.request_id, input: proposal.prompt, response: "已准备旧版提纲" });
    expect(fixture.service.getPrompt(fixture.actor, proposal.prompt_id).status).toBe("approved");
    expect(fixture.factory.openPrivateCalls).toBe(2);
  });

  it("按事务时区跨午夜更新原提案分组，无需重新调研", async () => {
    const fixture = setup();
    const { harness, service, actor } = fixture;
    harness.clock.set("2026-11-22T14:00:00.000Z");
    const captured = harness.services.inbox.capturePrivate(TEST_ACTOR, {
      request_id: "proactive-deadline-midnight",
      content: "title: 核对合成报告\ndue: 2026-11-23 09:00\ntimezone: Asia/Shanghai",
    });
    const { candidate } = harness.services.inbox.triage(TEST_ACTOR, {
      inbox_item_id: captured.inbox_item_id,
      expected_revision: captured.revision,
    });
    harness.services.commitments.confirm(TEST_ACTOR, {
      commitment_id: candidate!.commitment_id,
      expected_revision: candidate!.revision,
    });
    new AutomationService(harness.deps).register(TEST_ACTOR, { template_id: "synthetic_watch", account_ids: [] });
    harness.clock.advanceMs(60 * 60_000);
    expect(harness.scheduler.tick(TEST_ACTOR).produced).toBe(1);
    recordProposal(fixture, {
      title: "核对合成报告",
      overview: "报告将在上午截止。",
      facts: ["截止时间为北京时间 09:00。"],
      action_steps: ["检查报告草稿。"],
      prompt: "检查合成报告草稿。",
    });
    expect(await service.runOnce(actor)).toMatchObject({ status: "completed" });
    const [proposal] = service.listPrompts(actor);
    expect(proposal).toMatchObject({ kind: "deadline_due", time_bucket: "next_3_days" });
    expect(service.queryPrompts(actor, { time_bucket: "today" }).matching_total).toBe(0);

    harness.clock.advanceMs(60 * 60_000);
    expect(service.queryPrompts(actor, { time_bucket: "today" }).proposals).toMatchObject([
      { prompt_id: proposal!.prompt_id, time_bucket: "today" },
    ]);
    expect(service.getPrompt(actor, proposal!.prompt_id).request_id).toBe(proposal!.request_id);

    harness.clock.advanceMs(24 * 60 * 60_000);
    expect(service.getPrompt(actor, proposal!.prompt_id).time_bucket).toBe("attention");
    expect(await service.runOnce(actor)).toBeUndefined();
    expect(fixture.factory.openPrivateCalls).toBe(1);
  });

  it("Pi 未登记提案时保留失败记录且同一建议版本不重复调用", async () => {
    const fixture = setup();
    seedSuggestion(fixture);
    fixture.factory.privatePrompt = (_input, session) => {
      session.commit("没有调用登记工具");
      session.finish(false);
    };

    expect(await fixture.service.runOnce(fixture.actor)).toMatchObject({
      status: "failed",
      prompt_count: 0,
    });
    expect(await fixture.service.runOnce(fixture.actor)).toBeUndefined();
    expect(fixture.factory.openPrivateCalls).toBe(1);
    expect(fixture.service.listPrompts(fixture.actor)).toHaveLength(0);
  });

  it.each(["completed", "cancelled", "source_changed", "device_revoked"] as const)(
    "只在调研结束且来源仍有效时发布已登记的提案（%s）",
    async (outcome) => {
      const fixture = setup();
      const source = seedSuggestion(fixture);
      let visibleDuringResearch: number | undefined;
      fixture.factory.privatePrompt = async (_input, session) => {
        const record = session.tools.find(({ name }) => name === "record_proactive_prompts")!;
        await record.execute("initial-proposal", { proposal: {
          title: "核对提交说明", overview: "截止时间需要核对。", facts: ["项目群确认周五提交。"],
          action_steps: ["准备更新草稿。"], prompt: "核对提交时间并准备草稿。",
        } });
        visibleDuringResearch = fixture.service.listPrompts(fixture.actor).length;
        if (outcome === "source_changed") {
          fixture.harness.services.inbox.dismissForDevice(fixture.actor, {
            inbox_item_id: source.inbox_item_id, expected_revision: source.revision,
          });
        }
        if (outcome === "device_revoked") {
          fixture.harness.store.transaction((tx) => {
            const device = tx.findDevice(fixture.actor.device_id)!;
            tx.updateDevice(revokeDevice(device, device.revision, fixture.harness.clock.now()), device.revision);
          });
        }
        session.commit("调研结束");
        session.finish(outcome === "cancelled");
      };
      const result = await fixture.service.runOnce(fixture.actor);
      const count = outcome === "completed" ? 1 : 0;
      expect(visibleDuringResearch).toBe(0);
      expect(result).toMatchObject({ status: count === 1 ? "completed" : "failed", prompt_count: count });
      const saved = fixture.harness.store.read((tx) => ({
        prompts: tx.listSuggestionPrompts(),
        run: tx.findSuggestionPromptRun(result!.suggestion_id, result!.suggestion_revision),
        requests: tx.listMobileAgentRequests(),
      }));
      expect(saved.prompts).toHaveLength(count);
      expect(saved.run).toMatchObject(result!);
      expect(saved.requests).toEqual([]);
      expect(await fixture.service.runOnce(fixture.actor)).toBeUndefined();
      expect(fixture.factory.openPrivateCalls).toBe(1);
    },
  );

  it("来源 revision 变化后隐藏尚未批准的提案", async () => {
    const fixture = setup();
    const source = seedSuggestion(fixture);
    recordProposal(fixture, {
      title: "整理项目提交来源",
      overview: "这条来源还需要确认截止日期和下一动作。",
      facts: ["来源提到周五提交。", "截止日期尚未确认。"],
      action_steps: ["核对来源内容。", "生成事务候选供我确认。"],
      prompt: "整理这条项目提交来源，给出事务候选和下一动作。",
    });
    await fixture.service.runOnce(fixture.actor);
    const proposal = fixture.service.listPrompts(fixture.actor)[0];
    expect(proposal).toBeDefined();

    fixture.harness.services.inbox.dismissForDevice(fixture.actor, {
      inbox_item_id: source.inbox_item_id,
      expected_revision: source.revision,
    });

    expect(fixture.service.listPrompts(fixture.actor)).toHaveLength(0);
    expect(() =>
      fixture.service.getPrompt(fixture.actor, proposal!.prompt_id),
    ).toThrow("提案已失效");
  });
});
