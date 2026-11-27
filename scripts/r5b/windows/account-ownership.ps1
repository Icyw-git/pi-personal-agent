# R5-b matrix rollback for the accounts recorded at creation.

function Remove-R5OwnedUser {
  param([string]$RunTag, [string]$Name, $Record)

  try {
    $users = @(Get-LocalUser -ErrorAction Stop)
    $namedUser = $users | Where-Object { $_.Name -ieq $Name }
    if ($null -eq $Record) {
      if ($null -eq $namedUser) { return "not_recorded" }
      return "unverified"
    }
    if ($Record.run_tag -cne $RunTag -or $Record.name -ine $Name -or
        $Record.sid -isnot [string] -or
        $Record.sid -cnotmatch '^S-1-5-21-(?:[0-9]+-){3}[0-9]+$') {
      return "unverified"
    }

    $sid = [Security.Principal.SecurityIdentifier]::new($Record.sid)
    $ownedUser = $users | Where-Object { $_.SID.Value -eq $sid.Value }
    if ($null -ne $ownedUser -and $ownedUser.Name -ine $Name) {
      return "unverified"
    }

    $profiles = @(Get-CimInstance -ClassName Win32_UserProfile -Filter "SID = '$($sid.Value)'" -ErrorAction Stop)
    if ($profiles.Count -gt 1 -or @($profiles | Where-Object {
          $_.SID -ne $sid.Value -or $_.Loaded -ne $false -or $_.Special -ne $false
        }).Count -ne 0) {
      return "unverified"
    }
    if ($profiles.Count -eq 1) {
      Remove-CimInstance -InputObject $profiles[0] -Confirm:$false -ErrorAction Stop
    }
    if ($null -ne $ownedUser) {
      Remove-LocalUser -SID $sid -ErrorAction Stop
    }
    if ($null -ne $namedUser -and $namedUser.SID.Value -ne $sid.Value) {
      return "name_reused"
    }
    return "cleared"
  } catch {
    return "unverified"
  }
}
