#!/bin/sh
# Read replica of the patients database (streaming replication).
#
# First start (empty data folder): copy the primary with pg_basebackup. -R writes
# standby.signal + the connection to the primary, so Postgres starts as a read-only standby
# that keeps receiving the primary's changes (WAL) a few ms behind.
# Later starts: the data is there, it just continues streaming.
#
# cluster_name = REPLICA_NAME is the name this replica reports to the primary (the WAL
# receiver's application_name). The primary's synchronous_standby_names lists these names,
# so it knows whose confirmation counts before a COMMIT returns.
#
# Runs as the postgres user (compose: user: postgres).
# Env: PRIMARY_HOST, PGPASSWORD (replicator), REPLICA_NAME.
set -eu

if [ ! -s "$PGDATA/PG_VERSION" ]; then
  echo "replica: cloning $PRIMARY_HOST"
  until pg_basebackup -h "$PRIMARY_HOST" -U replicator -D "$PGDATA" -R -X stream; do
    echo "replica: primary not ready yet, retrying in 2s"
    # pg_basebackup needs an empty folder; clear what a failed attempt left behind
    find "$PGDATA" -mindepth 1 -delete 2>/dev/null || true
    sleep 2
  done
  chmod 0700 "$PGDATA"
fi

exec postgres -c hot_standby=on -c cluster_name="$REPLICA_NAME"
