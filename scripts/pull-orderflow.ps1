# Copies finished order-flow capture days from the server to this laptop and checks every file's SHA-256.
#   powershell -ExecutionPolicy Bypass -File scripts\pull-orderflow.ps1 -Server ubuntu@<ip>
# Read-only on the server. Days already copied and verified are skipped. Nothing is deleted on either side.
param(
  [Parameter(Mandatory = $true)][string]$Server,
  [string]$Key = (Join-Path $env:USERPROFILE '.ssh\flow_oracle'),
  [string]$Remote = '/opt/flow/data/orderflow-backup',
  [string]$Local = (Join-Path $PSScriptRoot '..\apps\server\data\orderflow')
)
$ErrorActionPreference = 'Stop'
$sshOpts = @('-i', $Key, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes')

function Test-CaptureDay([string]$Folder) {
  $manifest = Join-Path $Folder 'SHA256SUMS'
  if (-not (Test-Path $manifest)) { return $false }
  foreach ($line in Get-Content $manifest) {
    if (-not $line) { continue }
    $hash, $name = $line -split '  ', 2
    $file = Join-Path $Folder $name
    if (-not (Test-Path $file) -or (Get-FileHash $file -Algorithm SHA256).Hash -ne $hash) { Write-Warning "Checksum problem: $file"; return $false }
  }
  return $true
}

New-Item -ItemType Directory -Force $Local | Out-Null
$days = @(ssh @sshOpts $Server "ls -1 $Remote/*/SHA256SUMS 2>/dev/null | xargs -r -n1 dirname | xargs -r -n1 basename")
if ($LASTEXITCODE -ne 0) { throw 'Could not list the capture days on the server.' }
$bad = 0
foreach ($day in $days | Where-Object { $_ -match '^\d{4}-\d{2}-\d{2}$' }) {
  $target = Join-Path $Local $day
  if ((Test-Path (Join-Path $target 'SHA256SUMS')) -and (Test-CaptureDay $target)) { Write-Host "$day already copied"; continue }
  scp @sshOpts -r "${Server}:$Remote/$day" $Local
  if ($LASTEXITCODE -ne 0) { throw "Copying $day failed." }
  if (Test-CaptureDay $target) { Write-Host "$day copied, checksums OK" -ForegroundColor Green } else { $bad++ }
}
if (-not $days) { Write-Host 'No finished capture days on the server yet.' }
if ($bad) { throw "$bad day(s) failed the checksum test." }
