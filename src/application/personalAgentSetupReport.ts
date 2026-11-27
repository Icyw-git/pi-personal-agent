/** 面向首次启动和配置变更的本机只读体检。 */

export type PersonalAgentSetupCheckState =
  | "ready"
  | "note"
  | "not_configured"
  | "blocked";

export interface PersonalAgentSetupCheck {
  readonly id: string;
  readonly label: string;
  readonly kind: "core" | "optional";
  readonly state: PersonalAgentSetupCheckState;
  readonly detail: string;
}

export interface PersonalAgentSetupReport {
  readonly status: "ready" | "needs_attention";
  readonly core_ready: boolean;
  readonly counts: {
    readonly ready: number;
    readonly notes: number;
    readonly not_configured: number;
    readonly blocked: number;
  };
  readonly checks: readonly PersonalAgentSetupCheck[];
  readonly next_actions: readonly string[];
  readonly external_effects: "none";
}

/** 可投影到已配对手机的启动检查摘要；不增加本机路径或凭据。 */
export type PersonalAgentSetupSummary = Pick<
  PersonalAgentSetupReport,
  "status" | "core_ready" | "counts" | "checks" | "next_actions"
>;

export function summarizePersonalAgentSetup(
  report: PersonalAgentSetupReport,
): PersonalAgentSetupSummary {
  return {
    status: report.status,
    core_ready: report.core_ready,
    counts: report.counts,
    checks: report.checks,
    next_actions: report.next_actions,
  };
}

export interface PersonalAgentSetupReadSources {
  readonly data_root: {
    readonly state: "missing" | "directory" | "not_directory";
    readonly location: "repository" | "outside_repository";
  };
  readonly feishu_oauth: {
    readonly state: "configured" | "not_configured";
  };
  readonly sjtu_imap: {
    readonly state: "configured" | "not_configured" | "invalid_profile";
  };
  readonly canvas: {
    readonly local_enrollment:
      | "enrolled"
      | "not_enrolled"
      | "not_configured"
      | "metadata_unavailable";
  };
}

export interface PersonalAgentSetupResourceSummary {
  readonly counts: {
    readonly models: number;
    readonly public_mcp: number;
    readonly private_mcp: number;
    readonly private_skills: number;
    readonly quota_sources: number;
    readonly unavailable: number;
  };
}

export interface PersonalAgentSetupProbes {
  readonly models: () => Promise<void>;
  readonly https: () => void;
  readonly bind: () => void;
  readonly tailscale: () => { readonly phone_online: boolean };
  readonly readSources: () => PersonalAgentSetupReadSources;
  readonly resources: () => Promise<PersonalAgentSetupResourceSummary>;
  readonly delegation?: (() => Promise<unknown>) | undefined;
}

function errorCode(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return error.code;
  }
  return "check_failed";
}

async function modelCheck(probe: PersonalAgentSetupProbes["models"]): Promise<PersonalAgentSetupCheck> {
  try {
    await probe();
    return {
      id: "models",
      label: "Pi 模型",
      kind: "core",
      state: "ready",
      detail: "默认模型和手机可选模型都已通过 Pi 定义校验。",
    };
  } catch (error) {
    return {
      id: "models",
      label: "Pi 模型",
      kind: "core",
      state: "blocked",
      detail: `模型配置未通过（${errorCode(error)}）。`,
    };
  }
}

function syncCoreCheck(
  id: "https" | "bind",
  label: string,
  readyDetail: string,
  failureDetail: string,
  probe: () => void,
): PersonalAgentSetupCheck {
  try {
    probe();
    return { id, label, kind: "core", state: "ready", detail: readyDetail };
  } catch (error) {
    return {
      id,
      label,
      kind: "core",
      state: "blocked",
      detail: `${failureDetail}（${errorCode(error)}）。`,
    };
  }
}

