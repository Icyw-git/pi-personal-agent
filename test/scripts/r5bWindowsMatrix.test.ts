/**
 * R5-b 路线 B：Windows 宿主与跨身份矩阵脚本的静态安全护栏。
 *
 * 这里不创建用户、不改 ACL、不开防火墙规则，只断言：
 * - 未显式接受上限时不修改系统，也不静默提权；
 * - ACL 只作用于派生出的精确路径，不使用 deny；
 * - 清理只按精确名称，不使用通配符或用户目录；
 * - 密码只在进程内流转，不写命令行、环境文件或证据；
 * - 管道 DACL 只给客户端必要的位，协议版本与 TypeScript 契约一致；
 * - 探针在 ready 事件落盘后才运行，冒烟数据只落在 TEMP。
 */

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = process.cwd();
const scriptDir = resolve(repoRoot, "scripts/r5b/windows");
const scriptNames = [
  "pipe-bridge.ps1",
  "run-as.ps1",
  "dev-smoke.ps1",
  "run-matrix.ps1",
  "process-ownership.ps1",
  "account-ownership.ps1",
  "firewall-ownership.ps1",
  "run-root-ownership.ps1",
  "b3-isolated-evidence.ps1",
  "b6-restart-evidence.ps1",
];

function readScript(name: string): string {
  return readFileSync(resolve(scriptDir, name), "utf8").replace(/^\uFEFF/u, "");
}

