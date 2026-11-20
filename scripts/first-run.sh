#!/usr/bin/env bash
# First Docker run of fake-hospital: the checks to do ONCE before trusting anything else.
# Nothing here has run against real Postgres/Kafka/Floci yet; this script is the checklist.
#
#   ./scripts/first-run.sh migrations   every service: migrate up, revert ALL, up again, then
#                                       a drift check (entities == migrations)
#   ./scripts/first-run.sh admin        create the first admin (LOAD_ADMIN_EMAIL/PASSWORD)
#   ./scripts/first-run.sh smoke        the end-to-end flow (scripts/smoke.mjs) through the gateway
#   ./scripts/first-run.sh all          the three, in order
#
# Expects the stack to be up (docker compose up -d --build). Only touches this project.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; set +a

APPS=(identity audit patients clinical medication documents admissions reporting live)
CLI="node node_modules/typeorm/cli.js"

migrations() {
  local failed=()
  for app in "${APPS[@]}"; do
    echo "=== $app"
    # up -> revert every migration (newest first) -> up again -> drift check.
    # A down() that doesn't undo its up() fails the second up; a missing column/index in a
    # migration fails the drift check.
    if docker compose run --rm --no-deps "$app-migrate" sh -ec "
        $CLI migration:run -d dist/orm.js >/dev/null
        n=\$(ls dist/src/database/migrations/*.js | wc -l)
        i=0; while [ \$i -lt \$n ]; do $CLI migration:revert -d dist/orm.js >/dev/null; i=\$((i+1)); done
        echo '  reverted' \$n 'migrations'
        $CLI migration:run -d dist/orm.js >/dev/null
        echo '  up again'
        $CLI migration:generate -d dist/orm.js --check --dryrun /tmp/DriftCheck
        echo '  no drift'
      "; then
      echo "  OK"
    else
      echo "  FAILED"; failed+=("$app")
    fi
  done
  ((${#failed[@]} == 0)) || { echo "migrations failed: ${failed[*]}"; exit 1; }
}

admin() {
  : "${LOAD_ADMIN_EMAIL:?set in .env}" "${LOAD_ADMIN_PASSWORD:?set in .env}"
  docker compose exec -T -e ADMIN_EMAIL="$LOAD_ADMIN_EMAIL" -e ADMIN_PASSWORD="$LOAD_ADMIN_PASSWORD" \
    identity node dist/src/scripts/create-admin.js || echo "(already exists is fine)"
}

smoke() {
  node scripts/smoke.mjs
}

case "${1:-}" in
  migrations) migrations ;;
  admin) admin ;;
  smoke) smoke ;;
  all) migrations; admin; smoke ;;
  *) sed -n '2,12p' "$0"; exit 1 ;;
esac
