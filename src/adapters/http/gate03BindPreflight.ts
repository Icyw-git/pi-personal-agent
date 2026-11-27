import { execFileSync } from "node:child_process";
import { isIP } from "node:net";
import { z } from "zod";
import type { MobileTlsConfig } from "../../contracts/mobileHttp.js";

const snapshotSchema = z.strictObject({
  localAddresses: z.array(z.string()),
  listeningPorts: z.array(z.number().int().min(1).max(65_535)),
});
type BindSnapshot = z.infer<typeof snapshotSchema>;

type BindIssue =
  | "windows_bind_preflight_required"
  | "bind_state_unverified"
  | "loopback_only"
  | "bind_address_unassigned"
  | "port_already_listening";

export class Gate03BindError extends Error {
  constructor(readonly code: BindIssue) {
    super(code);
  }
}

const readWindowsState = `
$ErrorActionPreference = 'Stop'
$addresses = @(
  [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() |
    Where-Object { $_.OperationalStatus -eq 'Up' } |
    ForEach-Object { $_.GetIPProperties().UnicastAddresses } |
    ForEach-Object { $_.Address.ToString() }
)
$tcp = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()
$ports = @($tcp.GetActiveTcpListeners() | ForEach-Object { $_.Port } | Sort-Object -Unique)
@{ localAddresses = $addresses; listeningPorts = $ports } | ConvertTo-Json -Compress
`;

function readWindowsBindSnapshot(): BindSnapshot {
  if (process.platform !== "win32") throw new Gate03BindError("windows_bind_preflight_required");
  return snapshotSchema.parse(JSON.parse(execFileSync("powershell.exe", [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", readWindowsState,
  ], {
    encoding: "utf8", timeout: 10_000, maxBuffer: 64 * 1024,
    windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  })));
}

function normalizeAddress(address: string): string {
  return isIP(address) === 6 ? new URL(`http://[${address}]`).hostname : address;
}

/** A point-in-time check only. It never resolves a name, reserves the port or opens a socket. */
export function preflightGate03Bind(
  config: Pick<MobileTlsConfig, "bind_host" | "port">,
  readSnapshot: () => BindSnapshot = readWindowsBindSnapshot,
): void {
  const address = normalizeAddress(config.bind_host);
  if (address.toLowerCase() === "localhost" || address.startsWith("127.") || address === "[::1]") {
    throw new Gate03BindError("loopback_only");
  }
  let snapshot: BindSnapshot;
  try {
    snapshot = readSnapshot();
  } catch (error) {
    if (error instanceof Gate03BindError) throw error;
    throw new Gate03BindError("bind_state_unverified");
  }
  if (snapshot.localAddresses.length === 0) throw new Gate03BindError("bind_state_unverified");
  if (!snapshot.localAddresses.some((local) => !local.includes("%") && normalizeAddress(local) === address)) {
    throw new Gate03BindError("bind_address_unassigned");
  }
  if (snapshot.listeningPorts.includes(config.port)) throw new Gate03BindError("port_already_listening");
}
