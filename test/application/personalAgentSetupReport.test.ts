import { expect, it } from "vitest";
import {
  inspectPersonalAgentSetup,
  renderPersonalAgentSetupReport,
  summarizePersonalAgentSetup,
  type PersonalAgentSetupProbes,
} from "../../src/application/personalAgentSetupReport.js";

function probes(overrides: Partial<PersonalAgentSetupProbes> = {}): PersonalAgentSetupProbes {
  return {
    models: async () => {},
    https: () => {},
    bind: () => {},
    tailscale: () => ({ phone_online: true }),
    readSources: () => ({
      data_root: { state: "directory", location: "outside_repository" },
      feishu_oauth: { state: "configured" },
      sjtu_imap: { state: "configured" },
      canvas: { local_enrollment: "enrolled" },
    }),
    resources: async () => ({
      counts: {
        models: 3,
        public_mcp: 1,
        private_mcp: 1,
        private_skills: 1,
        quota_sources: 1,
        unavailable: 0,
      },
    }),
    ...overrides,
  };
}

it("reports a launch-ready host without probing remote accounts", async () => {
  const report = await inspectPersonalAgentSetup(probes());

  expect(report).toMatchObject({
    status: "ready",
    core_ready: true,
    counts: {
      ready: 9,
      notes: 0,
      not_configured: 0,
      blocked: 0,
    },
    external_effects: "none",
  });
  expect(report.checks.map(({ id }) => id)).toEqual([
    "models",
    "https",
    "bind",
    "tailscale",
    "data_root",
    "canvas",
    "mail",
    "feishu",
    "resources",
  ]);
  const rendered = renderPersonalAgentSetupReport(report);
  expect(rendered).toContain("核心配置已就绪，可以启动");
  expect(rendered).toContain("personal-agent:start");
  expect(summarizePersonalAgentSetup(report)).toEqual({
    status: "ready",
    core_ready: true,
    counts: report.counts,
    checks: report.checks,
    next_actions: [],
  });
});

it("keeps an offline phone and missing optional sources from blocking startup", async () => {
  const report = await inspectPersonalAgentSetup(probes({
    tailscale: () => ({ phone_online: false }),
    readSources: () => ({
      data_root: { state: "missing", location: "outside_repository" },
      feishu_oauth: { state: "not_configured" },
      sjtu_imap: { state: "not_configured" },
      canvas: { local_enrollment: "not_configured" },
    }),
  }));

  expect(report).toMatchObject({
    status: "ready",
    core_ready: true,
    counts: {
      ready: 5,
      notes: 1,
      not_configured: 3,
      blocked: 0,
    },
  });
  expect(report.checks).toContainEqual(expect.objectContaining({
    id: "tailscale",
    state: "note",
    detail: expect.stringContaining("手机当前离线"),
  }));
  expect(report.checks).toContainEqual(expect.objectContaining({
    id: "mail",
    state: "not_configured",
  }));
});

it("returns fixed error codes and deterministic next actions for blocking failures", async () => {
  const report = await inspectPersonalAgentSetup(probes({
    models: async () => {
      throw Object.assign(new Error("private path must not be shown"), { code: "model_not_found" });
    },
    https: () => {
      throw Object.assign(new Error("certificate path must not be shown"), { code: "certificate_expired" });
    },
    bind: () => {
      throw Object.assign(new Error("interface detail must not be shown"), { code: "port_already_listening" });
    },
    tailscale: () => {
      throw Object.assign(new Error("peer detail must not be shown"), { code: "phone_identity_changed" });
    },
  }));

  expect(report.status).toBe("needs_attention");
  expect(report.counts.blocked).toBe(4);
  expect(report.next_actions).toEqual([
    "检查专用 Pi 模型目录中的默认模型、provider 和模型名称。",
    "检查手机入口证书的主机名、有效期、私钥匹配和读取权限。",
    "确认 Tailscale 地址已分配给本机，并确认监听端口未被占用。",
    "检查电脑 Tailscale 连接、MagicDNS、绑定地址和已配对手机身份。",
  ]);
  const rendered = renderPersonalAgentSetupReport(report);
  expect(rendered).toContain("model_not_found");
  expect(rendered).not.toContain("private path");
  expect(rendered).not.toContain("certificate path");
  expect(rendered).not.toContain("interface detail");
  expect(rendered).not.toContain("peer detail");
});

it("flags unavailable resources and invalid optional account profiles without hiding the launch result", async () => {
  const report = await inspectPersonalAgentSetup(probes({
    readSources: () => ({
      data_root: { state: "directory", location: "repository" },
      feishu_oauth: { state: "configured" },
      sjtu_imap: { state: "invalid_profile" },
      canvas: { local_enrollment: "metadata_unavailable" },
    }),
    resources: async () => ({
      counts: {
        models: 2,
        public_mcp: 0,
        private_mcp: 0,
        private_skills: 0,
        quota_sources: 0,
        unavailable: 1,
      },
    }),
    delegation: async () => {},
  }));

  expect(report.core_ready).toBe(true);
  expect(report.counts.notes).toBe(4);
  expect(report.checks).toContainEqual(expect.objectContaining({
    id: "resources",
    state: "note",
  }));
  expect(report.checks).toContainEqual(expect.objectContaining({
    id: "delegation",
    state: "ready",
  }));
});

it("blocks launch when a configured resource cannot be assembled", async () => {
  const report = await inspectPersonalAgentSetup(probes({
    resources: async () => {
      throw Object.assign(new Error("resource path must not be shown"), {
        code: "private_skill_digest_mismatch",
      });
    },
  }));

  expect(report.core_ready).toBe(false);
  expect(report.next_actions).toContain(
    "检查模型、MCP、Skill 和额度来源的显式配置与文件。",
  );
  const rendered = renderPersonalAgentSetupReport(report);
  expect(rendered).toContain("private_skill_digest_mismatch");
  expect(rendered).not.toContain("resource path");
  expect(rendered).not.toContain("personal-agent:listen");
});
