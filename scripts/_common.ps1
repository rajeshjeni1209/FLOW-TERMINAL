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

# Installs dependencies without compilers. better-sqlite3 ships a prebuilt Windows x64 binary (prebuilds/), but
# because it also contains binding.gyp npm would run `node-gyp rebuild`, which needs Python + Visual Studio C++
# tools. So install scripts are skipped, then only esbuild's (the one other package that needs one) is run.
function Install-Dependencies {
  Invoke-Step 'Install dependencies (npm ci --ignore-scripts)' { npm ci --ignore-scripts }
  Invoke-Step 'Run esbuild install step' { npm rebuild esbuild --ignore-scripts=false }
  Invoke-Step 'Check SQLite driver' {
    node -e "const D=require('better-sqlite3'); new D(':memory:').prepare('select 1').get(); console.log('SQLite driver OK')"
  }
}
