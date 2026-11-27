import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { inspectConfiguredResourceInventory } from "../../src/entries/personalAgentHost.js";

const ORIGIN = "https://workbench.example.test:8443";
const PEER = { node_id: "SYNTHETIC-INVENTORY-PHONE", user_id: "7201" };

function config(root: string, projectFile?: string) {
  return {
    data_root: join(root, "data"),
    mobile: {
      origin: ORIGIN,
      rp_id: "workbench.example.test",
      bind_host: "100.70.1.10",
      port: 8443,
      cert_path: join(root, "unused.pem"),
      key_path: join(root, "unused.key"),
    },
    tailscale: { executable: join(root, "unused-tailscale.exe"), peer: PEER },
    public_quota: {
      gateway_origin: "https://magpie.example.test",
      provider: "public-route",
    },
    public_mcp: [{
      resource_id: "docs.public",
      version: "1.0.0",
      protocol_version: "2025-06-18",
      project_server: "docs",
      tools: ["search"],
      data_categories: ["public.docs"],
      timeout_ms: 5_000,
      max_response_bytes: 65_536,
    }],
    ...(projectFile === undefined
      ? {}
      : {
          public_mcp_project_file: projectFile,
          private_mcp_project_file: projectFile,
        }),
    private_mcp: [{
      resource_id: "feishu.private",
      version: "2.0.0",
      protocol_version: "2025-06-18",
      project_server: "feishu",
      tools: ["search_messages"],
      data_categories: ["conversation"],
      timeout_ms: 5_000,
      max_response_bytes: 65_536,
    }],
    private_skill_files: [{
      resource_id: "skill.meeting",
      version: "3.0.0",
      purpose: "整理合成会议记录",
      path: join(root, "magpie-project", "SKILL.md"),
      byte_length: 100,
      digest_sha256: "a".repeat(64),
    }],
    pi: {
      public: {
        profile_id: "public-default",
        label: "公开均衡",
        provider: "magpie",
        model: "public-model",
        cwd: join(root, "public"),
        agent_dir: join(root, "public-agent"),
        session_dir: join(root, "public-sessions"),
        auth_path: join(root, "public-auth.json"),
        models_path: null,
        tool_profile: "chat-only",
      },
      private: {
        profile_id: "private-local",
        provider: "local",
        model: "local-model",
        models: [
          {
            id: "local_balanced",
            label: "本地均衡",
            model: "local-model",
            default_thinking_level: "medium",
          },
          {
            id: "local_deep",
            label: "本地深度",
            model: "local-model-deep",
            default_thinking_level: "high",
          },
        ],
        default_model_id: "local_balanced",
        cwd: join(root, "private"),
        agent_dir: join(root, "private-agent"),
        auth_path: join(root, "private-auth.json"),
        models_path: null,
      },
    },
  };
}

describe("host resource inventory", () => {
  it("reads named Magpie project resources without probing or exposing content", () => {
    const root = mkdtempSync(join(tmpdir(), "pi-resource-inventory-"));
    try {
      const projectFile = join(root, "magpie-project", "mcp.json");
      mkdirSync(join(root, "magpie-project"), { recursive: true });
      writeFileSync(projectFile, JSON.stringify({
        mcpServers: {
          docs: {
            type: "http",
            url: "https://docs.example.test/mcp?CANARY-ENDPOINT",
            headers: { Authorization: "CANARY-SECRET" },
          },
        },
      }));
      const inventory = inspectConfiguredResourceInventory(
        config(root, projectFile),
      );
      const serialized = JSON.stringify(inventory);

      expect(inventory).toMatchObject({
        scope: "next_host_start",
        connection_probe: "none",
        credential_values: "none",
        private_data_read: "none",
        network_access: "none",
        apply_changes: "host_restart",
      });
      expect(inventory.counts).toEqual({
        total: 7,
        models: 3,
        quota_sources: 1,
        public_mcp: 1,
        private_mcp: 1,
        private_skills: 1,
        unavailable: 2,
      });
      expect(inventory.items).toContainEqual(expect.objectContaining({
        resource_id: "docs.public",
        source: "pi_project_config",
        project_server: "docs",
        status: "unavailable",
        reason: "project_server_unsupported",
      }));
      expect(inventory.items).toContainEqual(expect.objectContaining({
        resource_id: "feishu.private",
        source: "pi_project_config",
        project_server: "feishu",
        status: "unavailable",
        reason: "project_server_missing",
      }));
      expect(inventory.items).toContainEqual(expect.objectContaining({
        resource_id: "skill.meeting",
        source: "host_resource_config",
        status: "configured",
        file_count: 1,
      }));
      expect(inventory.items).toContainEqual(expect.objectContaining({
        resource_id: "local_deep",
        default: false,
        source: "host_private_model_config",
        default_thinking_level: "high",
      }));
      expect(serialized).not.toMatch(
        /CANARY-ENDPOINT|CANARY-SECRET|docs\.example\.test|mcp\.json/u,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
