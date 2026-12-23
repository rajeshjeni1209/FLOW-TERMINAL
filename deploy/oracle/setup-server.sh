#!/usr/bin/env bash
# One-time setup of an Ubuntu 24.04 x86_64 VM (Oracle Always Free E2.1.Micro). Safe to run again.
# Run by scripts/deploy-oracle.ps1 -Setup from files uploaded to /tmp/flow-deploy.
set -euo pipefail
SRC=/tmp/flow-deploy
NODE_VERSION=v24.18.0

sudo timedatectl set-timezone Asia/Kolkata

# 1 GB RAM: 2 GB swap so npm ci and the app never get OOM-killed.
if [ ! -f /swapfile ]; then
  sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile >/dev/null && sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
  echo 'vm.swappiness=20' | sudo tee /etc/sysctl.d/99-flow.conf >/dev/null && sudo sysctl -p /etc/sysctl.d/99-flow.conf >/dev/null
fi

# Node.js from nodejs.org, checksum verified (same version as the development laptop).
if ! command -v node >/dev/null || [ "$(node -v)" != "$NODE_VERSION" ]; then
  cd /tmp
  T=node-$NODE_VERSION-linux-x64.tar.xz
  curl -fsSLO "https://nodejs.org/dist/$NODE_VERSION/$T"
  curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt" | grep " $T\$" | sha256sum -c -
  sudo mkdir -p /usr/local/lib/nodejs && sudo tar -xJf "$T" -C /usr/local/lib/nodejs
  for b in node npm npx; do sudo ln -sf "/usr/local/lib/nodejs/node-$NODE_VERSION-linux-x64/bin/$b" "/usr/local/bin/$b"; done
  rm -f "$T"
fi
command -v sqlite3 >/dev/null || { sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq sqlite3 >/dev/null; }

# Keep the journal small on a 45 GB disk.
sudo mkdir -p /etc/systemd/journald.conf.d
printf '[Journal]\nSystemMaxUse=200M\n' | sudo tee /etc/systemd/journald.conf.d/flow.conf >/dev/null
sudo systemctl restart systemd-journald

sudo mkdir -p /opt/flow/{releases,data,backups,shared,bin}
sudo chown -R ubuntu:ubuntu /opt/flow
install -m 755 "$SRC/backup.sh" "$SRC/install-release.sh" /opt/flow/bin/
sudo install -m 644 "$SRC/flow-terminal.service" "$SRC/flow-backup.service" "$SRC/flow-backup.timer" /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable flow-terminal.service >/dev/null
sudo systemctl enable --now flow-backup.timer >/dev/null
echo "setup done: node $(node -v), $(free -h | awk '/Swap/ {print "swap " $2}'), $(timedatectl show -p Timezone --value)"
