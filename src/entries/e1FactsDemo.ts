/**
 * NEXT-05 L0 演示：个人事实与偏好的工作台入口。
 *
 * 全程使用临时私有库、合成事实与 fake 连接器；不连接真实账户、不读写
 * 用户文件、不发通知。输出只含计数、状态、generation 与布尔值，不打印
 * 事实原文、来源标识或 CSRF 令牌。
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import { isAppError } from "../contracts/errors.js";
import {
  createActionCenter,
  createServices,
  createWorkbenchServices,
} from "../application/services.js";
import {
  FAKE_EMAIL_MANIFEST,
  FakeEmailConnector,
} from "../adapters/fake/fakeEmailConnector.js";
import { ConnectorRegistry } from "../application/connectorRegistry.js";
import { FakePasskeyAuthenticator } from "../adapters/fake/fakePasskeyAuthenticator.js";
import { FeishuSimulatorChannel } from "../adapters/fake/feishuSimulatorChannel.js";
import { SchedulerService } from "../application/schedulerService.js";
import { CryptoIdGenerator } from "../infrastructure/cryptoIds.js";
import { openPrivateDomainStore } from "../infrastructure/sqlite/domainStore.js";
import { SystemClock } from "../infrastructure/systemClock.js";
import { JsonLineSafeLogger } from "../ports/logger.js";

const ACTOR: LocalWorkbenchActor = {
  actor_id: "demo-next05-workbench",
  surface: "local_workbench",
  verified: true,
};

const UNLOCK_CODE = "demo-next05-unlock-code";

function line(step: string, detail: string): void {
  process.stdout.write(`${step}: ${detail}\n`);
}

function blockedCode(action: () => unknown): string {
  try {
    action();
    return "unexpected_success";
  } catch (error) {
    return isAppError(error) ? error.code : "internal_error";
  }
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-next05-"));
  const logger = new JsonLineSafeLogger({
    sink: (value) => process.stdout.write(`${value}\n`),
  });
  const clock = new SystemClock();
  const ids = new CryptoIdGenerator();

  const store = openPrivateDomainStore({ dataRoot: root, clock, logger });
  try {
    const deps = { store, clock, ids, logger, limits: DEFAULT_STORE_LIMITS };
    const services = createServices(deps);
    const center = createActionCenter({
      deps,
      connector: new FakeEmailConnector(),
      registry: new ConnectorRegistry([FAKE_EMAIL_MANIFEST]),
      channel: new FeishuSimulatorChannel(),
    });
    const { workbench } = createWorkbenchServices({
      deps,
      services,
      actionCenter: center,
      scheduler: new SchedulerService({
        deps,
        inbox: services.inbox,
        profiles: [],
      }),
      unlockCode: UNLOCK_CODE,
      passkeyAuthenticator: new FakePasskeyAuthenticator({
        rootKey: "demo-next05-passkey-root",
      }),
    });

    const seed = (value: string) =>
      services.facts.propose(ACTOR, {
        kind: "preference",
        value,
        source_trust: "inferred",
        source_revision: 1,
        generation: 1,
        source: { source_id: "demo-model", source_kind: "model_inferred" },
      });
    const toCorrect = seed("合成偏好：上午处理课程事务");
    const toStop = seed("合成偏好：只看合成示例");
    const toForget = seed("合成偏好：临时演示值");
    line(
      "candidates",
      [
        `count=3`,
        `state=${toCorrect.state}`,
        `explicitness=${toCorrect.explicitness}`,
        `purposes=${toCorrect.allowed_purposes.join(",")}`,
      ].join(" "),
    );

    const locked = workbench.getPage(ACTOR);
    line("locked_page", `status=${locked.status} csrf=${locked.body.includes("csrf_token")}`);

    workbench.openSession(ACTOR, { code: UNLOCK_CODE });
    const page = workbench.getPage(ACTOR);
    const token = /name="csrf_token" value="([^"]+)"/u.exec(page.body)?.[1];
    if (token === undefined) {
      throw new Error("demo csrf token missing");
    }
    line(
      "page",
      [
        `status=${page.status}`,
        `forms=${page.body.includes('action="/workbench/facts"')}`,
        `sources=${page.body.includes("来源")}`,
        `purposes=${page.body.includes("允许用途")}`,
      ].join(" "),
    );

    const corrected = workbench.submitFactAction(ACTOR, {
      csrf_token: token,
      action: "correct",
      fact_id: toCorrect.fact_id,
      expected_revision: toCorrect.revision,
      expected_generation: toCorrect.generation,
      value: "合成纠正后的偏好",
    });
    line(
      "correct",
      [
        `state=${corrected.fact.state}`,
        `generation=${corrected.fact.generation}`,
        `explicitness=${corrected.fact.explicitness}`,
        `source=${corrected.fact.sources.at(-1)?.source_kind ?? ""}`,
      ].join(" "),
    );
    line(
      "correct_blocks_old",
      blockedCode(() =>
        services.facts.propose(ACTOR, {
          fact_id: toCorrect.fact_id,
          kind: "preference",
          value: "合成旧候选",
          source_trust: "inferred",
          source_revision: 2,
          generation: toCorrect.generation,
          source: { source_id: "demo-model", source_kind: "model_inferred" },
        }),
      ),
    );

    const stopped = workbench.submitFactAction(ACTOR, {
      csrf_token: token,
      action: "stop_use",
      fact_id: toStop.fact_id,
      expected_revision: toStop.revision,
      expected_generation: toStop.generation,
    });
    line(
      "stop_use",
      [
        `state=${stopped.fact.state}`,
        `deleted_local=${stopped.deleted_local}`,
        `value_retained=${stopped.fact.value !== "（内容已不可用）"}`,
      ].join(" "),
    );
    line(
      "stop_use_blocks_old",
      blockedCode(() =>
        services.facts.propose(ACTOR, {
          fact_id: toStop.fact_id,
          kind: "preference",
          value: "合成旧候选",
          source_trust: "inferred",
          source_revision: 2,
          generation: toStop.generation,
          source: { source_id: "demo-model", source_kind: "model_inferred" },
        }),
      ),
    );

    const forgotten = workbench.submitFactAction(ACTOR, {
      csrf_token: token,
      action: "forget",
      fact_id: toForget.fact_id,
      expected_revision: toForget.revision,
      expected_generation: toForget.generation,
    });
    line(
      "forget",
      [
        `state=${forgotten.fact.state}`,
        `deleted_local=${forgotten.deleted_local}`,
        `residues=${forgotten.residues.join(",")}`,
        `value_cleared=${forgotten.fact.value === "（内容已不可用）"}`,
      ].join(" "),
    );
    line(
      "forget_blocks_old",
      blockedCode(() =>
        services.facts.propose(ACTOR, {
          fact_id: toForget.fact_id,
          kind: "preference",
          value: "合成旧候选",
          source_trust: "inferred",
          source_revision: 2,
          generation: toForget.generation,
          source: { source_id: "demo-model", source_kind: "model_inferred" },
        }),
      ),
    );

    const after = workbench.getPage(ACTOR);
    line(
      "page_after",
      [
        `status=${after.status}`,
        `forms=${after.body.includes('action="/workbench/facts"')}`,
        `ended=${after.body.includes("（已结束）")}`,
      ].join(" "),
    );

    workbench.lockSession(ACTOR);
    line("lock", `status=${workbench.getPage(ACTOR).status}`);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  const code = isAppError(error) ? error.code : "internal_error";
  process.stderr.write(`next05_demo_failed: ${code}\n`);
  process.exitCode = 1;
});
