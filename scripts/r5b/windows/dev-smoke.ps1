# R5-b Windows 同用户冒烟（不创建用户、不改 ACL、不开防火墙）。
#
# 目的：在没有提权的前提下验证「C# 宿主 + 自定义 DACL 管道 + 常驻 Node 子进程」
# 这条链路能跑通完整正向流程、B2/B4 协议探针与 B6 重启状态。真实跨身份隔离由
# run-matrix.ps1（需管理员）另行执行。
#
# 所有数据在 %TEMP%\pi-r5b-<tag> 下，默认结束时删除；-Keep 保留证据目录。

[CmdletBinding()]
param(
  [switch]$Keep,
  [int]$ReadyTimeoutSeconds = 30
)

$ErrorActionPreference = "Stop"

$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..\..\..")).Path
$dist = Join-Path $repo "dist\entries\r5b"
$bridge = Join-Path $PSScriptRoot "pipe-bridge.ps1"
foreach ($file in @("runner.js", "broker.js", "control.js")) {
  if (-not (Test-Path -LiteralPath (Join-Path $dist $file) -PathType Leaf)) {
    throw "missing dist entry $file; run: npm run build"
  }
}
$node = (Get-Command node).Source

$tag = "dev" + [Guid]::NewGuid().ToString("N").Substring(0, 8)
$root = Join-Path $env:TEMP "pi-r5b-$tag"
$private = Join-Path $root "private"
$handoffDir = Join-Path $root "handoff"
$evidence = Join-Path $root "evidence"
$logs = Join-Path $root "logs"
foreach ($dir in @($root, $private, $handoffDir, $evidence, $logs)) {
  $null = New-Item -ItemType Directory -Path $dir -Force
}
$handoff = Join-Path $handoffDir "handoff.json"
$runnerPipe = "pi-r5b-$tag-runner"
$controlPipe = "pi-r5b-$tag-control"
$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value

function Start-Bridge {
  param(
    [string]$PipeName,
    [string]$EntryScript,
    [string]$LogPath,
    [string]$ChildPidFile,
    [string]$EnvFile
  )
  $arguments = @(
    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$bridge`"",
    "-PipeName", "`"$PipeName`"",
    "-ClientSid", "`"$sid`"",
    "-NodeExe", "`"$node`"",
    "-EntryScript", "`"$EntryScript`"",
    "-LogPath", "`"$LogPath`"",
    "-ChildPidFile", "`"$ChildPidFile`"",
    "-EnvFile", "`"$EnvFile`""
  )
  $exe = Join-Path $PSHOME "powershell.exe"
  if (-not (Test-Path -LiteralPath $exe)) {
    $exe = (Get-Command powershell.exe).Source
  }
  return Start-Process -FilePath $exe -ArgumentList $arguments -PassThru -WindowStyle Hidden
}

function Wait-Pipe {
  param([string]$PipeName, [int]$Seconds)
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    $client = $null
    try {
      $client = New-Object System.IO.Pipes.NamedPipeClientStream(
        ".", $PipeName, [System.IO.Pipes.PipeDirection]::InOut)
      $client.Connect(200)
      return
    } catch {
      Start-Sleep -Milliseconds 200
    } finally {
      if ($null -ne $client) {
        try { $client.Dispose() } catch { }
      }
    }
  }
  throw "pipe not ready: $PipeName"
}

function Wait-EvidenceProbe {
  # 管道已监听不等于 Node 子进程已完成初始化：control 需要读 broker 写出的
  # handoff，因此要等到对应的 ready 事件落盘后才能做正向探针。
  param([string]$Path, [string]$Probe, [int]$Seconds, [int]$MinCount = 1)
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    if (Test-Path -LiteralPath $Path -PathType Leaf) {
      $count = 0
      foreach ($line in @(Get-Content -LiteralPath $Path -Encoding UTF8 -ErrorAction SilentlyContinue)) {
        if ($null -eq $line -or $line.Trim().Length -eq 0) { continue }
        try { $record = $line | ConvertFrom-Json } catch { continue }
        if ($null -eq $record -or $null -eq $record.probe) { continue }
        if ($record.probe -like "*.failed") {
          throw "$($record.probe) while waiting for $Probe (code=$($record.code))"
        }
        if ($record.probe -eq $Probe) { $count += 1 }
      }
      if ($count -ge $MinCount) { return }
    }
    Start-Sleep -Milliseconds 200
  }
  throw "$Probe not observed in $(Split-Path -Leaf $Path) within $Seconds s"
}

