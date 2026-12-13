#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

docker compose ps
echo ""
if RESP="$(curl -fsS --max-time 2 http://127.0.0.1:8787/health 2>/dev/null)"; then
  echo "Local Hub Health:"
  if command -v python3 >/dev/null 2>&1; then
    printf '%s' "$RESP" | python3 -m json.tool
  else
    printf '%s\n' "$RESP"
  fi
else
  echo "Local Hub is currently OFF."
fi
