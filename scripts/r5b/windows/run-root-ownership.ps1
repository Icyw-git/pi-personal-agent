# R5-b matrix rollback for the temporary run root created by this run.

function New-R5RunRootRecord {
  param(
    [string]$RunTag,
    [string]$Root,
    [DateTime]$CreationTimeUtc
  )

  [pscustomobject]@{
    run_tag = $RunTag
    root = [IO.Path]::GetFullPath($Root).TrimEnd([char]'\')
    created_utc = $CreationTimeUtc.ToFileTimeUtc()
  }
}

function Get-R5RunRootStatus {
  param(
    [string]$RunTag,
    [string]$Root,
    [string]$RecordPath
  )

  try {
    $rootExists = Test-Path -LiteralPath $Root
    $recordExists = Test-Path -LiteralPath $RecordPath -PathType Leaf
    if (-not $rootExists -and -not $recordExists) { return "not_recorded" }
    if (-not $rootExists -or -not $recordExists) { return "unverified" }

    $rootItem = Get-Item -LiteralPath $Root -Force -ErrorAction Stop
    $recordItem = Get-Item -LiteralPath $RecordPath -Force -ErrorAction Stop
    if (-not $rootItem.PSIsContainer -or
        ($rootItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $recordItem.PSIsContainer -or
        ($recordItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      return "unverified"
    }

    $record = Get-Content -LiteralPath $RecordPath -Raw -ErrorAction Stop | ConvertFrom-Json
    if ($record -isnot [pscustomobject] -or
        $record.run_tag -cne $RunTag -or
        [string]::IsNullOrWhiteSpace([string]$record.root) -or
        [string]::IsNullOrWhiteSpace([string]$record.created_utc)) {
      return "unverified"
    }
    $expectedRoot = [IO.Path]::GetFullPath($Root).TrimEnd([char]'\')
    $recordedRoot = [IO.Path]::GetFullPath([string]$record.root).TrimEnd([char]'\')
    if (-not [string]::Equals($recordedRoot, $expectedRoot, [StringComparison]::OrdinalIgnoreCase) -or
        [long]$record.created_utc -ne $rootItem.CreationTimeUtc.ToFileTimeUtc()) {
      return "unverified"
    }
    return "verified"
  } catch {
    return "unverified"
  }
}

function Remove-R5OwnedRunRoot {
  param(
    [string]$RunTag,
    [string]$Root,
    [string]$RecordPath
  )

  $status = Get-R5RunRootStatus -RunTag $RunTag -Root $Root -RecordPath $RecordPath
  if ($status -ne "verified") { return $status }

  try {
    Remove-Item -LiteralPath $Root -Recurse -Force -ErrorAction Stop
    if (Test-Path -LiteralPath $Root) { return "unverified" }
    return "cleared"
  } catch {
    return "unverified"
  }
}
