$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
if (-not (Test-Path ".env")) {
    Write-Host ".env가 없습니다. 먼저 .\setup-cloudflare.ps1 -Hostname mcp.yourdomain.com 를 실행하세요." -ForegroundColor Yellow
    exit 1
}
if (-not (Test-Path "cloudflared\config.yml")) {
    Write-Host "cloudflared\config.yml이 없습니다. 먼저 .\setup-cloudflare.ps1 -Hostname mcp.yourdomain.com 를 실행하세요." -ForegroundColor Yellow
    exit 1
}

$baseUrl = (Get-Content ".env" | Where-Object { $_ -match '^PUBLIC_BASE_URL=' } | Select-Object -First 1) -replace '^PUBLIC_BASE_URL=', ''
if (-not $baseUrl) { $baseUrl = "https://your-domain" }

docker compose up -d --build
Write-Host "Started! Hub + Cloudflare Tunnel are ON ($baseUrl/mcp)." -ForegroundColor Green
