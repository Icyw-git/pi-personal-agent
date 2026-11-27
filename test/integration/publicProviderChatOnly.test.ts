import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, type Model } from "@earendil-works/pi-ai/compat";
import { expect, it } from "vitest";
import {
  createExplicitModelRuntime,
  PiLaneSessionFactory,
} from "../../src/adapters/pi/factory.js";
import { PublicProviderReadinessService } from "../../src/application/publicProviderReadiness.js";
import type { LaneSession } from "../../src/ports/laneRunner.js";
import { createHarness } from "../support/harness.js";

function lanePaths(root: string) {
  const cwd = join(root, "cwd");
  const agent_dir = join(root, "agent");
  const session_dir = join(root, "sessions");
  for (const directory of [cwd, agent_dir, session_dir]) {
    mkdirSync(directory, { recursive: true });
  }
  const auth_path = join(root, "auth.json");
  const models_path = join(root, "models.json");
  writeFileSync(auth_path, "{}", "utf8");
  writeFileSync(models_path, '{"providers":{}}', "utf8");
  return { cwd, agent_dir, session_dir, auth_path, models_path };
}

it("NEXT-12 exercises an explicit chat-only declaration through a faux public Pi session", async () => {
  const h = createHarness();
  const sessions: LaneSession[] = [];
  try {
    const publicPaths = lanePaths(join(h.root, "public-config"));
    const privatePaths = lanePaths(join(h.root, "private-config"));
    const declaration = {
      profile_id: "synthetic-public-chat",
      provider: "faux-public-chat",
      model_id: "faux-chat-model",
      auth_path: publicPaths.auth_path,
      models_path: publicPaths.models_path,
      tool_profile: "chat-only",
    };
    const readiness = new PublicProviderReadinessService(h.deps, [declaration]).inspect(h.actor);
    const [profile] = readiness.profiles;
    expect(profile).toMatchObject({
      status: "ready", tools: [], credential_access: "none", real_execution: "not_run",
    });
    expect(JSON.stringify(readiness)).not.toContain("public-config");

    const publicProvider = fauxProvider({
      api: "next12-faux-public", provider: declaration.provider,
      models: [{ id: declaration.model_id }],
    });
    const privateProvider = fauxProvider({
      api: "next12-faux-private", provider: "faux-private-chat",
      models: [{ id: "faux-private-model" }],
    });
    const publicRuntime = await createExplicitModelRuntime(declaration);
    const privateRuntime = await createExplicitModelRuntime(privatePaths);
    publicRuntime.registerNativeProvider(publicProvider.provider);
    privateRuntime.registerNativeProvider(privateProvider.provider);
    const factory = new PiLaneSessionFactory({
      public: {
        ...publicPaths,
        profile_id: declaration.profile_id,
        runtime: publicRuntime,
        model: publicProvider.getModel() as unknown as Model<never>,
      },
      private: {
        ...privatePaths,
        profile_id: "synthetic-private-chat",
        runtime: privateRuntime,
        model: privateProvider.getModel() as unknown as Model<never>,
        local_provider_id: "faux-private-chat",
      },
    });
    const publicSession = await factory.openPublic({});
    sessions.push(publicSession);
    const privateSession = await factory.openPrivate();
    sessions.push(privateSession);
    expect(publicSession.diagnostics()).toMatchObject({
      lane: "public",
      provider_id: declaration.provider,
      model_id: declaration.model_id,
      tool_names: profile?.tools,
    });
    expect(privateSession.diagnostics()).toMatchObject({
      lane: "private", persisted: false, tool_names: [],
    });
    expect(publicProvider.state.callCount).toBe(0);
    publicProvider.setResponses([fauxAssistantMessage("合成 public 对话回执")]);
    await publicSession.prompt("合成 public 测试");
    expect(publicSession.getCommittedText()).toBe("合成 public 对话回执");
    expect(publicProvider.state.callCount).toBe(1);
    expect(privateProvider.state.callCount).toBe(0);
  } finally {
    try {
      for (const session of sessions) await session.dispose();
    } finally {
      h.cleanup();
    }
  }
});