function tailscaleCheck(
  probe: PersonalAgentSetupProbes["tailscale"],
): PersonalAgentSetupCheck {
  try {
    const result = probe();
    return {
      id: "tailscale",
      label: "Tailscale 与手机",
      kind: "core",
      state: result.phone_online ? "ready" : "note",
      detail: result.phone_online
        ? "电脑和已配置手机都在线，绑定地址与 MagicDNS 一致。"
        : "绑定身份已核对；手机当前离线，启动后可在连接时继续。",
    };
  } catch (error) {
    return {
      id: "tailscale",
      label: "Tailscale 与手机",
      kind: "core",
      state: "blocked",
      detail: `私网或手机身份未通过（${errorCode(error)}）。`,
    };
  }
}

function dataRootCheck(
  source: PersonalAgentSetupReadSources["data_root"],
): PersonalAgentSetupCheck {
  if (source.state === "not_directory") {
    return {
      id: "data_root",
      label: "私密数据目录",
      kind: "core",
      state: "blocked",
      detail: "配置的位置不是目录。",
    };
  }
  if (source.state === "missing") {
    return {
      id: "data_root",
      label: "私密数据目录",
      kind: "core",
      state: "ready",
      detail: "目录尚未创建，首次启动时会按配置建立。",
    };
  }
  return {
    id: "data_root",
    label: "私密数据目录",
    kind: "core",
    state: source.location === "repository" ? "note" : "ready",
    detail: source.location === "repository"
      ? "目录位于项目文件夹；请确认你接受这里的保留与保护方式。"
      : "私密数据目录已存在。",
  };
}

function sourceChecks(
  source: PersonalAgentSetupReadSources,
): readonly PersonalAgentSetupCheck[] {
  const canvasState = source.canvas.local_enrollment;
  const mailState = source.sjtu_imap.state;
  const feishuState = source.feishu_oauth.state;
  return [
    {
      id: "canvas",
      label: "Canvas",
      kind: "optional",
      state: canvasState === "enrolled"
        ? "ready"
        : canvasState === "metadata_unavailable"
          ? "note"
          : "not_configured",
      detail: canvasState === "enrolled"
        ? "本机账户登记可用；远端权限在读取时核验。"
        : canvasState === "metadata_unavailable"
          ? "本机登记状态暂时无法读取。"
          : "尚未登记 Canvas 账户。",
    },
    {
      id: "mail",
      label: "交大邮箱",
      kind: "optional",
      state: mailState === "configured"
        ? "ready"
        : mailState === "invalid_profile"
          ? "note"
          : "not_configured",
      detail: mailState === "configured"
        ? "本轮只读窗口已声明，启动时再连接。"
        : mailState === "invalid_profile"
          ? "邮箱读取窗口配置无效。"
          : "本次检查未提供邮箱读取窗口。",
    },
    {
      id: "feishu",
      label: "飞书",
      kind: "optional",
      state: feishuState === "configured" ? "ready" : "not_configured",
      detail: feishuState === "configured"
        ? "应用与主体已声明；授权和远端权限在连接时核验。"
        : "尚未配置飞书应用。",
    },
  ];
}

function resourceCheck(
  resources: PersonalAgentSetupResourceSummary,
): PersonalAgentSetupCheck {
  const counts = resources.counts;
  const configured = counts.models + counts.public_mcp + counts.private_mcp +
    counts.private_skills + counts.quota_sources;
  return {
    id: "resources",
    label: "下次启动资源",
    kind: "core",
    state: counts.unavailable > 0 ? "note" : "ready",
    detail: counts.unavailable > 0
      ? `已登记 ${configured} 项资源，其中 ${counts.unavailable} 项当前不可用。`
      : `已登记 ${configured} 项模型、MCP、Skill 与额度来源。`,
  };
}

async function delegationCheck(
  probe: NonNullable<PersonalAgentSetupProbes["delegation"]>,
): Promise<PersonalAgentSetupCheck> {
  try {
    await probe();
    return {
      id: "delegation",
      label: "Codex 委派",
      kind: "optional",
      state: "ready",
      detail: "专用程序、配置目录和资料快照可解析。",
    };
  } catch (error) {
    return {
      id: "delegation",
      label: "Codex 委派",
      kind: "optional",
      state: "blocked",
      detail: `委派配置未通过（${errorCode(error)}）。`,
    };
  }
}

