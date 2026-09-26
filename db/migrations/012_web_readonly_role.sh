#!/bin/sh
# 012_web_readonly_role.sh
#
# CW-14. The web tier connected as POSTGRES_USER, the database owner, with DDL rights
# on the system of record. Every statement in web/lib/db.ts is a SELECT (including the
# public.spanish_unaccent text search, which needs no grant), so it gets a login role
# that can read every table and view in public and nothing else.
#
# A shell file rather than .sql because the password comes from the environment
# (WEB_DB_PASSWORD), which plain SQL files in initdb.d cannot read. It runs inside the
# postgres container: sourced or executed by the docker initdb runner on a fresh volume,
# or piped to `sh -s` by scripts/migrate.sh, which forwards WEB_DB_PASSWORD. It does not
# call `exit`, so it is safe to source.
#
# Re-applying re-syncs the password to WEB_DB_PASSWORD and re-grants.
#
# Idempotent: safe to apply twice.

if [ -z "${WEB_DB_PASSWORD:-}" ]; then
  echo "012_web_readonly_role.sh: WEB_DB_PASSWORD is not set" >&2
  false
else
psql -v ON_ERROR_STOP=1 --no-psqlrc --quiet \
  --username "${POSTGRES_USER:-postgres}" --dbname "${POSTGRES_DB:-${POSTGRES_USER:-postgres}}" \
  -v web_password="$WEB_DB_PASSWORD" -v owner="${POSTGRES_USER:-postgres}" <<'SQL'
BEGIN;

SELECT 'CREATE ROLE congreso_web LOGIN'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'congreso_web') \gexec

SELECT format('ALTER ROLE congreso_web LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L',
              :'web_password') \gexec

SELECT format('GRANT CONNECT ON DATABASE %I TO congreso_web', current_database()) \gexec
GRANT USAGE ON SCHEMA public TO congreso_web;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO congreso_web;

-- Tables and views later migrations create (as the owner role) are readable too.
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner" IN SCHEMA public
  GRANT SELECT ON TABLES TO congreso_web;

COMMIT;
SQL
fi
