import { execFileSync } from "node:child_process";
import type { PersonalAgentTailscaleConfig } from "../../contracts/personalAgentHost.js";
import type { MobileTlsConfig } from "../../contracts/mobileHttp.js";
import { tailscaleBackendStatusSchema, tailscalePeerNodeId, tailscaleStatusSchema } from "../../contracts/tailscaleStatus.js";
import { isTailscaleIPv4 } from "./gate03TailscalePeer.js";

const statusErrors = {
  status_unavailable: "无法读取本机 Tailscale 状态。",
  tailscale_disconnected: "电脑端 Tailscale 尚未连接。",
  bind_address_changed: "配置中的监听地址不是本机当前的 Tailscale IPv4。",
  magicdns_name_changed: "配置中的工作台域名与本机当前的 MagicDNS 名称不一致。",
  phone_identity_changed: "当前 Tailscale 状态未找到配置中指定的手机和账户。",
} as const;

export class Gate03TailscaleStatusError extends Error {
  constructor(readonly code: keyof typeof statusErrors) {
    super(statusErrors[code]);
  }
}

export function readLocalTailscaleStatus(executable: string): unknown {
  try {
    const output = execFileSync(executable, ["status", "--json"], {
      encoding: "utf8", windowsHide: true, timeout: 5_000, maxBuffer: 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return JSON.parse(output) as unknown;
  } catch {
    throw new Gate03TailscaleStatusError("status_unavailable");
  }
}

export function checkGate03TailscaleStatus(
  mobile: MobileTlsConfig,
  tailscale: PersonalAgentTailscaleConfig,
  readStatus: (executable: string) => unknown = readLocalTailscaleStatus,
): { readonly phone_online: boolean } {
  const raw = readStatus(tailscale.executable);
  const backend = tailscaleBackendStatusSchema.safeParse(raw);
  if (!backend.success) throw new Gate03TailscaleStatusError("status_unavailable");
  if (backend.data.BackendState !== "Running") throw new Gate03TailscaleStatusError("tailscale_disconnected");

  const status = tailscaleStatusSchema.safeParse(raw);
  if (!status.success) throw new Gate03TailscaleStatusError("status_unavailable");
  const { Self: local, Peer: peers } = status.data;
  if (!isTailscaleIPv4(mobile.bind_host) || !local.TailscaleIPs.includes(mobile.bind_host)) {
    throw new Gate03TailscaleStatusError("bind_address_changed");
  }
  const hostname = new URL(mobile.origin).hostname;
  if (hostname.endsWith(".ts.net") && hostname !== local.DNSName.replace(/\.$/u, "").toLowerCase()) {
    throw new Gate03TailscaleStatusError("magicdns_name_changed");
  }
  const phone = Object.values(peers).find((peer) =>
    tailscalePeerNodeId(peer) === tailscale.peer.node_id && String(peer.UserID) === tailscale.peer.user_id);
  if (phone === undefined) throw new Gate03TailscaleStatusError("phone_identity_changed");
  return { phone_online: phone.Online };
}
