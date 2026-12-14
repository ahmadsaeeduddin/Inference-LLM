#!/usr/bin/env bash
# Control panel process manager.
#   bash start.sh [start|stop|restart|status|logs|fg]
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$REPO_DIR/scripts/lib.sh"

PORT="${ILLM_PORT:-7860}"
VENV="$ILLM_STATE/venv-panel"
PY="$VENV/bin/python"
PID_FILE="$ILLM_STATE/panel.pid"
LOG_FILE="$ILLM_STATE/logs/panel.log"
export ILLM_PORT="$PORT" HF_HOME="$ILLM_ROOT/hf-cache"

pid_of()     { cat "$PID_FILE" 2>/dev/null || true; }
is_running() { local p; p=$(pid_of); [ -n "$p" ] && kill -0 "$p" 2>/dev/null && grep -q uvicorn "/proc/$p/cmdline" 2>/dev/null; }
healthy()    { curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; }
public_url() {
  if [ -n "${RUNPOD_POD_ID:-}" ]; then echo "https://${RUNPOD_POD_ID}-${PORT}.proxy.runpod.net"
  else echo "http://<this-machine>:${PORT}"; fi
}

print_urls() {
  echo
  echo "  Control panel is up"
  echo "    Local : http://127.0.0.1:$PORT"
  echo "    Public: $(public_url)"
  [ -z "${RUNPOD_POD_ID:-}" ] || echo "    (Expose HTTP port $PORT in the pod settings if the public URL does not open.)"
  echo
}

start() {
  [ -x "$PY" ] || die "Control panel not set up yet. Run: bash $REPO_DIR/setup.sh"
  if is_running; then log "Already running (pid $(pid_of))"; print_urls; return 0; fi
  mkdir -p "$(dirname "$LOG_FILE")"
  cd "$REPO_DIR"
  log "Starting control panel on port $PORT (log: $LOG_FILE)"
  nohup "$PY" -m uvicorn app.main:app --host 0.0.0.0 --port "$PORT" >>"$LOG_FILE" 2>&1 </dev/null &
  echo $! > "$PID_FILE"
  for _ in $(seq 1 40); do
    healthy && { print_urls; return 0; }
    is_running || break
    sleep 0.5
  done
  echo "---- last lines of $LOG_FILE ----"; tail -n 40 "$LOG_FILE" || true
  die "Control panel did not start"
}

stop() {
  if is_running; then
    local p; p=$(pid_of)
    log "Stopping control panel (pid $p)"
    kill "$p" 2>/dev/null || true
    for _ in $(seq 1 20); do kill -0 "$p" 2>/dev/null || break; sleep 0.5; done
    kill -9 "$p" 2>/dev/null || true
  else
    log "Control panel is not running"
  fi
  rm -f "$PID_FILE"
}

case "${1:-start}" in
  start)   start ;;
  stop)    stop ;;
  restart) stop; start ;;
  status)
    if is_running && healthy; then log "Running (pid $(pid_of))"; print_urls
    elif is_running; then warn "Process running (pid $(pid_of)) but not answering on port $PORT"
    else log "Not running"; fi ;;
  logs)    tail -n 100 -f "$LOG_FILE" ;;
  fg)      cd "$REPO_DIR"; exec "$PY" -m uvicorn app.main:app --host 0.0.0.0 --port "$PORT" ;;
  *)       echo "usage: $0 [start|stop|restart|status|logs|fg]"; exit 1 ;;
esac
