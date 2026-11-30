#!/usr/bin/env bash
(
set -euo pipefail
# Only executed by PostgreSQL on an empty persistent volume. Credentials are
# read inside psql, never interpolated into SQL or passed as command arguments.
psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set ON_ERROR_STOP=1 <<'SQL'
\getenv migration_password DEPTFLOW_MIGRATION_PASSWORD
\getenv app_password DEPTFLOW_APP_PASSWORD
SELECT format('CREATE ROLE deptflow_migrate LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L', :'migration_password') \gexec
SELECT format('CREATE ROLE deptflow_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L', :'app_password') \gexec
ALTER DATABASE deptflow OWNER TO deptflow_migrate;
REVOKE ALL ON DATABASE deptflow FROM PUBLIC;
GRANT CONNECT ON DATABASE deptflow TO deptflow_migrate, deptflow_app;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SQL
)
