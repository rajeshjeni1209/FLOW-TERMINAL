# Packs this computer's local data so FLOW TERMINAL can run on another computer (see docs\NEW_LAPTOP.md).
#
#   powershell -ExecutionPolicy Bypass -File scripts\export-data.ps1                    # to Desktop\flow-terminal-transfer
#   powershell -ExecutionPolicy Bypass -File scripts\export-data.ps1 -To E:\transfer    # e.g. a pen drive
#   ... -NoDataset                                                                        # skip the 825 MB options dataset
#   ... -Zip                                                                              # also make ONE .zip file (to e-mail / upload)
#
# Copies: the SQLite database (instruments, candles, watchlists, strategies, paper / practice / auto-trade records;
# cached Sahi tokens removed), the third-party options dataset (with its SHA256SUMS) and research probes.
# Does NOT copy .env (your Sahi key) — type the key again on the new computer.
param(
  [string]$To = (Join-Path ([Environment]::GetFolderPath('Desktop')) 'flow-terminal-transfer'),
  [switch]$NoDataset,
  [switch]$Zip
)
. "$PSScriptRoot\_common.ps1"
Use-Node

$data = Join-Path $RepoRoot 'apps\server\data'
$db = Join-Path $data 'flow.sqlite'
if (-not (Test-Path $db)) { throw "No database at $db - nothing to export." }
New-Item -ItemType Directory -Force $To | Out-Null
New-Item -ItemType Directory -Force (Join-Path $To 'data') | Out-Null

Invoke-Step 'Copy the database (safe while the app runs; tokens removed)' { node scripts\db-transfer.cjs export $db (Join-Path $To 'data\flow.sqlite') }

$external = Join-Path $data 'external'
if (-not $NoDataset -and (Test-Path $external)) {
  Write-Host "`n==> Copy the options dataset (825 MB)" -ForegroundColor Cyan
  robocopy $external (Join-Path $To 'data\external') /E /NFL /NDL /NJH /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "Dataset copy failed (robocopy exit $LASTEXITCODE)." }
  $global:LASTEXITCODE = 0
}
$probes = Join-Path $data 'research-probes'
if (Test-Path $probes) {
  robocopy $probes (Join-Path $To 'data\research-probes') /E /NFL /NDL /NJH /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "Research probes copy failed (robocopy exit $LASTEXITCODE)." }
  $global:LASTEXITCODE = 0
}

# Claude Code's notes about how you work (preferences, not secrets) live outside the repo on this computer.
$memory = Get-ChildItem (Join-Path $env:USERPROFILE '.claude\projects') -Directory -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -like '*flow-terminal*' } | ForEach-Object { Join-Path $_.FullName 'memory' } | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($memory) { robocopy $memory (Join-Path $To 'claude-memory') /E /NFL /NDL /NJH /NP | Out-Null; $global:LASTEXITCODE = 0 }

$size = '{0:N0} MB' -f ((Get-ChildItem $To -Recurse -File | Measure-Object Length -Sum).Sum / 1MB)
Write-Host "`nExport complete: $To ($size)." -ForegroundColor Green
if ($Zip) {
  # Windows' built-in tar (bsdtar) writes zip files of any size (Compress-Archive in PowerShell 5.1 fails above 2 GB).
  $zipFile = "$To.zip"
  if (Test-Path $zipFile) { Remove-Item -Force $zipFile }
  Invoke-Step 'Make one zip file' { tar.exe -a -c -f $zipFile -C $To . }
  Write-Host ("Zip: {0} ({1:N0} MB)" -f $zipFile, ((Get-Item $zipFile).Length / 1MB)) -ForegroundColor Green
  Write-Host 'Over 25 MB: Gmail turns the attachment into a Google Drive link by itself (needs Drive space).' -ForegroundColor DarkGray
}
Write-Host 'Copy the folder (or the zip) to the new computer, then run scripts\import-data.ps1 -From <folder or .zip> there (docs\NEW_LAPTOP.md).' -ForegroundColor Green
