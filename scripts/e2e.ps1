# Browser tests (Playwright) against the running app with real Sahi data.
# Starts `npm run dev` if it is not already running. Read-only: the tests never place orders.
#   scripts\e2e.ps1            run all tests (desktop + laptop + phone layouts)
#   scripts\e2e.ps1 -Ui        open Playwright's UI to pick and watch tests
#   scripts\e2e.ps1 -Headed    run with a visible Chrome window
#   scripts\e2e.ps1 -Report    open the last HTML report
param([switch]$Ui, [switch]$Headed, [switch]$Report, [string]$Grep)
. "$PSScriptRoot\_common.ps1"
Use-Node
# Playwright writes progress and harmless warnings to stderr; PowerShell 5.1 would treat those as fatal under 'Stop'.
# Failures are still caught: Invoke-Step checks the exit code.
$ErrorActionPreference = 'Continue'
if ($Report) { Invoke-Step 'Report' { npm run e2e:report }; exit 0 }
if ($Ui) { Invoke-Step 'Playwright UI' { npm run e2e:ui }; exit 0 }
$extra = @()
if ($Grep) { $extra += @('--grep', $Grep) }
if ($Headed) { Invoke-Step 'Browser tests (headed)' { npm run e2e:headed -- @extra } }
else { Invoke-Step 'Browser tests' { npm run e2e -- @extra } }
Write-Host "`nBrowser tests passed. Report: scripts\e2e.ps1 -Report" -ForegroundColor Green
