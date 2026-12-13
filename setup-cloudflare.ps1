param(
    [string]$Hostname = "",
    [string]$TunnelName = "airlock-mcp",
    [string]$ClientId = "airlock-mcp-client"
)

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (-not $Hostname) {
    $Hostname = Read-Host "Enter your Cloudflare hostname for the MCP endpoint (e.g. mcp.yourdomain.com)"
}
$Hostname = $Hostname.Trim().ToLower()
if (-not $Hostname -or $Hostname -eq "mcp.example.com") {
    Write-Host "[ERROR] Please provide a real domain managed in your Cloudflare account (e.g. -Hostname mcp.yourdomain.com)." -ForegroundColor Red
    exit 1
}

function New-RandomSecret([int]$Bytes = 24) {
    $buf = New-Object byte[] $Bytes
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($buf)
    return ([Convert]::ToBase64String($buf) -replace '\+','-' -replace '/','_' -replace '=','')
}

# Resolve cloudflared path (handles fresh winget install before terminal PATH reload)
$cf = Get-Command cloudflared -ErrorAction SilentlyContinue
if ($cf) {
    $CloudflaredExe = $cf.Source
} else {
    $candidates = @(
        "C:\Program Files (x86)\cloudflared\cloudflared.exe",
        "C:\Program Files\cloudflared\cloudflared.exe"
    )
    $CloudflaredExe = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
}
if (-not $CloudflaredExe) {
    Write-Host "[ERROR] cloudflared not found. Run: winget install --id Cloudflare.cloudflared -e" -ForegroundColor Red
    exit 1
}

# 1. Generate .env & local-mcp\.env with strong random secrets if not present
if (-not (Test-Path ".env")) {
    $clientSecret = New-RandomSecret 24
    $ownerPass = New-RandomSecret 16
    $workerSecret = New-RandomSecret 32

@"
PUBLIC_BASE_URL=https://$Hostname
OAUTH_CLIENT_ID=$ClientId
OAUTH_CLIENT_SECRET=$clientSecret
OWNER_PASSWORD=$ownerPass
WORKER_SECRET=$workerSecret
"@ | Set-Content -Path ".env" -Encoding UTF8

@"
HUB_URL=http://127.0.0.1:8787
WORKER_SECRET=$workerSecret
"@ | Set-Content -Path "local-mcp\.env" -Encoding UTF8

    Write-Host ""
    Write-Host "=== Generated credentials (.env & local-mcp\.env) ===" -ForegroundColor Green
    Write-Host "MCP Server URL      : https://$Hostname/mcp"
    Write-Host "OAUTH_CLIENT_ID     : $ClientId"
    Write-Host "OAUTH_CLIENT_SECRET : $clientSecret"
    Write-Host "OWNER_PASSWORD      : $ownerPass"
    Write-Host "=====================================================" -ForegroundColor Green
    Write-Host ""
}

# 2. Cloudflare Login (opens browser if cert.pem missing)
$certPath = Join-Path $env:USERPROFILE ".cloudflared\cert.pem"
if (-not (Test-Path $certPath)) {
    Write-Host "[1/4] Opening Cloudflare login in browser... Select your domain and Authorize." -ForegroundColor Cyan
    & $CloudflaredExe tunnel login
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

# 3. Create Named Tunnel (or reuse existing)
Write-Host "[2/4] Ensuring Cloudflare Tunnel '$TunnelName' exists..." -ForegroundColor Cyan
$listJson = & $CloudflaredExe tunnel list --output json | ConvertFrom-Json
$existing = $listJson | Where-Object { $_.name -eq $TunnelName } | Select-Object -First 1

if (-not $existing) {
    & $CloudflaredExe tunnel create $TunnelName
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    $listJson = & $CloudflaredExe tunnel list --output json | ConvertFrom-Json
    $existing = $listJson | Where-Object { $_.name -eq $TunnelName } | Select-Object -First 1
}

$tunnelId = $existing.id
if (-not $tunnelId) {
    Write-Host "[ERROR] Could not resolve Tunnel ID." -ForegroundColor Red
    exit 1
}
Write-Host "Tunnel ID: $tunnelId" -ForegroundColor Green

# 4. Route DNS CNAME: $Hostname -> tunnel
Write-Host "[3/4] Routing DNS $Hostname -> $TunnelName..." -ForegroundColor Cyan
& $CloudflaredExe tunnel route dns --overwrite-dns $TunnelName $Hostname
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# 5. Copy tunnel credentials & write hardened config.yml
Write-Host "[4/4] Writing cloudflared\config.yml and credentials..." -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path "cloudflared" | Out-Null
$srcCred = Join-Path $env:USERPROFILE ".cloudflared\$tunnelId.json"
if (-not (Test-Path $srcCred)) {
    Write-Host "[ERROR] Credentials file missing at $srcCred" -ForegroundColor Red
    exit 1
}
Copy-Item -Path $srcCred -Destination "cloudflared\$tunnelId.json" -Force

@"
tunnel: $tunnelId
credentials-file: /etc/cloudflared/$tunnelId.json

ingress:
  # Double lock: block /api/local/* at Cloudflare Tunnel layer too
  - hostname: $Hostname
    path: ^/api/local
    service: http_status:403
  - hostname: $Hostname
    service: http://hub:8787
  - service: http_status:404
"@ | Set-Content -Path "cloudflared\config.yml" -Encoding UTF8

Write-Host ""
Write-Host "Setup complete! Run .\up.ps1 to start Airlock MCP + Cloudflare Tunnel." -ForegroundColor Green
