[CmdletBinding()]
param(
  [string]$ConfigPath = "",
  [string]$NodePath = "node",
  [switch]$CheckOnly
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($ConfigPath)) {
  $ConfigPath = Join-Path $PSScriptRoot "..\.private-data\personal-agent-bootstrap-20261124\config.magpie.json"
}
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$config = (Resolve-Path $ConfigPath).Path
$hostEntry = Join-Path $repoRoot "dist\entries\personalAgentHost.js"
Set-Location $repoRoot

if ($CheckOnly) {
  & $NodePath $hostEntry --config-check $config
  exit $LASTEXITCODE
}

$runtimeRoot = Join-Path (Split-Path $config -Parent) "data\runtime\logs"
New-Item -ItemType Directory -Path $runtimeRoot -Force | Out-Null
$day = Get-Date -Format "yyyyMMdd"
$stdoutPath = Join-Path $runtimeRoot "personal-agent-$day.out.log"
$stderrPath = Join-Path $runtimeRoot "personal-agent-$day.err.log"
$lifecyclePath = Join-Path $runtimeRoot "personal-agent-$day.lifecycle.log"
$startedAt = Get-Date -Format "o"
Add-Content -LiteralPath $lifecyclePath -Value "[$startedAt] starting personal agent"

$env:NO_COLOR = "1"
$exitCode = 1
try {
  $process = Start-Process `
    -FilePath $NodePath `
    -ArgumentList @("`"$hostEntry`"", "--start", "`"$config`"") `
    -WorkingDirectory $repoRoot `
    -RedirectStandardOutput $stdoutPath `
    -RedirectStandardError $stderrPath `
    -WindowStyle Hidden `
    -PassThru
  $process.WaitForExit()
  $exitCode = $process.ExitCode
} catch {
  $_ | Out-String | Add-Content -LiteralPath $stderrPath
  $_.ScriptStackTrace | Add-Content -LiteralPath $stderrPath
}
Add-Content -LiteralPath $lifecyclePath -Value ("[{0}] personal agent exited with {1}" -f (Get-Date -Format "o"), $exitCode)
exit $exitCode
