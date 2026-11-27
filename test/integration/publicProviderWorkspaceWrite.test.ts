import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type Model,
} from "@earendil-works/pi-ai/compat";
import { expect, it, vi } from "vitest";
import { createExplicitModelRuntime, PiLaneSessionFactory } from "../../src/adapters/pi/factory.js";
import { PublicProviderReadinessService } from "../../src/application/publicProviderReadiness.js";
import type { LaneSession } from "../../src/ports/laneRunner.js";
import { createHarness } from "../support/harness.js";

const fsFixture = vi.hoisted(() => ({
  resolvedDirectories: new Map<string, string>(),
  failedRenames: new Set<string>(),
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    realpath(path: Parameters<typeof fs.realpath>[0], options?: Parameters<typeof fs.realpath>[1]) {
      const target = typeof path === "string" ? fsFixture.resolvedDirectories.get(path) : undefined;
      return fs.realpath(target ?? path, options);
    },
    async rename(from: string, to: string) {
      if (fsFixture.failedRenames.has(to)) throw new Error("Synthetic final write failure");
      await fs.rename(from, to);
    },
  };
});

it("NEXT-12 exposes read, search and scoped writes through a faux Pi session", async () => {
  const h = createHarness();
  const sessions: LaneSession[] = [];
  try {
    const workspace = join(h.root, "approved");
    const docs = join(workspace, "docs");
    const outside = join(h.root, "excluded");
    const publicAgent = join(h.root, "public-agent");
    const privateAgent = join(h.root, "private-agent");
    for (const path of [docs, outside, publicAgent, privateAgent]) mkdirSync(path, { recursive: true });

    const existing = join(docs, "existing.txt");
    const unchanged = join(docs, "unchanged.txt");
    const outsideFile = join(outside, "outside.txt");
    const oldText = "Original synthetic text, longer than its replacement.";
    const newText = "合成标记：新建";
    const replacement = "合成标记：替换";
    writeFileSync(existing, oldText, "utf8");
    writeFileSync(unchanged, oldText, "utf8");
    writeFileSync(outsideFile, "outside synthetic sentinel", "utf8");
    fsFixture.resolvedDirectories.set(join(workspace, "linked"), outside);
    fsFixture.failedRenames.add(unchanged);

    const declaration = {
      profile_id: "synthetic-workspace-write",
      provider: "faux-workspace-write",
      model_id: "faux-workspace-write-model",
      auth_path: join(publicAgent, "auth.json"),
      models_path: join(publicAgent, "models.json"),
      tool_profile: "workspace-write" as const,
      workspace_root: workspace,
    };
    writeFileSync(declaration.auth_path, "{}", "utf8");
    writeFileSync(declaration.models_path, '{"providers":{}}', "utf8");
    const [readiness] = new PublicProviderReadinessService(h.deps, [declaration]).inspect(h.actor).profiles;
    expect(readiness).toMatchObject({ status: "ready", tools: ["read", "search", "write"] });

    const publicProvider = fauxProvider({
      api: "next12-faux-write-public", provider: declaration.provider, models: [{ id: declaration.model_id }],
    });
    const privateProvider = fauxProvider({
      api: "next12-faux-write-private", provider: "faux-private-write-test", models: [{ id: "faux-private-model" }],
    });
    const runtime = await createExplicitModelRuntime(declaration);
    const privateRuntime = await createExplicitModelRuntime({
      auth_path: join(privateAgent, "auth.json"), models_path: null,
    });
    runtime.registerNativeProvider(publicProvider.provider);
    privateRuntime.registerNativeProvider(privateProvider.provider);
    const factory = new PiLaneSessionFactory({
      public: {
        ...declaration,
        cwd: publicAgent,
        agent_dir: publicAgent,
        session_dir: join(h.root, "public-sessions"),
        runtime,
        model: publicProvider.getModel() as unknown as Model<never>,
      },
      private: {
        profile_id: "synthetic-private-write-test",
        cwd: privateAgent,
        agent_dir: privateAgent,
        runtime: privateRuntime,
        model: privateProvider.getModel() as unknown as Model<never>,
        local_provider_id: "faux-private-write-test",
      },
    });
    const session = await factory.openPublic({});
    sessions.push(session);
    const privateSession = await factory.openPrivate();
    sessions.push(privateSession);
    expect(session.diagnostics().tool_names).toEqual(readiness?.tools);
    expect(privateSession.diagnostics().tool_names).toEqual([]);

    const results = new Map<string, { readonly text: string; readonly error: boolean }>();
    publicProvider.setResponses([
      fauxAssistantMessage([
        fauxToolCall("write", { path: "docs/new.txt", content: newText }, { id: "create-inside" }),
        fauxToolCall("write", { path: "docs/existing.txt", content: replacement }, { id: "replace-inside" }),
        fauxToolCall("write", { path: outsideFile, content: "denied" }, { id: "replace-outside" }),
        fauxToolCall("write", { path: "../excluded/new.txt", content: "denied" }, { id: "create-outside" }),
        fauxToolCall("write", { path: "linked/new.txt", content: "denied" }, { id: "linked-outside" }),
        fauxToolCall("write", { path: "docs/unchanged.txt", content: "fail at rename" }, { id: "failed-write" }),
      ], { stopReason: "toolUse" }),
      fauxAssistantMessage([
        fauxToolCall("read", { path: "docs/existing.txt" }, { id: "read-replacement" }),
        fauxToolCall("search", { path: "docs", query: newText }, { id: "find-created" }),
      ], { stopReason: "toolUse" }),
      (context) => {
        for (const message of context.messages) {
          if (message.role !== "toolResult") continue;
          const text = message.content.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n");
          results.set(message.toolCallId, { text, error: message.isError });
        }
        return fauxAssistantMessage("合成写入验证完成");
      },
    ]);
    await session.prompt("验证合成工作区内的写入和读取");
    expect(session.getCommittedText()).toBe("合成写入验证完成");
    for (const id of ["create-inside", "replace-inside"]) {
      expect(results.get(id)).toMatchObject({ error: false, text: expect.stringContaining("Wrote") });
    }
    for (const id of ["replace-outside", "create-outside", "linked-outside"]) {
      expect(results.get(id)).toMatchObject({
        error: true, text: expect.stringContaining("outside the approved workspace"),
      });
    }
    expect(results.get("failed-write")).toMatchObject({ error: true });
    expect(results.get("read-replacement")).toEqual({ error: false, text: replacement });
    expect(results.get("find-created")).toEqual({ error: false, text: `${join("docs", "new.txt")}:1: ${newText}` });
    expect(readFileSync(existing, "utf8")).toBe(replacement);
    expect(readFileSync(join(docs, "new.txt"), "utf8")).toBe(newText);
    expect(readFileSync(unchanged, "utf8")).toBe(oldText);
    expect(readFileSync(outsideFile, "utf8")).toBe("outside synthetic sentinel");
    expect(existsSync(join(outside, "new.txt"))).toBe(false);
    expect(readdirSync(docs).sort()).toEqual(["existing.txt", "new.txt", "unchanged.txt"]);
    expect(privateProvider.state.callCount).toBe(0);
  } finally {
    fsFixture.resolvedDirectories.clear();
    fsFixture.failedRenames.clear();
    try {
      for (const session of sessions) await session.dispose();
    } finally {
      h.cleanup();
    }
  }
});
