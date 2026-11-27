[CmdletBinding()]
param(
  [string]$ConfigPath = "",
  [string]$TaskName = "Pi Personal Agent",
  [switch]$Uninstall
)

$ErrorActionPreference = "Stop"

if ($Uninstall) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Write-Output "Removed scheduled task: $TaskName"
  exit 0
}

if ([string]::IsNullOrWhiteSpace($ConfigPath)) {
  $ConfigPath = Join-Path $PSScriptRoot "..\.private-data\personal-agent-bootstrap-20261124\config.magpie.json"
}
$runner = (Resolve-Path (Join-Path $PSScriptRoot "personal-agent-login-start.ps1")).Path
$config = (Resolve-Path $ConfigPath).Path
$node = (Get-Command node -ErrorAction Stop).Source
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name

$arguments = (
  "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass " +
  "-File `"$runner`" -ConfigPath `"$config`" -NodePath `"$node`""
)
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $arguments -WorkingDirectory (Split-Path $runner -Parent)
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$trigger.Delay = "PT20S"
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -MultipleInstances IgnoreNew `
  -RestartCount 5 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero)

Register-ScheduledTask `
  -TaskName $TaskName `
  -Description "Start the Pi Personal Agent workbench after this user logs in." `
  -Action $action `
  -Trigger $trigger `
  -Principal $principal `
  -Settings $settings `
  -Force | Out-Null

Get-ScheduledTask -TaskName $TaskName |
  Select-Object TaskName, State, @{ Name = "UserId"; Expression = { $_.Principal.UserId } }
