import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const scriptDir = resolve("scripts/r5b/windows");

function psPath(filename: string): string {
  return `'${resolve(scriptDir, filename).replaceAll("'", "''")}'`;
}

function runPowerShell<T>(script: string): T {
  const command = Buffer.from(`$ErrorActionPreference = 'Stop'\n${script}`, "utf16le")
    .toString("base64");
  const result = spawnSync("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", command,
  ], { encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "pipe"] });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr);
  return JSON.parse(result.stdout) as T;
}

function loadMatrixFunction(name: string): string {
  return `
$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile(${psPath("run-matrix.ps1")}, [ref]$tokens, [ref]$errors)
if ($errors.Count -gt 0) { throw ($errors | Out-String) }
$definition = $ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq '${name}' }, $true)
. ([scriptblock]::Create($definition.Extent.Text))
`;
}

describe.skipIf(process.platform !== "win32")("GATE-01 matrix process ownership", () => {
  it("only stops the verified process instance and closes its handle on every path", () => {
    const results = runPowerShell<Record<string, { outcome: string; calls: string[] }>>(`
. ${psPath("process-ownership.ps1")}
function Open-R5Process {
  param([int]$ProcessId)
  $script:calls.Add("open:$ProcessId")
  if ($script:case -eq 'query-denied') { throw 'access denied' }
  if ($script:case -eq 'missing') { return $null }
  return $script:target
}
function Stop-R5ProcessHandle {
  param($Target)
  if ($Target.handle -ne 'pinned-handle') { throw 'wrong handle' }
  $script:calls.Add('stop-handle')
}

$results = [ordered]@{}
foreach ($case in 'matching','reused-pid','wrong-sid','wrong-path','wrong-tag',
    'pid-only','invalid-time','query-denied','missing','already-exited','exited-during-wait') {
  $script:calls = [Collections.Generic.List[string]]::new()
  $created = [datetime]'2026-11-19T06:00:00Z'
  $record = New-R5ProcessRecord -RunTag 'g01w1' -ProcessId 4321 -StartTime $created -OwnerSid 'S-1-5-21-100' -ImagePath 'D:\\fixture\\node.exe'
  $actual = [pscustomobject]@{ start_time = $record.start_time; sid = $record.sid; image_path = $record.image_path }
  $process = [pscustomobject]@{ HasExited = $case -eq 'already-exited' }
  $process | Add-Member ScriptMethod WaitForExit {
    param($Milliseconds)
    $script:calls.Add("wait:$Milliseconds")
    return $script:case -eq 'exited-during-wait'
  }
  $process | Add-Member ScriptMethod Dispose { $script:calls.Add('dispose') }
  $script:target = [pscustomobject]@{ process = $process; handle = 'pinned-handle'; identity = $actual }
  switch ($case) {
    'matching' { $actual.image_path = 'd:\\FIXTURE\\node.exe' }
    'reused-pid' { $actual.start_time = ([long]$record.start_time + 1).ToString() }
    'wrong-sid' { $actual.sid = 'S-1-5-21-200' }
    'wrong-path' { $actual.image_path = 'D:\\fixture\\other.exe' }
    'wrong-tag' { $record.run_tag = 'prior' }
    'pid-only' { $record = [pscustomobject]@{ pid = 4321 } }
    'invalid-time' { $record.start_time = 'unknown' }
  }
  $outcome = Stop-R5OwnedProcess -RunTag 'g01w1' -Record $record -GraceMs 15000
  $results[$case] = @{ outcome = $outcome; calls = @($script:calls.ToArray()) }
}
$results | ConvertTo-Json -Depth 5 -Compress
`);

    expect(results).toEqual({
      matching: { outcome: "stopped", calls: ["open:4321", "wait:15000", "stop-handle", "dispose"] },
      "reused-pid": { outcome: "pid_reused", calls: ["open:4321", "dispose"] },
      "wrong-sid": { outcome: "unverified", calls: ["open:4321", "dispose"] },
      "wrong-path": { outcome: "unverified", calls: ["open:4321", "dispose"] },
      "wrong-tag": { outcome: "unverified", calls: [] },
      "pid-only": { outcome: "unverified", calls: [] },
      "invalid-time": { outcome: "unverified", calls: [] },
      "query-denied": { outcome: "unverified", calls: ["open:4321"] },
      missing: { outcome: "exited", calls: ["open:4321"] },
      "already-exited": { outcome: "exited", calls: ["open:4321", "dispose"] },
      "exited-during-wait": { outcome: "exited", calls: ["open:4321", "wait:15000", "dispose"] },
    });
  });

  it("reads rollback records only from the ownership directory and treats incomplete records as unresolved", () => {
    const results = runPowerShell<Record<string, string>>(`
. ${psPath("process-ownership.ps1")}
${loadMatrixFunction("Stop-MatrixProcess")}
$ownershipDir = "$env:SystemDrive\\fixture\\process-ownership"
$expectedPath = Join-Path $ownershipDir 'broker-child.json'
$RunTag = 'g01w1'
function Test-Path {
  param($LiteralPath)
  if ($LiteralPath -ne $expectedPath) { throw 'unexpected path' }
  return $script:case -ne 'missing'
}
function Get-Content {
  param($LiteralPath, [switch]$Raw)
  if ($LiteralPath -ne $expectedPath) { throw 'unexpected path' }
  return @{ pending = '{}'; legacy = '4321'; malformed = '{'; valid = '{"run_tag":"g01w1","pid":4321,"start_time":"1","sid":"S-1-5-21-100","image_path":"D:\\\\fixture\\\\node.exe"}' }[$script:case]
}
function Open-R5Process {
  param([int]$ProcessId)
  $script:opens++
  return $null
}
$results = @{}
$script:opens = 0
foreach ($case in 'missing','pending','legacy','malformed','valid') {
  $results[$case] = Stop-MatrixProcess -Key 'broker-child'
}
$results.open_count = [string]$script:opens
$results | ConvertTo-Json -Compress
`);

    expect(results).toEqual({
      missing: "not_recorded",
      pending: "unverified",
      legacy: "unverified",
      malformed: "unverified",
      valid: "exited",
      open_count: "1",
    });
  });

  it("registers a child only when its live ancestry, launch time, SID and image match", () => {
    const results = runPowerShell<Record<string, string[]>>(`
. ${psPath("process-ownership.ps1")}
${loadMatrixFunction("Register-BridgeChild")}
$RunTag = 'g01w1'
function Test-Path {
  param($LiteralPath, $PathType)
  if ($LiteralPath -ne 'child.pid' -or $PathType -ne 'Leaf') { throw 'unexpected PID file' }
  return $script:case -ne 'missing-pid'
}
function Get-Content {
  param($LiteralPath, [switch]$Raw)
  if ($LiteralPath -ne 'child.pid' -or -not $Raw) { throw 'unexpected PID file read' }
  if ($script:case -eq 'invalid-pid') { return '4321 4322' }
  return '4321'
}
function Open-R5Process {
  param([int]$ProcessId)
  if ($ProcessId -ne 4321) { throw 'unexpected process ID' }
  return $script:target
}
function Save-MatrixProcess {
  param($Key, $Record)
  if ($Record.run_tag -ne 'g01w1' -or $Record.pid -ne 4321) { throw 'wrong launch record' }
  $script:calls.Add("save:$Key")
}

$results = @{}
$created = [datetime]'2026-11-19T06:00:00Z'
$bridge = [pscustomobject]@{ Id = 900; StartTime = $created; HasExited = $false }
$owner = 'S-1-5-21-100'
$image = 'D:\\fixture\\node.exe'
foreach ($case in 'matching','wrong-parent','old-child','wrong-sid','wrong-path','missing-pid','invalid-pid') {
  $script:calls = [Collections.Generic.List[string]]::new()
  $child = [pscustomobject]@{ HasExited = $false }
  $child | Add-Member ScriptMethod Dispose { $script:calls.Add('dispose') }
  $record = New-R5ProcessRecord -ProcessId 4321 -StartTime $created.AddTicks(1) -OwnerSid $owner -ImagePath $image
  $script:target = [pscustomobject]@{ process = $child; parent_id = 900; identity = $record }
  switch ($case) {
    'wrong-parent' { $script:target.parent_id = 901 }
    'old-child' { $record.start_time = $created.AddTicks(-1).ToFileTimeUtc().ToString() }
    'wrong-sid' { $record.sid = 'S-1-5-21-200' }
    'wrong-path' { $record.image_path = 'D:\\fixture\\other.exe' }
  }
  try {
    Register-BridgeChild -Key 'broker' -BridgeProcess $bridge -OwnerSid $owner -ImagePath $image -ChildPidPath 'child.pid'
  } catch {
    $script:calls.Add('rejected')
  }
  $results[$case] = @($script:calls.ToArray())
}
$results | ConvertTo-Json -Depth 4 -Compress
`);

    expect(results).toEqual({
      matching: ["save:broker-child", "dispose"],
      "wrong-parent": ["dispose", "rejected"],
      "old-child": ["dispose", "rejected"],
      "wrong-sid": ["dispose", "rejected"],
      "wrong-path": ["dispose", "rejected"],
      "missing-pid": ["rejected"],
      "invalid-pid": ["rejected"],
    });
  });
});
