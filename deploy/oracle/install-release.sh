#!/usr/bin/env bash
# Installs an uploaded release (/tmp/flow-deploy/release.tgz) next to the old ones, switches /opt/flow/app to it
# and restarts the service. node_modules are reused when package-lock.json did not change. Keeps 3 releases.
set -euo pipefail
BASE=/opt/flow
TGZ=${1:-/tmp/flow-deploy/release.tgz}
REL="$BASE/releases/$(date +%Y%m%d-%H%M%S)"
[ -f "$BASE/shared/.env" ] || { echo "missing $BASE/shared/.env (run deploy with -CopyEnv)"; exit 1; }

mkdir -p "$REL"
tar -xzf "$TGZ" -C "$REL"
ln -sf "$BASE/shared/.env" "$REL/.env"

CUR=$(readlink -f "$BASE/app" 2>/dev/null || true)
if [ -n "$CUR" ] && [ -d "$CUR/node_modules" ] && cmp -s "$CUR/package-lock.json" "$REL/package-lock.json"; then
  echo "dependencies unchanged: reusing node_modules"
  cp -a "$CUR/node_modules" "$REL/"
  for w in packages/shared apps/server apps/web apps/e2e; do [ -d "$CUR/$w/node_modules" ] && cp -a "$CUR/$w/node_modules" "$REL/$w/"; done
else
  echo "installing dependencies (npm ci --omit=dev)"
  # better-sqlite3 ships prebuilt binaries (prebuilds/linux-x64.node); skipping install scripts avoids node-gyp.
  (cd "$REL" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error)
fi
(cd "$REL" && node -e "const D=require('better-sqlite3'); new D(':memory:').prepare('select 1').get(); console.log('SQLite driver OK')")

ln -sfn "$REL" "$BASE/app"
sudo systemctl restart flow-terminal
ls -1dt "$BASE"/releases/* | tail -n +4 | xargs -r rm -rf

for i in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:8787/api/health >/dev/null 2>&1; then echo "running: $(basename "$REL")"; exit 0; fi
  sleep 2
done
echo "server did not answer /api/health within 60 s"; sudo journalctl -u flow-terminal -n 40 --no-pager; exit 1
