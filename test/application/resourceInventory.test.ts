import { describe, expect, it } from "vitest";
import { buildResourceInventory } from "../../src/application/resourceInventory.js";

describe("resource inventory", () => {
  it("summarizes model, quota, MCP and Skill sources without runtime claims", () => {
    const inventory = buildResourceInventory({
      models: [
        {
          lane: "public",
          model_id: "public_default",
          label: "公开均衡",
          provider: "magpie",
          default: true,
          default_thinking_level: "medium",
        },
        {
          lane: "private",
          model_id: "local_balanced",
          label: "本地均衡",
          provider: "local",
          default: true,
          default_thinking_level: "medium",
        },
        {
          lane: "private",
          model_id: "local_deep",
          label: "本地深度",
          provider: "local",
          default: false,
          default_thinking_level: "high",
        },
      ],
      quota: { provider: "magpie" },
      mcp: [
        {
          lane: "public",
          resource_id: "docs.public",
          version: "1.0.0",
          project_server: "docs",
          tool_count: 2,
          status: "configured",
        },
        {
          lane: "private",
          resource_id: "feishu.private",
          version: "2.0.0",
          project_server: "feishu",
          tool_count: 0,
          status: "unavailable",
          reason: "project_server_missing",
        },
      ],
      private_skills: [{
        resource_id: "skill.meeting",
        version: "3.0.0",
        file_count: 1,
      }],
    });

    expect(inventory.counts).toEqual({
      total: 7,
      models: 3,
      quota_sources: 1,
      public_mcp: 1,
      private_mcp: 1,
      private_skills: 1,
      unavailable: 1,
    });
    expect(inventory).toMatchObject({
      scope: "next_host_start",
      connection_probe: "none",
      credential_values: "none",
      private_data_read: "none",
      network_access: "none",
      apply_changes: "host_restart",
    });
    expect(inventory.items.find((item) =>
      item.resource_id === "feishu.private"
    )).toMatchObject({
      source: "pi_project_config",
      status: "unavailable",
      reason: "project_server_missing",
    });
    expect(inventory.items.find((item) =>
      item.resource_id === "docs.public"
    )).toMatchObject({
      source: "pi_project_config",
      project_server: "docs",
      tool_count: 2,
    });
  });
});
