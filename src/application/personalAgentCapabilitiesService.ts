/**
 * private Pi 的宿主能力视图。
 *
 * 条目来自组合根实际装配的组件，只回答当前宿主开放了哪些能力。
 * 该视图不探测远端账户，也不暴露端点、账户主体、对象标识或凭据。
 */

import { z } from "zod";
import { parseInput } from "../contracts/schemas.js";
import type { Clock } from "../ports/clock.js";
import type { MobileAgentThinkingLevel } from "../contracts/mobile.js";
import type {
  LaneToolDefinition,
  PrivateLaneToolContext,
} from "../ports/laneRunner.js";
import type { DeviceApprovalService } from "./deviceApprovalService.js";
import type { PersonalAgentSetupSummary } from "./personalAgentSetupReport.js";
import { requirePairedDeviceActor } from "./support.js";

export const PERSONAL_AGENT_CAPABILITIES_TOOL_NAME =
  "get_personal_agent_capabilities";

export const PERSONAL_AGENT_CAPABILITY_CATEGORIES = [
  "conversation",
  "personal_data",
  "productivity",
  "external_actions",
  "extensions",
  "automation",
] as const;

export type PersonalAgentCapabilityCategory =
  (typeof PERSONAL_AGENT_CAPABILITY_CATEGORIES)[number];

export interface PersonalAgentCapability {
  readonly id: string;
  readonly label: string;
  readonly category: PersonalAgentCapabilityCategory;
  readonly status: "available" | "not_configured" | "disabled";
  readonly access: "read" | "local_change" | "external_write_approval";
  readonly detail: string;
}

export interface PersonalAgentCapabilitiesView {
  readonly checked_at: string;
  readonly availability_scope: "host_assembly";
  readonly live_probe: false;
  readonly counts: {
    readonly available: number;
    readonly not_configured: number;
    readonly disabled: number;
    readonly total: number;
  };
  readonly capabilities: readonly PersonalAgentCapability[];
  readonly conversation_preferences?: {
    readonly default_model_label: string;
    readonly default_thinking_level: MobileAgentThinkingLevel;
    readonly model_count: number;
  } | undefined;
  readonly host_setup?: PersonalAgentSetupSummary | undefined;
  readonly external_effects: "none";
}

export interface PersonalAgentCapabilityAssembly {
  readonly active_email_accounts: number;
  readonly shared_pc_folders: number;
  readonly connected_mcp_sources: number;
  readonly private_skills: number;
  readonly calendar_configured: boolean;
  readonly course_read_configured?: boolean;
  readonly mobile_voice_input_configured?: boolean;
  readonly audio_transcription_configured?: boolean;
  readonly audio_synthesis_configured?: boolean;
  readonly video_frames_configured?: boolean;
  readonly feishu_group_read_configured: boolean;
  readonly feishu_document_read_configured: boolean;
  readonly feishu_document_search_enabled?: boolean;
  readonly feishu_requires_reauthorization?: boolean;
  readonly feishu_reply_enabled: boolean;
  readonly feishu_send_enabled: boolean;
  readonly smtp_single_plan_enabled: boolean;
  readonly smtp_preview_only: boolean;
}

