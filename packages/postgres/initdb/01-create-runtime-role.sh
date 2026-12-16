#!/usr/bin/env bash
set -euo pipefail

# Creates the runtime login the app uses: it may read and write rows but cannot change the schema.
# Deployments that log in as the schema owner, such as development and the e2e tests, mount no
# runtime password, so there is nothing to create.
if [ ! -e /run/secrets/runtime_password ]; then
  echo "No runtime_password secret is mounted, so no runtime login was created"
  exit 0
fi

# deployment/postgres mounts the username as a secret file, docker/ sets the variable.
if [ -e /run/secrets/runtime_username ]; then
  runtime_username="$(cat /run/secrets/runtime_username)"
else
  runtime_username="$KONDIS_DB_RUNTIME_USERNAME"
fi
runtime_password="$(cat /run/secrets/runtime_password)"
migrator_username="$POSTGRES_USER"

psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  --set database_name="$POSTGRES_DB" \
  --set migrator_username="$migrator_username" \
  --set runtime_username="$runtime_username" \
  --set runtime_password="$runtime_password" <<'SQL'
SELECT CASE
  WHEN EXISTS (SELECT FROM pg_roles WHERE rolname = :'runtime_username')
    THEN format('ALTER ROLE %I WITH LOGIN PASSWORD %L', :'runtime_username', :'runtime_password')
  ELSE format('CREATE ROLE %I LOGIN PASSWORD %L', :'runtime_username', :'runtime_password')
-- No semicolon: one would also print the statement, password included, to the log.
END
\gexec

GRANT CONNECT ON DATABASE :"database_name" TO :"runtime_username";
GRANT USAGE ON SCHEMA public TO :"runtime_username";
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO :"runtime_username";
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO :"runtime_username";

ALTER DEFAULT PRIVILEGES FOR ROLE :"migrator_username" IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"runtime_username";
ALTER DEFAULT PRIVILEGES FOR ROLE :"migrator_username" IN SCHEMA public
  GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO :"runtime_username";
SQL
