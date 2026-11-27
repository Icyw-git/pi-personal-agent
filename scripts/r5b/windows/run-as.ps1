# R5-b 以目标身份运行一个 Node 入口。
#
# 由矩阵脚本用 Start-Process -Credential 启动，避免把环境变量写进命令行。
# 只设置 env 文件中的键，不修改系统级环境；输出重定向在目标进程内完成，
# 避免依赖 Start-Process -Credential 与重定向参数的组合。

[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$NodeExe,
  [Parameter(Mandatory = $true)][string]$EntryScript,
  [Parameter(Mandatory = $true)][string]$EnvFile,
  [string]$WorkingDirectory = "",
  [string]$Role = "",
  [string]$StdOutPath = "",
  [string]$StdErrPath = "",
  [string]$ExpectedBoundarySid = "",
  # Start-Process -Credential 返回的 Process.ExitCode 在跨登录会话时可能为空，
  # 因此由本脚本在退出前把真实退出码写入文件，供矩阵脚本读取。
  [string]$ExitCodePath = ""
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path -LiteralPath $EnvFile -PathType Leaf)) {
  throw "missing env file: $EnvFile"
}
foreach ($line in Get-Content -LiteralPath $EnvFile -Encoding UTF8) {
  $trimmed = $line.Trim()
  if ($trimmed.Length -eq 0 -or $trimmed.StartsWith("#")) {
    continue
  }
  if ($trimmed -notmatch "^[A-Za-z_][A-Za-z0-9_]*=") {
    throw "invalid env line"
  }
  $index = $trimmed.IndexOf("=")
  $name = $trimmed.Substring(0, $index)
  $value = $trimmed.Substring($index + 1)
  [Environment]::SetEnvironmentVariable($name, $value, "Process")
}
if ($ExpectedBoundarySid.Length -gt 0) {
  $actualSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  if ($actualSid -cne $ExpectedBoundarySid) { throw "Windows boundary probe identity mismatch" }
  $env:PI_R5_BOUNDARY_SID = $actualSid
}
if ($WorkingDirectory.Length -gt 0) {
  Set-Location -LiteralPath $WorkingDirectory
}
if ($Role.Length -gt 0) {
  if ($StdOutPath.Length -gt 0 -and $StdErrPath.Length -gt 0) {
    & $NodeExe $EntryScript $Role > $StdOutPath 2> $StdErrPath
  } else {
    & $NodeExe $EntryScript $Role
  }
} else {
  if ($StdOutPath.Length -gt 0 -and $StdErrPath.Length -gt 0) {
    & $NodeExe $EntryScript > $StdOutPath 2> $StdErrPath
  } else {
    & $NodeExe $EntryScript
  }
}
$code = $LASTEXITCODE
if ($ExitCodePath.Length -gt 0) {
  Set-Content -LiteralPath $ExitCodePath -Value $code -Encoding ASCII
}
exit $code
