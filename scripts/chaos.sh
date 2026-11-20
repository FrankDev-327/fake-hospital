#!/usr/bin/env bash
# Failure tests for fake-hospital. Run DURING the k6 load test (its steady part), one at a time:
#
#   docker compose --profile load run --rm k6        # terminal 1 (45 min)
#   ./scripts/chaos.sh kill-copy clinical            # terminal 2, ~5 min after the start
#
# Each test: shows /status, breaks something, watches for HOLD seconds, prints what must be
# true, repairs it, watches the recovery. Read the expectations below BEFORE running: the
# test passes when they hold and the k6 thresholds still pass at the end.
#
#   kill-copy <service>  kill ONE of the 2 copies (SIGKILL, no graceful shutdown)
#                        expect: feature "degraded" (1 up, 1 down), requests keep working
#                        (gateway sends to the other copy), restart brings it back to "ok"
#   kill-patients-primary
#                        kill the patients PRIMARY database (the 2 replicas stay)
#                        expect: patient_registration "degraded" (not down); search, charts
#                        still 200 (replica reads); registration 5xx; k6 server_errors rises a
#                        little (registrations only); back to "ok" after start
#   kill-patients-replica
#                        kill ONE of the 2 synchronous replicas of patients-db
#                        expect: nothing visible. Registrations still commit (ANY 1: the
#                        primary waits for the replica that's left), 0 extra 5xx; the
#                        primary shows 1 sync standby; after start the replica catches up
#   stop-kafka           stop the event bus
#                        expect: every write still succeeds (transactional outbox: the event
#                        waits in the service's own database); outbox_unpublished_events grows;
#                        after start the relays drain it to 0, consumers catch up, no event lost
#   stop-identity        stop both identity copies
#                        expect: logins and token refresh fail (login "down"); everyone already
#                        logged in keeps working (services check tokens with cached public keys)
#   stop-redis           stop the access cache
#                        expect: nothing visible; access_cache_lookups_total{result="error"}
#                        rises, the access check falls back to the database; latency up a bit
#
# Only touches THIS project's containers (docker compose from the repo root).
set -euo pipefail
cd "$(dirname "$0")/.."

GATEWAY=${GATEWAY:-http://localhost:3000}
PROM=${PROM:-http://localhost:9090}
HOLD=${HOLD:-180}

# Which replicas the patients primary is streaming to, and whether they count for sync commits.
sync_standbys() {
  echo "--- $(date +%T) patients-db replicas (application_name, state, sync_state, replay lag):"
  docker compose exec -T patients-db psql -U patients -d patients -Atc \
    "SELECT application_name, state, sync_state, coalesce(replay_lag::text, '-') FROM pg_stat_replication ORDER BY 1" || true
}

status() {
  echo "--- $(date +%T) /status features:"
  curl -s --max-time 5 "$GATEWAY/status" | python3 -c '
import json, sys
try:
    d = json.load(sys.stdin)
    print("   " + "  ".join(f"{k}={v}" for k, v in d["features"].items()))
except Exception:
    print("   gateway not answering")'
}

prom() { # instant query, prints "<labels> <value>" per series
  curl -s --max-time 5 --get "$PROM/api/v1/query" --data-urlencode "query=$1" | python3 -c '
import json, sys
for r in json.load(sys.stdin).get("data", {}).get("result", []):
    labels = ",".join(f"{k}={v}" for k, v in r["metric"].items() if k != "__name__")
    print(f"   {labels or \"total\"} {r[\"value\"][1]}")'
}

watch_for() { # seconds, then a status + extra prom queries every 20 s
  local until=$((SECONDS + $1)); shift
  while ((SECONDS < until)); do
    status
    for q in "$@"; do echo "   [$q]"; prom "$q"; done
    sleep 20
  done
}

ERRORS='sum(rate(http_request_duration_seconds_count{status_code=~"5.."}[1m])) by (service)'

case "${1:-}" in
  kill-copy)
    svc=${2:?which service? e.g. clinical}
    victim=$(docker compose ps -q "$svc" | head -1)
    [[ -n $victim ]] || { echo "no running copy of $svc"; exit 1; }
    status
    echo ">>> killing one copy of $svc ($(docker inspect -f '{{.Name}}' "$victim"))"
    docker kill "$victim" >/dev/null
    watch_for "$HOLD" "$ERRORS"
    echo ">>> starting it again"
    docker start "$victim" >/dev/null
    watch_for 60
    ;;
  kill-patients-primary)
    status
    echo ">>> killing patients-db (primary)"
    docker compose kill patients-db
    watch_for "$HOLD" "$ERRORS"
    echo ">>> starting patients-db again"
    docker compose start patients-db
    watch_for 90
    ;;
  kill-patients-replica)
    status
    sync_standbys
    echo ">>> killing patients-db-replica (patients_replica_1); patients_replica_2 must carry the commits"
    docker compose kill patients-db-replica
    watch_for "$HOLD" "$ERRORS"
    sync_standbys
    echo ">>> starting patients-db-replica again: it must catch up and be listed again"
    docker compose start patients-db-replica
    watch_for 60
    sync_standbys
    ;;
  stop-kafka)
    status
    echo ">>> stopping kafka"
    docker compose stop kafka
    watch_for "$HOLD" 'sum(outbox_unpublished_events) by (service)' "$ERRORS"
    echo ">>> starting kafka: the outboxes must drain to 0"
    docker compose start kafka
    watch_for 180 'sum(outbox_unpublished_events) by (service)' 'max(outbox_oldest_unpublished_seconds)'
    ;;
  stop-identity)
    status
    echo ">>> stopping identity (both copies)"
    docker compose stop identity
    watch_for "$HOLD" "$ERRORS"
    echo ">>> starting identity"
    docker compose start identity
    watch_for 60
    ;;
  stop-redis)
    status
    echo ">>> stopping redis"
    docker compose stop redis
    watch_for "$HOLD" 'sum(rate(access_cache_lookups_total[1m])) by (result)' "$ERRORS"
    echo ">>> starting redis"
    docker compose start redis
    watch_for 60 'sum(rate(access_cache_lookups_total[1m])) by (result)'
    ;;
  *)
    sed -n '2,35p' "$0"
    exit 1
    ;;
esac
status
echo "done. Check the k6 summary and the Grafana 'fake-hospital' dashboards for the window."
