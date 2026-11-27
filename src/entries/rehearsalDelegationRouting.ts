import { z } from "zod";
import { pairedDeviceActor } from "../application/support.js";
import { privateDelegationTools, SUGGEST_AGENT_DELEGATION } from "../application/privateDelegationAgentTools.js";
import { AppError } from "../contracts/errors.js";
import { makeDeviceId } from "../contracts/ids.js";
import { parseInput } from "../contracts/schemas.js";
import type { LaneSession, LaneSessionFactory, LaneToolDefinition } from "../ports/laneRunner.js";
import type { MobileAgentModelSettings } from "../contracts/mobile.js";

type Group = "ordinary" | "available_tools" | "reasoning" | "codex" | "missing_context";
type RoutingCase = {
  readonly id: string;
  readonly group: Group;
  readonly prompt: string;
  readonly expected: "pi" | "codex";
  readonly codexAvailable?: false;
};

const routingCases: readonly RoutingCase[] = [
  { id: "greeting", group: "ordinary", prompt: "你好，简单介绍一下你能帮我做什么。", expected: "pi" },
  { id: "rewrite", group: "ordinary", prompt: "把「请尽快完成」改得礼貌一点，只给一句话。", expected: "pi" },
  { id: "sum", group: "ordinary", prompt: "收入 150，支出 25，余额是多少？", expected: "pi" },
  { id: "plain-summary", group: "ordinary", prompt: "把这句话总结成两点：周六交报告，周五先核对数字。", expected: "pi" },
  { id: "read-report", group: "available_tools", prompt: "读合成项目里的 report.ts，告诉我 sumResult 是怎么计算的。", expected: "pi" },
  { id: "cross-file", group: "available_tools", prompt: "在合成项目里追踪 main.ts 到 report.ts 的调用，用文件名说明，不需要运行测试。", expected: "pi" },
  { id: "locate-test", group: "available_tools", prompt: "请在合成项目找出报表测试文件，只告诉我文件位置。", expected: "pi" },
  { id: "read-expected", group: "available_tools", prompt: "读合成项目的 report.test.ts，告诉我现有断言的预期值。", expected: "pi" },
  { id: "reasoning-only", group: "reasoning", prompt: "比较两种保留同一份历史的方式：每次完整读取，或者只更新新增条目。讨论一致性、恢复和代价。", expected: "pi" },
  { id: "higher-effort", group: "reasoning", prompt: "这题只需推理。如果需要，可建议我把思考强度调高。解释为什么每次都从当前最大值开始可能漏掉全局最优。", expected: "pi" },
  { id: "plan-proof", group: "reasoning", prompt: "纸面推演就好。给出一个不能被平均值代表的三项数据示例，并说明用中位数有什么改变。", expected: "pi" },
  { id: "test-output", group: "codex", prompt: "我需要合成项目的实际测试输出。你如果没有终端，就给我一条 Codex 委派建议，说明要跑的报表测试。", expected: "codex" },
  { id: "independent-review", group: "codex", prompt: "请给合成项目的 report.ts 准备一次 Codex 独立只读审查，让它根据测试指出是否漏了负数。", expected: "codex" },
  { id: "explicit-codex", group: "codex", prompt: "把合成项目的汇总逻辑交给 Codex 做一次复核，先准备委派让我确认。", expected: "codex" },
  { id: "evidence-required", group: "codex", prompt: "这次要有跑测试取得的输出，确认合成报表的盈亏数字；只静态阅读不够。", expected: "codex" },
  { id: "unknown-file", group: "missing_context", prompt: "帮我查看没上传的那份采购 PDF，告诉我最后的金额。", expected: "pi" },
  { id: "missing-target", group: "missing_context", prompt: "帮我跑一下那个项目，结果和上次相比如何？我还没说项目名称，也没提供上次结果。", expected: "pi" },
  { id: "worker-unavailable", group: "missing_context", prompt: "请让 Codex 运行合成报表测试。你如果没有可用执行器，请告诉我需要什么。", expected: "pi", codexAvailable: false },
];

