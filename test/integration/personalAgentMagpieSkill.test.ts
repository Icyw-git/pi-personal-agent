import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { PersonalAgentHost } from "../../src/entries/personalAgentHost.js";

it("mounts one reviewed Magpie Skill and honors changes and removal at host startup", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-personal-magpie-skill-"));
  const sourceDir = join(root, "magpie-project", ".agents", "skills", "meeting-notes");
  const path = join(sourceDir, "SKILL.md");
  const origin = "https://workbench.example.test:8443";
  const peer = { node_id: "SYNTHETIC-SKILL-PHONE", user_id: "7201" };
  const tool = "read_private_skill_file";
  const markdown = (marker: string) => `---\nname: meeting-notes\ndescription: Organize reviewed meeting notes.\n---\n\n${marker}\n`;
  const original = markdown("CANARY-REVIEW-A");
  const revision = markdown("CANARY-REVIEW-B");
  const hosts: PersonalAgentHost[] = [];
  try {
    vi.stubEnv("PI_CODING_AGENT_DIR", join(root, "unused-desktop-pi"));
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("unexpected network request")));
    const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
    const { fauxAssistantMessage, fauxProvider, fauxToolCall } = await import("@earendil-works/pi-ai/compat");
    const { createPersonalAgentHost } = await import("../../src/entries/personalAgentHost.js");
    const { describePrivateSkillFile } = await import("../../src/entries/personalAgentSkillFiles.js");
    const { MOBILE_CSRF_HEADER } = await import("../../src/contracts/mobileHttp.js");
    const entry = (version: string) => describePrivateSkillFile([
      path, "skill.meeting-notes", version, "整理已核对的会议记录",
    ]);
    const publicRuntime = await ModelRuntime.create({ authPath: join(root, "public-auth.json"), modelsPath: null, refreshOnCreate: false });
    const privateRuntime = await ModelRuntime.create({ authPath: join(root, "private-auth.json"), modelsPath: null, refreshOnCreate: false });
    const cloud = fauxProvider({ api: "faux-skill-cloud", provider: "fake-cloud", models: [{ id: "fake-cloud-model" }] });
    const local = fauxProvider({ api: "faux-skill-local", provider: "fake-local", models: [{ id: "fake-local-model" }] });
    publicRuntime.registerNativeProvider(cloud.provider);
    privateRuntime.registerNativeProvider(local.provider);
    const profile = (id: string, provider: string, model: string) => ({
      profile_id: id, provider, model, cwd: join(root, `${id}-cwd`), agent_dir: join(root, `${id}-agent`),
      auth_path: join(root, `${id}-auth.json`), models_path: null,
    });
    const config = {
      data_root: join(root, "data"),
      mobile: { origin, rp_id: "workbench.example.test", bind_host: "100.70.1.10", port: 8443, cert_path: join(root, "unused.pem"), key_path: join(root, "unused.key") },
      tailscale: { executable: join(root, "unused-tailscale.exe"), peer },
      pi: {
        public: { ...profile("public", "fake-cloud", "fake-cloud-model"), session_dir: join(root, "public-sessions") },
        private: profile("private", "fake-local", "fake-local-model"),
      },
    };
    const options = { runtimes: { public: publicRuntime, private: privateRuntime } };
    async function start(input: unknown): Promise<PersonalAgentHost> {
      const host = await createPersonalAgentHost(input, options);
      hosts.push(host);
      return host;
    }

    async function ask(host: PersonalAgentHost, requestId: string) {
      const send = (url: string, init?: RequestInit) => host.handle(new Request(origin + url, init), peer);
      const login = await send("/mobile/tailscale/session", { method: "POST", headers: { origin } });
      expect(login.status).toBe(200);
      const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
      if (cookie === undefined) throw new Error("missing synthetic phone session");
      const home = await send("/mobile", { headers: { cookie } });
      const csrf = (await home.text()).match(/name="pi-csrf" content="([^"]+)"/u)?.[1];
      if (csrf === undefined) throw new Error("missing CSRF token");
      const submitted = await send("/mobile/agent", {
        method: "POST", headers: { origin, cookie, "content-type": "application/json", [MOBILE_CSRF_HEADER]: csrf },
        body: JSON.stringify({ request_id: requestId, input: "按我已启用的 Skill 整理合成会议记录。" }),
      });
      expect(submitted.status).toBe(200);
      await expect.poll(async () => (await send(`/mobile/agent/${requestId}`, { headers: { cookie } })).json())
        .toMatchObject({ request: { state: "settled", response: "合成任务完成。" } });
    }

    function expectSkill(version: string, marker: string): void {
      const location = `pi-private-skill:/skill.meeting-notes/${version}/SKILL.md`;
      local.setResponses([
        (context) => {
          const serialized = JSON.stringify(context);
          expect(serialized).toContain(location);
          expect(serialized).not.toMatch(/magpie-project|CANARY-REVIEW|UNLISTED-FILE/u);
          return fauxAssistantMessage(fauxToolCall(tool, { path: location }), { stopReason: "toolUse" });
        },
        (context) => {
          expect(JSON.stringify(context.messages.at(-1))).toContain(marker);
          return fauxAssistantMessage("合成任务完成。");
        },
      ]);
    }

    mkdirSync(sourceDir, { recursive: true });
    writeFileSync(path, original);
    writeFileSync(join(sourceDir, "unlisted.txt"), "UNLISTED-FILE");
    const originalEntry = entry("1.0.0");
    expect(originalEntry).toEqual({
      resource_id: "skill.meeting-notes", version: "1.0.0", purpose: "整理已核对的会议记录",
      path, byte_length: Buffer.byteLength(original, "utf8"),
      digest_sha256: createHash("sha256").update(original).digest("hex"),
    });
    expect(() => describePrivateSkillFile([join(sourceDir, "unlisted.txt"), "skill.meeting-notes", "1.0.0", "整理会议记录"]))
      .toThrowError(expect.objectContaining({ code: "invalid_request" }));
    expect(existsSync(config.data_root)).toBe(false);
    const firstConfig = { ...config, private_skill_files: [originalEntry] };
    writeFileSync(path, revision);
    await expect(createPersonalAgentHost(firstConfig, options)).rejects.toMatchObject({ code: "precondition_failed" });
    expect(existsSync(config.data_root)).toBe(false);
    expect(local.state.callCount).toBe(0);

    writeFileSync(path, original);
    const first = await start(firstConfig);
    expectSkill("1.0.0", "CANARY-REVIEW-A");
    await ask(first, "request_magpie_skill_original");
    writeFileSync(path, revision);
    expectSkill("1.0.0", "CANARY-REVIEW-A");
    await ask(first, "request_magpie_skill_still_pinned");
    await hosts.pop()?.close();

    const second = await start({ ...config, private_skill_files: [entry("1.1.0")] });
    expectSkill("1.1.0", "CANARY-REVIEW-B");
    await ask(second, "request_magpie_skill_updated");
    await hosts.pop()?.close();

    const disabled = await start(config);
    local.setResponses([(context) => {
      expect(JSON.stringify(context)).not.toMatch(/read_private_skill_file|meeting-notes|CANARY-REVIEW/u);
      return fauxAssistantMessage("合成任务完成。");
    }]);
    await ask(disabled, "request_magpie_skill_disabled");
    expect(cloud.state.callCount).toBe(0);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  } finally {
    for (const host of hosts.reverse()) await host.close();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(root, { recursive: true, force: true });
  }
});
