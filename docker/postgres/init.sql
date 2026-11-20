-- Local only: one Postgres server, one database + one user per service.
-- A service's user owns its own database and can't connect to the others.
-- Runs once, when the volume is empty. A new service = add it here + down -v.

CREATE USER identity WITH PASSWORD 'identity';
CREATE DATABASE identity OWNER identity;
REVOKE CONNECT ON DATABASE identity FROM PUBLIC;

CREATE USER audit WITH PASSWORD 'audit';
CREATE DATABASE audit OWNER audit;
REVOKE CONNECT ON DATABASE audit FROM PUBLIC;

-- patients is NOT here: it has its own primary + replica (patients-db in compose).

CREATE USER clinical WITH PASSWORD 'clinical';
CREATE DATABASE clinical OWNER clinical;
REVOKE CONNECT ON DATABASE clinical FROM PUBLIC;

CREATE USER medication WITH PASSWORD 'medication';
CREATE DATABASE medication OWNER medication;
REVOKE CONNECT ON DATABASE medication FROM PUBLIC;

CREATE USER documents WITH PASSWORD 'documents';
CREATE DATABASE documents OWNER documents;
REVOKE CONNECT ON DATABASE documents FROM PUBLIC;

CREATE USER admissions WITH PASSWORD 'admissions';
CREATE DATABASE admissions OWNER admissions;
REVOKE CONNECT ON DATABASE admissions FROM PUBLIC;

CREATE USER reporting WITH PASSWORD 'reporting';
CREATE DATABASE reporting OWNER reporting;
REVOKE CONNECT ON DATABASE reporting FROM PUBLIC;

CREATE USER live WITH PASSWORD 'live';
CREATE DATABASE live OWNER live;
REVOKE CONNECT ON DATABASE live FROM PUBLIC;
