import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const helper = resolve("scripts/r5b/windows/run-root-ownership.ps1").replaceAll("'", "''");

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

describe.skipIf(process.platform !== "win32")("GATE-01 run root ownership", () => {
  it("deletes only a matching non-reparse run root", () => {
    const results = runPowerShell<Record<string, { status: string; remove: string; calls: string[] }>>(`
. '${helper}'
$root = "$env:SystemDrive\\fixture\\pi-r5-g01w1"
$recordPath = Join-Path $root 'process-ownership\\run-root.json'
$created = [datetime]'2026-11-19T06:00:00Z'

function Test-Path {
  param($LiteralPath, $PathType)
  if ($LiteralPath -eq $root) { return $script:rootExists }
  if ($LiteralPath -eq $recordPath) { return $script:recordExists }
  throw 'unexpected path query'
}
function Get-Item {
  param($LiteralPath, [switch]$Force, $ErrorAction)
  $script:calls.Add("item:$LiteralPath")
  if ($LiteralPath -eq $root) { return $script:rootItem }
  if ($LiteralPath -eq $recordPath) { return $script:recordItem }
  throw 'unexpected item query'
}
function Get-Content {
  param($LiteralPath, [switch]$Raw, $ErrorAction)
  if ($LiteralPath -ne $recordPath -or -not $Raw) { throw 'unexpected record read' }
  $script:recordJson
}
function Remove-Item {
  param($LiteralPath, [switch]$Recurse, [switch]$Force, $ErrorAction)
  $script:calls.Add("remove:$LiteralPath")
  if ($script:case -eq 'remove-fails') { throw 'busy' }
  if ($script:case -ne 'remove-leaves-root') {
    $script:rootExists = $false
    $script:recordExists = $false
  }
}

$results = [ordered]@{}
foreach ($case in 'verified','root-missing','record-missing','root-reparse','record-reparse',
    'wrong-run','wrong-root','wrong-creation','malformed','missing-both',
    'remove-fails','remove-leaves-root') {
  $script:case = $case
  $script:calls = [Collections.Generic.List[string]]::new()
  $script:rootExists = $true
  $script:recordExists = $true
  $script:rootItem = [pscustomobject]@{
    PSIsContainer = $true
    Attributes = [IO.FileAttributes]::Directory
    CreationTimeUtc = $created
  }
  $script:recordItem = [pscustomobject]@{
    PSIsContainer = $false
    Attributes = [IO.FileAttributes]::Normal
  }
  $record = New-R5RunRootRecord -RunTag 'g01w1' -Root $root -CreationTimeUtc $created
  switch ($case) {
    'root-missing' { $script:rootExists = $false }
    'record-missing' { $script:recordExists = $false }
    'root-reparse' { $script:rootItem.Attributes = [IO.FileAttributes]::ReparsePoint }
    'record-reparse' { $script:recordItem.Attributes = [IO.FileAttributes]::ReparsePoint }
    'wrong-run' { $record.run_tag = 'other' }
    'wrong-root' { $record.root = "$env:SystemDrive\\fixture\\other" }
    'wrong-creation' { $record.created_utc = [long]$record.created_utc + 1 }
    'missing-both' { $script:rootExists = $false; $script:recordExists = $false }
  }
  $script:recordJson = if ($case -eq 'malformed') { '{' }
    else { ConvertTo-Json -InputObject $record -Compress }
  $status = Get-R5RunRootStatus -RunTag 'g01w1' -Root $root -RecordPath $recordPath
  $remove = if ($status -eq 'verified') {
    Remove-R5OwnedRunRoot -RunTag 'g01w1' -Root $root -RecordPath $recordPath
  } else {
    'not_attempted'
  }
  $results[$case] = @{
    status = $status
    remove = $remove
    calls = @($script:calls.ToArray())
  }
}
$results | ConvertTo-Json -Depth 5 -Compress
`);

    const drive = process.env.SystemDrive ?? "C:";
    const normalized = JSON.parse(
      JSON.stringify(results).replaceAll(`${drive}\\`, "D:\\"),
    ) as typeof results;
    expect(normalized).toEqual({
      verified: {
        status: "verified",
        remove: "cleared",
        calls: [
          "item:D:\\fixture\\pi-r5-g01w1",
          "item:D:\\fixture\\pi-r5-g01w1\\process-ownership\\run-root.json",
          "item:D:\\fixture\\pi-r5-g01w1",
          "item:D:\\fixture\\pi-r5-g01w1\\process-ownership\\run-root.json",
          "remove:D:\\fixture\\pi-r5-g01w1",
        ],
      },
      "root-missing": { status: "unverified", remove: "not_attempted", calls: [] },
      "record-missing": { status: "unverified", remove: "not_attempted", calls: [] },
      "root-reparse": {
        status: "unverified",
        remove: "not_attempted",
        calls: [
          "item:D:\\fixture\\pi-r5-g01w1",
          "item:D:\\fixture\\pi-r5-g01w1\\process-ownership\\run-root.json",
        ],
      },
      "record-reparse": {
        status: "unverified",
        remove: "not_attempted",
        calls: [
          "item:D:\\fixture\\pi-r5-g01w1",
          "item:D:\\fixture\\pi-r5-g01w1\\process-ownership\\run-root.json",
        ],
      },
      "wrong-run": {
        status: "unverified",
        remove: "not_attempted",
        calls: [
          "item:D:\\fixture\\pi-r5-g01w1",
          "item:D:\\fixture\\pi-r5-g01w1\\process-ownership\\run-root.json",
        ],
      },
      "wrong-root": {
        status: "unverified",
        remove: "not_attempted",
        calls: [
          "item:D:\\fixture\\pi-r5-g01w1",
          "item:D:\\fixture\\pi-r5-g01w1\\process-ownership\\run-root.json",
        ],
      },
      "wrong-creation": {
        status: "unverified",
        remove: "not_attempted",
        calls: [
          "item:D:\\fixture\\pi-r5-g01w1",
          "item:D:\\fixture\\pi-r5-g01w1\\process-ownership\\run-root.json",
        ],
      },
      malformed: {
        status: "unverified",
        remove: "not_attempted",
        calls: [
          "item:D:\\fixture\\pi-r5-g01w1",
          "item:D:\\fixture\\pi-r5-g01w1\\process-ownership\\run-root.json",
        ],
      },
      "missing-both": { status: "not_recorded", remove: "not_attempted", calls: [] },
      "remove-fails": {
        status: "verified",
        remove: "unverified",
        calls: [
          "item:D:\\fixture\\pi-r5-g01w1",
          "item:D:\\fixture\\pi-r5-g01w1\\process-ownership\\run-root.json",
          "item:D:\\fixture\\pi-r5-g01w1",
          "item:D:\\fixture\\pi-r5-g01w1\\process-ownership\\run-root.json",
          "remove:D:\\fixture\\pi-r5-g01w1",
        ],
      },
      "remove-leaves-root": {
        status: "verified",
        remove: "unverified",
        calls: [
          "item:D:\\fixture\\pi-r5-g01w1",
          "item:D:\\fixture\\pi-r5-g01w1\\process-ownership\\run-root.json",
          "item:D:\\fixture\\pi-r5-g01w1",
          "item:D:\\fixture\\pi-r5-g01w1\\process-ownership\\run-root.json",
          "remove:D:\\fixture\\pi-r5-g01w1",
        ],
      },
    });
  });
});
