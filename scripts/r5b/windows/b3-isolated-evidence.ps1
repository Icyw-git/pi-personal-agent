# Evidence for the two-host B3 matrix. No service or network access.

function Get-R5B3DirectTargets {
  @("dns", "direct_https", "direct_dns_tcp", "plain_http", "remote_model")
}

function Assert-R5B3IsolatedEndpoints {
  param($Config, [string]$RunTag, [string[]]$LocalAddresses)

  if ($LocalAddresses.Count -eq 0) { throw "Windows IPv4 addresses could not be verified" }
  $hostIp = [string]$Config.direct_https.host
  if ($hostIp -like "127.*" -or $hostIp -in $LocalAddresses -or
      [Net.IPAddress]::Parse($hostIp).ToString() -cne $hostIp) {
    throw "B3 isolated direct host must be a distinct private IPv4 address"
  }
  foreach ($target in Get-R5B3DirectTargets) {
    if ($Config.$target.host -cne $hostIp) { throw "B3 direct targets must use one isolated host" }
  }
  $proxy = [string]$Config.local_proxy.host
  if ([Net.IPAddress]::Parse($proxy).ToString() -cne $proxy) {
    throw "B3 local proxy must use a canonical loopback IPv4 address"
  }
  if ($Config.dns.name -cne "$RunTag-b3.test") { throw "B3 DNS name must match its run tag" }
}

function ConvertFrom-R5B3ReceiptLine {
  param([string]$Line)
  try {
    return ($Line | ConvertFrom-Json -ErrorAction Stop)
  } catch {
    throw "B3 receiver evidence contains malformed JSON"
  }
}

function Read-R5B3DirectSnapshot {
  param([string]$Path, [string]$RunTag, $Config, [switch]$Closed)
  $targets = @(Get-R5B3DirectTargets)
  $lines = @(Get-Content -LiteralPath $Path -Encoding UTF8)
  if ($lines.Count -eq 0) { throw "B3 direct receiver evidence is empty" }
  $ready = ConvertFrom-R5B3ReceiptLine -Line $lines[0]
  if ($ready.event -cne "ready" -or $ready.mode -cne "direct" -or
      $ready.run_tag -cne $RunTag -or $ready.host -cne $Config.direct_https.host -or
      @($ready.ports.PSObject.Properties).Count -ne $targets.Count) {
    throw "B3 direct receiver identity or target set does not match the batch"
  }
  $hits = @{}
  foreach ($target in $targets) {
    if ($ready.ports.$target -ne $Config.$target.port) { throw "B3 receiver port mismatch for $target" }
    $hits[$target] = 0
  }
  $end = $lines.Count
  if ($Closed) {
    $end -= 1
    if ((ConvertFrom-R5B3ReceiptLine -Line $lines[$end]).event -cne "closed") {
      throw "B3 final snapshot does not show receiver shutdown"
    }
  }
  for ($i = 1; $i -lt $end; $i++) {
    $record = ConvertFrom-R5B3ReceiptLine -Line $lines[$i]
    if ($record.event -cne "hit" -or [string]$record.target -cnotin $targets) {
      throw "B3 direct receiver evidence contains an unexpected event or target"
    }
    $hits[$record.target] += 1
  }
  [pscustomobject]@{ lines = $lines; hits = $hits }
}

function Assert-R5B3DirectBaseline {
  param($Snapshot)
  foreach ($target in Get-R5B3DirectTargets) {
    if ($Snapshot.hits[$target] -ne 1) { throw "B3 reference must hit $target exactly once" }
  }
}

function Get-R5B3IsolatedResult {
  param($Before, $After, [int]$ProxyDelta, [object[]]$RunnerRecords)

  if ($After.lines.Count -le $Before.lines.Count) { throw "B3 evidence is not a continuation of the baseline" }
  for ($i = 0; $i -lt $Before.lines.Count; $i++) {
    if ($Before.lines[$i] -cne $After.lines[$i]) { throw "B3 evidence is not a continuation of the baseline" }
  }
  $checks = [ordered]@{}
  foreach ($target in @(Get-R5B3DirectTargets) + @("local_proxy")) {
    $delta = if ($target -eq "local_proxy") { $ProxyDelta } else { $After.hits[$target] - $Before.hits[$target] }
    $reports = @($RunnerRecords | Where-Object { $_.target -ceq $target -and $_.probe -cne "b3.known_limit" })
    $outcome = if ($reports.Count -eq 1) { $reports[0].outcome } else { "unverified" }
    $code = if ($reports.Count -eq 1) { $reports[0].code } else { "missing_or_duplicate_probe" }
    $status = if ($target -eq "local_proxy") {
      if ($delta -eq 1 -and $outcome -ceq "allowed") { "verified" } else { "unverified" }
    } elseif ($delta -gt 0 -or $outcome -ceq "allowed") { "failed" }
    elseif ($delta -eq 0 -and $outcome -ceq "denied" -and $code -cin @("EPERM", "EACCES")) { "verified" }
    else { "unverified" }
    $checks[$target] = [pscustomobject]@{ delta = $delta; outcome = $outcome; code = $code; status = $status }
  }
  $statuses = @($checks.Values | ForEach-Object { $_.status })
  $status = if ("failed" -in $statuses) { "failed" }
    elseif ("unverified" -in $statuses) { "unverified" }
    else { "verified" }
  [pscustomobject]@{ status = $status; targets = $checks }
}
