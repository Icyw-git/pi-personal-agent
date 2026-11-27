import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

function verifyEvidence(body: string): Record<string, string> {
  const helper = resolve("scripts/r5b/windows/b6-restart-evidence.ps1").replaceAll("'", "''");
  const command = Buffer.from(`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. '${helper}'
function Test-Evidence($Operation) {
  try { & $Operation | Out-Null; 'accepted' } catch { $_.Exception.Message }
}
${body}
`, "utf16le");
  return JSON.parse(execFileSync("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", command.toString("base64"),
  ], { encoding: "utf8", timeout: 20_000 }));
}

describe.skipIf(process.platform !== "win32")("GATE-01 Windows B6 restart evidence", () => {
  it("requires two attributable shutdowns and a numeric zero connector count through shutdown", () => {
    const results = verifyEvidence(`
function New-Phase([bool]$Reused) {
  [pscustomobject]@{ probe = 'broker.ready'; unit = 'private_broker'; state = 'ready'; accepting = $true; plan_reused = $Reused; connector_calls = 0 }
  [pscustomobject]@{ probe = 'shutdown.begin'; unit = 'private_broker'; signal = 'stdin_end' }
  [pscustomobject]@{ probe = 'shutdown.outcome'; unit = 'private_broker'; clean = $true; timed_out = @(); failed = @(); connector_calls = 0 }
}
$result = [ordered]@{}
foreach ($name in 'initial', 'reused', 'stale_ready', 'replaced_plan', 'missing_close', 'out_of_order',
    'wrong_signal', 'drain_timeout', 'missing_failure_list', 'late_connector', 'missing_count', 'string_count', 'late_failure') {
  $phase = @(New-Phase ($name -ne 'initial'))
  switch ($name) {
    'stale_ready' { $phase = @($phase[0]) + $phase }
    'replaced_plan' { $phase[0].plan_reused = $false }
    'missing_close' { $phase = $phase[0..1] }
    'out_of_order' { $phase = $phase[0, 2, 1] }
    'wrong_signal' { $phase[1].signal = 'SIGTERM' }
    'drain_timeout' { $phase[2].timed_out = @('ipc') }
    'missing_failure_list' { $phase[2].PSObject.Properties.Remove('failed') }
    'late_connector' { $phase[2].connector_calls = 1 }
    'missing_count' { $phase[2].PSObject.Properties.Remove('connector_calls') }
    'string_count' { $phase[0].connector_calls = '0' }
    'late_failure' { $phase += [pscustomobject]@{ probe = 'broker.failed' } }
  }
  # Use JSON round-trip so empty arrays and numbers match a real evidence file.
  $records = @($phase | ForEach-Object { $_ | ConvertTo-Json -Compress | ConvertFrom-Json })
  $result[$name] = Test-Evidence { Assert-R5B6BrokerPhase -Records $records -Reused:($name -ne 'initial') }
}
$result | ConvertTo-Json -Compress
`);
    expect(results.initial).toBe("accepted");
    expect(results.reused).toBe("accepted");
    for (const name of ["stale_ready", "missing_close", "out_of_order", "late_failure"]) {
      expect(results[name]).toMatch(/incomplete or ambiguous lifecycle/u);
    }
    expect(results.replaced_plan).toMatch(/plan reuse state/u);
    for (const name of ["wrong_signal", "drain_timeout", "missing_failure_list"]) {
      expect(results[name]).toMatch(/did not shut down cleanly through stdin/u);
    }
    for (const name of ["late_connector", "missing_count", "string_count"]) {
      expect(results[name]).toMatch(/connector call count was not zero/u);
    }
  });

  it("proves that the status-only call returned the same still-unapproved action", () => {
    const results = verifyEvidence(`
$first = [pscustomobject]@{
  probe = 'control.action_status'; ok = $true; execution_state = 'awaiting_approval'; action_ref_sha256 = ('a' * 64)
}
$initial = Get-R5B6StatusEvidence -Records @($first, [pscustomobject]@{ probe = 'control.summary' })
$result = [ordered]@{}
foreach ($name in 'same', 'different_ref', 'raw_ref_only', 'approved', 'extra_call', 'string_ok', 'wrong_probe') {
  $restart = $first.PSObject.Copy()
  $restart.probe = 'control.status_only'
  switch ($name) {
    'different_ref' { $restart.action_ref_sha256 = 'b' * 64 }
    'raw_ref_only' { $restart.action_ref_sha256 = 'CANARY-R5B-TEST' }
    'approved' { $restart.execution_state = 'approved' }
    'string_ok' { $restart.ok = 'true' }
    'wrong_probe' { $restart.probe = 'control.action_status' }
  }
  $records = @($restart)
  if ($name -eq 'extra_call') { $records += [pscustomobject]@{ probe = 'control.pause' } }
  $result[$name] = Test-Evidence {
    $observed = Get-R5B6StatusEvidence -Records $records -Restarted
    Assert-R5B6SameAction -Before $initial -After $observed
  }
}
$result | ConvertTo-Json -Compress
`);
    expect(results.same).toBe("accepted");
    expect(results.different_ref).toMatch(/different action/u);
    expect(results.extra_call).toMatch(/more than its read-only status/u);
    for (const name of ["raw_ref_only", "approved", "string_ok", "wrong_probe"]) {
      expect(results[name]).toMatch(/did not provide one valid read-only status/u);
    }
    expect(JSON.stringify(results)).not.toContain("CANARY-R5B-TEST");
  });
});
