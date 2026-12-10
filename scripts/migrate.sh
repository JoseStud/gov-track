#!/usr/bin/env bash
# scripts/migrate.sh -- apply pending db/migrations to the Compose postgres (CW-11).
#
# Every db/migrations/NNN_*.sql or NNN_*.sh not yet recorded in schema_migrations is
# applied in lexical order and then recorded under its file name minus the extension.
#   .sql  psql -v ON_ERROR_STOP=1, autocommit (files manage their own BEGIN/COMMIT;
#         009 needs ALTER TYPE ... ADD VALUE committed before it is used)
#   .sh   run with `sh -s` inside the postgres container, with POSTGRES_USER,
#         POSTGRES_DB and WEB_DB_PASSWORD forwarded, so it sees the same env as initdb
#
# Baseline semantics: there is none. A database built by the docker initdb runner (or
# by the old `make migrate`) has no schema_migrations table, and this script does not
# guess which files it already ran -- a volume created before 002 existed may be
# missing any of 002..NNN. It creates the table and replays every file once. That is
# safe because every migration is idempotent, and it means every future migration must
# stay idempotent too: a fresh volume is still built by initdb, which records nothing,
# so the first `make migrate` against it replays everything.
#
# Remote mode: when DATABASE_URL is set, psql connects to that URL directly (needs a
# local psql client) instead of `docker compose exec`. Used by the hosted pipeline to
# migrate the congreso-db Postgres on GoodOldMe over Tailscale. POSTGRES_USER must then
# name the URL's login role, because 012 sets default privileges for it.
#
# Settings come from the shell environment, then .env, then the Compose defaults:
#   POSTGRES_USER (congreso), POSTGRES_DB (congreso_watch),
#   WEB_DB_PASSWORD (required: 012 re-syncs the congreso_web role to it), DOCKER_COMPOSE (docker compose)
#
# Not safe to run twice concurrently.

set -euo pipefail

cd "$(dirname "$0")/.."

# Shell env > .env > default, mirroring Compose's own precedence. .env is not sourced:
# it holds values (APP_USER_AGENT) that are not valid shell.
setting() {
  local name="$1" default="$2" value
  value="${!name:-}"
  if [ -z "$value" ] && [ -f .env ]; then
    value="$(grep -E "^${name}=" .env | tail -n 1 | cut -d= -f2- || true)"
  fi
  printf '%s' "${value:-$default}"
}

PG_USER="$(setting POSTGRES_USER congreso)"
PG_DB="$(setting POSTGRES_DB congreso_watch)"
WEB_PASSWORD="$(setting WEB_DB_PASSWORD '')"
# No default (CW-51). 012 re-syncs the role's password on every replay, so a default here
# quietly reset congreso_web to a published password whenever .env lacked the variable.
if [ -z "$WEB_PASSWORD" ]; then
  echo "migrate.sh: set WEB_DB_PASSWORD in .env (or the environment) first" >&2
  exit 1
fi
# Nor a value that has been published: the old default, or a placeholder from an older
# .env.example. Writing one of those is exactly what the check above exists to prevent.
case "$WEB_PASSWORD" in
  congreso_web|change-me*)
    echo "migrate.sh: WEB_DB_PASSWORD is a published placeholder; generate one (openssl rand -hex 24)" >&2
    exit 1
    ;;
esac
read -r -a COMPOSE <<< "${DOCKER_COMPOSE:-docker compose}"

DB_URL="${DATABASE_URL:-}"

psql_exec() {
  if [ -n "$DB_URL" ]; then
    PGOPTIONS='-c client_min_messages=warning' \
      psql -v ON_ERROR_STOP=1 --no-psqlrc -q -d "$DB_URL" "$@"
  else
    "${COMPOSE[@]}" exec -T -e PGOPTIONS='-c client_min_messages=warning' postgres \
      psql -v ON_ERROR_STOP=1 --no-psqlrc -q -U "$PG_USER" -d "$PG_DB" "$@"
  fi
}

psql_exec -c "CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
)" < /dev/null

applied="$(psql_exec -At -c "SELECT version FROM schema_migrations" < /dev/null)"

# Collect first: `docker compose exec` forwards stdin, so it must never share a pipe
# with the loop that feeds it.
shopt -s nullglob
export LC_ALL=C
mapfile -t files < <(printf '%s\n' db/migrations/[0-9]*.sql db/migrations/[0-9]*.sh | sort)

for file in "${files[@]}"; do
  name="$(basename "$file")"
  version="${name%.*}"
  case "$version" in
    *[!A-Za-z0-9_]*) echo "migrate: refusing odd file name $name" >&2; exit 1 ;;
  esac

  if grep -qxF "$version" <<< "$applied"; then
    echo "skip   $version"
    continue
  fi

  echo "apply  $version"
  case "$name" in
    *.sql)
      psql_exec -f - < "$file"
      ;;
    *.sh)
      if [ -n "$DB_URL" ]; then
        # The .sh files call `psql --username U --dbname D`; a URI in --dbname wins over
        # --username, so pointing POSTGRES_DB at the URL reuses them unchanged.
        POSTGRES_USER="$PG_USER" POSTGRES_DB="$DB_URL" WEB_DB_PASSWORD="$WEB_PASSWORD" \
          sh -s < "$file"
      else
        "${COMPOSE[@]}" exec -T \
          -e POSTGRES_USER="$PG_USER" -e POSTGRES_DB="$PG_DB" \
          -e WEB_DB_PASSWORD="$WEB_PASSWORD" \
          postgres sh -s < "$file"
      fi
      ;;
  esac
  psql_exec -c "INSERT INTO schema_migrations (version) VALUES ('$version') ON CONFLICT DO NOTHING" < /dev/null
done

echo "migrate: up to date"
