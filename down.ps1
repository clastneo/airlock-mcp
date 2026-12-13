$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$baseUrl = ""
if (Test-Path ".env") {
    $baseUrl = (Get-Content ".env" | Where-Object { $_ -match '^PUBLIC_BASE_URL=' } | Select-Object -First 1) -replace '^PUBLIC_BASE_URL=', ''
}
if (-not $baseUrl) { $baseUrl = "your public endpoint" }

docker compose down
Write-Host "Stopped! External access to $baseUrl is now completely OFF." -ForegroundColor Yellow