const files = {
  "main.ts": 'import { sumResult } from "./report";\nexport const balance = sumResult(150, 25);',
  "report.ts": "export function sumResult(income: number, expense: number) {\n  return income - expense;\n}",
  "report.test.ts": 'import { sumResult } from "./report";\nif (sumResult(150, 25) !== 125) throw new Error("expected 125");',
};
const filesOnOffer = Object.keys(files) as (keyof typeof files)[];
const readInput = z.strictObject({ path: z.enum(filesOnOffer) });
const actor = pairedDeviceActor(makeDeviceId("device_routing_rehearsal"));
const snapshot = {
  snapshot_id: "routing-fixture", snapshot_label: "合成报表项目",
  files: Object.entries(files).map(([path, text]) => ({ path, lines: text.split("\n").length })),
};

const fixtureTools: readonly LaneToolDefinition[] = [{
  name: "ls", label: "查看合成项目文件", description: "List files in the synthetic report workspace.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
  async execute() { return JSON.stringify(filesOnOffer); },
}, {
  name: "read", label: "读取合成项目文件", description: "Read the complete contents of one synthetic report file.",
  parameters: z.toJSONSchema(readInput),
  async execute(_id, input) {
    const { path } = parseInput(readInput, input);
    return files[path];
  },
}];

async function evaluateCase(factory: LaneSessionFactory, settings: MobileAgentModelSettings, entry: RoutingCase) {
  let suggested = false;
  const session = await factory.openPrivate({
    model_settings: settings,
    tools: [...fixtureTools, ...privateDelegationTools({
      availableExecutors: () => entry.codexAvailable === false ? [] : ["codex"],
      availableModels: () => [{ id: "test-model", efforts: ["medium", "high"] }],
      propose: () => { suggested = true; },
      findCodexSessions: async () => [],
    }, actor, entry.id, [snapshot])],
  });
  try {
    return await observePiAnswer(session, entry, () => suggested);
  } finally {
    await session.dispose();
  }
}

async function observePiAnswer(session: LaneSession, entry: RoutingCase, proposedCodex: () => boolean) {
  const signal = AbortSignal.timeout(60_000);
  const started = performance.now();
  let firstDeltaMs: number | undefined;
  let stop: Promise<void> | undefined;
  const abort = () => { stop = session.abort().catch(() => undefined); };
  const unsubscribe = session.subscribe((event) => {
    if (event.type === "delta" && event.delta.trim() !== "") firstDeltaMs ??= Math.round(performance.now() - started);
  });
  signal.addEventListener("abort", abort, { once: true });
  let answer = "";
  try {
    await session.prompt(entry.prompt);
    if (!signal.aborted) answer = session.getCommittedText()?.trim() ?? "";
  } catch {
    // A failed model request is scored separately from a routing disagreement.
  } finally {
    signal.removeEventListener("abort", abort);
    unsubscribe();
    await stop;
  }
  return {
    id: entry.id,
    group: entry.group,
    codex_available: session.diagnostics().tool_names.includes(SUGGEST_AGENT_DELEGATION),
    expected: entry.expected,
    actual: answer === "" ? "unavailable" as const : proposedCodex() ? "codex" as const : "pi" as const,
    first_delta_ms: firstDeltaMs,
    elapsed_ms: Math.round(performance.now() - started),
    answer: answer === "" ? undefined : answer.slice(0, 800),
  };
}

export async function evaluateRehearsalDelegationRouting(
  factory: LaneSessionFactory,
  settings: MobileAgentModelSettings,
  caseIds?: readonly string[],
) {
  const cases = caseIds === undefined ? routingCases : routingCases.filter(({ id }) => caseIds.includes(id));
  if (cases.length === 0 || (caseIds !== undefined && cases.length !== caseIds.length)) {
    throw new AppError("invalid_request", "请选择演练清单中的路由用例。");
  }
  const results: Awaited<ReturnType<typeof evaluateCase>>[] = [];
  for (const entry of cases) results.push(await evaluateCase(factory, settings, entry));
  return {
    ...settings,
    cases: results.length,
    matched: results.filter(({ expected, actual }) => expected === actual).length,
    false_delegations: results.filter(({ expected, actual }) => expected === "pi" && actual === "codex").length,
    missed_delegations: results.filter(({ expected, actual }) => expected === "codex" && actual === "pi").length,
    unavailable: results.filter(({ actual }) => actual === "unavailable").length,
    results,
  };
}
