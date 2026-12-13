$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
docker compose ps
try {
    $res = Invoke-RestMethod -Uri "http://127.0.0.1:8787/health" -TimeoutSec 2
    Write-Host "`nLocal Hub Health:" -ForegroundColor Cyan
    $res | ConvertTo-Json -Depth 4
} catch {
    Write-Host "`nLocal Hub is currently OFF." -ForegroundColor Yellow
}
