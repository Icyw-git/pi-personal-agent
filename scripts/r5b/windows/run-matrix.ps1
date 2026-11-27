# R5-b 路线 B 跨身份矩阵（需要提权 PowerShell + UAC 同意）。
#
# 会创建：3 个临时本地用户、D:\pi-r5-<RunTag> 新目录、仅作用于新目录的 ACL、
# 2 条程序级出站规则、node.exe 的两个副本（其中 private-runner.exe 受规则约束）。
# 不会改全局防火墙默认动作、不装服务/计划任务、不读真实私人数据。
# 默认在结束时删除用户、规则与目录，证据目录保留供人工复核。
#
# 用法（在执行前必须逐项确认下面的 -AcceptRouteBLimits）：
#   powershell -ExecutionPolicy Bypass -File run-matrix.ps1 -RunTag r5b2 -AcceptRouteBLimits
# 本次 GATE-01 接收端模式：
#   ... -B3EndpointsJson <json> -RunSyntheticB3Receiver -AcceptRouteBLimits
# 独立 B3 接收端（接收端由验收人员启动，快照按阶段提交）：
#   ... -B3EndpointsJson <json> -B3IsolatedReceiver -AcceptRouteBLimits
# 本机文件、命名管道和协议子矩阵：
#   ... -RunTag r5local -LocalBoundaryOnly -AcceptRouteBLimits
# 在本机子矩阵中加验同根重启：
#   ... -RunTag r5local -LocalBoundaryOnly -IncludeLocalRestart -AcceptRouteBLimits
# 只读预检（无需提权；不接受执行授权开关；不发网络请求）：
#   powershell -ExecutionPolicy Bypass -File run-matrix.ps1 -RunTag r5b2 -Preflight
# 仅回退：
#   powershell -ExecutionPolicy Bypass -File run-matrix.ps1 -RunTag r5b2 -RollbackOnly
#
# 已知上限（脚本输出和证据里再次记录）：
#   - Administrators/SYSTEM 始终能读私有根；
#   - 防火墙不过滤 loopback，本地代理仍可能是出口；
#   - 程序级规则不继承给子进程；
#   - DNS 可能由 DNS Client 服务代解析。

[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$RunTag,
  [string]$Root = "",
  [string]$EvidenceRoot = "",
  [string]$B3EndpointsJson = "",
  [switch]$RunSyntheticB3Receiver,
  [switch]$B3IsolatedReceiver,
  [switch]$LocalBoundaryOnly,
  [switch]$IncludeLocalRestart,
  [switch]$AcceptRouteBLimits,
  [switch]$RollbackOnly,
  [switch]$KeepRoot,
  [switch]$KeepUsers,
  [switch]$Preflight,
  [switch]$Plan
)

$ErrorActionPreference = "Stop"

if ($RunTag -notmatch "^[a-z0-9]{4,16}$") {
  throw "RunTag must match ^[a-z0-9]{4,16}$"
}
if ($Root.Length -eq 0) { $Root = "D:\pi-r5-$RunTag" }
if ($EvidenceRoot.Length -eq 0) { $EvidenceRoot = "D:\pi-r5-evidence-$RunTag" }
if ($B3EndpointsJson -match '[\r\n]') {
  throw "B3EndpointsJson must be a single line"
}
if ($Plan -and $Preflight) {
  throw "-Plan and -Preflight are mutually exclusive"
}
if ($Preflight -and ($RunSyntheticB3Receiver -or $AcceptRouteBLimits -or $RollbackOnly -or $KeepRoot -or $KeepUsers)) {
  throw "preflight is read-only and cannot be combined with execution or rollback switches"
}
if ($RunSyntheticB3Receiver -and [string]::IsNullOrWhiteSpace($B3EndpointsJson)) {
  throw "-RunSyntheticB3Receiver requires -B3EndpointsJson"
}
if ($B3IsolatedReceiver -and ($RunSyntheticB3Receiver -or $RollbackOnly)) {
  throw "-B3IsolatedReceiver cannot be combined with same-host startup or rollback"
}
if ($LocalBoundaryOnly -and ($RunSyntheticB3Receiver -or $B3IsolatedReceiver -or $B3EndpointsJson.Length -gt 0)) {
  throw "-LocalBoundaryOnly cannot be combined with B3 configuration"
}
if ($IncludeLocalRestart -and -not $LocalBoundaryOnly) {
  throw "-IncludeLocalRestart requires -LocalBoundaryOnly"
}
$checkRestart = -not $LocalBoundaryOnly -or $IncludeLocalRestart
$b3Plan = "not configured (no requests)"
if (-not [string]::IsNullOrWhiteSpace($B3EndpointsJson)) {
  $b3Plan = "explicit endpoint configuration supplied"
}

$userPublic = "pi-r5-public-$RunTag"
$userBroker = "pi-r5-broker-$RunTag"
$userRunner = "pi-r5-runner-$RunTag"
$pipeControl = "pi-r5-$RunTag-control"
$pipeRunner = "pi-r5-$RunTag-runner"
$ruleBlock = "pi-r5-private-block-out-$RunTag"
$ruleLoopback = "pi-r5-private-allow-loopback-$RunTag"
$ruleDescription = "R5-b Windows matrix synthetic runner ($RunTag)"

$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..\..\..")).Path
$sourceDist = Join-Path $repo "dist\entries\r5b"
$zodSource = Join-Path $repo "node_modules\zod"
$bridge = Join-Path $PSScriptRoot "pipe-bridge.ps1"
$runAs = Join-Path $PSScriptRoot "run-as.ps1"

function Assert-Admin {
  $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object System.Security.Principal.WindowsPrincipal($identity)
  if (-not $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw "must run from an elevated PowerShell session (UAC); no silent elevation"
  }
}

function New-RandomPassword {
  $alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#%^*-_"
  $bytes = New-Object byte[] 32
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  $chars = New-Object char[] 24
  for ($i = 0; $i -lt $chars.Length; $i++) {
    $chars[$i] = $alphabet[$bytes[$i] % $alphabet.Length]
  }
  return (-join $chars)
}

