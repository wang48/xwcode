#!/bin/sh
# All-in-one entrypoint: run the ds-harness-remote Server on loopback and the
# XW Code Web client / same-origin proxy on 0.0.0.0:8080.
#
#   browser :8080 ──► serve.mjs ──/api,/ws──► Server 127.0.0.1:18080
#
# The protocol requires `Origin === DSH_SERVER_PUBLIC_URL`, so the public URL must
# be exactly the origin the browser uses (including scheme/host/port, no path).
#
# Required env: DSH_SERVER_ACCOUNT, DSH_SERVER_PASSWORD (>= 12 chars).
# Optional:     DSH_SERVER_PUBLIC_URL (default http://localhost:8080),
#               DSH_SERVER_DATA_FILE (default /data/state.json),
#               DSH_SERVER_MAX_FRAMES_PER_SEC / HEARTBEAT_* / LOG_LEVEL, etc.
#               (all remaining DSH_SERVER_* vars are passed straight to the Server).
set -u

SERVER_HOST=127.0.0.1
SERVER_PORT=18080
WEB_HOST=0.0.0.0
WEB_PORT=8080
DATA_FILE=${DSH_SERVER_DATA_FILE:-/data/state.json}
PUBLIC_URL=${DSH_SERVER_PUBLIC_URL:-http://localhost:8080}

log() { printf '%s [allinone] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

fail() { log "ERROR: $*"; exit 1; }

if [ -z "${DSH_SERVER_ACCOUNT:-}" ]; then
  fail "DSH_SERVER_ACCOUNT is required (see deploy/.env.allinone.example)"
fi
if [ -z "${DSH_SERVER_PASSWORD:-}" ]; then
  fail "DSH_SERVER_PASSWORD is required (>= 12 characters)"
fi
if [ "${#DSH_SERVER_PASSWORD}" -lt 12 ]; then
  fail "DSH_SERVER_PASSWORD must be at least 12 characters"
fi

# Server configuration: bind loopback only, keep state on the /data volume.
export DSH_SERVER_HOST="$SERVER_HOST"
export DSH_SERVER_PORT="$SERVER_PORT"
export DSH_SERVER_DATA_FILE="$DATA_FILE"
export DSH_SERVER_PUBLIC_URL="$PUBLIC_URL"

# Web client configuration: public listener + upstream proxy target.
export HOST="$WEB_HOST"
export PORT="$WEB_PORT"
export STATIC_ROOT=/app/web-dist
export BACKEND="http://$SERVER_HOST:$SERVER_PORT"

log "public url (browser origin): $PUBLIC_URL"
log "server: http://$SERVER_HOST:$SERVER_PORT  state: $DATA_FILE"
log "web:    http://$WEB_HOST:$WEB_PORT  static: $STATIC_ROOT"

SERVER_PID=''
WEB_PID=''
STOPPING=0

# Terminate both children gracefully, then force-kill after ~10s.
terminate() {
  [ "$STOPPING" = 1 ] && return 0
  STOPPING=1
  log "shutting down"
  for pid in $SERVER_PID $WEB_PID; do
    [ -n "$pid" ] && kill -TERM "$pid" 2>/dev/null || true
  done
  i=0
  while [ "$i" -lt 50 ]; do
    alive=''
    for pid in $SERVER_PID $WEB_PID; do
      [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null && alive=1
    done
    [ -z "$alive" ] && return 0
    sleep 0.2
    i=$((i + 1))
  done
  log "grace period expired, sending SIGKILL"
  for pid in $SERVER_PID $WEB_PID; do
    [ -n "$pid" ] && kill -KILL "$pid" 2>/dev/null || true
  done
}

on_signal() { terminate; exit 0; }
trap on_signal INT TERM

# 1) Server first (no secrets are ever logged).
node /app/dist/main.js &
SERVER_PID=$!
# Only the Relay child needs the password and the TURN signing secret.
unset DSH_SERVER_PASSWORD DSH_SERVER_TURN_SECRET DSH_SERVER_TURN_PASSWORD

# 2) Wait until the Server answers /healthz (max 60s) so :8080 never proxies a
#    half-started backend. Uses Node's fetch, no curl in the image.
i=0
while [ "$i" -lt 60 ]; do
  if node -e "fetch('http://$SERVER_HOST:$SERVER_PORT/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1; then
    log "server ready"
    break
  fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    wait "$SERVER_PID"
    code=$?
    fail "Server exited during startup (code $code); see the error above"
  fi
  sleep 1
  i=$((i + 1))
done
if [ "$i" -ge 60 ]; then
  terminate
  fail "Server did not become ready within 60s"
fi

# 3) Web client + same-origin proxy.
node /app/web-server/serve.mjs &
WEB_PID=$!

# 4) Supervise: if either process dies, stop the other and propagate a non-zero
#    exit so the container restart policy (unless-stopped) can recover.
while :; do
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    wait "$SERVER_PID"
    code=$?
    log "server exited (code $code)"
    terminate
    [ "$code" -ne 0 ] || code=1
    exit "$code"
  fi
  if ! kill -0 "$WEB_PID" 2>/dev/null; then
    wait "$WEB_PID"
    code=$?
    log "web exited (code $code)"
    terminate
    [ "$code" -ne 0 ] || code=1
    exit "$code"
  fi
  sleep 1
done