export function createPersonalAgentCapabilities(
  input: PersonalAgentCapabilityAssembly,
): readonly PersonalAgentCapability[] {
  const feishuAvailability = (configured: boolean, available: string, unconfigured: string) => {
    if (!configured) return { status: "not_configured", detail: unconfigured } as const;
    if (input.feishu_requires_reauthorization) {
      return { status: "disabled", detail: "飞书授权已失效，请在电脑端重新授权。" } as const;
    }
    return { status: "available", detail: available } as const;
  };
  const emailDraftStatus =
    input.active_email_accounts === 1
      ? "available"
      : input.active_email_accounts === 0
        ? "not_configured"
        : "disabled";
  const emailDraftDetail =
    input.active_email_accounts === 1
      ? "可创建本地私密邮件草稿；发送仍需独立批准。"
      : input.active_email_accounts === 0
        ? "尚未连接可用于草稿的邮箱。"
        : "有多个活动邮箱，需先指定唯一账户。";
  const emailSend = input.smtp_single_plan_enabled
    ? {
        status: "available" as const,
        detail: "仅开放本轮明确选定的单封邮件计划；每次仍需批准和单独执行。",
      }
    : input.smtp_preview_only
      ? {
          status: "disabled" as const,
          detail: "当前为预览模式，不会发送邮件。",
        }
      : {
          status: "not_configured" as const,
          detail: "尚未装配可发送的连接器。",
        };

  return [
    {
      id: "private_conversation",
      label: "问 Pi",
      category: "conversation",
      status: "available",
      access: "read",
      detail: "Pi 可在同一对话中理解请求，自主组合所需的资料和工具。",
    },
    {
      id: "task_context",
      label: "连续任务上下文",
      category: "conversation",
      status: "available",
      access: "read",
      detail: "已完成任务可继续追问；Pi 原生会话快照随同一任务恢复。",
    },
    {
      id: "attachments_and_outputs",
      label: "附件与结果文件",
      category: "productivity",
      status: "available",
      access: "local_change",
      detail: "可读取请求中的文件并生成本地文本、PDF、图表、Word、Excel 或演示文稿结果。",
    },
    {
      id: "personal_workspace",
      label: "个人工作台",
      category: "personal_data",
      status: "available",
      access: "read",
      detail: "可查询当前设备的事务、收集箱、事实、回顾、行动与既往对话。",
    },
    {
      id: "voice_input",
      label: "语音输入",
      category: "productivity",
      status: input.mobile_voice_input_configured ? "available" : "not_configured",
      access: "read",
      detail: input.mobile_voice_input_configured
        ? "手机录音可转为可编辑文字，并保留原录音作为待发送附件。"
        : "未配置手机录音转写服务。",
    },
    {
      id: "audio_transcription",
      label: "录音与视频转写",
      category: "productivity",
      status: input.audio_transcription_configured ? "available" : "not_configured",
      access: "read",
      detail: input.audio_transcription_configured
        ? input.video_frames_configured
          ? "可按时间窗转写附件、整机录音或视频中的讲话。"
          : "可按时间窗转写附件和整机录音中的讲话。"
        : "未配置附件和整机音频的转写服务。",
    },
    {
      id: "speech_synthesis",
      label: "语音答复",
      category: "productivity",
      status: input.audio_synthesis_configured ? "available" : "not_configured",
      access: "local_change",
      detail: input.audio_synthesis_configured
        ? "可朗读已完成的答复，或按任务生成可播放、可下载的语音简报。"
        : "未配置本机语音合成服务。",
    },
    {
      id: "video_frames",
      label: "视频画面",
      category: "productivity",
      status: input.video_frames_configured ? "available" : "not_configured",
      access: "read",
      detail: input.video_frames_configured
        ? "支持图像输入的本地模型可查看手机附件和整机视频的指定画面。"
        : "未配置本机视频解码程序。",
    },
    {
      id: "calendar",
      label: "本地日历",
      category: "personal_data",
      status: input.calendar_configured ? "available" : "not_configured",
      access: "read",
      detail: input.calendar_configured
        ? "可读取宿主明确配置的本地日历文件。"
        : "未配置本地日历文件。",
    },
    {
      id: "course_read",
      label: "课程与作业",
      category: "personal_data",
      status: input.course_read_configured ? "available" : "not_configured",
      access: "read",
      detail: input.course_read_configured
        ? "可查询课程、作业截止时间和本人的提交状态。"
        : "当前宿主未启用课程平台读取。",
    },
    {
      id: "pc_files",
      label: "电脑文件",
      category: "personal_data",
      status: "available",
      access: "local_change",
      detail: input.shared_pc_folders > 0
        ? `可在当前 Windows 用户有权限的本地目录读取、搜索、创建和编辑文件；另登记了 ${input.shared_pc_folders} 个常用资料目录。`
        : "可在当前 Windows 用户有权限的本地目录读取、搜索、创建和编辑文件。",
    },
    {
      id: "proactive_suggestions",
      label: "主动建议",
      category: "automation",
      status: "available",
      access: "local_change",
      detail: "可调查具体事项、生成工作台提案，并可按自然语言解释当前建议；批准只启动准备，外部写仍需最终确认。",
    },
    {
      id: "feishu_group_read",
      label: "飞书群聊只读",
      category: "personal_data",
      access: "read",
      ...feishuAvailability(input.feishu_group_read_configured,
        "已装配当前主体的群聊搜索与读取工具。", "未装配飞书群聊只读工具。"),
    },
    {
      id: "feishu_document_read",
      label: "飞书文档只读",
      category: "personal_data",
      access: "read",
      ...feishuAvailability(input.feishu_document_read_configured,
        input.feishu_document_search_enabled === false
          ? "可以读取你提供的新版文档链接，或读取群聊里的文档链接。"
          : "已装配当前主体的文档搜索与读取工具。",
        "未装配飞书文档只读工具。"),
    },
    {
      id: "email_draft",
      label: "本地邮件草稿",
      category: "external_actions",
      status: emailDraftStatus,
      access: "local_change",
      detail: emailDraftDetail,
    },
    {
      id: "email_send",
      label: "邮件发送",
      category: "external_actions",
      status: emailSend.status,
      access: "external_write_approval",
      detail: emailSend.detail,
    },
    {
      id: "feishu_message_reply",
      label: "飞书群消息回复",
      category: "external_actions",
      access: "external_write_approval",
      ...feishuAvailability(input.feishu_reply_enabled,
        "可准备单条文本回复预览，批准和发送分别执行。", "未启用飞书群消息回复。"),
    },
    {
      id: "feishu_message_send",
      label: "飞书群消息发送",
      category: "external_actions",
      access: "external_write_approval",
      ...feishuAvailability(input.feishu_send_enabled,
        "可准备单条文本发送预览，批准和发送分别执行。", "未启用飞书群消息发送。"),
    },
    {
      id: "connected_mcp",
      label: "已接入的查询工具",
      category: "extensions",
      status: input.connected_mcp_sources > 0 ? "available" : "not_configured",
      access: "read",
      detail: input.connected_mcp_sources > 0
        ? `当前对话可以使用 ${input.connected_mcp_sources} 个已接入的 MCP 来源，Pi 会按任务选择。`
        : "当前对话没有可用的 MCP 来源。",
    },
    {
      id: "private_skills",
      label: "已安装的技能",
      category: "extensions",
      status: input.private_skills > 0 ? "available" : "not_configured",
      access: "read",
      detail: input.private_skills > 0
        ? `Pi 可根据任务使用 ${input.private_skills} 项技能。`
        : "当前未安装技能。",
    },
  ];
}

