# R5-b matrix rollback for the two firewall rules created by this run.

function New-R5FirewallRecord {
  param(
    [string]$RunTag,
    [string]$Key,
    [string]$Name,
    [string]$DisplayName,
    [string]$Direction,
    [string]$Action,
    [string]$Program,
    [string[]]$RemoteAddress,
    [string]$Profile,
    [bool]$Enabled,
    [string]$Description
  )

  [pscustomobject]@{
    run_tag = $RunTag
    key = $Key
    name = $Name
    display_name = $DisplayName
    direction = $Direction
    action = $Action
    program = [IO.Path]::GetFullPath($Program)
    remote_address = @($RemoteAddress | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } |
      ForEach-Object { $_.Trim() } | Sort-Object -Unique)
    profile = $Profile
    enabled = $Enabled
    description = $Description
  }
}

function Remove-R5OwnedFirewallRule {
  param([string]$RunTag, [string]$Key, [string]$DisplayName, $Record)

  try {
    if ($null -eq $Record -or
        $Record.run_tag -cne $RunTag -or
        $Record.key -cne $Key -or
        $Record.display_name -cne $DisplayName -or
        [string]::IsNullOrWhiteSpace([string]$Record.name) -or
        [string]::IsNullOrWhiteSpace([string]$Record.program) -or
        [string]::IsNullOrWhiteSpace([string]$Record.description)) {
      $sameDisplayName = @(Get-NetFirewallRule -ErrorAction Stop |
        Where-Object { $_.DisplayName -eq $DisplayName })
      if ($sameDisplayName.Count -eq 0) { return "not_recorded" }
      return "unverified"
    }

    $rules = @(Get-NetFirewallRule -Name $Record.name -ErrorAction SilentlyContinue)
    if ($rules.Count -eq 0) {
      $sameDisplayName = @(Get-NetFirewallRule -ErrorAction Stop |
        Where-Object { $_.DisplayName -eq $DisplayName })
      if ($sameDisplayName.Count -eq 0) { return "cleared" }
      return "unverified"
    }
    if ($rules.Count -ne 1) { return "unverified" }

    $rule = $rules[0]
    $programs = @(Get-NetFirewallApplicationFilter -AssociatedNetFirewallRule $rule -ErrorAction Stop)
    $addresses = @(Get-NetFirewallAddressFilter -AssociatedNetFirewallRule $rule -ErrorAction Stop)
    $actualRemoteAddress = @($addresses | ForEach-Object { $_.RemoteAddress } |
      Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) } |
      ForEach-Object { ([string]$_).Trim() } |
      Where-Object { $_ -ine "Any" } | Sort-Object -Unique)
    $expectedRemoteAddress = @($Record.remote_address |
      Where-Object { -not [string]::IsNullOrWhiteSpace([string]$_) } |
      ForEach-Object { ([string]$_).Trim() } | Sort-Object -Unique)

    if ($programs.Count -ne 1 -or
        $addresses.Count -ne 1 -or
        $rule.Name -cne $Record.name -or
        $rule.DisplayName -cne $DisplayName -or
        ([string]$rule.Direction) -cne $Record.direction -or
        ([string]$rule.Action) -cne $Record.action -or
        ([string]$rule.Profile) -cne $Record.profile -or
        ([string]$rule.Enabled) -cne ([string]$Record.enabled) -or
        ([string]$rule.Description) -cne $Record.description -or
        -not [string]::Equals(
          [IO.Path]::GetFullPath([string]$programs[0].Program),
          [IO.Path]::GetFullPath([string]$Record.program),
          [StringComparison]::OrdinalIgnoreCase) -or
        ($actualRemoteAddress -join ",") -cne ($expectedRemoteAddress -join ",")) {
      return "unverified"
    }

    Remove-NetFirewallRule -Name $rule.Name -ErrorAction Stop
    return "cleared"
  } catch {
    return "unverified"
  }
}
