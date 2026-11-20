#!/bin/sh
# Runs once, when the primary's data folder is empty (docker-entrypoint-initdb.d).
# Creates the role the replicas connect with, allows replication connections for it and
# turns on SYNCHRONOUS replication: a COMMIT only returns once at least one of the two
# replicas has the change safely on disk (patient data must survive losing the primary).
# wal_level=replica is already Postgres' default; wal_keep_size is set in compose.
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<SQL
CREATE ROLE replicator WITH REPLICATION LOGIN PASSWORD '$REPLICATION_PASSWORD';
SQL

# Replication connections need their own pg_hba line ("all" doesn't cover them).
echo "host replication replicator all scram-sha-256" >> "$PGDATA/pg_hba.conf"
# Synchronous replication. Set with ALTER SYSTEM (postgresql.auto.conf), NOT on the compose
# command line: the image runs this script on a temporary server with the same -c options,
# so with it on the command line the CREATE ROLE above would wait forever for a replica
# that can't connect yet. This takes effect when the real server starts right after.
#   ANY 1 (...): wait for whichever replica answers first, so one replica can be down
#   synchronous_commit=on: "answers" = the replica flushed the WAL to its disk
# The names are each replica's cluster_name (compose REPLICA_NAME).
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<SQL
ALTER SYSTEM SET synchronous_standby_names = 'ANY 1 (patients_replica_1, patients_replica_2)';
ALTER SYSTEM SET synchronous_commit = 'on';
SQL
echo "patients primary: replication role ready, synchronous replication (ANY 1 of 2 replicas)"
