#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
FRONTEND_DIR="$ROOT_DIR/frontend"
HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-8000}"

REBUILD=0
if [[ "${1:-}" == "--build" ]]; then
  REBUILD=1
fi

if [[ "$REBUILD" -eq 1 || ! -f "$FRONTEND_DIR/dist/index.html" ]]; then
  echo "Building frontend bundle..."
  (cd "$FRONTEND_DIR" && npm run build)
fi

echo "Starting TweetVault (single-process mode) at http://${HOST}:${PORT}"
cd "$BACKEND_DIR"
exec env SERVE_FRONTEND=1 "$BACKEND_DIR/.venv/bin/uvicorn" app.main:app --host "$HOST" --port "$PORT"
