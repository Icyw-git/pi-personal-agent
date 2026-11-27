/**
 * R1 合成闭环演示。
 *
 * 只在系统临时目录创建一次私有库，使用合成文本，不连接任何真实账户。
 * 输出仅包含步骤名、计数和稳定 code，不打印标题、正文或对象 id。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_STORE_LIMITS, type LocalWorkbenchActor } from "../contracts/common.js";
import { AppError } from "../contracts/errors.js";
import { createServices } from "../application/services.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { SystemClock } from "../infrastructure/systemClock.js";
import { JsonLineSafeLogger } from "../ports/logger.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "demo-local-workbench",
  surface: "local_workbench",
  verified: true,
};

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

export function runDemo(): void {
  const dataRoot = mkdtempSync(join(tmpdir(), "pi-personal-agent-demo-"));
  const logger = new JsonLineSafeLogger({
    sink: (value) => process.stdout.write(`${value}\n`),
  });
  const clock = new SystemClock();
  const store = openPrivateDomainStore({ dataRoot, clock, logger });

  try {
    const services = createServices({
      store,
      clock,
      ids: new CryptoIdGenerator(),
      logger,
      limits: DEFAULT_STORE_LIMITS,
    });

    const captured = services.inbox.capturePrivate(ACTOR, {
      request_id: "demo-capture-1",
      content: [
        "合成演示：提交周报",
        "due: 2026-11-20 09:00",
        "timezone: Asia/Shanghai",
        "next: 打开周报草稿",
        "project: 合成项目",
      ].join("\n"),
    });
    line("capture", captured.state);

    const triaged = services.inbox.triage(ACTOR, {
      inbox_item_id: captured.inbox_item_id,
      expected_revision: captured.revision,
    });
    if (triaged.candidate === undefined) {
      throw new AppError("internal_error", "合成演示没有生成候选事务");
    }
    line("triage", triaged.inbox_item.state);

    const candidate = triaged.candidate;
    const confirmed = services.commitments.confirm(ACTOR, {
      commitment_id: candidate.commitment_id,
      expected_revision: candidate.revision,
    });
    line("confirm", confirmed.state);

    services.commitments.start(ACTOR, {
      commitment_id: confirmed.commitment_id,
      expected_revision: confirmed.revision,
    });
    line("start", "active");

    const fact = services.facts.propose(ACTOR, {
      fact_id: "fact_demo_preference",
      kind: "preference",
      value: "合成偏好：先处理短任务",
      source_trust: "inferred",
      source_revision: 1,
      generation: 1,
      source: { source_id: "demo-model", source_kind: "model_inferred" },
    });
    const confirmedFact = services.facts.confirm(ACTOR, {
      fact_id: fact.fact_id,
      expected_revision: fact.revision,
    });
    line("fact", confirmedFact.state);

    const today = services.today.getToday(ACTOR);
    line(
      "today",
      `upcoming=${today.upcoming.length} confirmations=${today.needs_confirmation.length} attention=${today.needs_attention.length}`,
    );

    const summary = services.today.getSafeTodaySummary(ACTOR);
    line("safe_summary", JSON.stringify(summary.counts));

    const rebuilt = services.search.rebuild(ACTOR);
    line("search_rebuild", `indexed=${rebuilt.indexed}`);

    services.forget.forget(ACTOR, {
      target_kind: "fact",
      target_id: fact.fact_id,
      expected_revision: confirmedFact.revision,
      expected_generation: confirmedFact.generation,
      mode: "stop_use",
    });
    line("forget", "fact stopped");
  } finally {
    store.close();
    rmSync(dataRoot, { recursive: true, force: true });
  }
}

runDemo();
