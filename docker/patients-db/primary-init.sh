#!/bin/sh
# Runs once, when the primary's data folder is empty (docker-entrypoint-initdb.d).
# Creates the role the replica connects with and allows replication connections for it.
# wal_level=replica is already Postgres' default; wal_keep_size is set in compose.
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<SQL
CREATE ROLE replicator WITH REPLICATION LOGIN PASSWORD '$REPLICATION_PASSWORD';
SQL

# Replication connections need their own pg_hba line ("all" doesn't cover them).
echo "host replication replicator all scram-sha-256" >> "$PGDATA/pg_hba.conf"
echo "patients primary: replication role ready"
