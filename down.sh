#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

BASE_URL=""
if [[ -f ".env" ]]; then
  BASE_URL="$(grep '^PUBLIC_BASE_URL=' .env | head -n1 | cut -d= -f2- | tr -d '\r' || true)"
fi
BASE_URL="${BASE_URL:-your public endpoint}"

docker compose down
echo "Stopped! External access to ${BASE_URL} is now completely OFF."
