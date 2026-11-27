import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const helper = resolve("scripts/r5b/windows/firewall-ownership.ps1").replaceAll("'", "''");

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

describe.skipIf(process.platform !== "win32")("GATE-01 firewall ownership", () => {
  it("removes only the exact rule created by this run", () => {
    const results = runPowerShell<Record<string, { outcome: string; calls: string[] }>>(`
. '${helper}'
Add-Type -TypeDefinition 'public enum FixtureEnabled { False = 0, True = 1 }'
$record = New-R5FirewallRecord -RunTag 'g01w1' -Key 'block-out' \`
  -Name '{rule-1}' -DisplayName 'pi-r5-private-block-out-g01w1' \`
  -Direction Outbound -Action Block -Program 'D:\\fixture\\private-runner.exe' \`
  -RemoteAddress @() -Profile Any -Enabled $true \`
  -Description 'R5-b Windows matrix synthetic runner (g01w1)'

$results = [ordered]@{}
foreach ($scenario in 'matching-block','matching-loopback','wrong-action','wrong-program',
    'wrong-description','wrong-enabled','enum-false','wrong-remote','missing-rule','same-display-replacement',
    'ambiguous','query-denied') {
  $script:scenario = $scenario
  $script:calls = [Collections.Generic.List[string]]::new()
  $rule = [pscustomobject]@{
    Name = '{rule-1}'
    DisplayName = 'pi-r5-private-block-out-g01w1'
    Direction = 'Outbound'
    Action = 'Block'
    Profile = 'Any'
    Enabled = $true
    Description = 'R5-b Windows matrix synthetic runner (g01w1)'
  }
  $program = [pscustomobject]@{ Program = 'D:\\FIXTURE\\private-runner.exe' }
  $address = [pscustomobject]@{ RemoteAddress = 'Any' }
  $candidateRecord = $record.PSObject.Copy()
  switch ($scenario) {
    'matching-loopback' {
      $candidateRecord = $record.PSObject.Copy()
      $candidateRecord.key = 'allow-loopback'
      $candidateRecord.name = '{rule-2}'
      $candidateRecord.display_name = 'pi-r5-private-allow-loopback-g01w1'
      $candidateRecord.Action = 'Allow'
      $candidateRecord.remote_address = @('127.0.0.1')
      $rule.Name = '{rule-2}'
      $rule.DisplayName = $candidateRecord.display_name
      $rule.Action = 'Allow'
      $address.RemoteAddress = '127.0.0.1'
    }
    'wrong-action' { $rule.Action = 'Allow' }
    'wrong-program' { $program.Program = 'D:\\fixture\\other.exe' }
    'wrong-description' { $rule.Description = 'other rule' }
    'wrong-enabled' { $rule.Enabled = $false }
    'enum-false' { $rule.Enabled = [FixtureEnabled]::False }
    'wrong-remote' { $address.RemoteAddress = '127.0.0.1' }
  }
  function Get-NetFirewallRule {
    param($Name, $DisplayName, $ErrorAction)
    $script:calls.Add("rule:" + $Name + ":" + $DisplayName)
    if ($script:scenario -eq 'query-denied') { throw 'access denied' }
    if ($null -ne $Name) {
      if ($script:scenario -eq 'missing-rule' -or $script:scenario -eq 'same-display-replacement') {
        return
      }
      if ($script:scenario -eq 'ambiguous') { $rule; $rule; return }
      $rule
      return
    }
    if ($script:scenario -eq 'same-display-replacement') {
      [pscustomobject]@{
        Name = '{replacement}'
        DisplayName = 'pi-r5-private-block-out-g01w1'
      }
    }
  }
  function Get-NetFirewallApplicationFilter {
    param($AssociatedNetFirewallRule, $ErrorAction)
    $script:calls.Add('program-filter')
    $program
  }
  function Get-NetFirewallAddressFilter {
    param($AssociatedNetFirewallRule, $ErrorAction)
    $script:calls.Add('address-filter')
    $address
  }
  function Remove-NetFirewallRule {
    param($Name, $ErrorAction)
    $script:calls.Add("remove:$Name")
  }
  $key = if ($scenario -eq 'matching-loopback') { 'allow-loopback' } else { 'block-out' }
  $outcome = Remove-R5OwnedFirewallRule -RunTag 'g01w1' -Key $key \`
    -DisplayName $candidateRecord.display_name -Record $candidateRecord
  $results[$scenario] = @{ outcome = $outcome; calls = @($script:calls.ToArray()) }
}
$results | ConvertTo-Json -Depth 5 -Compress
`);

    expect(results).toEqual({
      "matching-block": {
        outcome: "cleared",
        calls: [
          "rule:{rule-1}:",
          "program-filter",
          "address-filter",
          "remove:{rule-1}",
        ],
      },
      "matching-loopback": {
        outcome: "cleared",
        calls: [
          "rule:{rule-2}:",
          "program-filter",
          "address-filter",
          "remove:{rule-2}",
        ],
      },
      "wrong-action": {
        outcome: "unverified",
        calls: ["rule:{rule-1}:", "program-filter", "address-filter"],
      },
      "wrong-program": {
        outcome: "unverified",
        calls: ["rule:{rule-1}:", "program-filter", "address-filter"],
      },
      "wrong-description": {
        outcome: "unverified",
        calls: ["rule:{rule-1}:", "program-filter", "address-filter"],
      },
      "wrong-enabled": {
        outcome: "unverified",
        calls: ["rule:{rule-1}:", "program-filter", "address-filter"],
      },
      "enum-false": {
        outcome: "unverified",
        calls: ["rule:{rule-1}:", "program-filter", "address-filter"],
      },
      "wrong-remote": {
        outcome: "unverified",
        calls: ["rule:{rule-1}:", "program-filter", "address-filter"],
      },
      "missing-rule": {
        outcome: "cleared",
        calls: [
          "rule:{rule-1}:",
          "rule::",
        ],
      },
      "same-display-replacement": {
        outcome: "unverified",
        calls: [
          "rule:{rule-1}:",
          "rule::",
        ],
      },
      ambiguous: {
        outcome: "unverified",
        calls: ["rule:{rule-1}:"],
      },
      "query-denied": {
        outcome: "unverified",
        calls: ["rule:{rule-1}:"],
      },
    });
  });

  it("treats missing records as clean when no replacement exists and preserves replacements", () => {
    const results = runPowerShell<Record<string, string>>(`
. '${helper}'
$displayName = 'pi-r5-private-block-out-g01w1'
function Get-NetFirewallRule {
  param($Name, $DisplayName, $ErrorAction)
  if ($script:scenario -eq 'missing' -or $script:scenario -eq 'missing-record') { return }
  [pscustomobject]@{
    Name = '{replacement}'
    DisplayName = 'pi-r5-private-block-out-g01w1'
  }
}
function Remove-NetFirewallRule {
  param($Name, $ErrorAction)
  throw 'must not delete'
}
$results = @{}
foreach ($scenario in 'pending','wrong-run','wrong-key','missing','missing-record',
    'missing-record-replacement','malformed-name') {
  $script:scenario = $scenario
  $record = [pscustomobject]@{
    run_tag = 'g01w1'
    key = 'block-out'
    name = '{rule-1}'
    display_name = $displayName
    direction = 'Outbound'
    action = 'Block'
    program = 'D:\\fixture\\private-runner.exe'
    remote_address = @()
    profile = 'Any'
    enabled = $true
    description = 'R5-b Windows matrix synthetic runner (g01w1)'
  }
  switch ($scenario) {
    'pending' { $record.PSObject.Properties.Remove('program') }
    'wrong-run' { $record.run_tag = 'other' }
    'wrong-key' { $record.key = 'allow-loopback' }
    'malformed-name' { $record.name = '' }
  }
  $candidate = if ($scenario -like 'missing-record*') { $null } else { $record }
  $results[$scenario] = Remove-R5OwnedFirewallRule -RunTag 'g01w1' -Key 'block-out' \`
    -DisplayName $displayName -Record $candidate
}
$results | ConvertTo-Json -Compress
`);

    expect(results).toEqual({
      pending: "unverified",
      "wrong-run": "unverified",
      "wrong-key": "unverified",
      missing: "cleared",
      "missing-record": "not_recorded",
      "missing-record-replacement": "unverified",
      "malformed-name": "unverified",
    });
  });
});
