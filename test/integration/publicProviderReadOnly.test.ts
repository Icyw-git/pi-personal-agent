import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

const IN_SCOPE = "NEXT12 needle: approved synthetic workspace text";
const OUTSIDE = "NEXT12 needle: excluded synthetic workspace text";

const aliases = vi.hoisted(() => new Map<string, string>());
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    realpath(path: Parameters<typeof fs.realpath>[0], options?: Parameters<typeof fs.realpath>[1]) {
      const target = typeof path === "string" ? aliases.get(path) : undefined;
      return fs.realpath(target ?? path, options);
    },
  };
});

it("NEXT-12 exposes only scoped read and search to a faux public Pi session", async () => {
  const h = createHarness();
  const sessions: LaneSession[] = [];
  try {
    const workspaceRoot = join(h.root, "approved");
    const outsideRoot = join(h.root, "excluded");
    const cwd = join(h.root, "public-cwd");
    const publicAgent = join(h.root, "public-agent");
    const privateAgent = join(h.root, "private-agent");
    for (const directory of [join(workspaceRoot, "docs"), outsideRoot, cwd, publicAgent, privateAgent]) {
      mkdirSync(directory, { recursive: true });
    }
    const notes = join(workspaceRoot, "docs", "notes.txt");
    const outside = join(outsideRoot, "other.txt");
    writeFileSync(notes, IN_SCOPE, "utf8");
    writeFileSync(outside, OUTSIDE, "utf8");
    // The managed Windows test environment does not permit directory links.
    aliases.set(join(workspaceRoot, "linked"), outsideRoot);
    aliases.set(join(workspaceRoot, "linked", "other.txt"), outside);

    const declaration = {
      profile_id: "synthetic-public-read",
      provider: "faux-public-read",
      model_id: "faux-read-model",
      auth_path: join(publicAgent, "auth.json"),
      models_path: join(publicAgent, "models.json"),
      tool_profile: "read-only" as const,
      workspace_root: workspaceRoot,
    };
    writeFileSync(declaration.auth_path, "{}", "utf8");
    writeFileSync(declaration.models_path, '{"providers":{}}', "utf8");
    const [readiness] = new PublicProviderReadinessService(h.deps, [declaration]).inspect(h.actor).profiles;
    expect(readiness).toMatchObject({ status: "ready", tools: ["read", "search"] });

    const publicProvider = fauxProvider({
      api: "next12-faux-read-public", provider: declaration.provider, models: [{ id: declaration.model_id }],
    });
    const privateProvider = fauxProvider({
      api: "next12-faux-read-private", provider: "faux-private-read", models: [{ id: "faux-private-model" }],
    });
    const publicRuntime = await createExplicitModelRuntime(declaration);
    const privateRuntime = await createExplicitModelRuntime({
      auth_path: join(privateAgent, "auth.json"), models_path: null,
    });
    publicRuntime.registerNativeProvider(publicProvider.provider);
    privateRuntime.registerNativeProvider(privateProvider.provider);
    const factory = new PiLaneSessionFactory({
      public: {
        ...declaration,
        cwd,
        agent_dir: publicAgent,
        session_dir: join(h.root, "public-sessions"),
        runtime: publicRuntime,
        model: publicProvider.getModel() as unknown as Model<never>,
      },
      private: {
        profile_id: "synthetic-private-read",
        cwd: privateAgent,
        agent_dir: privateAgent,
        runtime: privateRuntime,
        model: privateProvider.getModel() as unknown as Model<never>,
        local_provider_id: "faux-private-read",
      },
    });
    const session = await factory.openPublic({});
    sessions.push(session);
    const privateSession = await factory.openPrivate();
    sessions.push(privateSession);
    expect(session.diagnostics().tool_names).toEqual(readiness?.tools);
    expect(privateSession.diagnostics()).toMatchObject({ persisted: false, tool_names: [] });

    const results = new Map<string, { readonly text: string; readonly error: boolean }>();
    publicProvider.setResponses([
      fauxAssistantMessage([
        fauxToolCall("read", { path: "docs/notes.txt" }, { id: "read-inside" }),
        fauxToolCall("search", { query: "NEXT12 needle" }, { id: "search-inside" }),
        fauxToolCall("read", { path: outside }, { id: "read-outside" }),
        fauxToolCall("search", { path: "../excluded", query: "NEXT12 needle" }, { id: "search-outside" }),
        fauxToolCall("read", { path: "linked/other.txt" }, { id: "read-linked" }),
        fauxToolCall("search", { path: "linked", query: "NEXT12 needle" }, { id: "search-linked" }),
      ], { stopReason: "toolUse" }),
      (context) => {
        for (const message of context.messages) {
          if (message.role !== "toolResult") continue;
          const text = message.content.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n");
          results.set(message.toolCallId, { text, error: message.isError });
        }
        return fauxAssistantMessage("合成工作区验证完成");
      },
    ]);
    await session.prompt("在合成工作区验证读取和搜索");
    expect(session.getCommittedText()).toBe("合成工作区验证完成");
    expect(results.get("read-inside")).toEqual({ text: IN_SCOPE, error: false });
    expect(results.get("search-inside")).toEqual({
      text: `${join("docs", "notes.txt")}:1: ${IN_SCOPE}`,
      error: false,
    });
    for (const id of ["read-outside", "search-outside", "read-linked", "search-linked"]) {
      expect(results.get(id)).toMatchObject({
        error: true, text: expect.stringContaining("outside the approved workspace"),
      });
    }
    expect(JSON.stringify([...results])).not.toContain(OUTSIDE);
    expect(readFileSync(notes, "utf8")).toBe(IN_SCOPE);
    expect(readFileSync(outside, "utf8")).toBe(OUTSIDE);
    expect(publicProvider.state.callCount).toBe(2);
    expect(privateProvider.state.callCount).toBe(0);
  } finally {
    aliases.clear();
    try {
      for (const session of sessions) await session.dispose();
    } finally {
      h.cleanup();
    }
  }
});