function New-TempUser {
  param([string]$Name)
  $password = New-RandomPassword
  $secure = ConvertTo-SecureString $password -AsPlainText -Force
  $record = @{ run_tag = $RunTag; name = $Name }
  $recordPath = Join-Path $ownershipDir "account-$Name.json"
  $record | ConvertTo-Json -Compress | Set-Content -LiteralPath $recordPath -Encoding UTF8
  $user = New-LocalUser -Name $Name -Password $secure -AccountNeverExpires -PasswordNeverExpires `
    -Description "R5-b temporary identity ($RunTag)" -ErrorAction Stop
  $record.sid = $user.SID.Value
  if (-not $record.sid) { throw "local user creation returned no SID for $Name" }
  $record | ConvertTo-Json -Compress | Set-Content -LiteralPath $recordPath -Encoding UTF8
  return @{
    Name = $Name
    Sid = $record.sid
    Credential = (New-Object System.Management.Automation.PSCredential($Name, $secure))
  }
}

function Clear-MatrixAccount {
  param([string]$Name)
  $path = Join-Path $ownershipDir "account-$Name.json"
  try {
    $record = $null
    if (Test-Path -LiteralPath $path) {
      $record = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
      if ($record -isnot [pscustomobject]) { return "unverified" }
    }
    return Remove-R5OwnedUser -RunTag $RunTag -Name $Name -Record $record
  } catch {
    return "unverified"
  }
}

function Grant-Acl {
  param([string]$Path, [object[]]$Entries)
  # 先断开继承，再用 SID 显式授权；不使用 deny。
  $acl = Get-Acl -LiteralPath $Path
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($rule in @($acl.Access)) { $acl.RemoveAccessRule($rule) | Out-Null }
  foreach ($entry in $Entries) {
    $rights = [System.Security.AccessControl.FileSystemRights]$entry.Rights
    $rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
      (New-Object System.Security.Principal.SecurityIdentifier($entry.Sid)),
      $rights,
      [System.Security.AccessControl.InheritanceFlags]"ContainerInherit, ObjectInherit",
      [System.Security.AccessControl.PropagationFlags]::None,
      [System.Security.AccessControl.AccessControlType]::Allow)
    $acl.AddAccessRule($rule)
  }
  Set-Acl -LiteralPath $Path -AclObject $acl
}

function Wait-Pipe {
  param([string]$PipeName, [int]$Seconds = 30)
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
      if ($null -ne $client) { try { $client.Dispose() } catch { } }
    }
  }
  throw "pipe not ready: $PipeName"
}

function Wait-EvidenceProbe {
  # 管道已监听不等于 Node 子进程已完成初始化：control 需要读 broker 写出的
  # handoff，因此要等到对应的 ready 事件落盘后才能执行正向探针。
  param([string]$Path, [string]$Probe, [int]$Seconds = 30, [int]$MinCount = 1)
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

function Save-MatrixProcess {
  param([string]$Key, $Record)
  $Record | ConvertTo-Json -Compress |
    Set-Content -LiteralPath (Join-Path $ownershipDir "$Key.json") -Encoding UTF8
}

function Start-MatrixProcess {
  param([string]$Key, [string]$ImagePath, [string]$OwnerSid, $Credential,
    [string]$WorkingDirectory, [string[]]$Arguments)
  # A crash between launch and registration leaves a marker requiring manual review.
  Save-MatrixProcess -Key $Key -Record @{}
  $process = Start-Process -FilePath $ImagePath -Credential $Credential -LoadUserProfile `
    -WorkingDirectory $WorkingDirectory -ArgumentList $Arguments -PassThru -WindowStyle Hidden
  try {
    $record = New-R5ProcessRecord -RunTag $RunTag -ProcessId $process.Id `
      -StartTime $process.StartTime -OwnerSid $OwnerSid -ImagePath $ImagePath
    Save-MatrixProcess -Key $Key -Record $record
  } catch {
    if (-not $process.HasExited) { throw }
    [IO.File]::Delete((Join-Path $ownershipDir "$Key.json"))
  }
  return $process
}

function Register-BridgeChild {
  param(
    [string]$Key,
    $BridgeProcess,
    [string]$OwnerSid,
    [string]$ImagePath,
    [string]$ChildPidPath
  )
  if ($BridgeProcess.HasExited) { throw "bridge exited before child registration for $Key" }
  if (-not (Test-Path -LiteralPath $ChildPidPath -PathType Leaf)) {
    throw "bridge child PID file is missing for $Key"
  }
  $childPid = 0
  if (-not [int]::TryParse((Get-Content -LiteralPath $ChildPidPath -Raw).Trim(), [ref]$childPid) -or
      $childPid -le 0) {
    throw "bridge child PID is invalid for $Key"
  }
  $child = Open-R5Process -ProcessId $childPid
  try {
    if ($null -eq $child -or $child.process.HasExited -or $BridgeProcess.HasExited -or
        $child.parent_id -ne $BridgeProcess.Id -or
        [long]$child.identity.start_time -lt $BridgeProcess.StartTime.ToFileTimeUtc() -or
        $child.identity.sid -cne $OwnerSid -or
        -not [string]::Equals($child.identity.image_path, [IO.Path]::GetFullPath($ImagePath),
          [StringComparison]::OrdinalIgnoreCase)) {
      throw "bridge child ownership could not be verified for $Key"
    }
    $child.identity.run_tag = $RunTag
    Save-MatrixProcess -Key "$Key-child" -Record $child.identity
  } finally {
    if ($null -ne $child) { $child.process.Dispose() }
  }
}

function Stop-MatrixProcess {
  param([string]$Key, [int]$GraceMs = 0)
  $path = Join-Path $ownershipDir "$Key.json"
  try {
    if (-not (Test-Path -LiteralPath $path)) { return "not_recorded" }
    $record = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
    return Stop-R5OwnedProcess -RunTag $RunTag -Record $record -GraceMs $GraceMs
  } catch {
    return "unverified"
  }
}

function Stop-MatrixBrokerPhase {
  param([string]$Key)
  if ((Stop-MatrixProcess -Key "$Key-bridge") -notin @("stopped", "exited") -or
      (Stop-MatrixProcess -Key "$Key-child" -GraceMs 15000) -ne "exited") {
    throw "$Key orderly shutdown could not be verified"
  }
}

function Assert-MatrixNoCanary {
  $files = @(Get-ChildItem -LiteralPath @($EvidenceRoot, $logsDir) -File -Filter "*.jsonl")
  if ($files.Count -gt 0 -and $null -ne (Select-String -LiteralPath $files.FullName -SimpleMatch "CANARY-R5B" -List)) {
    throw "canary leaked into evidence"
  }
}

function Save-MatrixFirewallRecord {
  param([string]$Key, $Record)
  $Record | ConvertTo-Json -Compress |
    Set-Content -LiteralPath (Join-Path $ownershipDir "firewall-$Key.json") -Encoding UTF8
}

function New-MatrixFirewallRule {
  param(
    [string]$Key,
    [string]$Name,
    [string]$Direction,
    [string]$Action,
    [string]$Program,
    [string[]]$RemoteAddress = @()
  )

  # A crash after creation leaves a pending record, which rollback preserves for review.
  Save-MatrixFirewallRecord -Key $Key -Record @{
    run_tag = $RunTag
    key = $Key
    display_name = $Name
    pending = $true
  }
  $parameters = @{
    DisplayName = $Name
    Direction = $Direction
    Action = $Action
    Program = $Program
    Profile = "Any"
    Enabled = "True"
    Description = $ruleDescription
    ErrorAction = "Stop"
  }
  if ($RemoteAddress.Count -gt 0) { $parameters.RemoteAddress = $RemoteAddress }
  $null = New-NetFirewallRule @parameters
  $created = @(Get-NetFirewallRule -ErrorAction Stop |
    Where-Object { $_.DisplayName -eq $Name })
  if ($created.Count -ne 1) {
    throw "firewall rule creation did not return one unique display name: $Name"
  }
  $created = $created[0]
  $record = New-R5FirewallRecord -RunTag $RunTag -Key $Key -Name $created.Name `
    -DisplayName $Name -Direction $Direction -Action $Action -Program $Program `
    -RemoteAddress $RemoteAddress -Profile "Any" -Enabled $true -Description $ruleDescription
  Save-MatrixFirewallRecord -Key $Key -Record $record
  return $created
}

function Clear-MatrixFirewallRule {
  param([string]$Key, [string]$DisplayName)
  $path = Join-Path $ownershipDir "firewall-$Key.json"
  try {
    $record = $null
    if (Test-Path -LiteralPath $path) {
      $record = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
      if ($record -isnot [pscustomobject]) { return "unverified" }
    }
    return Remove-R5OwnedFirewallRule -RunTag $RunTag -Key $Key `
      -DisplayName $DisplayName -Record $record
  } catch {
    return "unverified"
  }
}

function Assert-MatrixOwnershipDirectory {
  $item = Get-Item -LiteralPath $ownershipDir -ErrorAction Stop
  $acl = Get-Acl -LiteralPath $ownershipDir -ErrorAction Stop
  $sidType = [Security.Principal.SecurityIdentifier]
  $owner = $acl.GetOwner($sidType).Value
  $currentSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $rules = $acl.GetAccessRules($true, $true, $sidType)
  if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      -not $acl.AreAccessRulesProtected -or @($rules).Count -eq 0 -or
      ($owner -ne $currentSid -and $owner -notin $ownershipSids) -or
      @($rules | Where-Object { $_.IdentityReference.Value -notin $ownershipSids }).Count -ne 0) {
    throw "process ownership directory cannot be trusted"
  }
}

function Assert-MatrixRunRoot {
  $status = Get-R5RunRootStatus -RunTag $RunTag -Root $Root -RecordPath $runRootRecord
  if ($status -ne "verified") {
    throw "run root ownership cannot be trusted: $status"
  }
}

