import { expect, it, vi } from "vitest";
import {
  PERSONAL_AGENT_CAPABILITIES_TOOL_NAME,
  PersonalAgentCapabilitiesService,
  createPersonalAgentCapabilities,
  type PersonalAgentCapability,
} from "../../src/application/personalAgentCapabilitiesService.js";
import type { PersonalAgentSetupSummary } from "../../src/application/personalAgentSetupReport.js";
import { pairedDeviceActor } from "../../src/application/support.js";
import { makeDeviceId } from "../../src/contracts/ids.js";

const ACTOR = pairedDeviceActor(
  makeDeviceId("device_personal_agent_capabilities"),
);

function service(
  capabilities: readonly PersonalAgentCapability[],
  connectedMcpSources?: () => number,
  readSetup?: () => PersonalAgentSetupSummary | undefined,
) {
  const listPending = vi.fn(() => ({
    host: {
      state: "reachable" as const,
      checked_at: "2026-11-22T00:00:00.000Z",
      refresh_hint_ms: 30_000 as const,
      host_modifications: "none" as const,
      requires_unlock: true as const,
    },
    items: [],
    counts: {
      approval: 0,
      dispatch: 0,
      verification: 0,
      in_flight: 0,
    },
    generated_at: "2026-11-22T00:00:00.000Z",
  }));
  return {
    listPending,
    value: new PersonalAgentCapabilitiesService({
      approvals: { listPending },
      clock: { now: () => "2026-11-22T00:01:00.000Z" },
      read: () => capabilities,
      ...(connectedMcpSources === undefined ? {} : { readConnectedMcpSources: connectedMcpSources }),
      ...(readSetup === undefined ? {} : { readSetup }),
    }),
  };
}

const CAPABILITIES: readonly PersonalAgentCapability[] = [
  {
    id: "private_conversation",
    label: "私密对话",
    category: "conversation",
    status: "available",
    access: "read",
    detail: "可以正常对话。",
  },
  {
    id: "calendar",
    label: "本地日历",
    category: "personal_data",
    status: "not_configured",
    access: "read",
    detail: "尚未配置。",
  },
  {
    id: "email_send",
    label: "邮件发送",
    category: "external_actions",
    status: "disabled",
    access: "external_write_approval",
    detail: "当前仅预览。",
  },
];

const BASE_ASSEMBLY = {
  active_email_accounts: 0,
  shared_pc_folders: 0,
  connected_mcp_sources: 0,
  private_skills: 0,
  calendar_configured: false,
  feishu_group_read_configured: false,
  feishu_document_read_configured: false,
  feishu_reply_enabled: false,
  feishu_send_enabled: false,
  smtp_single_plan_enabled: false,
  smtp_preview_only: false,
} as const;

it("reports voice input, audio-file transcription and speech output independently", () => {
  const voiceOnly = createPersonalAgentCapabilities({
    ...BASE_ASSEMBLY,
    mobile_voice_input_configured: true,
    audio_transcription_configured: false,
    audio_synthesis_configured: false,
  });
  expect(voiceOnly).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "voice_input", status: "available" }),
    expect.objectContaining({ id: "audio_transcription", status: "not_configured" }),
    expect.objectContaining({ id: "speech_synthesis", status: "not_configured" }),
  ]));

  const configured = createPersonalAgentCapabilities({
    ...BASE_ASSEMBLY,
    mobile_voice_input_configured: false,
    audio_transcription_configured: true,
    audio_synthesis_configured: true,
  });
  expect(configured).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "voice_input", status: "not_configured" }),
    expect.objectContaining({ id: "audio_transcription", status: "available" }),
    expect.objectContaining({ id: "speech_synthesis", status: "available" }),
  ]));
});

it("returns only available capabilities by default and supports category selection", async () => {
  const { listed, value } = (() => {
    const listedService = service(CAPABILITIES);
    return { listed: listedService.listPending, value: listedService.value };
  })();
  const tool = value.toolsFor(ACTOR, {
    request_id: "request_capabilities",
  })[0]!;

  expect(tool.name).toBe(PERSONAL_AGENT_CAPABILITIES_TOOL_NAME);
  const available = JSON.parse(
    await tool.execute("available", {}),
  ) as {
    readonly live_probe: boolean;
    readonly counts: Record<string, number>;
    readonly capabilities: readonly { readonly id: string }[];
  };
  expect(listed).toHaveBeenCalledOnce();
  expect(available).toMatchObject({
    live_probe: false,
    counts: {
      available: 1,
      not_configured: 1,
      disabled: 1,
      returned: 1,
    },
    capabilities: [{ id: "private_conversation" }],
  });

  const personal = JSON.parse(await tool.execute("personal", {
    category: "personal_data",
    include_unavailable: true,
  })) as {
    readonly filters: {
      readonly category: string;
      readonly include_unavailable: boolean;
    };
    readonly capabilities: readonly { readonly id: string }[];
  };
  expect(personal).toMatchObject({
    filters: {
      category: "personal_data",
      include_unavailable: true,
    },
    capabilities: [{ id: "calendar" }],
  });
  expect(JSON.stringify(personal)).not.toMatch(
    /endpoint|account_id|secret|token/iu,
  );
});

it("returns a device-scoped settings snapshot with aggregate counts", () => {
  const readConnectedMcpSources = vi.fn(() => 2);
  const { listed, value } = (() => {
    const listedService = service(CAPABILITIES, readConnectedMcpSources);
    return { listed: listedService.listPending, value: listedService.value };
  })();

  expect(value.snapshotForDevice(ACTOR)).toEqual({
    checked_at: "2026-11-22T00:01:00.000Z",
    availability_scope: "host_assembly",
    live_probe: false,
    counts: {
      available: 1,
      not_configured: 1,
      disabled: 1,
      total: 3,
    },
    capabilities: CAPABILITIES,
    external_effects: "none",
  });
  expect(listed).toHaveBeenCalledOnce();
  expect(readConnectedMcpSources).toHaveBeenCalledOnce();
});

it("projects the completed startup check without host-only fields", () => {
  const setup = {
    status: "needs_attention" as const,
    core_ready: false,
    counts: { ready: 6, notes: 1, not_configured: 2, blocked: 1 },
    checks: [{
      id: "https",
      label: "HTTPS 证书",
      kind: "core" as const,
      state: "blocked" as const,
      detail: "HTTPS 材料未通过（certificate_expired）。",
    }],
    next_actions: ["检查手机入口证书。"],
  };
  const { value } = service(CAPABILITIES, undefined, () => setup);

  expect(value.snapshotForDevice(ACTOR)).toMatchObject({
    host_setup: setup,
    external_effects: "none",
  });
});
