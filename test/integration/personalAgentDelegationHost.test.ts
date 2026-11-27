import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/compat";
import { expect, it, vi } from "vitest";
import { SUGGEST_AGENT_DELEGATION } from "../../src/application/privateDelegationAgentTools.js";
import { MOBILE_CSRF_HEADER } from "../../src/contracts/mobileHttp.js";
import { createPersonalAgentHost } from "../../src/entries/personalAgentHost.js";
import { delegationSnapshotSources } from "../../src/infrastructure/files/delegationSnapshotSource.js";
import type { AgentDelegationRunner } from "../../src/ports/agentDelegationRunner.js";

const ORIGIN = "https://workbench.example.test:8443";
const PEER = { node_id: "PERSONAL-AGENT-DELEGATION-PHONE", user_id: "7201" };

it("enables Codex delegation from the normal personal-agent host", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-agent-delegation-"));
  try {
    const snapshotRoot = join(root, "snapshot");
    const profileDirectory = join(root, "codex-profile");
    mkdirSync(snapshotRoot);
    mkdirSync(profileDirectory);
    writeFileSync(join(snapshotRoot, "report.ts"), [
      "const income = 150;",
      "const expense = -25;",
      "const balance = income + expense;",
    ].join("\n"));

    const publicRuntime = await ModelRuntime.create({
      authPath: join(root, "public-auth.json"), modelsPath: null, refreshOnCreate: false,
    });
    const privateRuntime = await ModelRuntime.create({
      authPath: join(root, "private-auth.json"), modelsPath: null, refreshOnCreate: false,
    });
    const cloud = fauxProvider({
      api: "faux-personal-cloud",
      provider: "personal-cloud",
      models: [{ id: "personal-cloud-model" }],
    });
    const local = fauxProvider({
      api: "faux-personal-local",
      provider: "personal-local",
      models: [{ id: "personal-local-model" }],
    });
    publicRuntime.registerNativeProvider(cloud.provider);
    privateRuntime.registerNativeProvider(local.provider);

    const snapshotId = "synthetic-report";
    const sources = delegationSnapshotSources(new Map([[snapshotId, snapshotRoot]]));
    const run = { session_ref: "synthetic-codex-thread", run_ref: "synthetic-codex-turn" };
    const runner = {
      executor: "codex",
      profile_id: "personal-codex",
      models: new Map([["codex-model", ["medium"]]]),
      start: vi.fn<AgentDelegationRunner["start"]>()
        .mockResolvedValueOnce(run)
        .mockResolvedValueOnce({ session_ref: run.session_ref, run_ref: "synthetic-codex-turn-2" }),
      lookup: vi.fn<AgentDelegationRunner["lookup"]>().mockImplementation(async (selectedRun) => ({
        state: "completed",
        run: selectedRun,
        answer: "余额为 125。",
        sources: [{ path: "report.ts", line: 3 }],
      })),
    } satisfies AgentDelegationRunner;

    local.setResponses([
      fauxAssistantMessage([
        fauxToolCall(SUGGEST_AGENT_DELEGATION, {
          executor: "codex",
          model: "codex-model",
          effort: "medium",
          snapshot_id: snapshotId,
          brief: "核对合成报表余额并引用计算行。",
          reason: "需要独立核对计算代码。",
        }, { id: "suggest-personal-codex" }),
      ], { stopReason: "toolUse" }),
      fauxAssistantMessage("已准备 Codex 委派，等待确认。"),
    ]);

    const config = {
      data_root: join(root, "data"),
      mobile: {
        origin: ORIGIN,
        rp_id: "workbench.example.test",
        bind_host: "100.70.1.10",
        port: 8443,
        cert_path: join(root, "unused-cert.pem"),
        key_path: join(root, "unused-key.pem"),
      },
      tailscale: {
        executable: join(root, "tailscale.exe"),
        peer: PEER,
        device_label: "Huawei phone",
      },
      codex_delegation: {
        executable: join(root, "codex.exe"),
        profile_directory: profileDirectory,
        working_directory: snapshotRoot,
        profile_id: "personal-codex",
        permission_profile: "personal-agent-read-only",
        snapshots: [{
          snapshot_id: snapshotId,
          snapshot_label: "合成报表",
          root: snapshotRoot,
          files: [{ path: "report.ts", lines: 3 }],
        }],
      },
      pi: {
        public: {
          profile_id: "personal-public",
          provider: "personal-cloud",
          model: "personal-cloud-model",
          cwd: join(root, "public-cwd"),
          agent_dir: join(root, "public-agent"),
          session_dir: join(root, "public-sessions"),
          auth_path: join(root, "public-auth.json"),
          models_path: null,
          tool_profile: "chat-only" as const,
        },
        private: {
          profile_id: "personal-private",
          provider: "personal-local",
          model: "personal-local-model",
          cwd: join(root, "private-cwd"),
          agent_dir: join(root, "private-agent"),
          auth_path: join(root, "private-auth.json"),
          models_path: null,
        },
      },
    };
    const host = await createPersonalAgentHost(config, {
      runtimes: { public: publicRuntime, private: privateRuntime },
      delegation: {
        runners: [runner],
        snapshots: [{
          snapshot_id: snapshotId,
          snapshot_label: "合成报表",
          files: sources.bindFiles(snapshotId, [{ path: "report.ts", lines: 3 }]),
        }],
        openSource: sources.openSource,
      },
    });
    try {
      const login = await host.handle(new Request(`${ORIGIN}/mobile/tailscale/session`, {
        method: "POST", headers: { origin: ORIGIN },
      }), PEER);
      expect(login.status).toBe(200);
      const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
      if (cookie === undefined) throw new Error("missing mobile session");
      const { csrf_token: csrf } = await login.json() as { csrf_token: string };
      const get = (path: string) => host.handle(new Request(`${ORIGIN}${path}`, {
        headers: { cookie },
      }), PEER);
      const post = (path: string, body: object) => host.handle(new Request(`${ORIGIN}${path}`, {
        method: "POST",
        headers: {
          cookie,
          origin: ORIGIN,
          "content-type": "application/json",
          [MOBILE_CSRF_HEADER]: csrf,
        },
        body: JSON.stringify(body),
      }), PEER);

      const requestId = "request_personal_codex_delegation";
      expect((await post("/mobile/agent", {
        request_id: requestId,
        input: "请让 Codex 核对合成报表余额并给出来源行。",
      })).status).toBe(200);
      expect(await (await get(`/mobile/agent/${requestId}/events`)).text())
        .toContain("已准备 Codex 委派");

      const requestPath = `/mobile/agent/${requestId}`;
      const proposal = await (await get(requestPath)).json() as {
        request: { delegations: { id: string; options: unknown[] }[] };
      };
      const delegation = proposal.request.delegations[0];
      expect(delegation?.options).toHaveLength(1);
      if (delegation === undefined) throw new Error("missing delegation proposal");

      const started = await post(`${requestPath}/delegation/start`, {
        id: delegation.id,
        selection: {
          executor: "codex",
          model: "codex-model",
          effort: "medium",
          session: { mode: "new" },
        },
      });
      expect(started.status).toBe(200);
      expect(await started.text()).toContain("执行中");
      expect(runner.start).toHaveBeenCalledExactlyOnceWith({
        delegation_id: delegation.id,
        brief: "核对合成报表余额并引用计算行。",
        snapshot_id: snapshotId,
        model: "codex-model",
        effort: "medium",
      });

      const completed = await post(`${requestPath}/delegation/reconcile`, { id: delegation.id });
      expect(completed.status).toBe(200);
      expect(await completed.text()).toContain("余额为 125");
      expect(runner.lookup).toHaveBeenCalledOnce();

      const page = await (await get(`${requestPath}/page`)).text();
      expect(page).toContain("余额为 125");
      expect(page).toContain("report.ts · 第 3 行");
      expect(page).not.toContain(run.session_ref);
      expect(page).not.toContain(run.run_ref);

      local.setResponses([
        fauxAssistantMessage([
          fauxToolCall(SUGGEST_AGENT_DELEGATION, {
            executor: "codex",
            model: "codex-model",
            effort: "medium",
            snapshot_id: snapshotId,
            brief: "沿用上一轮 Codex 会话核对反向差额。",
            reason: "需要同一会话中的上一轮结果。",
          }, { id: "suggest-personal-codex-resume" }),
        ], { stopReason: "toolUse" }),
        fauxAssistantMessage("已准备续用 Codex 委派，等待确认。"),
      ]);
      const continuationId = "request_personal_codex_delegation_resume";
      expect((await post("/mobile/agent", {
        request_id: continuationId,
        input: "继续用刚才的 Codex 会话核对支出减收入。",
      })).status).toBe(200);
      expect(await (await get(`/mobile/agent/${continuationId}/events`)).text())
        .toContain("已准备续用 Codex 委派");
      const continuation = await (await get(`/mobile/agent/${continuationId}`)).json() as {
        request: {
          delegations: {
            id: string;
            options: { sessions: { id: string }[] }[];
          }[];
        };
      };
      const resumedDelegation = continuation.request.delegations[0];
      expect(resumedDelegation?.options[0]?.sessions[0]?.id).toBe(delegation.id);
      if (resumedDelegation === undefined) throw new Error("missing resumed delegation proposal");
      const resumed = await post(`/mobile/agent/${continuationId}/delegation/start`, {
        id: resumedDelegation.id,
        selection: {
          executor: "codex",
          model: "codex-model",
          effort: "medium",
          session: { mode: "resume", delegation_id: delegation.id },
        },
      });
      expect(resumed.status).toBe(200);
      expect(runner.start).toHaveBeenLastCalledWith(expect.objectContaining({ session_ref: run.session_ref }));
      expect((await post(`/mobile/agent/${continuationId}/delegation/reconcile`, {
        id: resumedDelegation.id,
      })).status).toBe(200);

      expect(host.delegationSummary()).toEqual([
        { state: "completed", executor: "codex", session_mode: "new", source_count: 1 },
        { state: "completed", executor: "codex", session_mode: "resume", reused_session: true, source_count: 1 },
      ]);
    } finally {
      await host.close();
    }
    expect(host.delegationSummary()).toEqual([
      { state: "completed", executor: "codex", session_mode: "new", source_count: 1 },
      { state: "completed", executor: "codex", session_mode: "resume", reused_session: true, source_count: 1 },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
