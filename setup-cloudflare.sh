#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

HOSTNAME_ARG=""
TUNNEL_NAME="airlock-mcp"
CLIENT_ID="airlock-mcp-client"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --hostname|-h)
      HOSTNAME_ARG="${2:-}"
      shift 2
      ;;
    --tunnel-name|-t)
      TUNNEL_NAME="${2:-}"
      shift 2
      ;;
    --client-id|-c)
      CLIENT_ID="${2:-}"
      shift 2
      ;;
    --help)
      echo "Usage: ./setup-cloudflare.sh [--hostname mcp.yourdomain.com] [--tunnel-name airlock-mcp] [--client-id airlock-mcp-client]"
      exit 0
      ;;
    *)
      if [[ -z "$HOSTNAME_ARG" ]]; then
        HOSTNAME_ARG="$1"
        shift
      else
        echo "[ERROR] Unknown argument: $1" >&2
        exit 1
      fi
      ;;
  esac
done

if [[ -z "$HOSTNAME_ARG" ]]; then
  read -r -p "Enter your Cloudflare hostname for the MCP endpoint (e.g. mcp.yourdomain.com): " HOSTNAME_ARG
fi

HOSTNAME_ARG="$(printf '%s' "$HOSTNAME_ARG" | tr '[:upper:]' '[:lower:]' | xargs)"
if [[ -z "$HOSTNAME_ARG" || "$HOSTNAME_ARG" == "mcp.example.com" ]]; then
  echo "[ERROR] Please provide a real domain managed in your Cloudflare account (e.g. ./setup-cloudflare.sh --hostname mcp.yourdomain.com)." >&2
  exit 1
fi

if ! command -v cloudflared >/dev/null 2>&1; then
  echo "[ERROR] cloudflared not found." >&2
  echo "  macOS : brew install cloudflared" >&2
  echo "  Linux : https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/" >&2
  exit 1
fi

new_random_secret() {
  local bytes="${1:-24}"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -base64 "$bytes" | tr '+/' '-_' | tr -d '=\n'
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c "import secrets; print(secrets.token_urlsafe($bytes))"
  else
    echo "[ERROR] Either openssl or python3 is required to generate random secrets." >&2
    exit 1
  fi
}

resolve_tunnel_id() {
  local name="$1"
  local json
  json="$(cloudflared tunnel list --output json)"
  if command -v python3 >/dev/null 2>&1; then
    printf '%s' "$json" | python3 -c '
import json, sys
target = sys.argv[1]
items = json.load(sys.stdin) or []
for item in items:
    if item.get("name") == target:
        print(item.get("id", ""))
        break
' "$name"
  elif command -v node >/dev/null 2>&1; then
    printf '%s' "$json" | node -e '
const fs = require("node:fs");
const target = process.argv[1];
const items = JSON.parse(fs.readFileSync(0, "utf8") || "[]") || [];
const match = items.find((x) => x.name === target);
if (match?.id) process.stdout.write(match.id);
' "$name"
  elif command -v jq >/dev/null 2>&1; then
    printf '%s' "$json" | jq -r --arg n "$name" '.[] | select(.name == $n) | .id' | head -n1
  else
    echo "[ERROR] One of python3, node, or jq is required to parse cloudflared output." >&2
    exit 1
  fi
}

# 1. Generate .env & local-mcp/.env with strong random secrets if not present
if [[ ! -f ".env" ]]; then
  CLIENT_SECRET="$(new_random_secret 24)"
  OWNER_PASS="$(new_random_secret 16)"
  WORKER_SECRET="$(new_random_secret 32)"

  cat > .env <<EOF
PUBLIC_BASE_URL=https://${HOSTNAME_ARG}
OAUTH_CLIENT_ID=${CLIENT_ID}
OAUTH_CLIENT_SECRET=${CLIENT_SECRET}
OWNER_PASSWORD=${OWNER_PASS}
WORKER_SECRET=${WORKER_SECRET}
EOF
  chmod 600 .env

  cat > local-mcp/.env <<EOF
HUB_URL=http://127.0.0.1:8787
WORKER_SECRET=${WORKER_SECRET}
EOF
  chmod 600 local-mcp/.env

  echo ""
  echo "=== Generated credentials (.env & local-mcp/.env) ==="
  echo "MCP Server URL      : https://${HOSTNAME_ARG}/mcp"
  echo "OAUTH_CLIENT_ID     : ${CLIENT_ID}"
  echo "OAUTH_CLIENT_SECRET : ${CLIENT_SECRET}"
  echo "OWNER_PASSWORD      : ${OWNER_PASS}"
  echo "====================================================="
  echo ""
fi

# 2. Cloudflare Login (opens browser if cert.pem missing)
CERT_PATH="${HOME}/.cloudflared/cert.pem"
if [[ ! -f "$CERT_PATH" ]]; then
  echo "[1/4] Opening Cloudflare login in browser... Select your domain and Authorize."
  cloudflared tunnel login
fi

# 3. Create Named Tunnel (or reuse existing)
echo "[2/4] Ensuring Cloudflare Tunnel '${TUNNEL_NAME}' exists..."
TUNNEL_ID="$(resolve_tunnel_id "$TUNNEL_NAME")"
if [[ -z "$TUNNEL_ID" ]]; then
  cloudflared tunnel create "$TUNNEL_NAME"
  TUNNEL_ID="$(resolve_tunnel_id "$TUNNEL_NAME")"
fi

if [[ -z "$TUNNEL_ID" ]]; then
  echo "[ERROR] Could not resolve Tunnel ID." >&2
  exit 1
fi
echo "Tunnel ID: ${TUNNEL_ID}"

# 4. Route DNS CNAME: $HOSTNAME_ARG -> tunnel
echo "[3/4] Routing DNS ${HOSTNAME_ARG} -> ${TUNNEL_NAME}..."
cloudflared tunnel route dns --overwrite-dns "$TUNNEL_NAME" "$HOSTNAME_ARG"

# 5. Copy tunnel credentials & write hardened config.yml
echo "[4/4] Writing cloudflared/config.yml and credentials..."
mkdir -p cloudflared
SRC_CRED="${HOME}/.cloudflared/${TUNNEL_ID}.json"
if [[ ! -f "$SRC_CRED" ]]; then
  echo "[ERROR] Credentials file missing at ${SRC_CRED}" >&2
  exit 1
fi
cp "$SRC_CRED" "cloudflared/${TUNNEL_ID}.json"
chmod 600 "cloudflared/${TUNNEL_ID}.json"

cat > cloudflared/config.yml <<EOF
tunnel: ${TUNNEL_ID}
credentials-file: /etc/cloudflared/${TUNNEL_ID}.json

ingress:
  # Double lock: block /api/local/* at Cloudflare Tunnel layer too
  - hostname: ${HOSTNAME_ARG}
    path: ^/api/local
    service: http_status:403
  - hostname: ${HOSTNAME_ARG}
    service: http://hub:8787
  - service: http_status:404
EOF
chmod 600 cloudflared/config.yml

echo ""
echo "Setup complete! Run ./up.sh to start Airlock MCP + Cloudflare Tunnel."