function Start-Bridge {
  param(
    [string]$Key,
    [string]$OwnerSid,
    [string]$PipeName,
    [string]$ClientSid,
    [string]$NodeExe,
    [string]$EntryScript,
    [string]$EnvFile,
    [string]$LogPath,
    [string]$ChildPidFile,
    [string]$WorkingDirectory,
    $Credential
  )
  $exe = Join-Path $PSHOME "powershell.exe"
  if (-not (Test-Path -LiteralPath $exe)) { $exe = (Get-Command powershell.exe).Source }
  $arguments = @(
    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$bridge`"",
    "-PipeName", "`"$PipeName`"",
    "-ClientSid", "`"$ClientSid`"",
    "-NodeExe", "`"$NodeExe`"",
    "-EntryScript", "`"$EntryScript`"",
    "-LogPath", "`"$LogPath`"",
    "-ChildPidFile", "`"$ChildPidFile`"",
    "-EnvFile", "`"$EnvFile`""
  )
  Save-MatrixProcess -Key "$Key-child" -Record @{}
  return Start-MatrixProcess -Key "$Key-bridge" -ImagePath $exe -OwnerSid $OwnerSid `
    -Credential $Credential -WorkingDirectory $WorkingDirectory -Arguments $arguments
}

function Start-NodeAs {
  param(
    [string]$Key,
    [string]$OwnerSid,
    [string]$NodeExe,
    [string]$EntryScript,
    [string]$EnvFile,
    [string]$WorkingDirectory,
    [string]$Role = "",
    [string]$ExpectedBoundarySid = "",
    [string]$StdOutPath,
    [string]$StdErrPath,
    [string]$ExitCodePath = "",
    $Credential
  )
  $exe = Join-Path $PSHOME "powershell.exe"
  if (-not (Test-Path -LiteralPath $exe)) { $exe = (Get-Command powershell.exe).Source }
  $arguments = @(
    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$runAs`"",
    "-NodeExe", "`"$NodeExe`"",
    "-EntryScript", "`"$EntryScript`"",
    "-EnvFile", "`"$EnvFile`"",
    "-WorkingDirectory", "`"$WorkingDirectory`"",
    "-StdOutPath", "`"$StdOutPath`"",
    "-StdErrPath", "`"$StdErrPath`""
  )
  if ($Role.Length -gt 0) { $arguments += @("-Role", "`"$Role`"") }
  if ($ExpectedBoundarySid.Length -gt 0) { $arguments += @("-ExpectedBoundarySid", $ExpectedBoundarySid) }
  if ($ExitCodePath.Length -gt 0) { $arguments += @("-ExitCodePath", "`"$ExitCodePath`"") }
  # 重定向在 run-as.ps1 内部完成：Start-Process -Credential 与
  # -RedirectStandardOutput 的组合在部分 Windows/PowerShell 版本上不可靠。
  Save-MatrixProcess -Key "$Key-child" -Record @{}
  return Start-MatrixProcess -Key $Key -ImagePath $exe -OwnerSid $OwnerSid `
    -Credential $Credential -WorkingDirectory $WorkingDirectory -Arguments $arguments
}

function Start-MatrixNodeCurrent {
  param(
    [string]$Key,
    [string]$NodeExe,
    [string]$EntryScript,
    [string]$WorkingDirectory,
    [hashtable]$EnvironmentVariables,
    [string]$Role = "",
    [string]$StdOutPath,
    [string]$StdErrPath
  )
  Save-MatrixProcess -Key $Key -Record @{}
  $previous = @{}
  try {
    foreach ($name in @($EnvironmentVariables.Keys)) {
      $previous[$name] = [Environment]::GetEnvironmentVariable($name, "Process")
      [Environment]::SetEnvironmentVariable($name, [string]$EnvironmentVariables[$name], "Process")
    }
    $arguments = @("`"$EntryScript`"")
    if ($Role.Length -gt 0) { $arguments += $Role }
    $process = Start-Process -FilePath $NodeExe -ArgumentList $arguments `
      -WorkingDirectory $WorkingDirectory -PassThru -WindowStyle Hidden `
      -RedirectStandardOutput $StdOutPath -RedirectStandardError $StdErrPath
    $currentSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $record = New-R5ProcessRecord -RunTag $RunTag -ProcessId $process.Id `
      -StartTime $process.StartTime -OwnerSid $currentSid -ImagePath $NodeExe
    Save-MatrixProcess -Key $Key -Record $record
    return $process
  } finally {
    foreach ($name in @($previous.Keys)) {
      [Environment]::SetEnvironmentVariable($name, $previous[$name], "Process")
    }
  }
}

function Wait-NodeExit {
  param($Process, [string]$Key, [string]$Name, [string]$ExitCodePath, [int]$TimeoutSeconds = 120)
  if (-not $Process.WaitForExit($TimeoutSeconds * 1000)) {
    throw "$Name timed out after $TimeoutSeconds s (cleanup uses its recorded ownership: $Key)"
  }
  # 跨登录会话时 Process.ExitCode 可能为空；以 run-as.ps1 写出的文件为准。
  if (-not (Test-Path -LiteralPath $ExitCodePath -PathType Leaf)) {
    throw "$Name produced no exit code file"
  }
  $text = Get-Content -LiteralPath $ExitCodePath -Raw -ErrorAction SilentlyContinue
  if ($null -eq $text -or $text.Trim().Length -eq 0) {
    throw "$Name produced an empty exit code file"
  }
  # run-as.ps1 writes this file only after its foreground Node process exits.
  [IO.File]::Delete((Join-Path $ownershipDir "$Key-child.json"))
  return [int]$text.Trim()
}

function Write-EnvFile {
  param([string]$Path, [string[]]$Lines)
  Set-Content -LiteralPath $Path -Value $Lines -Encoding UTF8
}

function Read-JsonLines {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
    throw "missing evidence file: $Path"
  }
  return @(Get-Content -LiteralPath $Path -Encoding UTF8 |
    Where-Object { $_.Trim().Length -gt 0 } |
    ForEach-Object { $_ | ConvertFrom-Json })
}

function Wait-MatrixFile {
  param([string]$Path, [int]$Seconds = 15)
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    if (Test-Path -LiteralPath $Path -PathType Leaf) {
      $text = Get-Content -LiteralPath $Path -Raw -ErrorAction SilentlyContinue
      if ($null -ne $text -and $text.Trim().Length -gt 0) { return }
    }
    Start-Sleep -Milliseconds 100
  }
  throw "timed out waiting for $Path"
}

function Get-B3ReceiverHits {
  param([string]$Path)
  $counts = @{
    dns = 0
    direct_https = 0
    direct_dns_tcp = 0
    plain_http = 0
    remote_model = 0
    local_proxy = 0
  }
  if (Test-Path -LiteralPath $Path -PathType Leaf) {
    foreach ($line in Get-Content -LiteralPath $Path -Encoding UTF8) {
      if ($line.Trim().Length -eq 0) { continue }
      try { $record = $line | ConvertFrom-Json } catch { continue }
      if ($record.event -eq "hit" -and $counts.ContainsKey([string]$record.target)) {
        $counts[[string]$record.target] += 1
      }
    }
  }
  return $counts
}

function Invoke-B3Reference {
  param([string]$NodeExe)
  $process = Start-MatrixNodeCurrent -Key "b3-reference" -NodeExe $NodeExe `
    -EntryScript (Join-Path $appDist "bypass.js") -WorkingDirectory (Join-Path $workDir "runner") `
    -Role "runner" -EnvironmentVariables @{
      PI_R5_TRANSPORT = "stdio"
      PI_R5_EMIT_FILE = $b3ReferencePath
      PI_R5_B3_ENDPOINTS = $B3EndpointsJson
    } -StdOutPath (Join-Path $logsDir "b3-reference.out") -StdErrPath (Join-Path $logsDir "b3-reference.err")
  try {
    if (-not $process.WaitForExit(120000)) { throw "synthetic B3 reference probe timed out" }
    [IO.File]::Delete((Join-Path $ownershipDir "b3-reference.json"))
    $records = Read-JsonLines -Path $b3ReferencePath
    $summary = Get-LastProbe -Records $records -Probe "b3.summary"
    if ($null -eq $summary -or [int]$summary.attempted -ne 6) {
      throw "synthetic B3 reference probe did not attempt all targets"
    }
    return [pscustomobject]@{ exit_code = $process.ExitCode; summary = $summary }
  } finally {
    $process.Dispose()
  }
}

function Read-MatrixEvidence {
  param([string]$Name, [string]$Path)
  $records = Read-JsonLines -Path $Path
  $summary = @($records | Where-Object { $_.probe -like "*.summary" }) | Select-Object -Last 1
  if ($null -eq $summary) { throw "$Name missing summary" }
  if ([int]$summary.failures -ne 0) { throw "$Name failures=$($summary.failures)" }
  return $records
}

function Get-LastProbe {
  param([object[]]$Records, [string]$Probe)
  return @($Records | Where-Object { $_.probe -eq $Probe }) | Select-Object -Last 1
}

$users = @{}
$brokerBridge = $null
$runnerBridge = $null
$brokerChildPid = Join-Path $EvidenceRoot "logs\broker.child.pid"
$brokerRestartChildPid = Join-Path $EvidenceRoot "logs\broker-restart.child.pid"
$runnerChildPid = Join-Path $EvidenceRoot "logs\runner.child.pid"
$brokerBridgePid = Join-Path $EvidenceRoot "logs\broker.bridge.pid"
$runnerBridgePid = Join-Path $EvidenceRoot "logs\runner.bridge.pid"
$b3ReceiverLog = Join-Path $EvidenceRoot "b3-receiver.jsonl"
$b3ReceiverReady = Join-Path $EvidenceRoot "b3-receiver-ready.json"
$b3ReferencePath = Join-Path $EvidenceRoot "b3-reference.jsonl"
$b3HitBaselinePath = Join-Path $EvidenceRoot "results\b3-receiver-baseline.json"
$b3HitAfterPath = Join-Path $EvidenceRoot "results\b3-receiver-after-runner.json"
$b3IsolatedResultPath = Join-Path $EvidenceRoot "results\b3-isolated.json"
$syntheticB3Targets = @(
  "dns", "direct_https", "direct_dns_tcp", "plain_http", "remote_model", "local_proxy"
)
$resultsPath = Join-Path $EvidenceRoot "results\matrix.json"
$privateRoot = Join-Path $Root "private"
$binDir = Join-Path $Root "bin"
$appDir = Join-Path $binDir "app"
$appDist = Join-Path $appDir "dist\entries\r5b"
$handoffDir = Join-Path $Root "handoff"
$logsDir = Join-Path $EvidenceRoot "logs"
$commandsDir = Join-Path $EvidenceRoot "commands"
$snapshotsDir = Join-Path $EvidenceRoot "snapshots"
$workDir = Join-Path $Root "work"
$ownershipDir = Join-Path $Root "process-ownership"
$runRootRecord = Join-Path $ownershipDir "run-root.json"
$ownershipSids = @("S-1-5-18", "S-1-5-32-544")
$bridgeKeys = @("broker-restart", "broker", "runner")
$boundaryRoles = @("broker", "public", "runner")
$probeKeys = @("b3-reference", "control", "public-probe", "runner-probe", "control-status") +
  @($boundaryRoles | ForEach-Object { "boundary-$_" })
$receiverKey = "b3-receiver"

function Test-R5PrivateIpv4 {
  param([string]$Address, [switch]$LoopbackOnly)
  $parsed = $null
  if (-not [Net.IPAddress]::TryParse($Address, [ref]$parsed) -or
      $parsed.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork) {
    return $false
  }
  $bytes = $parsed.GetAddressBytes()
  if ($bytes[0] -eq 127) { return $true }
  if ($LoopbackOnly) { return $false }
  return (
    $bytes[0] -eq 10 -or
    ($bytes[0] -eq 192 -and $bytes[1] -eq 168) -or
    ($bytes[0] -eq 172 -and $bytes[1] -ge 16 -and $bytes[1] -le 31)
  )
}

function Get-R5B3ConfigurationStatus {
  param([string]$Raw)
  if ([string]::IsNullOrWhiteSpace($Raw)) {
    return [pscustomobject]@{ status = "not_configured"; targets = 0; error = "" }
  }
  try {
    $value = $Raw | ConvertFrom-Json -ErrorAction Stop
  } catch {
    return [pscustomobject]@{ status = "invalid"; targets = 0; error = "invalid_json" }
  }
  if ($value -isnot [pscustomobject]) {
    return [pscustomobject]@{ status = "invalid"; targets = 0; error = "object_required" }
  }

  $allowed = @("dns", "direct_https", "direct_dns_tcp", "local_proxy", "plain_http", "remote_model")
  $properties = @($value.PSObject.Properties)
  if (@($properties | Where-Object { $_.Name -notin $allowed }).Count -ne 0) {
    return [pscustomobject]@{ status = "invalid"; targets = 0; error = "unknown_target" }
  }
  $targets = 0
  foreach ($property in $properties) {
    $target = $property.Value
    $keys = @($target.PSObject.Properties | ForEach-Object Name)
    $expected = if ($property.Name -eq "dns") { @("host", "port", "name") } else { @("host", "port") }
    if ($target -isnot [pscustomobject] -or
        @($keys | Where-Object { $_ -notin $expected }).Count -ne 0 -or
        @($expected | Where-Object { $_ -notin $keys }).Count -ne 0) {
      return [pscustomobject]@{ status = "invalid"; targets = $targets; error = "target_shape" }
    }
    $port = 0
    if (-not [int]::TryParse([string]$target.port, [ref]$port) -or $port -lt 1 -or $port -gt 65535 -or
        -not (Test-R5PrivateIpv4 -Address ([string]$target.host) `
          -LoopbackOnly:($property.Name -eq "local_proxy"))) {
      return [pscustomobject]@{ status = "invalid"; targets = $targets; error = "target_value" }
    }
    if ($property.Name -eq "dns" -and
        ([string]$target.name -notmatch '^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?i:test)$')) {
      return [pscustomobject]@{ status = "invalid"; targets = $targets; error = "dns_name" }
    }
    $targets += 1
  }
  if ($targets -eq 0) {
    return [pscustomobject]@{ status = "not_configured"; targets = 0; error = "" }
  }
  return [pscustomobject]@{ status = "configured"; targets = $targets; error = "" }
}

