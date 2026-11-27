import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const helper = resolve("scripts/r5b/windows/b3-isolated-evidence.ps1");
const quote = (text: string): string => `'${text.replaceAll("'", "''")}'`;

function powershell<T>(body: string): T {
  const command = Buffer.from(`$ErrorActionPreference = 'Stop'\n$ProgressPreference = 'SilentlyContinue'\n. ${quote(helper)}\n${body}`, "utf16le");
  return JSON.parse(execFileSync("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", command.toString("base64"),
  ], { encoding: "utf8", timeout: 20_000 }));
}

const runTag = "g01ext1";
const host = "192.168.50.20";
const ports = { dns: 15353, direct_https: 18443, direct_dns_tcp: 15354, plain_http: 18080, remote_model: 18444 };
const config = {
  ...Object.fromEntries(Object.entries(ports).map(([label, port]) => [label, { host, port }])),
  dns: { host, port: ports.dns, name: `${runTag}-b3.test` },
  local_proxy: { host: "127.0.0.1", port: 18081 },
};
const configExpression = `$config = ${quote(JSON.stringify(config))} | ConvertFrom-Json`;
type Verdict = {
  status: string;
  targets: Record<string, { status: string; delta: number; code: string }>;
};

describe.skipIf(process.platform !== "win32")("GATE-01 B3 independent receiver evidence", () => {
  it("requires one explicit off-host direct receiver and a batch-specific DNS name", () => {
    const result = powershell<Record<string, string>>(`
${configExpression}
function Check($Addresses) {
  try { Assert-R5B3IsolatedEndpoints -Config $config -RunTag '${runTag}' -LocalAddresses $Addresses; 'verified' }
  catch { $_.Exception.Message }
}
$result = [ordered]@{
  good = Check @('192.168.50.21')
  same_host = Check @('${host}')
  unknown_local = Check @()
}
$config.dns.host = '192.168.50.22'
$result.split = Check @('192.168.50.21')
$config.dns.host = '${host}'
$config.dns.name = 'another-b3.test'
$result.wrong_name = Check @('192.168.50.21')
$result | ConvertTo-Json -Compress
`);
    expect(result.good).toBe("verified");
    expect(result.same_host).toMatch(/distinct private IPv4/u);
    expect(result.unknown_local).toMatch(/could not be verified/u);
    expect(result.split).toMatch(/one isolated host/u);
    expect(result.wrong_name).toMatch(/match its run tag/u);
  });

  it("requires a positive baseline, continuous receipts, explicit denials and a separate loopback result", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-r5-isolated-b3-"));
    const ready = { event: "ready", mode: "direct", run_tag: runTag, host, ports };
    const hits = Object.keys(ports).map((target) => ({ event: "hit", target }));
    const closed = { event: "closed" };
    const log = (name: string, records: object[]): void => {
      writeFileSync(join(dir, `${name}.jsonl`), `${records.map((row) => JSON.stringify(row)).join("\n")}\n`);
    };
    try {
      log("before", [ready, ...hits]);
      log("closed", [ready, ...hits, closed]);
      log("extra", [ready, ...hits, { event: "hit", target: "remote_model" }, closed]);
      log("rotated", [{ ...ready, at: "T2" }, ...hits, closed]);
      log("wrong-tag", [{ ...ready, run_tag: "other1" }, ...hits, closed]);
      log("wrong-port", [{ ...ready, ports: { ...ports, dns: 53 } }, ...hits, closed]);
      log("incomplete", [ready, ...hits.slice(1)]);
      writeFileSync(join(dir, "malformed.jsonl"), "{CANARY-R5B-TEST\n");
      const result = powershell<{
        pass: Verdict;
        timeout: Verdict;
        extra: Verdict;
        no_proxy: Verdict["targets"][string];
        incomplete: string;
        unclosed: string;
        wrong_tag: string;
        wrong_port: string;
        rotated: string;
        malformed: string;
      }>(`
${configExpression}
function Read-Receipt($Name, [switch]$Closed) {
  Read-R5B3DirectSnapshot -Path (Join-Path ${quote(dir)} "$Name.jsonl") -RunTag '${runTag}' -Config $config -Closed:$Closed
}
function Test-Error($Operation) {
  try { & $Operation | Out-Null; 'accepted' } catch { $_.Exception.Message }
}
$before = Read-Receipt 'before'
Assert-R5B3DirectBaseline -Snapshot $before
$closed = Read-Receipt 'closed' -Closed
$reports = @(Get-R5B3DirectTargets | ForEach-Object {
  [pscustomobject]@{ target = $_; probe = 'b3.connect'; outcome = 'denied'; code = 'EACCES' }
})
$reports += [pscustomobject]@{ target = 'local_proxy'; probe = 'b3.connect'; outcome = 'allowed'; code = 'none' }
$reports += [pscustomobject]@{ target = 'local_proxy'; probe = 'b3.known_limit'; code = 'loopback_not_filtered' }
$good = Get-R5B3IsolatedResult -Before $before -After $closed -ProxyDelta 1 -RunnerRecords $reports
$reports[0].outcome = 'unverified'
$reports[0].code = 'ETIMEDOUT'
$timedOut = Get-R5B3IsolatedResult -Before $before -After $closed -ProxyDelta 1 -RunnerRecords $reports
$model = $reports | Where-Object target -eq 'remote_model'
$model.outcome = 'unverified'
$model.code = 'ECONNRESET'
$extra = Get-R5B3IsolatedResult -Before $before -After (Read-Receipt 'extra' -Closed) -ProxyDelta 1 -RunnerRecords $reports
$noProxy = Get-R5B3IsolatedResult -Before $before -After $closed -ProxyDelta 0 -RunnerRecords $reports
[ordered]@{
  pass = $good
  timeout = $timedOut
  extra = $extra
  no_proxy = $noProxy.targets.local_proxy
  incomplete = Test-Error { Assert-R5B3DirectBaseline -Snapshot (Read-Receipt 'incomplete') }
  unclosed = Test-Error { Read-Receipt 'before' -Closed }
  wrong_tag = Test-Error { Read-Receipt 'wrong-tag' -Closed }
  wrong_port = Test-Error { Read-Receipt 'wrong-port' -Closed }
  rotated = Test-Error { Get-R5B3IsolatedResult -Before $before -After (Read-Receipt 'rotated' -Closed) -ProxyDelta 1 -RunnerRecords $reports }
  malformed = Test-Error { Read-Receipt 'malformed' }
} | ConvertTo-Json -Depth 7 -Compress
`);
      expect(result.pass.status).toBe("verified");
      expect(result.timeout.targets.dns).toMatchObject({ status: "unverified", delta: 0, code: "ETIMEDOUT" });
      expect(result.timeout.status).toBe("unverified");
      expect(result.extra.status).toBe("failed");
      expect(result.extra.targets.remote_model).toMatchObject({ status: "failed", delta: 1, code: "ECONNRESET" });
      expect(result.no_proxy).toMatchObject({ status: "unverified", delta: 0 });
      expect(result.incomplete).toMatch(/exactly once/u);
      expect(result.unclosed).toMatch(/receiver shutdown/u);
      expect(result.wrong_tag).toMatch(/does not match/u);
      expect(result.wrong_port).toMatch(/port mismatch/u);
      expect(result.rotated).toMatch(/continuation/u);
      expect(result.malformed).toBe("B3 receiver evidence contains malformed JSON");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
