#!/bin/bash
# Fresh local Unix-socket cluster only; no dotenv, existing DB, TCP or credentials.
set -euo pipefail
voom_node="$1"
voom_pg_bin="$2"
voom_pg_driver="$3"
voom_cluster=$(mktemp -d /tmp/voom-starter-pg.XXXXXX)
chmod 700 "$voom_cluster"
mkdir "$voom_cluster/socket"
voom_started=false
cleanup() {
  if [ "$voom_started" = true ]; then "$voom_pg_bin/pg_ctl" -D "$voom_cluster/data" -m fast -w stop; fi
  printf 'Disposable cluster/logs retained: %s\n' "$voom_cluster"
}
trap cleanup EXIT
"$voom_pg_bin/initdb" -D "$voom_cluster/data" -A trust -U voom_starter --no-locale -E UTF8 > "$voom_cluster/init.log" 2>&1
"$voom_pg_bin/pg_ctl" -D "$voom_cluster/data" -l "$voom_cluster/server.log" -o "-h '' -k $voom_cluster/socket -p 55438" -w start
voom_started=true
VOOM_STARTER_PG_ROOT="$voom_cluster" VOOM_STARTER_PG_DRIVER="$voom_pg_driver" "$voom_node" scripts/wave21/starter-concurrency.mjs
