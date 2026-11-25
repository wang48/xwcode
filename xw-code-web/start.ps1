# Start the self-hosted XW Code Web stack. Compose reads DSH_SERVER_ACCOUNT and
# DSH_SERVER_PASSWORD from the environment or app/deploy/.env.
$ErrorActionPreference = 'Stop'
$compose = Join-Path $PSScriptRoot 'app/deploy/compose.yaml'
$originalBind = $env:DSH_WEB_BIND
try {
  if (-not $env:DSH_WEB_BIND) { $env:DSH_WEB_BIND = '127.0.0.1' }
  docker compose -f $compose up -d --build
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally { $env:DSH_WEB_BIND = $originalBind }

for ($i = 0; $i -lt 45; $i++) {
  try {
    $response = Invoke-WebRequest -Uri 'http://127.0.0.1:8080/healthz' -TimeoutSec 2 -UseBasicParsing
    if ($response.StatusCode -eq 200) {
      Write-Host 'XW Code Web: http://localhost:8080'
      exit 0
    }
  } catch {}
  Start-Sleep -Seconds 1
}
throw 'XW Code Web did not report ready. Check the web and server container logs.'
