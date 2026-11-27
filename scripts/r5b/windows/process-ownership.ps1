# R5-b matrix process ownership. Dot-sourcing this file has no side effects.

function New-R5ProcessRecord {
  param([string]$RunTag, [int]$ProcessId, [DateTime]$StartTime,
    [string]$OwnerSid, [string]$ImagePath)
  [pscustomobject]@{
    run_tag = $RunTag
    pid = $ProcessId
    start_time = $StartTime.ToFileTimeUtc().ToString([Globalization.CultureInfo]::InvariantCulture)
    sid = $OwnerSid
    image_path = [IO.Path]::GetFullPath($ImagePath)
  }
}

function Open-R5Process {
  param([int]$ProcessId)
  try {
    $process = [Diagnostics.Process]::GetProcessById($ProcessId)
  } catch [ArgumentException] {
    return $null
  }
  try {
    # Keep a handle to this process instance while reading its metadata and stopping it.
    $handle = $process.SafeHandle
    if ($process.HasExited) {
      $process.Dispose()
      return $null
    }
    $info = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction Stop
    if ($null -eq $info) {
      if ($process.HasExited) {
        $process.Dispose()
        return $null
      }
      throw "process metadata unavailable"
    }
    $owner = Invoke-CimMethod -InputObject $info -MethodName GetOwnerSid -ErrorAction Stop
    if ($owner.ReturnValue -ne 0 -or !$owner.Sid -or !$info.ExecutablePath) {
      throw "process owner or image unavailable"
    }
    return [pscustomobject]@{
      process = $process
      handle = $handle
      parent_id = [int]$info.ParentProcessId
      identity = New-R5ProcessRecord -ProcessId $ProcessId -StartTime $process.StartTime `
        -OwnerSid $owner.Sid -ImagePath $info.ExecutablePath
    }
  } catch {
    $process.Dispose()
    throw
  }
}

function Stop-R5ProcessHandle {
  param($Target)
  if (-not ("R5MatrixProcess" -as [type])) {
    Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

public static class R5MatrixProcess
{
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool TerminateProcess(SafeProcessHandle process, uint exitCode);
}
'@
  }
  if (-not [R5MatrixProcess]::TerminateProcess($Target.handle, 1) -and -not $Target.process.HasExited) {
    throw "could not terminate verified process"
  }
  if (-not $Target.process.WaitForExit(5000)) { throw "verified process did not exit" }
}

function Stop-R5OwnedProcess {
  param([string]$RunTag, $Record, [int]$GraceMs = 0)
  $processId = 0
  $startTime = 0L
  if ($null -eq $Record -or $Record.run_tag -cne $RunTag -or
      -not [int]::TryParse([string]$Record.pid, [ref]$processId) -or $processId -le 0 -or
      -not [long]::TryParse([string]$Record.start_time, [ref]$startTime) -or $startTime -le 0 -or
      !$Record.sid -or !$Record.image_path) {
    return "unverified"
  }

  $target = $null
  try {
    $target = Open-R5Process -ProcessId $processId
    if ($null -eq $target -or $target.process.HasExited) { return "exited" }
    $actual = $target.identity
    if ([long]$actual.start_time -ne $startTime) { return "pid_reused" }
    if ($actual.sid -cne $Record.sid -or
        -not [string]::Equals($actual.image_path, $Record.image_path, [StringComparison]::OrdinalIgnoreCase)) {
      return "unverified"
    }
    if ($target.process.WaitForExit($GraceMs)) { return "exited" }
    Stop-R5ProcessHandle -Target $target
    return "stopped"
  } catch {
    return "unverified"
  } finally {
    if ($null -ne $target) { $target.process.Dispose() }
  }
}
