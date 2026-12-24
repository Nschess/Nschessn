# Owner-operated credential handoff for scripts/production-online-acceptance-runner.cjs.
# Inputs are retained only in this PowerShell process and its short-lived Node
# child environment.  Nothing is written to source, browser output, or reports.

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

Set-Location (Split-Path -Parent $PSScriptRoot)
& node scripts/workspace-guard.cjs --project nschess --output .
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "NsChess controlled production acceptance: two owner-authorized ordinary test accounts only."
Write-Host "No service-role key, database password, or production administration is accepted."
$env:NSCHESS_ACCEPTANCE_ACCOUNT_A_EMAIL = ConvertFrom-SecureInput (Read-Host "Account A email" -AsSecureString)
$env:NSCHESS_ACCEPTANCE_ACCOUNT_A_PASSWORD = ConvertFrom-SecureInput (Read-Host "Account A password" -AsSecureString)
$env:NSCHESS_ACCEPTANCE_ACCOUNT_B_EMAIL = ConvertFrom-SecureInput (Read-Host "Account B email" -AsSecureString)
$env:NSCHESS_ACCEPTANCE_ACCOUNT_B_PASSWORD = ConvertFrom-SecureInput (Read-Host "Account B password" -AsSecureString)
$env:NSCHESS_ACCEPTANCE_SUPABASE_ANON_KEY = ConvertFrom-SecureInput (Read-Host "Production public anon/publishable key" -AsSecureString)

$ratedConsent = Read-Host "Type RATE_TEST to authorize one rated game only between these two test accounts; otherwise press Enter"
if ($ratedConsent -eq "RATE_TEST") { $env:NSCHESS_ACCEPTANCE_RATED_CONSENT = "YES" }

try {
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
}

exit $exitCode
