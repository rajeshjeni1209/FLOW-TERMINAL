# One-time setup: checks Node, installs dependencies, creates .env from the template, builds.
. "$PSScriptRoot\_common.ps1"
Use-Node
Invoke-Step 'Install dependencies (npm ci)' { npm ci }
if (-not (Test-Path '.env')) {
  Copy-Item '.env.example' '.env'
  Write-Host "`nCreated .env from .env.example. Add your MARKET-DATA-ONLY Sahi key before starting." -ForegroundColor Yellow
}
Invoke-Step 'Build' { npm run build }
Write-Host "`nSetup complete. Run: powershell -ExecutionPolicy Bypass -File scripts\start.ps1" -ForegroundColor Green
