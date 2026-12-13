#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

if [[ ! -f ".env" ]]; then
  echo ".env가 없습니다. 먼저 ./setup-cloudflare.sh --hostname mcp.yourdomain.com 를 실행하세요." >&2
  exit 1
fi
if [[ ! -f "cloudflared/config.yml" ]]; then
  echo "cloudflared/config.yml이 없습니다. 먼저 ./setup-cloudflare.sh --hostname mcp.yourdomain.com 를 실행하세요." >&2
  exit 1
fi

BASE_URL="$(grep '^PUBLIC_BASE_URL=' .env | head -n1 | cut -d= -f2- | tr -d '\r' || true)"
BASE_URL="${BASE_URL:-https://your-domain}"

docker compose up -d --build
echo "Started! Hub + Cloudflare Tunnel are ON (${BASE_URL}/mcp)."