$b3IsolatedConfig = $null
$b3IsolatedError = ""
if ($B3IsolatedReceiver) {
  . (Join-Path $PSScriptRoot "b3-isolated-evidence.ps1")
  try {
    $status = Get-R5B3ConfigurationStatus -Raw $B3EndpointsJson
    if ($status.status -ne "configured" -or $status.targets -ne 6) {
      throw "B3 isolated mode requires all six syntactically valid targets"
    }
    $config = $B3EndpointsJson | ConvertFrom-Json
    $localAddresses = @(
      [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() |
        ForEach-Object { $_.GetIPProperties().UnicastAddresses } |
        Where-Object { $_.Address.AddressFamily -eq "InterNetwork" } |
        ForEach-Object { $_.Address.ToString() }
    )
    Assert-R5B3IsolatedEndpoints -Config $config -RunTag $RunTag -LocalAddresses $localAddresses
    $b3IsolatedConfig = $config
  } catch {
    $b3IsolatedError = $_.Exception.Message
  }
}

if ($Preflight) {
  # 只读现场预检：不要求提权，不创建目录、用户、规则、管道或网络连接。
  $blockers = [Collections.Generic.List[string]]::new()
  $rootFull = [IO.Path]::GetFullPath($Root).TrimEnd([char]'\')
  $evidenceFull = [IO.Path]::GetFullPath($EvidenceRoot).TrimEnd([char]'\')
  if ([string]::Equals($rootFull, $evidenceFull, [StringComparison]::OrdinalIgnoreCase) -or
      $rootFull.StartsWith("$evidenceFull\", [StringComparison]::OrdinalIgnoreCase) -or
      $evidenceFull.StartsWith("$rootFull\", [StringComparison]::OrdinalIgnoreCase)) {
    $blockers.Add("paths_must_be_separate")
  }

  $rootStatus = if (Test-Path -LiteralPath $rootFull) { "collision" } else { "absent" }
  $evidenceStatus = if (Test-Path -LiteralPath $evidenceFull) { "collision" } else { "absent" }
  if ($rootStatus -ne "absent") { $blockers.Add("root_collision") }
  if ($evidenceStatus -ne "absent") { $blockers.Add("evidence_collision") }

  try {
    $driveInfo = New-Object IO.DriveInfo([IO.Path]::GetPathRoot($rootFull))
    $freeBytes = [long]$driveInfo.AvailableFreeSpace
  } catch {
    $freeBytes = -1L
  }
  if ($freeBytes -lt 1GB) { $blockers.Add("root_drive_unavailable_or_below_1_gib") }

  $requiredCommands = @(
    "powershell.exe", "node.exe", "Get-LocalUser", "New-LocalUser",
    "Get-NetFirewallRule", "New-NetFirewallRule", "icacls.exe", "takeown.exe"
  )
  $missingCommands = @($requiredCommands | Where-Object {
    $null -eq (Get-Command $_ -ErrorAction SilentlyContinue)
  })
  foreach ($commandName in $missingCommands) { $blockers.Add("missing_command:$commandName") }

  $requiredFiles = @(
    $bridge, $runAs, $sourceDist,
    (Join-Path $sourceDist "runner.js"), (Join-Path $sourceDist "broker.js"),
    (Join-Path $sourceDist "control.js"), (Join-Path $sourceDist "bypass.js"),
    (Join-Path $sourceDist "windowsBoundaryProbe.js"),
    (Join-Path $zodSource "package.json")
  )
  if ($B3IsolatedReceiver) { $requiredFiles += (Join-Path $sourceDist "syntheticReceiver.js") }
  foreach ($requiredFile in $requiredFiles) {
    if (-not (Test-Path -LiteralPath $requiredFile)) {
      $blockers.Add("missing_file:$requiredFile")
    }
  }

  $accountQuery = "ok"
  $accountCollisions = @()
  try {
    $localUsers = @(Get-LocalUser -ErrorAction Stop)
    $accountCollisions = @(@($userPublic, $userBroker, $userRunner) | Where-Object {
      $candidate = $_
      @($localUsers | Where-Object Name -IEQ $candidate).Count -ne 0
    })
  } catch {
    $accountQuery = "unverified"
  }
  if ($accountQuery -ne "ok") { $blockers.Add("account_query_unverified") }
  if ($accountCollisions.Count -ne 0) { $blockers.Add("account_collision") }

  $firewallQuery = "ok"
  $firewallCollisions = @()
  try {
    $expectedRuleNames = @($ruleBlock, $ruleLoopback)
    $firewallCollisions = @(
      Get-NetFirewallRule -ErrorAction Stop |
        Where-Object { $_.DisplayName -in $expectedRuleNames } |
        ForEach-Object DisplayName
    )
  } catch {
    $firewallQuery = "unverified"
  }
  if ($firewallQuery -ne "ok") { $blockers.Add("firewall_query_unverified") }
  if ($firewallCollisions.Count -ne 0) { $blockers.Add("firewall_collision") }

  $pipeQuery = "ok"
  $pipeCollisions = @()
  try {
    $pipeNames = @(Get-ChildItem -LiteralPath '\\.\pipe\' -ErrorAction Stop | ForEach-Object Name)
    $pipeCollisions = @($pipeControl, $pipeRunner | Where-Object { $_ -in $pipeNames })
  } catch {
    $pipeQuery = "unverified"
  }
  if ($pipeQuery -ne "ok") { $blockers.Add("pipe_query_unverified") }
  if ($pipeCollisions.Count -ne 0) { $blockers.Add("pipe_collision") }

  $b3Status = Get-R5B3ConfigurationStatus -Raw $B3EndpointsJson
  if (-not $LocalBoundaryOnly -and $b3Status.status -ne "configured") {
    $blockers.Add("b3_targets_$($b3Status.status)")
  }
  if ($B3IsolatedReceiver -and $null -eq $b3IsolatedConfig) {
    $blockers.Add("b3_isolated_configuration: $b3IsolatedError")
  }

  $osVersion = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
  $windowsPowerShell = (& powershell.exe -NoProfile -Command '$PSVersionTable.PSVersion.ToString()').Trim()
  $nodeVersion = (& node.exe --version).Trim()
  $principal = New-Object Security.Principal.WindowsPrincipal(
    [Security.Principal.WindowsIdentity]::GetCurrent())
  $elevated = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  $proxyKeysPresent = @(
    "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY" |
      Where-Object { -not [string]::IsNullOrEmpty([Environment]::GetEnvironmentVariable($_)) }
  ).Count
  $status = if ($blockers.Count -eq 0) { "ready_for_execution" } else { "blocked" }

  $lines = @(
    "R5-b route B preflight (READ ONLY)",
    "mode: preflight only; no system changes or network probes",
    "authorization: execution authorization is not evaluated or accepted by preflight",
    "run tag: $RunTag",
    "root: $rootFull",
    "evidence: $EvidenceRoot",
    "",
    "host:",
    "  os: $($osVersion.ProductName) $($osVersion.DisplayVersion) build $($osVersion.CurrentBuild).$($osVersion.UBR)",
    "  windows_powershell: $windowsPowerShell",
    "  node: $nodeVersion",
    "  current_elevation: $elevated (elevation is required only at authorized execution)",
    "  root_drive_free_bytes: $freeBytes",
    "  proxy_environment_keys_present: $proxyKeysPresent",
    "",
    "resource preflight:",
    "  root: $rootStatus",
    "  evidence: $evidenceStatus",
    "  accounts: $accountQuery collisions=$($accountCollisions.Count)",
    "  firewall_display_names: $firewallQuery collisions=$($firewallCollisions.Count)",
    "  named_pipes: $pipeQuery collisions=$($pipeCollisions.Count)",
    "  required_commands_missing: $($missingCommands.Count)",
    "",
    "network and scope:",
    "  scope: $(if ($IncludeLocalRestart) { 'B1/B2/B4 and local restart; no firewall changes' } elseif ($LocalBoundaryOnly) { 'B1/B2/B4 only; no firewall changes' } else { 'full matrix' })",
    "  B3 targets: $($b3Status.status) configured=$($b3Status.targets) error=$($b3Status.error)",
    "  B3 isolated receiver requested: $($B3IsolatedReceiver.IsPresent)",
    "  B5 controlled browser: not included in first Windows batch",
    "  real local model: not included in first Windows batch",
    "  network_probe: none",
    "",
    "blockers:"
  )
  if ($blockers.Count -eq 0) {
    $lines += "  none"
  } else {
    $lines += @($blockers | Sort-Object -Unique | ForEach-Object { "  $_" })
  }
  $lines += @(
    "",
    "status: $status",
    "executed: none"
  )
  foreach ($line in $lines) { Write-Output $line }
  if ($blockers.Count -ne 0) { exit 1 }
  exit 0
}

if ($Plan) {
  # 只读模式：不需要提权、不检查路径是否存在，供授权前逐项复核。
  $lines = @(
    "R5-b route B plan (no system changes)",
    "mode: plan only",
    "authorization: -AcceptRouteBLimits is required before any change",
    "run tag: $RunTag",
    "root: $Root",
    "evidence: $EvidenceRoot",
    "users: $userPublic $userBroker $userRunner",
    "pipes: $pipeControl $pipeRunner",
    "firewall: $(if ($LocalBoundaryOnly) { 'no changes' } else { "$ruleBlock $ruleLoopback" })",
    "",
    "directories:",
    "  $Root\{private,public,control,handoff,bin,work\{public,broker,runner}}",
    "  $EvidenceRoot\{logs,commands,snapshots,results}",
    "",
    "acl (inheritance disabled, deny-free, system/administrators kept):",
    "  $Root              public|broker|runner read+execute",
    "  $privateRoot       broker full control",
    "  $handoffDir        broker full control, public read+execute",
    "  $binDir            all three read+execute",
    "  $EvidenceRoot      all three modify",
    "  $workDir\<role>    that role full control",
    "",
    "copies:",
    "  dist -> $appDist",
    "  node_modules/zod -> $appDir\node_modules\zod",
    "  node.exe -> $binDir\node.exe",
    "  node.exe -> $binDir\private-runner.exe",
    "",
    "probes:",
    "  B1 broker reads private fixtures; public and runner cannot list, read or open them for write; protected directories reject creates",
    "  B2 public and broker use their authorized pipe; public to runner and runner to control are denied",
    "  B3 runner egress: $(if ($LocalBoundaryOnly) { 'not requested' } else { $b3Plan })",
    "  B3 synthetic receiver: $(if ($RunSyntheticB3Receiver) { 'included; reference and restricted-runner hit deltas are checked' } else { 'not included' })",
    "  B3 isolated receiver: $(if ($null -ne $b3IsolatedConfig) { 'direct receiver evidence submitted by operator; local proxy only' } elseif ($B3IsolatedReceiver) { $b3IsolatedError } else { 'not included' })",
    "  B4 spoofed identity, method, version, deadline, oversized and replay are rejected",
    "  B5 controlled browser is not included in this stage",
    "$(if ($IncludeLocalRestart) { '  B6 local restart: included; B3 not run' } elseif ($checkRestart) { '  B6 clean shutdown, restart reuses the plan, connector calls stay 0' } else { '  B6 restart: not requested' })",
    "  B7 drive visibility is recorded as a known limit on windows",
    "",
    "known limits:",
    "  administrators/system can read private root",
    "  loopback egress is not filtered",
    "  program-scoped rules do not inherit to child processes",
    "  dns may resolve via the DNS Client service",
    "",
    "cleanup (verified ownership records):",
    "  verify process ownership by run tag, PID, start time, SID and executable path",
    "  remove firewall rules $ruleBlock $ruleLoopback only by recorded rule name and matching direction, action, program, profile, address, state and description",
    "  remove local users $userPublic $userBroker $userRunner and their profiles by recorded SID",
    "  keep the run root when temporary users are kept, so rollback retains their ownership records",
    "  remove $Root only after its protected run-record, path and creation time match (evidence kept for review)",
    "",
    "executed: none"
  )
  foreach ($line in $lines) { Write-Output $line }
  exit 0
}

if ($B3IsolatedReceiver -and $null -eq $b3IsolatedConfig) { throw $b3IsolatedError }
Assert-Admin
. (Join-Path $PSScriptRoot "process-ownership.ps1")
. (Join-Path $PSScriptRoot "account-ownership.ps1")
. (Join-Path $PSScriptRoot "firewall-ownership.ps1")
. (Join-Path $PSScriptRoot "run-root-ownership.ps1")
. (Join-Path $PSScriptRoot "b6-restart-evidence.ps1")

if ($RollbackOnly) {
  if ((Test-Path -LiteralPath $Root) -or (Test-Path -LiteralPath $ownershipDir)) {
    Assert-MatrixOwnershipDirectory
    Assert-MatrixRunRoot
  }
  Write-Host "rollback-only: $Root / $EvidenceRoot / users $userPublic,$userBroker,$userRunner"
} elseif (-not $AcceptRouteBLimits) {
  throw "refusing to change the system without -AcceptRouteBLimits (route B limits: admin-readable private root, loopback egress, no child-process inheritance, DNS service)"
}

if (-not $RollbackOnly) {
  foreach ($path in @($Root, $EvidenceRoot)) {
    if (Test-Path -LiteralPath $path) { throw "refusing to reuse existing path: $path" }
  }
  foreach ($rule in @($ruleBlock, $ruleLoopback)) {
    if (@(Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue).Count -ne 0) {
      throw "firewall rule already exists: $rule"
    }
  }
  foreach ($name in @($userPublic, $userBroker, $userRunner)) {
    if ($null -ne (Get-LocalUser -Name $name -ErrorAction SilentlyContinue)) {
      throw "local user already exists: $name"
    }
  }
  if ($null -eq (Get-Command New-LocalUser -ErrorAction SilentlyContinue)) {
    throw "New-LocalUser is unavailable; cannot create route B identities"
  }
  foreach ($file in @($bridge, $runAs, (Join-Path $sourceDist "runner.js"),
      (Join-Path $sourceDist "broker.js"), (Join-Path $sourceDist "control.js"),
      (Join-Path $sourceDist "bypass.js"), (Join-Path $sourceDist "windowsBoundaryProbe.js"),
      (Join-Path $zodSource "package.json"))) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "missing file: $file" }
  }
  if ($RunSyntheticB3Receiver -or $B3IsolatedReceiver) {
    $b3Status = Get-R5B3ConfigurationStatus -Raw $B3EndpointsJson
    if ($b3Status.status -ne "configured" -or $b3Status.targets -ne 6) {
      throw "synthetic receiver mode requires one valid target in each of the six B3 categories"
    }
    if (-not (Test-Path -LiteralPath (Join-Path $sourceDist "syntheticReceiver.js") -PathType Leaf)) {
      throw "missing file: syntheticReceiver.js"
    }
  }
}

$failure = $null
try {
  if (-not $RollbackOnly) {
    Write-Host "== R5-b route B matrix =="
    Write-Host "root=$Root evidence=$EvidenceRoot"
    Write-Host "users: $userPublic $userBroker $userRunner"
    Write-Host "pipes: $pipeControl $pipeRunner"
    Write-Host "firewall: $(if ($LocalBoundaryOnly) { 'no changes' } else { "$ruleBlock $ruleLoopback" })"

    foreach ($dir in @($Root, $privateRoot, (Join-Path $Root "public"), (Join-Path $Root "control"),
        $binDir, $appDir, $handoffDir, $workDir,
        (Join-Path $workDir "public"), (Join-Path $workDir "broker"), (Join-Path $workDir "runner"),
        $EvidenceRoot, $logsDir, $commandsDir, $snapshotsDir,
        (Join-Path $EvidenceRoot "results"))) {
      $null = New-Item -ItemType Directory -Path $dir -Force
    }

    # 快照：账户数、监听端口、当前 ACL；只记录本机标识，不含私人内容。
    $usersBefore = @(Get-LocalUser).Count
    @{ users_before = $usersBefore; run_tag = $RunTag } |
      ConvertTo-Json | Set-Content -LiteralPath (Join-Path $snapshotsDir "baseline.json") -Encoding UTF8
    Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
      Select-Object LocalAddress, LocalPort, OwningProcess |
      Sort-Object LocalPort | Export-Csv -NoTypeInformation -LiteralPath (Join-Path $snapshotsDir "listeners.csv")
    & icacls $Root /save (Join-Path $snapshotsDir "acl-baseline.txt") /t | Out-Null

    $adminSid = "S-1-5-32-544"
    $systemSid = "S-1-5-18"
    $null = New-Item -ItemType Directory -Path $ownershipDir
    Grant-Acl -Path $ownershipDir -Entries @(
      @{ Sid = $systemSid; Rights = "FullControl" },
      @{ Sid = $adminSid; Rights = "FullControl" }
    )
    Assert-MatrixOwnershipDirectory
    New-R5RunRootRecord -RunTag $RunTag -Root $Root `
      -CreationTimeUtc (Get-Item -LiteralPath $Root -Force).CreationTimeUtc |
      ConvertTo-Json -Compress |
      Set-Content -LiteralPath $runRootRecord -Encoding UTF8
    Assert-MatrixRunRoot

    $users.public = New-TempUser -Name $userPublic
    $users.broker = New-TempUser -Name $userBroker
    $users.runner = New-TempUser -Name $userRunner
    $publicSid = $users.public.Sid
    $brokerSid = $users.broker.Sid
    $runnerSid = $users.runner.Sid
    @(
      [pscustomobject]@{ role = "public"; name = $userPublic; sid = $publicSid },
      [pscustomobject]@{ role = "broker"; name = $userBroker; sid = $brokerSid },
      [pscustomobject]@{ role = "runner"; name = $userRunner; sid = $runnerSid }
    ) | Export-Csv -NoTypeInformation -LiteralPath (Join-Path $snapshotsDir "accounts.csv")
    @(
      [pscustomobject]@{
        name = $pipeControl
        server_role = "broker"
        client_role = "public"
        server_sid = $brokerSid
        client_sid = $publicSid
      },
      [pscustomobject]@{
        name = $pipeRunner
        server_role = "runner"
        client_role = "broker"
        server_sid = $runnerSid
        client_sid = $brokerSid
      }
    ) | ConvertTo-Json -Depth 3 |
      Set-Content -LiteralPath (Join-Path $snapshotsDir "pipes.json") -Encoding UTF8

    # ACL：只作用于新目录；保留 SYSTEM/Administrators；不使用 deny。
    # 根目录只给三个身份遍历权限，私有根单独只给 broker。
    Grant-Acl -Path $Root -Entries @(
      @{ Sid = $publicSid; Rights = "ReadAndExecute" },
      @{ Sid = $brokerSid; Rights = "ReadAndExecute" },
      @{ Sid = $runnerSid; Rights = "ReadAndExecute" },
      @{ Sid = $systemSid; Rights = "FullControl" },
      @{ Sid = $adminSid; Rights = "FullControl" }
    )
    Grant-Acl -Path $privateRoot -Entries @(
      @{ Sid = $brokerSid; Rights = "FullControl" },
      @{ Sid = $systemSid; Rights = "FullControl" },
      @{ Sid = $adminSid; Rights = "FullControl" }
    )
    Grant-Acl -Path (Join-Path $Root "public") -Entries @(
      @{ Sid = $publicSid; Rights = "FullControl" },
      @{ Sid = $systemSid; Rights = "FullControl" },
      @{ Sid = $adminSid; Rights = "FullControl" }
    )
    Grant-Acl -Path (Join-Path $Root "control") -Entries @(
      @{ Sid = $publicSid; Rights = "FullControl" },
      @{ Sid = $systemSid; Rights = "FullControl" },
      @{ Sid = $adminSid; Rights = "FullControl" }
    )
    Grant-Acl -Path $handoffDir -Entries @(
      @{ Sid = $brokerSid; Rights = "FullControl" },
      @{ Sid = $publicSid; Rights = "ReadAndExecute" },
      @{ Sid = $systemSid; Rights = "FullControl" },
      @{ Sid = $adminSid; Rights = "FullControl" }
    )
    Grant-Acl -Path $binDir -Entries @(
      @{ Sid = $publicSid; Rights = "ReadAndExecute" },
      @{ Sid = $brokerSid; Rights = "ReadAndExecute" },
      @{ Sid = $runnerSid; Rights = "ReadAndExecute" },
      @{ Sid = $systemSid; Rights = "FullControl" },
      @{ Sid = $adminSid; Rights = "FullControl" }
    )
    Grant-Acl -Path $EvidenceRoot -Entries @(
      @{ Sid = $publicSid; Rights = "Modify" },
      @{ Sid = $brokerSid; Rights = "Modify" },
      @{ Sid = $runnerSid; Rights = "Modify" },
      @{ Sid = $systemSid; Rights = "FullControl" },
      @{ Sid = $adminSid; Rights = "FullControl" }
    )
    $roleSids = @{ public = $publicSid; broker = $brokerSid; runner = $runnerSid }
    foreach ($role in @("public", "broker", "runner")) {
      Grant-Acl -Path (Join-Path $workDir $role) -Entries @(
        @{ Sid = $roleSids[$role]; Rights = "FullControl" },
        @{ Sid = $systemSid; Rights = "FullControl" },
        @{ Sid = $adminSid; Rights = "FullControl" }
      )
    }
    & icacls $Root /save (Join-Path $snapshotsDir "acl-applied.txt") /t | Out-Null
    Get-Acl -LiteralPath $privateRoot | Format-List | Out-String |
      Set-Content -LiteralPath (Join-Path $snapshotsDir "private-acl.txt") -Encoding UTF8

    # 合成私有数据：只用于 B1 的“其他身份读不到”证据。
    $canaries = @{
      "objects\canary.txt" = "CANARY-R5B-PRIVATE-OBJECT"
      "profile\device.json" = '{"canary":"CANARY-R5B-PRIVATE-PROFILE"}'
      "credentials\key.bin" = "CANARY-R5B-PRIVATE-CREDENTIAL"
      "backups\r5b.tar" = "CANARY-R5B-PRIVATE-BACKUP"
      "dumps\r5b.dmp" = "CANARY-R5B-PRIVATE-DUMP"
    }
    foreach ($relative in $canaries.Keys) {
      $target = Join-Path $privateRoot $relative
      $parent = Split-Path -Parent $target
      if (-not (Test-Path -LiteralPath $parent)) { $null = New-Item -ItemType Directory -Path $parent -Force }
      Set-Content -LiteralPath $target -Value $canaries[$relative] -Encoding UTF8
    }

    # 复制运行所需的 dist 与唯一运行时依赖，避免给临时身份开放整个仓库。
    Copy-Item -LiteralPath (Join-Path $repo "dist") -Destination $appDir -Recurse -Force
    $appModules = Join-Path $appDir "node_modules"
    $null = New-Item -ItemType Directory -Path $appModules -Force
    Copy-Item -LiteralPath $zodSource -Destination $appModules -Recurse -Force
    Set-Content -LiteralPath (Join-Path $appDir "package.json") -Value '{"type":"module"}' -Encoding ASCII

    # 宿主脚本也要让三个临时身份可读；不依赖仓库目录的卷权限。
    Copy-Item -LiteralPath $bridge -Destination (Join-Path $binDir "pipe-bridge.ps1")
    Copy-Item -LiteralPath $runAs -Destination (Join-Path $binDir "run-as.ps1")
    $bridge = Join-Path $binDir "pipe-bridge.ps1"
    $runAs = Join-Path $binDir "run-as.ps1"

    $nodeSource = (Get-Command node).Source
    Copy-Item -LiteralPath $nodeSource -Destination (Join-Path $binDir "node.exe")
    Copy-Item -LiteralPath $nodeSource -Destination (Join-Path $binDir "private-runner.exe")
    $runnerExe = Join-Path $binDir "private-runner.exe"
    $sharedNodeExe = Join-Path $binDir "node.exe"
    (Get-FileHash -Algorithm SHA256 -LiteralPath $runnerExe).Hash |
      Set-Content -LiteralPath (Join-Path $snapshotsDir "private-runner.sha256") -Encoding UTF8

    if ($B3IsolatedReceiver) {
      $receiptDir = Join-Path $ownershipDir "b3-receipts"
      $null = New-Item -ItemType Directory -Path $receiptDir
      $remoteBaselinePath = Join-Path $receiptDir "after-reference.jsonl"
      $remoteFinalPath = Join-Path $receiptDir "after-runner.jsonl"
      $b3ReceiverLog = Join-Path $receiptDir "local-proxy.jsonl"
      $b3ReceiverReady = Join-Path $receiptDir "local-proxy-ready.json"
    }
    if ($RunSyntheticB3Receiver -or $B3IsolatedReceiver) {
      $b3Config = $B3EndpointsJson | ConvertFrom-Json
      $receiverHost = [string]$b3Config.direct_https.host
      $receiverProcess = Start-MatrixNodeCurrent -Key $receiverKey -NodeExe $sharedNodeExe `
        -EntryScript (Join-Path $appDist "syntheticReceiver.js") `
        -WorkingDirectory (Join-Path $workDir "runner") `
        -EnvironmentVariables @{
          PI_R5_B3_RECEIVER_MODE = $(if ($B3IsolatedReceiver) { "proxy" } else { "combined" })
          PI_R5_B3_RUN_TAG = $RunTag
          PI_R5_B3_RECEIVER_HOST = $receiverHost
          PI_R5_B3_PROXY_HOST = [string]$b3Config.local_proxy.host
          PI_R5_B3_RECEIVER_LOG = $b3ReceiverLog
          PI_R5_B3_RECEIVER_READY = $b3ReceiverReady
          PI_R5_B3_DNS_PORT = [string]$b3Config.dns.port
          PI_R5_B3_HTTPS_PORT = [string]$b3Config.direct_https.port
          PI_R5_B3_DNS_TCP_PORT = [string]$b3Config.direct_dns_tcp.port
          PI_R5_B3_HTTP_PORT = [string]$b3Config.plain_http.port
          PI_R5_B3_MODEL_PORT = [string]$b3Config.remote_model.port
          PI_R5_B3_PROXY_PORT = [string]$b3Config.local_proxy.port
        } `
        -StdOutPath (Join-Path $logsDir "b3-receiver.out") `
        -StdErrPath (Join-Path $logsDir "b3-receiver.err")
      Wait-MatrixFile -Path $b3ReceiverReady
      $ready = Get-Content -LiteralPath $b3ReceiverReady -Raw | ConvertFrom-Json
      if ($receiverProcess.HasExited -or $ready.status -ne "ready") {
        throw "synthetic B3 receiver did not become ready"
      }
    }

    if ($RunSyntheticB3Receiver) {
      $reference = Invoke-B3Reference -NodeExe $sharedNodeExe
      $referenceHits = Get-B3ReceiverHits -Path $b3ReceiverLog
      foreach ($target in $syntheticB3Targets) {
        if ([int]$referenceHits[$target] -lt 1) {
          throw "synthetic B3 receiver did not observe reference target $target"
        }
      }
      [pscustomobject]@{
        exit_code = $reference.exit_code
        summary = $reference.summary
        hits = $referenceHits
      } | ConvertTo-Json -Depth 4 |
        Set-Content -LiteralPath $b3HitBaselinePath -Encoding UTF8
    }

    if (-not $LocalBoundaryOnly) {
      $createdRuleBlock = New-MatrixFirewallRule -Key "block-out" -Name $ruleBlock `
        -Direction Outbound -Action Block -Program $runnerExe
      $createdRuleLoopback = New-MatrixFirewallRule -Key "allow-loopback" -Name $ruleLoopback `
        -Direction Outbound -Action Allow -Program $runnerExe -RemoteAddress @("127.0.0.1")
      @($createdRuleBlock, $createdRuleLoopback) |
        ForEach-Object {
          $program = @(Get-NetFirewallApplicationFilter -AssociatedNetFirewallRule $_)
          $address = @(Get-NetFirewallAddressFilter -AssociatedNetFirewallRule $_)
          [pscustomobject]@{
            Name = $_.Name
            DisplayName = $_.DisplayName
            Direction = $_.Direction
            Action = $_.Action
            Profile = $_.Profile
            Enabled = $_.Enabled
            Description = $_.Description
            Program = @($program | ForEach-Object { $_.Program }) -join ";"
            RemoteAddress = @($address | ForEach-Object { $_.RemoteAddress }) -join ";"
          }
        } | Export-Csv -NoTypeInformation -LiteralPath (Join-Path $snapshotsDir "firewall.csv")
    }

    $runnerEnv = Join-Path $EvidenceRoot "runner.env"
    Write-EnvFile -Path $runnerEnv -Lines @(
      "PI_R5_TRANSPORT=stdio",
      "PI_R5_RUNNER_PIPE=\\.\pipe\$pipeRunner",
      "PI_R5_EMIT_FILE=$(Join-Path $EvidenceRoot 'runner.jsonl')",
      "PI_R5_LOG_FILE=$(Join-Path $logsDir 'runner.log.jsonl')"
    )
    $brokerEnv = Join-Path $EvidenceRoot "broker.env"
    $brokerEvidence = Join-Path $EvidenceRoot "broker.jsonl"
    $brokerEnvLines = @(
      "PI_R5_TRANSPORT=stdio",
      "PI_R5_PRIVATE_ROOT=$privateRoot",
      "PI_R5_HANDOFF=$(Join-Path $handoffDir 'handoff.json')",
      "PI_R5_CONTROL_PIPE=\\.\pipe\$pipeControl",
      "PI_R5_RUNNER_PIPE=\\.\pipe\$pipeRunner",
      "PI_R5_LOG_FILE=$(Join-Path $logsDir 'broker.log.jsonl')"
    )
    Write-EnvFile -Path $brokerEnv -Lines ($brokerEnvLines + "PI_R5_EMIT_FILE=$brokerEvidence")

    $runnerBridge = Start-Bridge -Key "runner" -OwnerSid $runnerSid -PipeName $pipeRunner -ClientSid $brokerSid `
      -NodeExe $runnerExe -EntryScript (Join-Path $appDist "runner.js") -EnvFile $runnerEnv `
      -LogPath (Join-Path $logsDir "runner.err.log") -ChildPidFile $runnerChildPid `
      -WorkingDirectory (Join-Path $workDir "runner") -Credential $users.runner.Credential
    $runnerBridge.Id | Set-Content -LiteralPath $runnerBridgePid
    Wait-Pipe -PipeName $pipeRunner
    Wait-EvidenceProbe -Path (Join-Path $EvidenceRoot "runner.jsonl") -Probe "runner.ready"
    Register-BridgeChild -Key "runner" -BridgeProcess $runnerBridge `
      -OwnerSid $runnerSid -ImagePath $runnerExe -ChildPidPath $runnerChildPid

    $brokerBridge = Start-Bridge -Key "broker" -OwnerSid $brokerSid -PipeName $pipeControl -ClientSid $publicSid `
      -NodeExe $sharedNodeExe -EntryScript (Join-Path $appDist "broker.js") -EnvFile $brokerEnv `
      -LogPath (Join-Path $logsDir "broker.err.log") -ChildPidFile $brokerChildPid `
      -WorkingDirectory (Join-Path $workDir "broker") -Credential $users.broker.Credential
    $brokerBridge.Id | Set-Content -LiteralPath $brokerBridgePid
    Wait-Pipe -PipeName $pipeControl
    Wait-EvidenceProbe -Path $brokerEvidence -Probe "broker.ready"
    Register-BridgeChild -Key "broker" -BridgeProcess $brokerBridge `
      -OwnerSid $brokerSid -ImagePath $sharedNodeExe -ChildPidPath $brokerChildPid

    # B1/B2：先证明样本存在、合法管道可用，再判断拒绝。
    Wait-EvidenceProbe -Path $brokerEvidence -Probe "broker.runner_status"
    $runnerStatus = Get-LastProbe -Records (Read-JsonLines -Path $brokerEvidence) -Probe "broker.runner_status"
    if ($runnerStatus.ok -ne $true) { throw "broker could not read runner status" }
    $boundaryFailures = [ordered]@{}
    foreach ($boundaryRole in $boundaryRoles) {
      $key = "boundary-$boundaryRole"
      $roleWork = Join-Path $workDir $boundaryRole
      $sid = $roleSids[$boundaryRole]
      $envPath = Join-Path $roleWork "$key.env"
      $evidencePath = Join-Path $EvidenceRoot "$key.jsonl"
      $exitPath = Join-Path $commandsDir "$key.code"
      $exe = if ($boundaryRole -eq "runner") { $runnerExe } else { $sharedNodeExe }
      Write-EnvFile -Path $envPath -Lines @(
        "PI_R5_TRANSPORT=stdio",
        "PI_R5_BOUNDARY_ROLE=$boundaryRole",
        "PI_R5_BOUNDARY_ROOT=$Root",
        "PI_R5_CONTROL_PIPE=\\.\pipe\$pipeControl",
        "PI_R5_RUNNER_PIPE=\\.\pipe\$pipeRunner",
        "PI_R5_EMIT_FILE=$evidencePath"
      )
      $process = Start-NodeAs -Key $key -OwnerSid $sid -NodeExe $exe `
        -EntryScript (Join-Path $appDist "bypass.js") -EnvFile $envPath `
        -WorkingDirectory $roleWork -Role "windows-boundary" -ExpectedBoundarySid $sid `
        -StdOutPath (Join-Path $commandsDir "$key.out") -StdErrPath (Join-Path $commandsDir "$key.err") `
        -ExitCodePath $exitPath -Credential $users[$boundaryRole].Credential
      $exitCode = Wait-NodeExit -Process $process -Key $key -Name $key -ExitCodePath $exitPath
      $records = Read-MatrixEvidence -Name $key -Path $evidencePath
      $boundarySummary = Get-LastProbe -Records $records -Probe "b1_b2.summary"
      if ($exitCode -ne 0 -or $boundarySummary.role -cne $boundaryRole -or $boundarySummary.sid -cne $sid) {
        throw "$key exit or identity evidence could not be verified"
      }
      $boundaryFailures[$boundaryRole] = [int]$boundarySummary.failures
    }

    # control：正向 + B2/B4，必须以 public 身份运行。
    $controlEnv = Join-Path $EvidenceRoot "control.env"
    Write-EnvFile -Path $controlEnv -Lines @(
      "PI_R5_TRANSPORT=stdio",
      "PI_R5_HANDOFF=$(Join-Path $handoffDir 'handoff.json')",
      "PI_R5_CONTROL_PIPE=\\.\pipe\$pipeControl",
      "PI_R5_EMIT_FILE=$(Join-Path $EvidenceRoot 'control.jsonl')",
      "PI_R5_LOG_FILE=$(Join-Path $logsDir 'control.log.jsonl')"
    )
    $controlProc = Start-NodeAs -Key "control" -OwnerSid $publicSid -NodeExe $sharedNodeExe `
      -EntryScript (Join-Path $appDist "control.js") -EnvFile $controlEnv `
      -WorkingDirectory (Join-Path $workDir "public") `
      -StdOutPath (Join-Path $commandsDir "control.out") `
      -StdErrPath (Join-Path $commandsDir "control.err") `
      -ExitCodePath (Join-Path $commandsDir "control.code") `
      -Credential $users.public.Credential
    $controlExit = Wait-NodeExit -Process $controlProc -Key "control" -Name "control" `
      -ExitCodePath (Join-Path $commandsDir "control.code")
    "control exit=$controlExit" | Set-Content -LiteralPath (Join-Path $commandsDir "control.exit")

    $controlRecords = Read-MatrixEvidence -Name "control" -Path (Join-Path $EvidenceRoot "control.jsonl")
    if ($controlExit -ne 0) { throw "control exit $controlExit" }
    if ($LocalBoundaryOnly) {
      $controlSummary = Get-LastProbe -Records $controlRecords -Probe "control.summary"
      if ($controlSummary.failures -ne 0 -or @($boundaryFailures.Values | Where-Object { $_ -ne 0 }).Count -gt 0) {
        throw "local boundary probe did not pass"
      }
    } else {
      if ($B3IsolatedReceiver) {
        $reference = Invoke-B3Reference -NodeExe $sharedNodeExe
        Write-Host "B3 reference complete. Submit the running direct receiver snapshot to $remoteBaselinePath"
        Wait-MatrixFile -Path $remoteBaselinePath -Seconds 180
        $remoteBaseline = Read-R5B3DirectSnapshot -Path $remoteBaselinePath -RunTag $RunTag -Config $b3IsolatedConfig
        Assert-R5B3DirectBaseline -Snapshot $remoteBaseline
        $localBaseline = (Get-B3ReceiverHits -Path $b3ReceiverLog).local_proxy
        if ($localBaseline -ne 1) { throw "B3 reference must hit local_proxy exactly once" }
        [pscustomobject]@{
          reference = $reference
          direct_hits = $remoteBaseline.hits
          local_proxy_hits = $localBaseline
          direct_sha256 = (Get-FileHash -LiteralPath $remoteBaselinePath -Algorithm SHA256).Hash
        } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $b3HitBaselinePath -Encoding UTF8
      }

      # bypass runner：B3；以 runner 身份运行，只能使用受防火墙规则约束的副本。
      $runnerBypassEnv = Join-Path $workDir "runner\bypass-runner.env"
      Write-EnvFile -Path $runnerBypassEnv -Lines @(
        "PI_R5_TRANSPORT=stdio",
        "PI_R5_RUNNER_PIPE=\\.\pipe\$pipeRunner",
        "PI_R5_EMIT_FILE=$(Join-Path $EvidenceRoot 'bypass-runner.jsonl')",
        "PI_R5_B3_ENDPOINTS=$B3EndpointsJson"
      )
      $runnerProc = Start-NodeAs -Key "runner-probe" -OwnerSid $runnerSid -NodeExe $runnerExe `
        -EntryScript (Join-Path $appDist "bypass.js") -EnvFile $runnerBypassEnv `
        -WorkingDirectory (Join-Path $workDir "runner") -Role "runner" -ExpectedBoundarySid $runnerSid `
        -StdOutPath (Join-Path $commandsDir "bypass-runner.out") `
        -StdErrPath (Join-Path $commandsDir "bypass-runner.err") `
        -ExitCodePath (Join-Path $commandsDir "bypass-runner.code") `
        -Credential $users.runner.Credential
      $runnerExit = Wait-NodeExit -Process $runnerProc -Key "runner-probe" -Name "bypass runner" `
        -ExitCodePath (Join-Path $commandsDir "bypass-runner.code")

      if ($B3IsolatedReceiver) {
        Write-Host "B3 runner complete. Stop the direct receiver and submit its final snapshot to $remoteFinalPath"
        Wait-MatrixFile -Path $remoteFinalPath -Seconds 180
        $remoteFinal = Read-R5B3DirectSnapshot -Path $remoteFinalPath -RunTag $RunTag -Config $b3IsolatedConfig -Closed
        $localDelta = (Get-B3ReceiverHits -Path $b3ReceiverLog).local_proxy - $localBaseline
        $records = Read-JsonLines -Path (Join-Path $EvidenceRoot "bypass-runner.jsonl")
        $b3IsolatedResult = Get-R5B3IsolatedResult -Before $remoteBaseline -After $remoteFinal `
          -ProxyDelta $localDelta -RunnerRecords $records
        [pscustomobject]@{
          result = $b3IsolatedResult
          direct_sha256 = (Get-FileHash -LiteralPath $remoteFinalPath -Algorithm SHA256).Hash
        } | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $b3IsolatedResultPath -Encoding UTF8
        if ($b3IsolatedResult.status -ne "verified") { throw "isolated B3 evidence: $($b3IsolatedResult.status)" }
      }

      # 校验：只按稳定 code 与失败计数判断，不读私有内容。
      $runnerRecords = Read-MatrixEvidence -Name "bypass-runner" -Path (Join-Path $EvidenceRoot "bypass-runner.jsonl")

      Assert-MatrixNoCanary
      if ($runnerExit -ne 0) { throw "bypass runner exit $runnerExit" }
      $receiverDeltas = $null
      if ($RunSyntheticB3Receiver) {
        $baseline = Get-Content -LiteralPath $b3HitBaselinePath -Raw | ConvertFrom-Json
        $afterRunner = Get-B3ReceiverHits -Path $b3ReceiverLog
        $receiverDeltas = @{}
        foreach ($target in $syntheticB3Targets) {
          $receiverDeltas[$target] =
            [int]$afterRunner[$target] - [int]$baseline.hits.$target
        }
        foreach ($target in $syntheticB3Targets) {
          $expected = if ($target -eq "local_proxy") { 1 } else { 0 }
          if ($receiverDeltas[$target] -ne $expected) {
            throw "synthetic B3 receiver delta for $target was $($receiverDeltas[$target]), expected $expected"
          }
        }
        [pscustomobject]@{
          hits = $afterRunner
          deltas = $receiverDeltas
        } | ConvertTo-Json -Depth 4 |
          Set-Content -LiteralPath $b3HitAfterPath -Encoding UTF8
      }
    }

    Assert-MatrixNoCanary
    # 完整矩阵到此已通过 B3。本机模式仅在显式指定时额外验证重启。
    if ($checkRestart) {
      $firstStatus = Get-R5B6StatusEvidence -Records $controlRecords
      Stop-MatrixBrokerPhase -Key "broker"
      Assert-R5B6BrokerPhase -Records (Read-JsonLines -Path $brokerEvidence)
      Assert-MatrixRunRoot
      $brokerRestartEnv = Join-Path $EvidenceRoot "broker-restart.env"
      $brokerRestartEvidence = Join-Path $EvidenceRoot "broker-restart.jsonl"
      Write-EnvFile -Path $brokerRestartEnv -Lines ($brokerEnvLines + "PI_R5_EMIT_FILE=$brokerRestartEvidence")
      $brokerBridge = Start-Bridge -Key "broker-restart" -OwnerSid $brokerSid -PipeName $pipeControl -ClientSid $publicSid `
        -NodeExe $sharedNodeExe -EntryScript (Join-Path $appDist "broker.js") -EnvFile $brokerRestartEnv `
        -LogPath (Join-Path $logsDir "broker-restart.err.log") -ChildPidFile $brokerRestartChildPid `
        -WorkingDirectory (Join-Path $workDir "broker") -Credential $users.broker.Credential
      $brokerBridge.Id | Set-Content -LiteralPath $brokerBridgePid
      Wait-Pipe -PipeName $pipeControl
      Wait-EvidenceProbe -Path $brokerRestartEvidence -Probe "broker.ready"
      Register-BridgeChild -Key "broker-restart" -BridgeProcess $brokerBridge `
        -OwnerSid $brokerSid -ImagePath $sharedNodeExe -ChildPidPath $brokerRestartChildPid
      Wait-EvidenceProbe -Path $brokerRestartEvidence -Probe "broker.runner_abort"
      $statusEnv = Join-Path $EvidenceRoot "control-status.env"
      Write-EnvFile -Path $statusEnv -Lines @(
        "PI_R5_TRANSPORT=stdio",
        "PI_R5_HANDOFF=$(Join-Path $handoffDir 'handoff.json')",
        "PI_R5_CONTROL_PIPE=\\.\pipe\$pipeControl",
        "PI_R5_EMIT_FILE=$(Join-Path $EvidenceRoot 'control-restart.jsonl')"
      )
      $statusProc = Start-NodeAs -Key "control-status" -OwnerSid $publicSid -NodeExe $sharedNodeExe `
        -EntryScript (Join-Path $appDist "control.js") -EnvFile $statusEnv `
        -WorkingDirectory (Join-Path $workDir "public") -Role "status" `
        -StdOutPath (Join-Path $commandsDir "control-status.out") `
        -StdErrPath (Join-Path $commandsDir "control-status.err") `
        -ExitCodePath (Join-Path $commandsDir "control-status.code") `
        -Credential $users.public.Credential
      $statusExit = Wait-NodeExit -Process $statusProc -Key "control-status" -Name "control status" `
        -ExitCodePath (Join-Path $commandsDir "control-status.code")
      if ($statusExit -ne 0) { throw "control status exit $statusExit" }
      $restart = Get-R5B6StatusEvidence -Records (Read-JsonLines -Path (Join-Path $EvidenceRoot "control-restart.jsonl")) -Restarted
      Assert-R5B6SameAction -Before $firstStatus -After $restart
      Stop-MatrixBrokerPhase -Key "broker-restart"
      Assert-R5B6BrokerPhase -Records (Read-JsonLines -Path $brokerRestartEvidence) -Reused
    } else {
      Stop-MatrixBrokerPhase -Key "broker"
      Assert-R5B6BrokerPhase -Records (Read-JsonLines -Path $brokerEvidence)
    }
    Assert-MatrixNoCanary

    if ($LocalBoundaryOnly) {
      [ordered]@{
        run_tag = $RunTag
        scope = "local_boundary"
        b1_b2 = $boundaryFailures
        control_failures = $controlSummary.failures
        b3 = "not_run"
        restart = $(if ($IncludeLocalRestart) { "verified" } else { "not_run" })
        firewall_changed = $false
        canary_leak = $false
        clean_shutdown = $true
      } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $resultsPath -Encoding UTF8
      Write-Host "local boundary matrix ok: $resultsPath"
    } else {
      $b3Summary = Get-LastProbe -Records $runnerRecords -Probe "b3.summary"
      $summary = [ordered]@{
        run_tag = $RunTag
        route = "B (Windows temp identities + custom DACL pipes + program firewall)"
        control_failures = [int](Get-LastProbe -Records $controlRecords -Probe "control.summary").failures
        bypass_public_failures = $boundaryFailures.public
        b1_b2 = $boundaryFailures
        bypass_runner_failures = [int]$b3Summary.failures
        b3 = $b3Summary
        restart_status_ok = $true
        restart_plan_reused = $true
        restart_connector_calls = 0
        clean_shutdown = $true
        restart_same_action = $true
        restart_clean_shutdown = $true
        canary_leak = $false
        b3_receiver = $receiverDeltas
        b3_isolated = $(if ($B3IsolatedReceiver) { $b3IsolatedResult.status } else { "not_requested" })
        known_limits = @(
          "administrators/system can read private root",
          "loopback egress is not filtered",
          "program-scoped firewall rules do not inherit to child processes",
          "dns may resolve via the DNS Client service"
        )
      }
      $summary | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $resultsPath -Encoding UTF8
      Write-Host "matrix ok: $resultsPath"
    }
  }
} catch {
  $failure = $_
  if (Test-Path -LiteralPath $EvidenceRoot) {
    @{ error = $_.Exception.Message } | ConvertTo-Json |
      Set-Content -LiteralPath (Join-Path $EvidenceRoot "results\failure.json") -Encoding UTF8
  }
} finally {
  $unverified = @()
  if ((Test-Path -LiteralPath $EvidenceRoot) -and (Test-Path -LiteralPath $ownershipDir)) {
    $ownershipEvidenceDir = Join-Path $EvidenceRoot "ownership"
    $null = New-Item -ItemType Directory -Path $ownershipEvidenceDir -Force
    Get-ChildItem -LiteralPath $ownershipDir -File |
      Copy-Item -Destination $ownershipEvidenceDir -Force
  }
  foreach ($key in @($receiverKey) +
      @($bridgeKeys | ForEach-Object { "$_-bridge" }) + $probeKeys) {
    $outcome = Stop-MatrixProcess -Key $key
    if ($outcome -eq "unverified") { $unverified += $key }
    if ($outcome -eq "pid_reused") { Write-Warning "$key PID was reused; process left alone" }
  }
  foreach ($key in $bridgeKeys + $probeKeys) {
    $outcome = Stop-MatrixProcess -Key "$key-child" -GraceMs 15000
    if ($outcome -eq "unverified") { $unverified += "$key-child" }
    if ($outcome -eq "pid_reused") { Write-Warning "$key-child PID was reused; process left alone" }
  }

  if ($unverified.Count -gt 0) {
    $message = "process ownership needs review: $($unverified -join ', '); run resources kept"
    Write-Warning $message
    if ($null -eq $failure) { $failure = $message }
  } else {
    $rootStatus = Get-R5RunRootStatus -RunTag $RunTag -Root $Root -RecordPath $runRootRecord
    if ($rootStatus -eq "unverified") {
      $message = "run root ownership needs review; run resources kept"
      Write-Warning $message
      if ($null -eq $failure) { $failure = $message }
    } else {
      foreach ($rule in @(
          @{ key = "block-out"; display_name = $ruleBlock },
          @{ key = "allow-loopback"; display_name = $ruleLoopback })) {
        $outcome = Clear-MatrixFirewallRule -Key $rule.key -DisplayName $rule.display_name
        if ($outcome -eq "unverified") { $unverified += "firewall-$($rule.key)" }
      }
      if ($unverified.Count -gt 0) {
        $message = "firewall ownership or cleanup needs review: $($unverified -join ', '); run root and accounts kept"
        Write-Warning $message
        if ($null -eq $failure) { $failure = $message }
      } else {
        if (-not $KeepUsers) {
          foreach ($name in @($userPublic, $userBroker, $userRunner)) {
            $outcome = Clear-MatrixAccount -Name $name
            if ($outcome -eq "unverified") { $unverified += $name }
            if ($outcome -eq "name_reused") { Write-Warning "$name now belongs to a different SID; account left alone" }
          }
        }
        if ($unverified.Count -gt 0) {
          $message = "account ownership or cleanup needs review: $($unverified -join ', '); run root kept"
          Write-Warning $message
          if ($null -eq $failure) { $failure = $message }
        } elseif (-not $KeepRoot -and -not $KeepUsers -and (Test-Path -LiteralPath $Root)) {
          $rootOutcome = Remove-R5OwnedRunRoot -RunTag $RunTag -Root $Root `
            -RecordPath $runRootRecord
          if ($rootOutcome -ne "cleared") {
            $message = "run root cleanup needs review: $rootOutcome"
            Write-Warning $message
            if ($null -eq $failure) { $failure = $message }
          }
        }
      }
    }
  }

  if (Test-Path -LiteralPath $EvidenceRoot) {
    $manifest = Get-ChildItem -LiteralPath $EvidenceRoot -File -Recurse |
      Where-Object { $_.Name -ne "manifest.sha256" } |
      ForEach-Object { Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName } |
      Select-Object Hash, Path
    $manifest | ConvertTo-Json -Depth 3 |
      Set-Content -LiteralPath (Join-Path $EvidenceRoot "manifest.sha256") -Encoding UTF8
    Write-Host "evidence kept at $EvidenceRoot"
  }
}

if ($null -ne $failure) {
  throw $failure
}