const inputSchema = z.strictObject({
  category: z.enum(PERSONAL_AGENT_CAPABILITY_CATEGORIES).optional(),
  include_unavailable: z.boolean().optional(),
});

export interface PersonalAgentCapabilitiesServiceOptions {
  readonly approvals: Pick<DeviceApprovalService, "listPending">;
  readonly clock: Pick<Clock, "now">;
  readonly read: (connectedMcpSources: number) => readonly PersonalAgentCapability[];
  readonly readConnectedMcpSources?: (() => number) | undefined;
  readonly readSetup?: (() => PersonalAgentSetupSummary | undefined) | undefined;
}

export class PersonalAgentCapabilitiesService {
  private readonly approvals: PersonalAgentCapabilitiesServiceOptions["approvals"];
  private readonly clock: PersonalAgentCapabilitiesServiceOptions["clock"];
  private readonly read: PersonalAgentCapabilitiesServiceOptions["read"];
  private readonly readConnectedMcpSources:
    PersonalAgentCapabilitiesServiceOptions["readConnectedMcpSources"];
  private readonly readSetup: PersonalAgentCapabilitiesServiceOptions["readSetup"];

  constructor(options: PersonalAgentCapabilitiesServiceOptions) {
    this.approvals = options.approvals;
    this.clock = options.clock;
    this.read = options.read;
    this.readConnectedMcpSources = options.readConnectedMcpSources;
    this.readSetup = options.readSetup;
  }

  snapshotForDevice(
    actor: unknown,
    connectedMcpSources?: number,
  ): PersonalAgentCapabilitiesView {
    const verifiedActor = requirePairedDeviceActor(actor);
    this.approvals.listPending(verifiedActor);
    const capabilities = this.read(
      connectedMcpSources ?? this.readConnectedMcpSources?.() ?? 0,
    );
    const count = (status: PersonalAgentCapability["status"]): number =>
      capabilities.filter((capability) => capability.status === status).length;
    const hostSetup = this.readSetup?.();
    return {
      checked_at: this.clock.now(),
      availability_scope: "host_assembly",
      live_probe: false,
      counts: {
        available: count("available"),
        not_configured: count("not_configured"),
        disabled: count("disabled"),
        total: capabilities.length,
      },
      capabilities,
      ...(hostSetup === undefined ? {} : { host_setup: hostSetup }),
      external_effects: "none",
    };
  }

  toolsFor(
    actor: unknown,
    _context: PrivateLaneToolContext,
    connectedMcpSources = 0,
  ): readonly LaneToolDefinition[] {
    requirePairedDeviceActor(actor);
    return [{
      name: PERSONAL_AGENT_CAPABILITIES_TOOL_NAME,
      label: "Explain my available capabilities",
      description:
        "Explain which capabilities Pi can use on this host and whether each is read-only, changes local data, or needs approval for an external action. Set include_unavailable to true when asked about a particular platform or why a capability cannot be used. The result includes local configuration and known authorization problems. It cannot test live platform permissions, change settings, or execute actions. It exposes no endpoints, account identities, secrets, or internal object identifiers.",
      parameters: z.toJSONSchema(inputSchema),
      execute: async (_id, args, signal) => {
        const verifiedActor = requirePairedDeviceActor(actor);
        const parsed = parseInput(inputSchema, args);
        signal?.throwIfAborted();

        const snapshot = this.snapshotForDevice(verifiedActor, connectedMcpSources);
        signal?.throwIfAborted();

        const includeUnavailable = parsed.include_unavailable ?? false;
        const selected = snapshot.capabilities.filter((capability) =>
          (parsed.category === undefined ||
            capability.category === parsed.category) &&
          (includeUnavailable || capability.status === "available")
        );

        return JSON.stringify({
          checked_at: snapshot.checked_at,
          availability_scope: snapshot.availability_scope,
          live_probe: snapshot.live_probe,
          filters: {
            category: parsed.category ?? null,
            include_unavailable: includeUnavailable,
          },
          counts: {
            available: snapshot.counts.available,
            not_configured: snapshot.counts.not_configured,
            disabled: snapshot.counts.disabled,
            returned: selected.length,
          },
          capabilities: selected,
          external_effects: snapshot.external_effects,
        });
      },
    }];
  }
}
