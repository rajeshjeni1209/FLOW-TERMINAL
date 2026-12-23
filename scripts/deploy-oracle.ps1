# Deploys FLOW TERMINAL to the Oracle Cloud VM (Ubuntu 24.04 x86_64, see docs\DEPLOY_ORACLE.md).
#
#   powershell -ExecutionPolicy Bypass -File scripts\deploy-oracle.ps1 -Server ubuntu@<ip>                     # update the app
#   ... -Setup                # first time: swap, Node, systemd service, daily backup timer
#   ... -CopyEnv              # copy this laptop's .env (Sahi key, login, mail) to the server (chmod 600, never in git)
#   ... -CopyDb               # copy this laptop's database (tokens removed); refuses to overwrite a server DB unless -Force
#   ... -SkipBuild            # reuse the current build output
#
# Builds on the laptop (1 GB RAM on the VM is not enough for tsc/Vite), uploads only what the server runs
# (shared + server dist, server reference/strategies, web dist, package files), installs it as a new release and
# restarts the service. The app listens on 127.0.0.1 only; reach it through Tailscale (tailscale serve).
param(
  [Parameter(Mandatory = $true)][string]$Server,
  [string]$Key = (Join-Path $env:USERPROFILE '.ssh\flow_oracle'),
  [switch]$Setup,
  [switch]$CopyEnv,
  [switch]$CopyDb,
  [switch]$Force,
  [switch]$SkipBuild
)
. "$PSScriptRoot\_common.ps1"
Use-Node
if (-not (Test-Path $Key)) { throw "SSH key not found: $Key" }
$sshOpts = @('-i', $Key, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new')
function Invoke-Remote([string]$Name, [string]$RemoteCommand) {
  Write-Host "`n==> $Name" -ForegroundColor Cyan
  ssh @sshOpts $Server $RemoteCommand
  if ($LASTEXITCODE -ne 0) { throw "$Name failed (exit code $LASTEXITCODE)." }
}
function Send-Files([string]$Name, [string[]]$Files, [string]$Target) {
  Write-Host "`n==> $Name" -ForegroundColor Cyan
  scp @sshOpts @Files "${Server}:$Target"
  if ($LASTEXITCODE -ne 0) { throw "$Name failed (exit code $LASTEXITCODE)." }
}

if (-not $SkipBuild) { Invoke-Step 'Build (shared, server, web)' { npm run build } }
foreach ($p in 'packages\shared\dist', 'apps\server\dist', 'apps\web\dist\index.html') {
  if (-not (Test-Path $p)) { throw "Build output missing: $p (run without -SkipBuild)" }
}

$work = Join-Path $env:TEMP "flow-deploy-$PID"
New-Item -ItemType Directory -Force $work | Out-Null
try {
  $tgz = Join-Path $work 'release.tgz'
  $paths = 'package.json', 'package-lock.json', 'packages/shared/package.json', 'packages/shared/dist',
    'apps/server/package.json', 'apps/server/dist', 'apps/server/reference', 'apps/server/strategies', 'apps/server/drizzle',
    'apps/web/package.json', 'apps/web/dist', 'apps/e2e/package.json'
  Invoke-Step 'Pack the release' { tar -czf $tgz @paths }

  # Shell scripts must reach Linux with LF line endings, whatever git did on checkout.
  foreach ($f in Get-ChildItem 'deploy\oracle') {
    $text = [IO.File]::ReadAllText($f.FullName) -replace "`r`n", "`n"
    [IO.File]::WriteAllText((Join-Path $work $f.Name), $text, (New-Object Text.UTF8Encoding($false)))
  }
  Invoke-Remote 'Prepare upload folder' 'rm -rf /tmp/flow-deploy && mkdir -p /tmp/flow-deploy'
  Send-Files 'Upload release and deploy scripts' (@(Get-ChildItem $work -File | ForEach-Object FullName)) '/tmp/flow-deploy/'
  if ($Setup) { Invoke-Remote 'Server setup (swap, Node, service, backup timer)' 'bash /tmp/flow-deploy/setup-server.sh' }
  else { Invoke-Remote 'Update server scripts' 'install -m 755 /tmp/flow-deploy/backup.sh /tmp/flow-deploy/install-release.sh /opt/flow/bin/' }

  if ($CopyEnv) {
    if (-not (Test-Path '.env')) { throw 'No .env in the repo root.' }
    $envText = ([IO.File]::ReadAllText((Resolve-Path '.env')) -replace "`r`n", "`n") -replace '(?m)^FLOW_DB_PATH=.*$', 'FLOW_DB_PATH=/opt/flow/data/flow.sqlite'
    $envFile = Join-Path $work 'env'
    [IO.File]::WriteAllText($envFile, $envText, (New-Object Text.UTF8Encoding($false)))
    Send-Files 'Copy .env (secrets stay off git)' @($envFile) '/opt/flow/shared/.env'
    Remove-Item $envFile
    Invoke-Remote 'Protect .env' 'chmod 600 /opt/flow/shared/.env'
  }

  if ($CopyDb) {
    $exists = ssh @sshOpts $Server 'test -f /opt/flow/data/flow.sqlite && echo yes || echo no'
    if ($exists -eq 'yes' -and -not $Force) { throw 'The server already has a database (its own paper trades). Use -CopyDb -Force to replace it.' }
    $db = Join-Path $work 'flow.sqlite'
    Invoke-Step 'Copy the database (online backup, tokens removed)' { node scripts\db-transfer.cjs export 'apps\server\data\flow.sqlite' $db }
    Invoke-Remote 'Stop the app before replacing the database' 'sudo systemctl stop flow-terminal; if [ -f /opt/flow/data/flow.sqlite ]; then mv /opt/flow/data/flow.sqlite /opt/flow/backups/replaced-$(date +%Y%m%d-%H%M%S).sqlite; fi; rm -f /opt/flow/data/flow.sqlite-wal /opt/flow/data/flow.sqlite-shm'
    Send-Files 'Upload the database' @($db) '/opt/flow/data/flow.sqlite'
  }

  Invoke-Remote 'Install the release and restart' 'bash /opt/flow/bin/install-release.sh /tmp/flow-deploy/release.tgz'
  Invoke-Remote 'Clean up upload folder' 'rm -rf /tmp/flow-deploy'
  Write-Host "`nDeployed to $Server. Logs: ssh -i $Key $Server 'journalctl -u flow-terminal -f'" -ForegroundColor Green
} finally {
  Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
