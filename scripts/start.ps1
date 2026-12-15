# Starts the API (127.0.0.1:8787) and web UI (http://127.0.0.1:5173) with hot reload.
. "$PSScriptRoot\_common.ps1"
Use-Node
if (-not (Test-Path 'node_modules')) { Invoke-Step 'Install dependencies (npm ci)' { npm ci } }
if (-not (Test-Path '.env')) { throw '.env is missing. Run scripts\setup.ps1 first (it creates .env from .env.example).' }
foreach ($port in 8787, 5173) {
  if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) {
    throw "Port $port is already in use - RJ Terminal may already be running. Stop it first."
  }
}
Write-Host 'Open http://127.0.0.1:5173  (Ctrl+C to stop)' -ForegroundColor Green
npm run dev