const NEXT_ACTIONS: Readonly<Record<string, string>> = {
  models: "检查专用 Pi 模型目录中的默认模型、provider 和模型名称。",
  https: "检查手机入口证书的主机名、有效期、私钥匹配和读取权限。",
  bind: "确认 Tailscale 地址已分配给本机，并确认监听端口未被占用。",
  tailscale: "检查电脑 Tailscale 连接、MagicDNS、绑定地址和已配对手机身份。",
  data_root: "将私密数据目录改为现有的可写文件夹，或移除同名文件。",
  resources: "检查模型、MCP、Skill 和额度来源的显式配置与文件。",
  delegation: "检查 Codex 委派程序、专用配置和资料快照。",
};

export async function inspectPersonalAgentSetup(
  probes: PersonalAgentSetupProbes,
): Promise<PersonalAgentSetupReport> {
  const checks: PersonalAgentSetupCheck[] = [];
  checks.push(await modelCheck(probes.models));
  checks.push(syncCoreCheck(
    "https",
    "HTTPS 证书",
    "证书与私钥对手机入口有效。",
    "HTTPS 材料未通过",
    probes.https,
  ));
  checks.push(syncCoreCheck(
    "bind",
    "私网入口",
    "绑定地址属于本机，端口当前可用。",
    "私网绑定未通过",
    probes.bind,
  ));
  checks.push(tailscaleCheck(probes.tailscale));

  let readSources: PersonalAgentSetupReadSources;
  try {
    readSources = probes.readSources();
    checks.push(dataRootCheck(readSources.data_root));
    checks.push(...sourceChecks(readSources));
  } catch (error) {
    checks.push({
      id: "data_root",
      label: "私密数据目录",
      kind: "core",
      state: "blocked",
      detail: `数据目录状态未通过（${errorCode(error)}）。`,
    });
  }

  try {
    checks.push(resourceCheck(await probes.resources()));
  } catch (error) {
    checks.push({
      id: "resources",
      label: "下次启动资源",
      kind: "core",
      state: "blocked",
      detail: `资源清单未通过（${errorCode(error)}）。`,
    });
  }

  if (probes.delegation !== undefined) {
    checks.push(await delegationCheck(probes.delegation));
  }

  const count = (state: PersonalAgentSetupCheckState): number =>
    checks.filter((check) => check.state === state).length;
  const coreReady = !checks.some((check) =>
    check.kind === "core" && check.state === "blocked"
  );
  const nextActions = checks
    .filter((check) => check.state === "blocked")
    .map((check) => NEXT_ACTIONS[check.id] ?? `检查${check.label}的本机配置。`);
  return {
    status: coreReady ? "ready" : "needs_attention",
    core_ready: coreReady,
    counts: {
      ready: count("ready"),
      notes: count("note"),
      not_configured: count("not_configured"),
      blocked: count("blocked"),
    },
    checks,
    next_actions: nextActions,
    external_effects: "none",
  };
}

const STATE_LABELS: Readonly<Record<PersonalAgentSetupCheckState, string>> = {
  ready: "就绪",
  note: "留意",
  not_configured: "未配置",
  blocked: "需处理",
};

export function renderPersonalAgentSetupReport(
  report: PersonalAgentSetupReport,
): string {
  const lines = [
    "Pi Personal Agent · 启动检查",
    report.core_ready
      ? "结果：核心配置已就绪，可以启动。"
      : `结果：还有 ${report.counts.blocked} 项需要处理，暂不启动。`,
    "",
  ];
  for (const check of report.checks) {
    lines.push(
      `${STATE_LABELS[check.state]}  ${check.label}：${check.detail}`,
    );
  }
  if (report.next_actions.length > 0) {
    lines.push("", "下一步：");
    report.next_actions.forEach((action, index) => {
      lines.push(`${index + 1}. ${action}`);
    });
  } else if (report.core_ready) {
    lines.push("", "下一步：运行 personal-agent:start 启动工作台。");
  } else {
    lines.push("", "下一步：先处理上方标为“需处理”的核心项，再重新运行检查。");
  }
  return `${lines.join("\n")}\n`;
}