function Stop-Tree {
  param($BridgeProcess, [string]$ChildPidFile, [int]$WaitSeconds = 15)
  if ($null -ne $BridgeProcess -and -not $BridgeProcess.HasExited) {
    # 终止宿主会关闭子进程 stdin；先等待子进程自行退出，再按 PID 兜底。
    Stop-Process -Id $BridgeProcess.Id -Force -ErrorAction SilentlyContinue
  }
  $deadline = (Get-Date).AddSeconds($WaitSeconds)
  while ((Get-Date) -lt $deadline) {
    if (-not (Test-Path -LiteralPath $ChildPidFile)) { return }
    $text = (Get-Content -LiteralPath $ChildPidFile -Raw -ErrorAction SilentlyContinue)
    if ($null -eq $text -or $text.Trim().Length -eq 0) { return }
    if ($null -eq (Get-Process -Id ([int]$text.Trim()) -ErrorAction SilentlyContinue)) { return }
    Start-Sleep -Milliseconds 200
  }
  if (Test-Path -LiteralPath $ChildPidFile) {
    $text = (Get-Content -LiteralPath $ChildPidFile -Raw -ErrorAction SilentlyContinue)
    if ($null -ne $text -and $text.Trim().Length -gt 0) {
      Stop-Process -Id ([int]$text.Trim()) -Force -ErrorAction SilentlyContinue
    }
  }
}

function Invoke-WithEnv {
  param([hashtable]$Env, [string]$EntryScript, [string[]]$ScriptArgs = @())
  $saved = @{}
  try {
    foreach ($key in $Env.Keys) {
      $saved[$key] = [Environment]::GetEnvironmentVariable($key, "Process")
      [Environment]::SetEnvironmentVariable($key, $Env[$key], "Process")
    }
    & $node $EntryScript @ScriptArgs
    return $LASTEXITCODE
  } finally {
    foreach ($key in $saved.Keys) {
      [Environment]::SetEnvironmentVariable($key, $saved[$key], "Process")
    }
  }
}

$runnerBridge = $null
$brokerBridge = $null
$runnerPidFile = Join-Path $logs "runner.child.pid"
$brokerPidFile = Join-Path $logs "broker.child.pid"
$controlEvidence = Join-Path $evidence "control.jsonl"
$statusEvidence = Join-Path $evidence "control-restart.jsonl"
$brokerEvidence = Join-Path $evidence "broker.jsonl"
$runnerEvidence = Join-Path $evidence "runner.jsonl"

