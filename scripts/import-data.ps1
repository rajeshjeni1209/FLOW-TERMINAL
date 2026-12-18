# Puts the folder made by export-data.ps1 in place on THIS computer (see docs\NEW_LAPTOP.md).
#
#   powershell -ExecutionPolicy Bypass -File scripts\import-data.ps1 -From E:\flow-terminal-transfer
#   powershell -ExecutionPolicy Bypass -File scripts\import-data.ps1 -From $HOME\Downloads\flow-terminal-transfer.zip
#
# Refuses while the app is running. An existing database here is kept as flow.sqlite.before-import.
# Verifies the database (integrity check) and the options dataset (SHA256SUMS) after copying.
param([Parameter(Mandatory = $true)][string]$From)
. "$PSScriptRoot\_common.ps1"
Use-Node

foreach ($port in 8787, 5173) {
  if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) { throw "Port $port is in use - stop the app (Ctrl+C in its window) before importing." }
}
if ($From -like '*.zip') {
  if (-not (Test-Path $From)) { throw "Zip not found: $From" }
  $unzipped = Join-Path $env:TEMP 'flow-terminal-import'
  if (Test-Path $unzipped) { Remove-Item -Recurse -Force $unzipped }
  New-Item -ItemType Directory -Force $unzipped | Out-Null
  Invoke-Step 'Unzip' { tar.exe -x -f $From -C $unzipped }
  $From = $unzipped
}
$srcDb = Join-Path $From 'data\flow.sqlite'
if (-not (Test-Path $srcDb)) { throw "No data\flow.sqlite in $From - is this the folder made by export-data.ps1?" }
if (-not (Test-Path 'node_modules')) { throw 'Run scripts\setup.ps1 first (it installs the dependencies this script needs).' }

$data = Join-Path $RepoRoot 'apps\server\data'
New-Item -ItemType Directory -Force $data | Out-Null
$db = Join-Path $data 'flow.sqlite'
if (Test-Path $db) {
  Move-Item -Force $db "$db.before-import"
  foreach ($x in '-wal', '-shm') { if (Test-Path "$db$x") { Remove-Item -Force "$db$x" } }
  Write-Host "Kept the existing database as $db.before-import" -ForegroundColor Yellow
}
Copy-Item $srcDb $db
Invoke-Step 'Check the database' { node scripts\db-transfer.cjs check $db }

$srcExt = Join-Path $From 'data\external'
if (Test-Path $srcExt) {
  Write-Host "`n==> Copy the options dataset" -ForegroundColor Cyan
  robocopy $srcExt (Join-Path $data 'external') /E /NFL /NDL /NJH /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "Dataset copy failed (robocopy exit $LASTEXITCODE)." }
  $global:LASTEXITCODE = 0
  $dir = Join-Path $data 'external\dhan-github-nifty-sensex-1min\data-v1'
  $sums = Join-Path $dir 'SHA256SUMS.txt'
  if (Test-Path $sums) {
    Write-Host "`n==> Verify the dataset (SHA256)" -ForegroundColor Cyan
    $bad = 0
    foreach ($line in Get-Content $sums) {
      if ($line -notmatch '^([0-9a-fA-F]{64})\s+\*?(.+)$') { continue }
      $file = Join-Path $dir $Matches[2].Trim()
      if (-not (Test-Path $file)) { continue }
      if ((Get-FileHash $file -Algorithm SHA256).Hash -ne $Matches[1].ToUpper()) { Write-Host "  MISMATCH $($Matches[2])" -ForegroundColor Red; $bad++ } else { Write-Host "  ok $($Matches[2])" }
    }
    if ($bad) { throw "$bad dataset file(s) failed the SHA256 check - copy the folder again." }
  }
}
$srcProbes = Join-Path $From 'data\research-probes'
if (Test-Path $srcProbes) { robocopy $srcProbes (Join-Path $data 'research-probes') /E /NFL /NDL /NJH /NP | Out-Null; $global:LASTEXITCODE = 0 }

Write-Host "`nImport complete. Start the app with scripts\start.ps1." -ForegroundColor Green
if (Test-Path (Join-Path $From 'claude-memory')) {
  Write-Host 'Optional: claude-memory\ holds Claude Code''s notes about how you work - see docs\NEW_LAPTOP.md step 6.' -ForegroundColor DarkGray
}
