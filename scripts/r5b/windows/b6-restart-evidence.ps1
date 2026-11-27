# Verifies Windows B6 evidence after an orderly broker exit.

function Assert-R5B6BrokerPhase {
  param([object[]]$Records, [switch]$Reused)

  $phase = if ($Reused) { "restarted broker" } else { "first broker" }
  $lifecycle = @($Records | Where-Object { $_.probe -ceq "broker.ready" -or $_.probe -clike "shutdown.*" })
  if ($lifecycle.Count -ne 3 -or $lifecycle[0].probe -cne "broker.ready" -or
      $lifecycle[1].probe -cne "shutdown.begin" -or $lifecycle[2].probe -cne "shutdown.outcome" -or
      @($lifecycle | Where-Object { $_.unit -cne "private_broker" }).Count -ne 0 -or
      @($Records | Where-Object { $_.probe -ceq "broker.failed" }).Count -ne 0) {
    throw "B6 $phase has an incomplete or ambiguous lifecycle"
  }

  $ready, $begin, $closed = $lifecycle
  if ($ready.state -cne "ready" -or $ready.accepting -isnot [bool] -or -not $ready.accepting -or
      $ready.plan_reused -isnot [bool] -or $ready.plan_reused -ne $Reused.IsPresent) {
    throw "B6 $phase did not report the expected ready and plan reuse state"
  }
  if ($begin.signal -cne "stdin_end" -or $closed.clean -isnot [bool] -or -not $closed.clean -or
      $closed.timed_out -isnot [array] -or $closed.timed_out.Count -ne 0 -or
      $closed.failed -isnot [array] -or $closed.failed.Count -ne 0) {
    throw "B6 $phase did not shut down cleanly through stdin"
  }
  foreach ($record in @($ready, $closed)) {
    $calls = $record.connector_calls
    if (($calls -isnot [int] -and $calls -isnot [long]) -or $calls -ne 0) {
      throw "B6 $phase connector call count was not zero"
    }
  }
}

function Get-R5B6StatusEvidence {
  param([object[]]$Records, [switch]$Restarted)

  $probe = if ($Restarted) { "control.status_only" } else { "control.action_status" }
  $statuses = @($Records | Where-Object { $_.probe -ceq $probe })
  if ($statuses.Count -ne 1 -or $statuses[0].ok -isnot [bool] -or -not $statuses[0].ok -or
      $statuses[0].execution_state -cne "awaiting_approval" -or
      $statuses[0].action_ref_sha256 -cnotmatch '^[0-9a-f]{64}$') {
    throw "B6 $probe did not provide one valid read-only status"
  }
  if ($Restarted -and $Records.Count -ne 1) {
    throw "B6 restarted control emitted more than its read-only status"
  }
  return $statuses[0]
}

function Assert-R5B6SameAction {
  param($Before, $After)
  if ($Before.action_ref_sha256 -cne $After.action_ref_sha256) {
    throw "B6 read-only status returned a different action after restart"
  }
}
