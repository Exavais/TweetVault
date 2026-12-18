#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
DATA_DIR="${TWEETVAULT_DATA_DIR:-$BACKEND_DIR}"
DB_PATH="$DATA_DIR/tweetvault.db"
STORAGE_DIR="$DATA_DIR/storage"
OUT_DIR="${1:-$ROOT_DIR/backups}"

mkdir -p "$OUT_DIR"
STAMP="$(date -u +%Y%m%d-%H%M%S)"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

if [[ -f "$DB_PATH" ]]; then
  "$BACKEND_DIR/.venv/bin/python" - "$DB_PATH" "$TMP_DIR/tweetvault.db" <<'PY'
import sqlite3, sys
src_path, dst_path = sys.argv[1], sys.argv[2]
with sqlite3.connect(src_path) as src, sqlite3.connect(dst_path) as dst:
    src.backup(dst)
PY
else
  echo "Warning: database not found at $DB_PATH" >&2
fi

ARCHIVE_PATH="$OUT_DIR/tweetvault-backup-${STAMP}.tar.gz"
if [[ -d "$STORAGE_DIR" ]]; then
  tar -czf "$ARCHIVE_PATH" -C "$TMP_DIR" tweetvault.db -C "$BACKEND_DIR" storage
else
  tar -czf "$ARCHIVE_PATH" -C "$TMP_DIR" tweetvault.db
fi

echo "Backup created: $ARCHIVE_PATH ($(du -h "$ARCHIVE_PATH" | cut -f1))"
