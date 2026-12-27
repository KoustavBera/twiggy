#!/usr/bin/env bash
set -euo pipefail

mode=${1:-smoke}
if [[ "$mode" != smoke && "$mode" != baseline && "$mode" != routing && "$mode" != fallback && "$mode" != menu ]]; then
  printf '%s\n' 'Usage: bash scripts/check-search.sh [smoke|baseline|routing|fallback|menu]' >&2
  exit 2
fi
origin=http://127.0.0.1:3101
if curl --silent --max-time 2 --output /dev/null "$origin/api/health"; then
  printf '%s\n' 'Port 3101 is already serving HTTP. Stop that server before running this check.' >&2
  exit 1
fi

if [[ "${TWIGGY_REUSE_BUILD:-0}" != 1 ]]; then npm run build; fi
server_log=$(mktemp)
server_options=()
audit_path=
if [[ "$mode" == baseline || "$mode" == routing || "$mode" == fallback || "$mode" == menu ]]; then
  audit_path=$(mktemp)
  export TWIGGY_BASELINE_AUDIT="$audit_path"
  export RETRIEVAL_MODE=sql
  if [[ "$mode" != baseline ]]; then export RETRIEVAL_MODE=hybrid; fi
  server_options=(--import ./scripts/sql-baseline-guard.mjs)
fi
if [[ "$mode" == fallback ]]; then
  export TWIGGY_FALLBACK_SMOKE=1
  node "${server_options[@]}" --import tsx scripts/search-fallback-server.ts >"$server_log" 2>&1 &
else
  node "${server_options[@]}" node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3101 >"$server_log" 2>&1 &
fi
server_pid=$!

cleanup() {
  kill "$server_pid" 2>/dev/null || true
  wait "$server_pid" 2>/dev/null || true
  unlink "$server_log"
  if [[ -n "$audit_path" ]]; then unlink "$audit_path"; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

for attempt in {1..30}; do
  if ! kill -0 "$server_pid" 2>/dev/null; then
    break
  fi
  if curl --silent --fail --max-time 2 --output /dev/null "$origin/api/health"; then
    if [[ "$mode" == baseline ]]; then
      node --import tsx scripts/search-mcp-smoke.ts --baseline
      exit 0
    fi
    if [[ "$mode" == routing ]]; then
      node --import tsx scripts/search-mcp-smoke.ts --routing
      exit 0
    fi
    if [[ "$mode" == fallback ]]; then
      node --import tsx scripts/search-mcp-smoke.ts --fallback
      exit 0
    fi
    if [[ "$mode" == menu ]]; then
      node --import tsx scripts/search-mcp-smoke.ts --menu
      exit 0
    fi
    node --import tsx scripts/search-mcp-smoke.ts
    printf '%s\n' 'MCP search checks passed.'
    exit 0
  fi
  sleep 1
done

printf '%s\n' 'Twiggy did not start on port 3101. Check that the port is free and the app builds.' >&2
exit 1
