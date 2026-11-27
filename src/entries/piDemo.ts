/**
 * R2 Pi lane 合成演示。
 *
 * 使用真实 Pi SDK 与 faux provider，在系统临时目录内运行：
 * private 摘要只走本地 provider，projection 进入新 public 会话，
 * public 请求走 cloud provider。只打印步骤、状态和计数，不打印正文。
 */

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ModelRuntime,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import {
  fauxAssistantMessage,
  fauxProvider,
  type FauxProviderHandle,
  type Model,
} from "@earendil-works/pi-ai/compat";
import { createServices, createRuntimeServices } from "../application/services.js";
import {
  DEFAULT_STORE_LIMITS,
  type LocalWorkbenchActor,
} from "../contracts/common.js";
import { isAppError } from "../contracts/errors.js";
import { PiLaneSessionFactory } from "../adapters/pi/factory.js";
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

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-pi-demo-"));
  const publicCwd = join(root, "public-cwd");
  const privateCwd = join(root, "private-cwd");
  const publicSessionDir = join(root, "public-sessions");
  mkdirSync(publicCwd, { recursive: true });
  mkdirSync(privateCwd, { recursive: true });
  mkdirSync(publicSessionDir, { recursive: true });
  mkdirSync(join(root, "public-agent"), { recursive: true });
  mkdirSync(join(root, "private-agent"), { recursive: true });

  const logger = new JsonLineSafeLogger({
    sink: (value) => process.stdout.write(`${value}\n`),
  });
  const clock = new SystemClock();
  const store = openPrivateDomainStore({ dataRoot: root, clock, logger });
  let cloud: FauxProviderHandle | undefined;
  let local: FauxProviderHandle | undefined;
  let conversation: ReturnType<typeof createRuntimeServices>["conversation"] | undefined;

  try {
    const runtime = await ModelRuntime.create({
      authPath: join(root, "auth.json"),
      modelsPath: null,
      refreshOnCreate: false,
    });
    cloud = fauxProvider({
      api: "faux-cloud",
      provider: "demo-cloud",
      models: [{ id: "demo-cloud-model" }],
    });
    local = fauxProvider({
      api: "faux-local",
      provider: "demo-local",
      models: [{ id: "demo-local-model" }],
    });
    runtime.registerNativeProvider(cloud.provider);
    runtime.registerNativeProvider(local.provider);

    const factory = new PiLaneSessionFactory({
      public: {
        profile_id: "demo-public-profile",
        cwd: publicCwd,
        agent_dir: join(root, "public-agent"),
        session_dir: publicSessionDir,
        runtime,
        model: cloud.getModel() as unknown as Model<never>,
      },
      private: {
        profile_id: "demo-private-profile",
        cwd: privateCwd,
        agent_dir: join(root, "private-agent"),
        runtime,
        model: local.getModel() as unknown as Model<never>,
        local_provider_id: "demo-local",
      },
    });

    const ids = new CryptoIdGenerator();
    const baseServices = createServices({
      store,
      clock,
      ids,
      logger,
      limits: DEFAULT_STORE_LIMITS,
    });
    const runtimeServices = createRuntimeServices(
      {
        store,
        clock,
        ids,
        logger,
        limits: DEFAULT_STORE_LIMITS,
      },
      factory,
    );
    conversation = runtimeServices.conversation;

    const captured = baseServices.inbox.capturePrivate(ACTOR, {
      request_id: "demo-capture-1",
      content: [
        "合成演示：提交课程报告",
        "kind: coursework",
        "due: 2026-11-20 09:00",
        "timezone: Asia/Shanghai",
        "next: 打开报告草稿",
        "project: 合成课程",
      ].join("\n"),
    });
    const triaged = baseServices.inbox.triage(ACTOR, {
      inbox_item_id: captured.inbox_item_id,
      expected_revision: captured.revision,
    });
    if (triaged.candidate === undefined) {
      throw new Error("demo candidate missing");
    }
    const confirmed = baseServices.commitments.confirm(ACTOR, {
      commitment_id: triaged.candidate.commitment_id,
      expected_revision: triaged.candidate.revision,
    });
    line("domain", `confirmed=${confirmed.state}`);

    local.setResponses([fauxAssistantMessage("合成私密摘要")]);
    const privateRun = await runtimeServices.conversation.submit(
      {
        request_id: "demo-private-1",
        lane: "private",
        origin: "workbench",
        purpose: "semantic_summary",
        input: "合成私密输入：整理今天的合成课程报告",
      },
      { actor: ACTOR },
    );
    const privateStatus = runtimeServices.conversation.getSafeRunStatus({
      request_id: "demo-private-1",
    });
    line(
      "private",
      `${privateRun.run.state} local=${local.state.callCount} cloud=${cloud.state.callCount} text=${privateStatus.has_authoritative_text}`,
    );

    const view = runtimeServices.projections.prepare(ACTOR, {
      source_commitment_id: confirmed.commitment_id,
      field_policy: [
        { field: "title", max_chars: 200 },
        { field: "next_action", max_chars: 200 },
      ],
      target_provider_id: "demo-cloud",
      expires_in_ms: 600_000,
    });
    const prepared = runtimeServices.projections.getSafeStatus({
      projection_id: view.grant.projection_id,
    });
    line(
      "projection_prepare",
      `state=${prepared.state} fields=${prepared.field_count} sources=${prepared.source_count}`,
    );

    runtimeServices.projections.approve(ACTOR, {
      projection_id: view.grant.projection_id,
      expected_revision: 1,
    });
    cloud.setResponses([fauxAssistantMessage("合成公共回答")]);
    const consumed = await runtimeServices.projections.consume(ACTOR, {
      projection_id: view.grant.projection_id,
      expected_revision: 1,
      target_provider_id: "demo-cloud",
    });
    await consumed.session.prompt("仅根据批准投影回答");
    line(
      "projection_consume",
      `state=${consumed.grant.state} lane=${consumed.session.diagnostics().lane} persisted=${consumed.session.diagnostics().persisted}`,
    );
    await consumed.session.dispose();

    cloud.setResponses([fauxAssistantMessage("合成 public 回答")]);
    const publicRun = await runtimeServices.conversation.submit(
      {
        request_id: "demo-public-1",
        lane: "public",
        origin: "workbench",
        purpose: "context_use",
        input: "合成 public 请求",
      },
      { actor: ACTOR },
    );
    const listed = await SessionManager.list(publicCwd, publicSessionDir);
    line(
      "public",
      `${publicRun.run.state} cloud=${cloud.state.callCount} sessions=${listed.length}`,
    );

    local.setResponses([
      () => {
        throw new Error("synthetic local failure");
      },
    ]);
    try {
      await runtimeServices.conversation.submit(
        {
          request_id: "demo-private-fail",
          lane: "private",
          origin: "workbench",
          purpose: "semantic_summary",
          input: "合成失败场景",
        },
        { actor: ACTOR },
      );
      line("local_failure", "unexpected success");
    } catch (error) {
      line(
        "local_failure",
        `${isAppError(error) ? error.code : "internal_error"} cloud=${cloud.state.callCount}`,
      );
    }
  } finally {
    await conversation?.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  const code = isAppError(error) ? error.code : "internal_error";
  process.stderr.write(`pi_demo_failed: ${code}\n`);
  process.exitCode = 1;
});
