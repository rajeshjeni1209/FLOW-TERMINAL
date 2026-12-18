# Downloads the NIFTY / SENSEX options 1-minute dataset (Replay Practice + research) straight from its public source,
# instead of copying the 825 MB from another computer. Resumable: files already present with the right SHA256 are kept.
#
#   powershell -ExecutionPolicy Bypass -File scripts\download-dataset.ps1
#
# Source: github.com/Ved-Aghera-15/dhan-nifty-sensex-options-1min, release data-v1 (third-party data, "as is").
# Every file is checked against apps\server\reference\dataset-dhan-1min\SHA256SUMS.txt (the hashes verified on 2026-12-16).
. "$PSScriptRoot\_common.ps1"

$base = 'https://github.com/Ved-Aghera-15/dhan-nifty-sensex-options-1min/releases/download/data-v1'
$ref = Join-Path $RepoRoot 'apps\server\reference\dataset-dhan-1min'
$root = Join-Path $RepoRoot 'apps\server\data\external\dhan-github-nifty-sensex-1min'
$dir = Join-Path $root 'data-v1'
New-Item -ItemType Directory -Force $dir | Out-Null
Copy-Item (Join-Path $ref 'SOURCE.json') $root -Force
foreach ($f in 'SHA256SUMS.txt', 'LICENSE', 'README.md') { Copy-Item (Join-Path $ref $f) $dir -Force }

$bad = 0
foreach ($line in Get-Content (Join-Path $ref 'SHA256SUMS.txt')) {
  if ($line -notmatch '^([0-9a-fA-F]{64})\s+\*?(.+)$') { continue }
  $hash = $Matches[1].ToUpper(); $name = $Matches[2].Trim(); $file = Join-Path $dir $name
  if ((Test-Path $file) -and (Get-FileHash $file -Algorithm SHA256).Hash -eq $hash) { Write-Host "  ok (already here) $name"; continue }
  Write-Host "  downloading $name ..." -ForegroundColor Cyan
  & curl.exe -L --fail --retry 5 --retry-delay 5 -C - -o $file "$base/$name"
  if ($LASTEXITCODE -ne 0) {   # a partial file that cannot be resumed: start it again once
    if (Test-Path $file) { Remove-Item -Force $file }
    & curl.exe -L --fail --retry 5 --retry-delay 5 -o $file "$base/$name"
  }
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path $file)) { Write-Host "  FAILED $name (curl exit $LASTEXITCODE)" -ForegroundColor Red; $bad++; continue }
  if ((Get-FileHash $file -Algorithm SHA256).Hash -ne $hash) { Write-Host "  SHA256 MISMATCH $name - deleted, run the script again" -ForegroundColor Red; Remove-Item -Force $file; $bad++; continue }
  Write-Host "  ok $name" -ForegroundColor Green
}
$global:LASTEXITCODE = 0
if ($bad) { throw "$bad file(s) failed. Run the script again (finished files are kept)." }
Write-Host "`nDataset ready in $dir (all files match SHA256SUMS)." -ForegroundColor Green