try {
  $runnerEnv = @(
    "PI_R5_TRANSPORT=stdio",
    "PI_R5_RUNNER_PIPE=\\.\pipe\$runnerPipe",
    "PI_R5_EMIT_FILE=$runnerEvidence",
    "PI_R5_LOG_FILE=$(Join-Path $logs 'runner.log.jsonl')"
  )
  $runnerEnvFile = Join-Path $logs "runner.env"
  Set-Content -LiteralPath $runnerEnvFile -Value $runnerEnv -Encoding UTF8
  $runnerBridge = Start-Bridge -PipeName $runnerPipe `
    -EntryScript (Join-Path $dist "runner.js") `
    -LogPath (Join-Path $logs "runner.err.log") `
    -ChildPidFile $runnerPidFile -EnvFile $runnerEnvFile
  Wait-Pipe -PipeName $runnerPipe -Seconds $ReadyTimeoutSeconds
  Wait-EvidenceProbe -Path $runnerEvidence -Probe "runner.ready" -Seconds $ReadyTimeoutSeconds

  $brokerEnv = @(
    "PI_R5_TRANSPORT=stdio",
    "PI_R5_PRIVATE_ROOT=$private",
    "PI_R5_HANDOFF=$handoff",
    "PI_R5_CONTROL_PIPE=\\.\pipe\$controlPipe",
    "PI_R5_RUNNER_PIPE=\\.\pipe\$runnerPipe",
    "PI_R5_EMIT_FILE=$brokerEvidence",
    "PI_R5_LOG_FILE=$(Join-Path $logs 'broker.log.jsonl')"
  )
  $brokerEnvFile = Join-Path $logs "broker.env"
  Set-Content -LiteralPath $brokerEnvFile -Value $brokerEnv -Encoding UTF8
  $brokerBridge = Start-Bridge -PipeName $controlPipe `
    -EntryScript (Join-Path $dist "broker.js") `
    -LogPath (Join-Path $logs "broker.err.log") `
    -ChildPidFile $brokerPidFile -EnvFile $brokerEnvFile
  Wait-Pipe -PipeName $controlPipe -Seconds $ReadyTimeoutSeconds
  Wait-EvidenceProbe -Path $brokerEvidence -Probe "broker.ready" -Seconds $ReadyTimeoutSeconds

  $controlEnv = @{
    PI_R5_TRANSPORT = "stdio"
    PI_R5_PRIVATE_ROOT = $private
    PI_R5_HANDOFF = $handoff
    PI_R5_CONTROL_PIPE = "\\.\pipe\$controlPipe"
    PI_R5_EMIT_FILE = $controlEvidence
    PI_R5_LOG_FILE = (Join-Path $logs "control.log.jsonl")
  }
  $controlExit = Invoke-WithEnv -Env $controlEnv -EntryScript (Join-Path $dist "control.js")

  if (-not (Test-Path -LiteralPath $controlEvidence)) {
    throw "control produced no evidence (exit $controlExit)"
  }
  $records = Get-Content -LiteralPath $controlEvidence -Encoding UTF8 |
    ForEach-Object { $_ | ConvertFrom-Json }
  $summary = $records | Where-Object { $_.probe -eq "control.summary" } | Select-Object -Last 1
  if ($null -eq $summary) {
    throw "missing control.summary"
  }
  if ($summary.failures -ne 0) {
    throw "control failures: $($summary.failures)"
  }
  if ($controlExit -ne 0) {
    throw "control exit $controlExit"
  }
  $oversized = $records | Where-Object { $_.probe -eq "b4.oversized_request" } | Select-Object -Last 1
  if ($null -eq $oversized -or $oversized.actual -ne "payload_too_large") {
    throw "oversized request not rejected at transport"
  }
  if (Select-String -LiteralPath $controlEvidence -SimpleMatch "CANARY-R5B" -Quiet) {
    throw "canary leaked into control evidence"
  }

  $brokerRecords = Get-Content -LiteralPath $brokerEvidence -Encoding UTF8 |
    ForEach-Object { $_ | ConvertFrom-Json }
  $brokerReady = $brokerRecords | Where-Object { $_.probe -eq "broker.ready" } | Select-Object -Last 1
  $runnerStatus = $brokerRecords | Where-Object { $_.probe -eq "broker.runner_status" } | Select-Object -Last 1
  if ($null -eq $brokerReady -or -not $brokerReady.accepting) {
    throw "broker not accepting"
  }
  if ($null -eq $runnerStatus -or -not $runnerStatus.ok) {
    throw "broker -> runner round trip failed"
  }
  $runnerReady = Get-Content -LiteralPath $runnerEvidence -Encoding UTF8 |
    ForEach-Object { $_ | ConvertFrom-Json } |
    Where-Object { $_.probe -eq "runner.ready" } | Select-Object -Last 1
  if ($null -eq $runnerReady -or -not $runnerReady.accepting) {
    throw "runner not accepting"
  }

  # B6：终止宿主关闭 stdin，broker 应有序收尾；用同一私有根重启后只查状态。
  Stop-Tree -BridgeProcess $brokerBridge -ChildPidFile $brokerPidFile
  $brokerBridge = $null
  $brokerRecords = Get-Content -LiteralPath $brokerEvidence -Encoding UTF8 |
    ForEach-Object { $_ | ConvertFrom-Json }
  $shutdown = $brokerRecords | Where-Object { $_.probe -eq "shutdown.outcome" } | Select-Object -Last 1
  if ($null -eq $shutdown -or -not $shutdown.clean) {
    throw "broker shutdown was not clean"
  }

  $brokerBridge = Start-Bridge -PipeName $controlPipe `
    -EntryScript (Join-Path $dist "broker.js") `
    -LogPath (Join-Path $logs "broker-restart.err.log") `
    -ChildPidFile $brokerPidFile -EnvFile $brokerEnvFile
  Wait-Pipe -PipeName $controlPipe -Seconds $ReadyTimeoutSeconds
  Wait-EvidenceProbe -Path $brokerEvidence -Probe "broker.ready" -Seconds $ReadyTimeoutSeconds -MinCount 2
  $statusEnv = @{
    PI_R5_TRANSPORT = "stdio"
    PI_R5_HANDOFF = $handoff
    PI_R5_CONTROL_PIPE = "\\.\pipe\$controlPipe"
    PI_R5_EMIT_FILE = $statusEvidence
  }
  $statusExit = Invoke-WithEnv -Env $statusEnv -EntryScript (Join-Path $dist "control.js") `
    -ScriptArgs @("status")
  if ($statusExit -ne 0) {
    throw "status control exit $statusExit"
  }
  $statusRecord = Get-Content -LiteralPath $statusEvidence -Encoding UTF8 |
    ForEach-Object { $_ | ConvertFrom-Json } |
    Where-Object { $_.probe -eq "control.status_only" } | Select-Object -Last 1
  if ($null -eq $statusRecord -or -not $statusRecord.ok) {
    throw "restart status probe failed"
  }
  $restartReady = Get-Content -LiteralPath $brokerEvidence -Encoding UTF8 |
    ForEach-Object { $_ | ConvertFrom-Json } |
    Where-Object { $_.probe -eq "broker.ready" } | Select-Object -Last 1
  if ($null -eq $restartReady -or -not $restartReady.plan_reused) {
    throw "restart did not reuse the private plan"
  }

  Write-Host "dev-smoke ok: root=$root"
  Write-Host "  control records=$($records.Count) failures=$($summary.failures)"
  Write-Host "  broker plan_reused=$($brokerReady.plan_reused) runner_status=$($runnerStatus.state)"
  Write-Host "  restart plan_reused=$($restartReady.plan_reused) status_ok=$($statusRecord.ok) clean_shutdown=$($shutdown.clean)"
} finally {
  Stop-Tree -BridgeProcess $brokerBridge -ChildPidFile $brokerPidFile
  Stop-Tree -BridgeProcess $runnerBridge -ChildPidFile $runnerPidFile
  if ($Keep) {
    Write-Host "kept evidence at $root"
  } elseif (Test-Path -LiteralPath $root) {
    Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
  }
}
