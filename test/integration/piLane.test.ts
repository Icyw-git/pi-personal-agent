import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ModelRuntime,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type FauxProviderHandle,
  type Model,
} from "@earendil-works/pi-ai/compat";
import { createHarness, type Harness } from "../support/harness.js";
import { PiLaneSessionFactory } from "../../src/adapters/pi/factory.js";
import { readAttachmentContent } from "../../src/application/mobileAgentAttachments.js";
import {
  createRuntimeServices,
  type AgentRuntimeServices,
} from "../../src/application/services.js";
import { AppError } from "../../src/contracts/errors.js";
import type { LaneSession } from "../../src/ports/laneRunner.js";
import { syntheticPdf } from "../support/pdfFixtures.js";

const CONTENT = [
  "合成课程报告",
  "kind: coursework",
  "due: 2026-11-20 09:00",
  "timezone: Asia/Shanghai",
  "next: 打开报告草稿",
  "project: 合成课程",
].join("\n");

const PRIVATE_CANARY = "CANARY-PRIVATE-8e2b";

interface Environment {
  readonly harness: Harness;
  readonly runtime: ModelRuntime;
  readonly cloud: FauxProviderHandle;
  readonly local: FauxProviderHandle;
  factory: PiLaneSessionFactory;
  services: AgentRuntimeServices;
  readonly openSessions: LaneSession[];
}