describe("R5-b Windows route B scripts", () => {
  it("ships every PowerShell file with a UTF-8 BOM", () => {
    // PowerShell 5.1 会把无 BOM 文件按 ANSI/GBK 解码，中文注释会直接破坏语法。
    for (const name of scriptNames) {
      const raw = readFileSync(resolve(scriptDir, name));
      expect([raw[0], raw[1], raw[2]]).toEqual([0xef, 0xbb, 0xbf]);
    }
  });

  it.skipIf(process.platform !== "win32")(
    "prints the whole plan without elevation and ends with executed: none",
    () => {
      const output = execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          resolve(scriptDir, "run-matrix.ps1"),
          "-RunTag",
          "plantest",
          "-Plan",
        ],
        { cwd: repoRoot, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "pipe"] },
      );
      const lines = output.trimEnd().split(/\r?\n/u);
      expect(lines.at(-1)).toBe("executed: none");
      for (const section of [
        "mode: plan only",
        "authorization: -AcceptRouteBLimits",
        "users: pi-r5-public-plantest",
        "pipes: pi-r5-plantest-control",
        "firewall: pi-r5-private-block-out-plantest",
        "directories:",
        "acl (inheritance disabled, deny-free",
        "copies:",
        "probes:",
        "B3 runner egress: not configured (no requests)",
        "known limits:",
        "cleanup (verified ownership records):",
        "verify process ownership by run tag, PID, start time, SID and executable path",
        "only by recorded rule name and matching direction, action, program, profile, address, state and description",
        "and their profiles by recorded SID",
        "D:\\pi-r5-plantest\\private",
        "D:\\pi-r5-plantest\\bin\\private-runner.exe",
      ]) {
        expect(output).toContain(section);
      }
      for (let index = 1; index <= 7; index += 1) {
        expect(output).toContain(`B${index} `);
      }
      expect(output).not.toContain("C:\\Users\\");
      expect(output).not.toMatch(/CANARY|password\s*[:=]/iu);
    },
  );

  it.skipIf(process.platform !== "win32")("plans the local boundary without firewall changes or B3/B6", () => {
    const args = [
      "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", resolve(scriptDir, "run-matrix.ps1"),
      "-RunTag", "locplan", "-LocalBoundaryOnly", "-Plan",
    ];
    const opts = { cwd: repoRoot, encoding: "utf8", timeout: 20_000 } as const;
    const plan = execFileSync("powershell.exe", args, opts);
    expect(plan).toContain("firewall: no changes");
    expect(plan).toContain("B3 runner egress: not requested");
    expect(plan).toContain("B6 restart: not requested");
    expect(plan.trimEnd()).toMatch(/executed: none$/u);

    const mixed = spawnSync("powershell.exe", [...args, "-B3IsolatedReceiver"], opts);
    if (mixed.error) throw mixed.error;
    expect(mixed.status).not.toBe(0);
    expect(mixed.stderr).toContain("-LocalBoundaryOnly cannot be combined with B3 configuration");

    const withRestart = execFileSync("powershell.exe", [...args, "-IncludeLocalRestart"], opts);
    expect(withRestart).toContain("firewall: no changes");
    expect(withRestart).toContain("B3 runner egress: not requested");
    expect(withRestart).toContain("B6 local restart: included; B3 not run");
    expect(withRestart.trimEnd()).toMatch(/executed: none$/u);

    const invalidRestart = spawnSync("powershell.exe", [
      ...args.filter((argument) => argument !== "-LocalBoundaryOnly"), "-IncludeLocalRestart",
    ], opts);
    if (invalidRestart.error) throw invalidRestart.error;
    expect(invalidRestart.status).not.toBe(0);
    expect(invalidRestart.stderr).toContain("-IncludeLocalRestart requires -LocalBoundaryOnly");
    expect(existsSync("D:\\pi-r5-locplan")).toBe(false);
    expect(existsSync("D:\\pi-r5-evidence-locplan")).toBe(false);
  });

  it("passes only the explicit B3 configuration to the runner and reports probe coverage", () => {
    const matrix = readScript("run-matrix.ps1");
    expect(matrix).toContain('[string]$B3EndpointsJson = ""');
    expect(matrix).toContain('$runnerBypassEnv = Join-Path $workDir "runner\\bypass-runner.env"');
    expect(matrix).toContain('"PI_R5_B3_ENDPOINTS=$B3EndpointsJson"');
    expect(matrix.indexOf('"PI_R5_B3_ENDPOINTS=$B3EndpointsJson"'))
      .toBeGreaterThan(matrix.indexOf('$runnerBypassEnv = Join-Path'));
    expect(matrix).not.toContain("$env:PI_R5_B3_ENDPOINTS");
    expect(matrix).toContain("b3 = $b3Summary");

    const linuxMatrix = readFileSync(resolve(repoRoot, "scripts/r5b/run-matrix.sh"), "utf8");
    expect(linuxMatrix).toContain('PI_R5_B3_ENDPOINTS="${PI_R5_B3_ENDPOINTS:-}"');
    expect(linuxMatrix).toContain('"probe":"b3.summary"');
  });

  it.skipIf(process.platform !== "win32")(
    "runs preflight without elevation, writes or network probes",
    () => {
      const tag = "planpre1";
      const root = `D:\\pi-r5-${tag}`;
      const evidence = `D:\\pi-r5-evidence-${tag}`;
      const b3 = JSON.stringify({
        dns: { host: "192.168.50.20", port: 5353, name: "fixture.test" },
        direct_https: { host: "192.168.50.20", port: 443 },
        local_proxy: { host: "127.0.0.1", port: 8181 },
      });
      const result = spawnSync("powershell.exe", [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        resolve(scriptDir, "run-matrix.ps1"),
        "-RunTag",
        tag,
        "-B3EndpointsJson",
        b3,
        "-Preflight",
      ], { cwd: repoRoot, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "pipe"] });
      if (result.error !== undefined) throw result.error;
      const lines = result.stdout.trimEnd().split(/\r?\n/u);
      expect(lines.at(-1)).toBe("executed: none");
      expect(result.stdout).toContain("mode: preflight only; no system changes or network probes");
      expect(result.stdout).toContain("current_elevation:");
      expect(result.stdout).toContain("root_drive_free_bytes:");
      expect(result.stdout).toContain("B3 targets: configured configured=3");
      expect(result.stdout).toContain("network_probe: none");
      expect(result.stdout).toMatch(/\r?\nstatus: (?:ready_for_execution|blocked)\r?\n/u);
      expect(result.stdout).not.toContain("C:\\Users\\");
      expect(result.stdout).not.toMatch(/CANARY|password\s*[:=]/iu);
      expect(existsSync(root)).toBe(false);
      expect(existsSync(evidence)).toBe(false);
    },
  );

  it.skipIf(process.platform !== "win32")(
    "refuses execution switches in preflight mode",
    () => {
      const result = spawnSync("powershell.exe", [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        resolve(scriptDir, "run-matrix.ps1"),
        "-RunTag",
        "planpre2",
        "-Preflight",
        "-AcceptRouteBLimits",
      ], { cwd: repoRoot, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "pipe"] });
      if (result.error !== undefined) throw result.error;
      expect(result.status).not.toBe(0);
      expect(`${result.stdout}\n${result.stderr}`).toContain(
        "preflight is read-only and cannot be combined",
      );
      expect(existsSync("D:\\pi-r5-planpre2")).toBe(false);
      expect(existsSync("D:\\pi-r5-evidence-planpre2")).toBe(false);
    },
  );

  it.skipIf(process.platform !== "win32")(
    "refuses synthetic receiver startup in preflight mode",
    () => {
      const result = spawnSync("powershell.exe", [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        resolve(scriptDir, "run-matrix.ps1"),
        "-RunTag",
        "planpre3",
        "-Preflight",
        "-RunSyntheticB3Receiver",
      ], { cwd: repoRoot, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "pipe"] });
      if (result.error !== undefined) throw result.error;
      expect(result.status).not.toBe(0);
      expect(`${result.stdout}\n${result.stderr}`).toContain(
        "preflight is read-only and cannot be combined",
      );
      expect(existsSync("D:\\pi-r5-planpre3")).toBe(false);
      expect(existsSync("D:\\pi-r5-evidence-planpre3")).toBe(false);
    },
  );

  it("treats an absent firewall display name as a clean query result", () => {
    const matrix = readScript("run-matrix.ps1");
    expect(matrix).toContain("$expectedRuleNames = @($ruleBlock, $ruleLoopback)");
    expect(matrix).toContain("Get-NetFirewallRule -ErrorAction Stop |");
    expect(matrix).toContain("Where-Object { $_.DisplayName -in $expectedRuleNames }");
    expect(matrix).not.toContain("Get-NetFirewallRule -DisplayName $name");
  });

  it.skipIf(process.platform !== "win32")(
    "validates B3 target syntax without opening a network connection",
    () => {
      const matrix = resolve(scriptDir, "run-matrix.ps1").replaceAll("'", "''");
      const command = `
$ErrorActionPreference = 'Stop'
$tokens = $null; $parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile('${matrix}', [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
foreach ($name in 'Test-R5PrivateIpv4','Get-R5B3ConfigurationStatus') {
  $definition = $ast.Find({ param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name
  }, $true)
  . ([scriptblock]::Create($definition.Extent.Text))
}
$values = [ordered]@{
  blank = Get-R5B3ConfigurationStatus -Raw ''
  empty = Get-R5B3ConfigurationStatus -Raw '{}'
  valid = Get-R5B3ConfigurationStatus -Raw '{"dns":{"host":"192.168.50.20","port":5353,"name":"fixture.test"},"local_proxy":{"host":"127.0.0.1","port":8181}}'
  public = Get-R5B3ConfigurationStatus -Raw '{"direct_https":{"host":"8.8.8.8","port":443}}'
  proxy_private = Get-R5B3ConfigurationStatus -Raw '{"local_proxy":{"host":"192.168.1.2","port":8181}}'
  dns_public = Get-R5B3ConfigurationStatus -Raw '{"dns":{"host":"192.168.1.2","port":53,"name":"example.com"}}'
  unknown = Get-R5B3ConfigurationStatus -Raw '{"other":{"host":"10.0.0.1","port":1}}'
  malformed = Get-R5B3ConfigurationStatus -Raw '{'
}
$values | ConvertTo-Json -Depth 4 -Compress
`;
      const result = spawnSync("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        Buffer.from(command, "utf16le").toString("base64"),
      ], { encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "pipe"] });
      if (result.error !== undefined) throw result.error;
      if (result.status !== 0) throw new Error(result.stderr);
      expect(JSON.parse(result.stdout)).toMatchObject({
        blank: { status: "not_configured", targets: 0 },
        empty: { status: "not_configured", targets: 0 },
        valid: { status: "configured", targets: 2 },
        public: { status: "invalid", error: "target_value" },
        proxy_private: { status: "invalid", error: "target_value" },
        dns_public: { status: "invalid", error: "dns_name" },
        unknown: { status: "invalid", error: "unknown_target" },
        malformed: { status: "invalid", error: "invalid_json" },
      });
    },
  );

  it("refuses system changes without explicit route B acceptance", () => {
    const script = readScript("run-matrix.ps1");
    expect(script).toContain("must run from an elevated PowerShell session");
    expect(script).toContain("if (-not $AcceptRouteBLimits)");
    expect(script).toContain("refusing to change the system without -AcceptRouteBLimits");
    expect(script).not.toContain("-Verb RunAs");
    expect(script).not.toContain("Start-Process powershell");
  });

  it("touches only derived paths, without deny rules", () => {
    const script = readScript("run-matrix.ps1");
    expect(script).toContain("SetAccessRuleProtection($true, $false)");
    expect(script).toContain(
      "New-Object System.Security.AccessControl.FileSystemAccessRule",
    );
    expect(script).not.toMatch(/AccessControlType\]::Deny/u);
    expect(script).not.toMatch(/-Right\s+Deny/u);
    expect(script).not.toMatch(/Grant-Acl\s+-Path\s+["'][A-Za-z]:/u);
    expect(script).not.toMatch(/Remove-Item[^\n]*\$env:/u);
    expect(script).not.toMatch(/Remove-Item[^\n]*\*/u);
  });

  it("uses recorded identities for users, processes and firewall rules", () => {
    const script = readScript("run-matrix.ps1");
    expect(script).toContain("Get-LocalUser -Name $name");
    expect(script).not.toContain("Remove-LocalUser");
    const account = readScript("account-ownership.ps1");
    expect(account).toContain("Remove-LocalUser -SID $sid");
    expect(account).not.toMatch(/Remove-LocalUser\s+-Name/u);
    expect(script).toContain('$record.sid = $user.SID.Value');
    expect(script).toContain("Assert-MatrixOwnershipDirectory");
    expect(script).toContain('if (-not $KeepRoot -and -not $KeepUsers');
    expect(script).toContain('Clear-MatrixFirewallRule -Key $rule.key -DisplayName $rule.display_name');
    expect(script).toContain('firewall-$Key.json');
    expect(script).toContain("New-R5RunRootRecord -RunTag $RunTag -Root $Root");
    expect(script).toContain("Assert-MatrixRunRoot");
    expect(script).toContain("Remove-R5OwnedRunRoot -RunTag $RunTag -Root $Root");
    expect(script).not.toContain("Remove-Item -LiteralPath $Root -Recurse");
    expect(script).not.toMatch(/Remove-NetFirewallRule\s+-DisplayName\s+["']pi-r5/u);
  });

  it("records the synthetic receiver and requires zero direct hits from the restricted runner", () => {
    const script = readScript("run-matrix.ps1");
    expect(script).toContain("[switch]$RunSyntheticB3Receiver");
    expect(script).toContain('$receiverKey = "b3-receiver"');
    expect(script).toContain('$key in @($receiverKey)');
    expect(script).toContain("syntheticReceiver.js");
    expect(script).toContain("b3-receiver-baseline.json");
    expect(script).toContain("synthetic B3 receiver delta for $target was");
    expect(script).toContain('$expected = if ($target -eq "local_proxy") { 1 } else { 0 }');
    expect(script).toContain('$ownershipEvidenceDir = Join-Path $EvidenceRoot "ownership"');
    expect(script).toContain('Enabled = "True"');
    expect(script).not.toContain("Enabled = $true");
    expect(script).not.toContain("PassThru = $true");
    expect(script).toContain("firewall rule creation did not return one unique display name");
  });

  it("gates the isolated B3 run on positive receiver evidence and B6 on a verified B3 result", () => {
    const matrix = readScript("run-matrix.ps1");
    const baseline = matrix.indexOf("Assert-R5B3DirectBaseline -Snapshot $remoteBaseline");
    const runner = matrix.indexOf('Start-NodeAs -Key "runner-probe"');
    const final = matrix.indexOf('if ($b3IsolatedResult.status -ne "verified")');
    const restart = matrix.indexOf('Start-Bridge -Key "broker-restart"');
    expect(baseline).toBeGreaterThan(0);
    expect(runner).toBeGreaterThan(baseline);
    expect(final).toBeGreaterThan(runner);
    expect(restart).toBeGreaterThan(final);
  });

  it.skipIf(process.platform !== "win32")("preflights an incomplete isolated B3 configuration without writing or probing", () => {
    const tag = "b3preck1";
    const result = spawnSync("powershell.exe", [
      "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", resolve(scriptDir, "run-matrix.ps1"),
      "-RunTag", tag, "-B3EndpointsJson", "{}", "-B3IsolatedReceiver", "-Preflight",
    ], { encoding: "utf8", timeout: 20_000 });
    if (result.error !== undefined) throw result.error;
    expect(result.status).toBe(1);
    const output = result.stdout;
    expect(output).toContain("B3 isolated receiver requested: True");
    expect(output).toContain("b3_isolated_configuration: B3 isolated mode requires all six");
    expect(output).toContain("network_probe: none");
    expect(output.trimEnd()).toMatch(/status: blocked\r?\nexecuted: none$/u);
    expect(existsSync(`D:\\pi-r5-${tag}`)).toBe(false);
    expect(existsSync(`D:\\pi-r5-evidence-${tag}`)).toBe(false);
  });

  it.skipIf(process.platform !== "win32")(
    "preserves replacements and retries cleanup of recorded accounts or profiles by SID",
    () => {
      const helper = resolve(scriptDir, "account-ownership.ps1").replaceAll("'", "''");
      const matrix = resolve(scriptDir, "run-matrix.ps1").replaceAll("'", "''");
      const command = `
$ErrorActionPreference = 'Stop'
. '${helper}'
$tokens = $null; $parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile('${matrix}', [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
$definition = $ast.Find({ param($node)
  $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Clear-MatrixAccount'
}, $true)
. ([scriptblock]::Create($definition.Extent.Text))
$RunTag = 'g01w1'
$expectedSid = 'S-1-5-21-111-222-333-1001'
$replacementSid = 'S-1-5-21-111-222-333-1002'
$name = 'pi-r5-public-g01w1'
$ownershipDir = "$env:SystemDrive\\fixture\\process-ownership"
$recordPath = Join-Path $ownershipDir "account-$name.json"
function Test-Path {
  param($LiteralPath)
  if ($LiteralPath -ne $recordPath) { throw 'unexpected record path' }
  return $null -ne $script:ownershipJson
}
function Get-Content {
  param($LiteralPath, [switch]$Raw)
  if ($LiteralPath -ne $recordPath -or -not $Raw) { throw 'unexpected record read' }
  $script:ownershipJson
}
function Get-LocalUser {
  param($ErrorAction)
  if ($script:scenario -eq 'read-denied') { throw 'account query denied' }
  $script:users
}
function Get-CimInstance {
  param($ClassName, $Filter, $ErrorAction)
  if ($ClassName -ne 'Win32_UserProfile' -or $Filter -ne "SID = '$expectedSid'") {
    throw 'unexpected profile query'
  }
  $script:calls.Add('query-profile')
  if ($script:scenario -eq 'wrong-profile') { return $script:profiles }
  $script:profiles | Where-Object { $_.SID -eq $expectedSid }
}
function Remove-CimInstance {
  param($InputObject, [switch]$Confirm, $ErrorAction)
  $script:calls.Add("remove-profile:$($InputObject.SID)")
  if ($script:scenario -eq 'profile-remove-failed') { throw 'profile busy' }
  $script:profiles = @($script:profiles | Where-Object { $_.SID -ne $InputObject.SID })
}
function Remove-LocalUser {
  param($SID, $ErrorAction)
  $script:calls.Add("remove-user:$($SID.Value)")
  if ($script:scenario -eq 'user-remove-failed') { throw 'account busy' }
  $script:users = @($script:users | Where-Object { $_.SID.Value -ne $SID.Value })
}
$results = [ordered]@{}
foreach ($scenario in 'matched','replaced','renamed','orphan','loaded','special','wrong-profile',
    'missing-record','missing-record-absent','pending','malformed','wrong-run','already-clear',
    'read-denied','profile-remove-failed','user-remove-failed') {
  $script:calls = [Collections.Generic.List[string]]::new()
  $user = [pscustomobject]@{ Name = $name; SID = [pscustomobject]@{ Value = $expectedSid } }
  $profile = [pscustomobject]@{ SID = $expectedSid; Loaded = $false; Special = $false }
  $otherProfile = [pscustomobject]@{ SID = $replacementSid; Loaded = $false; Special = $false }
  $script:users = @($user)
  $script:profiles = @($profile)
  $record = [pscustomobject]@{ run_tag = 'g01w1'; name = $name; sid = $expectedSid }
  switch ($scenario) {
    'replaced' { $user.SID.Value = $replacementSid; $script:profiles += $otherProfile }
    'renamed' { $user.Name = 'other-account' }
    'orphan' { $script:users = @(); $script:profiles += $otherProfile }
    'loaded' { $profile.Loaded = $true }
    'special' { $profile.Special = $true }
    'wrong-profile' { $profile.SID = $replacementSid }
    'missing-record' { $record = $null }
    'missing-record-absent' { $record = $null; $script:users = @() }
    'pending' { $record.sid = $null }
    'wrong-run' { $record.run_tag = 'other' }
    'already-clear' { $script:users = @(); $script:profiles = @() }
  }
  $script:ownershipJson = if ($scenario -eq 'malformed') { '{' }
    elseif ($null -ne $record) { ConvertTo-Json -InputObject $record -Compress }
    else { $null }
  $outcome = Clear-MatrixAccount -Name $name
  $results[$scenario] = @{ outcome = $outcome; calls = $script:calls.ToArray() }
  if ($scenario -in @('replaced', 'orphan')) {
    $results[$scenario].remaining_profiles = @($script:profiles | ForEach-Object { $_.SID })
    $results[$scenario].remaining_users = @($script:users | ForEach-Object { $_.SID.Value })
  }
  if ($scenario -eq 'user-remove-failed') {
    $script:scenario = 'retry'
    $script:calls.Clear()
    $retry = Clear-MatrixAccount -Name $name
    $results.retry = @{ outcome = $retry; calls = $script:calls.ToArray() }
  }
}
$results | ConvertTo-Json -Depth 5 -Compress
`;
      const result = spawnSync("powershell.exe", [
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-EncodedCommand", Buffer.from(command, "utf16le").toString("base64"),
      ], { encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "pipe"] });
      if (result.error !== undefined) throw result.error;
      if (result.status !== 0) throw new Error(result.stderr);
      const sid = "S-1-5-21-111-222-333-1001";
      const query = "query-profile";
      const removeProfile = `remove-profile:${sid}`;
      const removeUser = `remove-user:${sid}`;
      const unverified = { outcome: "unverified", calls: [] };
      expect(JSON.parse(result.stdout)).toEqual({
        matched: { outcome: "cleared", calls: [query, removeProfile, removeUser] },
        replaced: {
          outcome: "name_reused",
          calls: [query, removeProfile],
          remaining_profiles: ["S-1-5-21-111-222-333-1002"],
          remaining_users: ["S-1-5-21-111-222-333-1002"],
        },
        renamed: unverified,
        orphan: {
          outcome: "cleared",
          calls: [query, removeProfile],
          remaining_profiles: ["S-1-5-21-111-222-333-1002"],
          remaining_users: [],
        },
        loaded: { outcome: "unverified", calls: [query] },
        special: { outcome: "unverified", calls: [query] },
        "wrong-profile": { outcome: "unverified", calls: [query] },
        "missing-record": unverified,
        "missing-record-absent": { outcome: "not_recorded", calls: [] },
        pending: unverified,
        malformed: unverified,
        "wrong-run": unverified,
        "already-clear": { outcome: "cleared", calls: [query] },
        "read-denied": unverified,
        "profile-remove-failed": { outcome: "unverified", calls: [query, removeProfile] },
        "user-remove-failed": { outcome: "unverified", calls: [query, removeProfile, removeUser] },
        retry: { outcome: "cleared", calls: [query, removeUser] },
      });
    },
  );

  it("uses protected launch records for restart and rollback instead of stopping a PID from evidence", () => {
    const matrix = readScript("run-matrix.ps1");
    expect(matrix).toContain('Grant-Acl -Path $ownershipDir -Entries @(');
    expect(matrix).toContain('Stop-MatrixBrokerPhase -Key "broker"');
    expect(matrix).toContain('Stop-MatrixProcess -Key "$Key-child" -GraceMs 15000');
    expect(matrix).toContain('Stop-MatrixProcess -Key "$key-child"');
    expect(matrix).toContain("Assert-MatrixOwnershipDirectory");
    expect(matrix).not.toMatch(/Stop-Process|TerminateProcess/u);
    const ownership = readScript("process-ownership.ps1");
    expect(ownership).toContain("$process.SafeHandle");
    expect(ownership).toContain("::TerminateProcess($Target.handle, 1)");
  });

  it("keeps temporary passwords inside the process", () => {
    const script = readScript("run-matrix.ps1");
    expect(script).toContain("ConvertTo-SecureString");
    expect(script).toContain("PSCredential");
    expect(script).not.toMatch(/PASSWORD=/u);
    expect(script).not.toMatch(/Write-(?:Host|Output)[^\n]*\$password/u);
    expect(script).not.toMatch(/Set-Content[^\n]*\$password/u);
    expect(script).not.toMatch(/Add-Content[^\n]*\$password/u);
  });

  it("pins minimal pipe rights and the shared protocol version", () => {
    const bridge = readScript("pipe-bridge.ps1");
    expect(bridge).toContain("SetAccessRuleProtection(true, false)");
    expect(bridge).toContain("PipeAccessRights.ReadWrite");
    expect(bridge).toContain("PipeAccessRights.ReadAttributes");
    expect(bridge).toContain("PipeAccessRights.ReadExtendedAttributes");
    expect(bridge).toContain("PipeAccessRights.ReadPermissions");
    expect(bridge).toContain("PipeAccessRights.Synchronize");
    expect(bridge).toContain("AccessControlType.Allow");
    expect(bridge).not.toContain("AccessControlType.Deny");
    expect(bridge).not.toContain("WellKnownSidType.WorldSid");
    expect(bridge).not.toContain("WellKnownSidType.AnonymousSid");

    const clientRule = /new SecurityIdentifier\(clientSid\),([\s\S]{0,400}?)\);/u.exec(bridge);
    expect(clientRule).not.toBeNull();
    expect(clientRule?.[1]).not.toContain("FullControl");

    const ipc = readFileSync(resolve(repoRoot, "src/contracts/ipc.ts"), "utf8");
    const version = /IPC_PROTOCOL_VERSION\s*=\s*(\d+)/u.exec(ipc)?.[1];
    expect(version).toBeDefined();
    // C# 字符串在 PowerShell here-string 内是转义引号形式：\"protocol_version\":1
    expect(bridge).toContain(`\\"protocol_version\\":${String(version)}`);
  });

  it("captures target exit codes in a file instead of Process.ExitCode", () => {
    // Start-Process -Credential 跨登录会话时 Process.ExitCode 可能为空，
    // 曾把空值误判为失败；退出码改由 run-as.ps1 落盘。
    const matrix = readScript("run-matrix.ps1");
    const runAs = readScript("run-as.ps1");
    expect(runAs).toContain("[string]$ExitCodePath");
    expect(runAs).toContain(
      "Set-Content -LiteralPath $ExitCodePath -Value $code -Encoding ASCII",
    );
    expect(matrix).toContain("[string]$ExitCodePath");
    expect(matrix).toContain('if (-not (Test-Path -LiteralPath $ExitCodePath -PathType Leaf))');
    for (const name of ["control", "bypass-runner", "control-status"]) {
      expect(matrix).toContain(`-ExitCodePath (Join-Path $commandsDir "${name}.code")`);
    }
    expect(matrix).toContain('$exitPath = Join-Path $commandsDir "$key.code"');
    expect(matrix).toContain("-Name $key -ExitCodePath $exitPath");
    expect(matrix).not.toContain("return $Process.ExitCode");
  });

  it("gates B3 on actual role, fixture and pipe results", () => {
    const matrix = readScript("run-matrix.ps1");
    const runAs = readScript("run-as.ps1");
    expect(matrix).toContain('$boundaryRoles = @("broker", "public", "runner")');
    expect(matrix).toContain('Wait-EvidenceProbe -Path $brokerEvidence -Probe "broker.runner_status"');
    const boundary = matrix.indexOf('foreach ($boundaryRole in $boundaryRoles)');
    const egress = matrix.indexOf('Start-NodeAs -Key "runner-probe"');
    expect(boundary).toBeGreaterThan(0);
    expect(egress).toBeGreaterThan(boundary);
    expect(matrix.slice(boundary, egress)).toContain('-Role "windows-boundary" -ExpectedBoundarySid $sid');
    expect(matrix.slice(boundary, egress)).toContain('$boundarySummary.sid -cne $sid');
    expect(runAs).toContain('[Security.Principal.WindowsIdentity]::GetCurrent().User.Value');
    expect(runAs).toContain('$env:PI_R5_BOUNDARY_SID = $actualSid');
  });

  it("runs probes only after readiness and keeps smoke data in TEMP", () => {
    const smoke = readScript("dev-smoke.ps1");
    const matrix = readScript("run-matrix.ps1");
    expect(smoke).toContain('Join-Path $env:TEMP "pi-r5b-$tag"');
    expect(smoke).not.toContain("D:\\pi-r5");
    for (const script of [smoke, matrix]) {
      expect(script).toContain('Wait-EvidenceProbe');
      expect(script).toContain('"runner.ready"');
      expect(script).toContain('"broker.ready"');
      expect(script).toContain('*.failed');
    }
    expect(smoke).toContain(
      'Wait-EvidenceProbe -Path $brokerEvidence -Probe "broker.ready" -Seconds $ReadyTimeoutSeconds -MinCount 2',
    );
    expect(matrix).toContain('Wait-EvidenceProbe -Path $brokerRestartEvidence -Probe "broker.ready"');
  });

  it("requires a fresh restart log, matching action and both close outcomes before reporting matrix success", () => {
    const matrix = readScript("run-matrix.ps1");
    const closeFirst = matrix.indexOf('Stop-MatrixBrokerPhase -Key "broker"');
    const firstPhase = matrix.indexOf("Assert-R5B6BrokerPhase -Records (Read-JsonLines -Path $brokerEvidence)");
    const restart = matrix.indexOf('Start-Bridge -Key "broker-restart"');
    const status = matrix.indexOf("Assert-R5B6SameAction -Before $firstStatus -After $restart");
    const closeRestart = matrix.indexOf('Stop-MatrixBrokerPhase -Key "broker-restart"');
    const restartPhase = matrix.indexOf("Assert-R5B6BrokerPhase -Records (Read-JsonLines -Path $brokerRestartEvidence) -Reused");
    const success = matrix.indexOf('Write-Host "matrix ok:');
    expect(closeFirst).toBeGreaterThan(0);
    expect(firstPhase).toBeGreaterThan(closeFirst);
    expect(restart).toBeGreaterThan(firstPhase);
    expect(status).toBeGreaterThan(restart);
    expect(closeRestart).toBeGreaterThan(status);
    expect(restartPhase).toBeGreaterThan(closeRestart);
    expect(success).toBeGreaterThan(restartPhase);
    expect(matrix.slice(restartPhase, success)).toContain("Assert-MatrixNoCanary");
  });
});
