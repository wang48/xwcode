# Stop the XW Code Web client while retaining the running server and its data.
$compose = Join-Path $PSScriptRoot 'app/deploy/compose.yaml'
docker compose -f $compose stop web
exit $LASTEXITCODE