describe("R2 Pi lane end to end (faux provider)", () => {
  let env: Environment | undefined;

  async function setup(): Promise<Environment> {
    const harness = createHarness();
    const root = harness.root;
    const publicCwd = join(root, "public-cwd");
    const privateCwd = join(root, "private-cwd");
    const publicSessionDir = join(root, "public-sessions");
    mkdirSync(publicCwd, { recursive: true });
    mkdirSync(privateCwd, { recursive: true });
    mkdirSync(publicSessionDir, { recursive: true });
    mkdirSync(join(root, "public-agent"), { recursive: true });
    mkdirSync(join(root, "private-agent"), { recursive: true });

    const runtime = await ModelRuntime.create({
      authPath: join(root, "auth.json"),
      modelsPath: null,
      refreshOnCreate: false,
    });
    const cloud = fauxProvider({
      api: "faux-cloud",
      provider: "fake-cloud",
      models: [{ id: "fake-cloud-model" }],
    });
    const local = fauxProvider({
      api: "faux-local",
      provider: "fake-local",
      models: [{ id: "fake-local-model", input: ["text"] }],
    });
    runtime.registerNativeProvider(cloud.provider);
    runtime.registerNativeProvider(local.provider);

    const factory = new PiLaneSessionFactory({
      public: {
        profile_id: "public-profile",
        cwd: publicCwd,
        agent_dir: join(root, "public-agent"),
        session_dir: publicSessionDir,
        runtime,
        model: cloud.getModel() as unknown as Model<never>,
      },
      private: {
        profile_id: "private-profile",
        cwd: privateCwd,
        agent_dir: join(root, "private-agent"),
        runtime,
        model: local.getModel() as unknown as Model<never>,
        local_provider_id: "fake-local",
      },
    });
    const services = createRuntimeServices(
      {
        store: harness.store,
        clock: harness.clock,
        ids: harness.ids,
        logger: harness.logger,
        limits: harness.limits,
      },
      factory,
    );

    env = {
      harness,
      runtime,
      cloud,
      local,
      factory,
      services,
      openSessions: [],
    };
    return env;
  }

  afterEach(async () => {
    if (env === undefined) {
      return;
    }
    for (const session of env.openSessions) {
      await session.dispose();
    }
    await env.services.conversation.close();
    env.harness.cleanup();
    env = undefined;
  });

  it("keeps a PDF image request textual when the private model has no image input", async () => {
    const { factory, local, cloud, openSessions } = await setup();
    let renderCalls = 0;
    const session = await factory.openPrivate({ tools: [{
      name: "read_pdf_image",
      label: "查看 PDF",
      description: "查看合成附件中的一页。",
      parameters: { type: "object", properties: {} },
      execute: (_id, _args, signal, addImage) => readAttachmentContent(
        { name: "fixture.pdf", mime_type: "application/pdf", data: Buffer.from(syntheticPdf()).toString("base64") },
        { page: 3, pdf_mode: "image", offset: 0, section: 1 },
        { render_pdf_page: async () => { renderCalls++; throw new Error("unexpected rendering"); } },
        { signal, addImage },
      ),
    }] });
    openSessions.push(session);
    local.setResponses([
      fauxAssistantMessage([fauxToolCall("read_pdf_image", {})], { stopReason: "toolUse" }),
      (context) => {
        const result = context.messages.findLast((message) => message.role === "toolResult");
        expect(result?.content).toEqual([{ type: "text", text: expect.stringContaining('"status":"vision_unavailable"') }]);
        return fauxAssistantMessage("当前模型无法查看这页扫描件。");
      },
    ]);
    await session.prompt("查看附件的第三页。");
    expect(session.getCommittedText()).toBe("当前模型无法查看这页扫描件。");
    expect(renderCalls).toBe(0);
    expect(cloud.state.callCount).toBe(0);
  });

  it("private 摘要本地完成；投影进入新 public 会话；public 会话可恢复", async () => {
    const current = await setup();
    const { harness, cloud, local } = current;

    const captured = harness.services.inbox.capturePrivate(harness.actor, {
      request_id: "req-capture",
      content: CONTENT,
    });
    const triaged = harness.services.inbox.triage(harness.actor, {
      inbox_item_id: captured.inbox_item_id,
      expected_revision: captured.revision,
    });
    const candidate = triaged.candidate;
    if (candidate === undefined) {
      throw new Error("missing candidate");
    }
    const confirmed = harness.services.commitments.confirm(harness.actor, {
      commitment_id: candidate.commitment_id,
      expected_revision: candidate.revision,
    });

    local.setResponses([
      fauxAssistantMessage(`私密摘要：${PRIVATE_CANARY}`),
    ]);
    const privateRun = await current.services.conversation.submit(
      {
        request_id: "req-private",
        lane: "private",
        origin: "workbench",
        purpose: "semantic_summary",
        input: `总结 ${PRIVATE_CANARY}`,
      },
      { actor: harness.actor },
    );
    expect(privateRun.run.state).toBe("settled");
    expect(local.state.callCount).toBe(1);
    expect(cloud.state.callCount).toBe(0);
    expect(
      current.services.conversation.getPrivateRunText(harness.actor, "req-private")
        .text,
    ).toContain(PRIVATE_CANARY);

    const view = current.services.projections.prepare(harness.actor, {
      source_commitment_id: confirmed.commitment_id,
      field_policy: [{ field: "title", max_chars: 200 }],
      target_provider_id: "fake-cloud",
      expires_in_ms: 600_000,
    });
    current.services.projections.approve(harness.actor, {
      projection_id: view.grant.projection_id,
      expected_revision: 1,
    });
    cloud.setResponses([fauxAssistantMessage("已按投影回答")]);
    const consumed = await current.services.projections.consume(harness.actor, {
      projection_id: view.grant.projection_id,
      expected_revision: 1,
      target_provider_id: "fake-cloud",
    });
    current.openSessions.push(consumed.session);
    expect(consumed.session.diagnostics().lane).toBe("projection");
    expect(consumed.session.diagnostics().persisted).toBe(true);
    await consumed.session.prompt("处理这个投影");
    expect(consumed.session.getCommittedText()).toBe("已按投影回答");
    expect(local.state.callCount).toBe(1);
    await consumed.session.dispose();

    cloud.setResponses([fauxAssistantMessage("public greeting")]);
    const publicRun = await current.services.conversation.submit(
      {
        request_id: "req-public",
        lane: "public",
        origin: "workbench",
        purpose: "context_use",
        input: "hello public",
      },
      { actor: harness.actor },
    );
    expect(publicRun.run.state).toBe("settled");
    const publicSessionId = publicRun.run.session_ref;
    if (publicSessionId === undefined) {
      throw new Error("public run missing session ref");
    }
    expect(cloud.state.callCount).toBe(2);

    await current.services.conversation.close();

    const recoveredServices = createRuntimeServices(
      {
        store: harness.store,
        clock: harness.clock,
        ids: harness.ids,
        logger: harness.logger,
        limits: harness.limits,
      },
      current.factory,
    );
    cloud.setResponses([fauxAssistantMessage("recovered")]);
    const recovered = await recoveredServices.conversation.submit(
      {
        request_id: "req-public-2",
        lane: "public",
        origin: "workbench",
        purpose: "context_use",
        input: "continue",
        session_id: publicSessionId,
      },
      { actor: harness.actor },
    );
    expect(recovered.run.state).toBe("settled");
    expect(recovered.run.session_ref).toBe(publicSessionId);
    expect(cloud.state.callCount).toBe(3);
    const listed = await SessionManager.list(
      join(harness.root, "public-cwd"),
      join(harness.root, "public-sessions"),
    );
    expect(listed.some((entry) => entry.id === publicSessionId)).toBe(true);
    await recoveredServices.conversation.close();
  });

  it("本地失败返回 local_model_unavailable，保留人工处理且不上云", async () => {
    const current = await setup();
    const { harness, cloud, local } = current;

    local.setResponses([
      () => {
        throw new Error(`local down ${PRIVATE_CANARY}`);
      },
    ]);

    let failure: unknown;
    try {
      await current.services.conversation.submit(
        {
          request_id: "req-local-down",
          lane: "private",
          origin: "workbench",
          purpose: "semantic_summary",
          input: `处理 ${PRIVATE_CANARY}`,
        },
        { actor: harness.actor },
      );
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(AppError);
    expect((failure as AppError).code).toBe("local_model_unavailable");
    const status = current.services.conversation.getSafeRunStatus({
      request_id: "req-local-down",
    });
    expect(status.state).toBe("failed");
    expect(status.request_state).toBe("needs_review");
    expect(status.has_authoritative_text).toBe(false);
    expect(cloud.state.callCount).toBe(0);
    expect(JSON.stringify(status)).not.toContain(PRIVATE_CANARY);
    expect(harness.logLines.join("\n")).not.toContain(PRIVATE_CANARY);
    expect(harness.store.read((tx) => tx.countInboxItems())).toBe(0);
  });
});
