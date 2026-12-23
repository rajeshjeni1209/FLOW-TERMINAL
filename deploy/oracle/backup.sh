#!/usr/bin/env bash
# Online SQLite backup (safe while the app runs, WAL included), gzipped, newest 7 kept.
set -euo pipefail
DB=/opt/flow/data/flow.sqlite
DIR=/opt/flow/backups
mkdir -p "$DIR"
[ -f "$DB" ] || { echo "no database at $DB"; exit 0; }
OUT="$DIR/flow-$(date +%Y-%m-%d).sqlite"
rm -f "$OUT" "$OUT.gz"
sqlite3 "$DB" ".backup '$OUT'"
gzip "$OUT"
ls -1t "$DIR"/flow-*.sqlite.gz | tail -n +8 | xargs -r rm -f
echo "backup: $OUT.gz ($(du -h "$OUT.gz" | cut -f1))"
