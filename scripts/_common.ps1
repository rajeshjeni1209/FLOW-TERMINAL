# Shared helpers for the Windows scripts. Dot-source: . "$PSScriptRoot\_common.ps1"
$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

function Use-Node {
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    $default = Join-Path $env:ProgramFiles 'nodejs'
    if (Test-Path (Join-Path $default 'node.exe')) { $env:Path = "$default;$env:Path" }
    else { throw 'Node.js was not found. Install Node.js 24+ from https://nodejs.org/ and reopen the terminal.' }
  }
  $major = [int]((node --version).TrimStart('v').Split('.')[0])
  if ($major -lt 24) { throw "Node.js 24+ is required (found $(node --version))." }
  Write-Host "Node $(node --version) / npm $(npm --version)" -ForegroundColor DarkGray
}

# Native commands don't honour $ErrorActionPreference in Windows PowerShell 5.1 — check exit codes explicitly.
function Invoke-Step([string]$Name, [scriptblock]$Command) {
  Write-Host "`n==> $Name" -ForegroundColor Cyan
  & $Command
  if ($LASTEXITCODE -ne 0) { throw "$Name failed (exit code $LASTEXITCODE)." }
}
