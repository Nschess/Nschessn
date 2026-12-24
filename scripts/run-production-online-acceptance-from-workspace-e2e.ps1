# Owner-operated production acceptance credential handoff.
#
# This script may reuse only the two ordinary account credentials already held
# in this workspace's .env.e2e.  It deliberately never reads, exports, or
# passes E2E_SUPABASE_URL/E2E_SUPABASE_ANON_KEY to the production runner.  The
# owner must enter the two account emails seen in the *production* Auth Users
# dashboard; this script compares them locally without printing either pair.

$ErrorActionPreference = "Stop"

function ConvertFrom-SecureInput([Security.SecureString] $SecureValue) {
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($SecureValue)
  try {
    return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  }
  finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
}

function Get-DotEnvValue([string] $Path, [string] $Name) {
  $escapedName = [regex]::Escape($Name)
  foreach ($line in Get-Content -LiteralPath $Path) {
    if ($line -match "^\s*$escapedName\s*=\s*(.*)$") {
      $value = $Matches[1].Trim()
      if ($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))) {
        return $value.Substring(1, $value.Length - 2)
      }
      return $value
    }
  }
  return ""
}

function Normalize-Email([string] $Value) {
  return [string]::Copy([string] $Value).Trim().ToLowerInvariant()
}

function Is-UsableSecret([string] $Value) {
  return -not [string]::IsNullOrWhiteSpace($Value) -and $Value -notmatch '(?i)placeholder|example|changeme|replace|todo'
}

function Same-AccountPair([string] $FirstA, [string] $FirstB, [string] $SecondA, [string] $SecondB) {
  $first = @((Normalize-Email $FirstA), (Normalize-Email $FirstB)) | Sort-Object -Unique
  $second = @((Normalize-Email $SecondA), (Normalize-Email $SecondB)) | Sort-Object -Unique
  return $first.Count -eq 2 -and $second.Count -eq 2 -and $first[0] -ceq $second[0] -and $first[1] -ceq $second[1]
}

Set-Location (Split-Path -Parent $PSScriptRoot)
& node scripts/workspace-guard.cjs --project nschess --output .
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$envFile = Join-Path (Get-Location) '.env.e2e'
if (-not (Test-Path -LiteralPath $envFile)) { throw 'The authorized workspace E2E credential file is unavailable.' }

$workspaceEmailA = Get-DotEnvValue $envFile 'E2E_EMAIL'
$workspacePasswordA = Get-DotEnvValue $envFile 'E2E_PASSWORD'
$workspaceEmailB = Get-DotEnvValue $envFile 'E2E_SECOND_EMAIL'
$workspacePasswordB = Get-DotEnvValue $envFile 'E2E_SECOND_PASSWORD'

if (-not (Is-UsableSecret $workspaceEmailA) -or -not (Is-UsableSecret $workspacePasswordA) -or -not (Is-UsableSecret $workspaceEmailB) -or -not (Is-UsableSecret $workspacePasswordB)) {
  throw 'The authorized workspace account pair is incomplete or still placeholder-only.'
}

Write-Host 'Enter the two email addresses you just confirmed in the production Auth Users dashboard. Inputs remain hidden and are not printed.'
$dashboardEmailA = ConvertFrom-SecureInput (Read-Host 'Production account email 1' -AsSecureString)
$dashboardEmailB = ConvertFrom-SecureInput (Read-Host 'Production account email 2' -AsSecureString)

try {
  if (-not (Same-AccountPair $workspaceEmailA $workspaceEmailB $dashboardEmailA $dashboardEmailB)) {
    throw 'Account pair mismatch. No production login was attempted.'
  }

  Write-Host 'Account pair match: PASS. Starting one production login attempt per authorized account.'
  $env:NSCHESS_ACCEPTANCE_ACCOUNT_A_EMAIL = $workspaceEmailA
  $env:NSCHESS_ACCEPTANCE_ACCOUNT_A_PASSWORD = $workspacePasswordA
  $env:NSCHESS_ACCEPTANCE_ACCOUNT_B_EMAIL = $workspaceEmailB
  $env:NSCHESS_ACCEPTANCE_ACCOUNT_B_PASSWORD = $workspacePasswordB
  $env:NSCHESS_ACCEPTANCE_SUPABASE_ANON_KEY = ConvertFrom-SecureInput (Read-Host 'Production public anon/publishable key' -AsSecureString)

  $ratedConsent = Read-Host 'Type RATE_TEST to authorize one rated game only between these two test accounts; otherwise press Enter'
  if ($ratedConsent -eq 'RATE_TEST') { $env:NSCHESS_ACCEPTANCE_RATED_CONSENT = 'YES' }

  & node scripts/production-online-acceptance-runner.cjs
  $exitCode = $LASTEXITCODE
}
finally {
  Remove-Item Env:NSCHESS_ACCEPTANCE_ACCOUNT_A_EMAIL -ErrorAction SilentlyContinue
  Remove-Item Env:NSCHESS_ACCEPTANCE_ACCOUNT_A_PASSWORD -ErrorAction SilentlyContinue
  Remove-Item Env:NSCHESS_ACCEPTANCE_ACCOUNT_B_EMAIL -ErrorAction SilentlyContinue
  Remove-Item Env:NSCHESS_ACCEPTANCE_ACCOUNT_B_PASSWORD -ErrorAction SilentlyContinue
  Remove-Item Env:NSCHESS_ACCEPTANCE_SUPABASE_ANON_KEY -ErrorAction SilentlyContinue
  Remove-Item Env:NSCHESS_ACCEPTANCE_RATED_CONSENT -ErrorAction SilentlyContinue
  $workspaceEmailA = $null
  $workspacePasswordA = $null
  $workspaceEmailB = $null
  $workspacePasswordB = $null
  $dashboardEmailA = $null
  $dashboardEmailB = $null
}

exit $exitCode
