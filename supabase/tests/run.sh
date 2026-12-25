#!/usr/bin/env bash
# Applies every migration to a fresh Postgres 16 and runs the Phase 0 database checks.
#
# - With DATABASE_URL set (CI), uses that empty database.
# - Otherwise starts a throwaway local cluster (needs Postgres 16 binaries).
# - With SUPABASE_LOCAL=1, runs the checks against the local Supabase stack instead:
#   run `supabase db reset` first (it applies the migrations), then
#   SUPABASE_LOCAL=1 bash supabase/tests/run.sh
#   (uses postgres://postgres:postgres@127.0.0.1:54322/postgres unless DATABASE_URL is set).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
PG_BIN="${PG_BIN:-$(ls -d /usr/lib/postgresql/16/bin 2>/dev/null || dirname "$(command -v pg_ctl)")}"

cleanup() { :; }
trap 'cleanup' EXIT

as_pg() {
  if [ "$(id -u)" = "0" ]; then runuser -u postgres -- "$@"; else "$@"; fi
}

if [ "${SUPABASE_LOCAL:-}" = "1" ]; then
  DATABASE_URL="${DATABASE_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
elif [ -z "${DATABASE_URL:-}" ]; then
  WORK="$(mktemp -d)"
  chmod 777 "$WORK"
  # UTF-8 with an English ICU collation, like a real Supabase database. A language collation
  # orders text differently from byte order, so this proves HLC comparisons use COLLATE "C".
  as_pg "$PG_BIN/initdb" -D "$WORK/data" -U postgres --auth=trust -E UTF8 --locale=C.UTF-8 \
    --locale-provider=icu --icu-locale=en-US >/dev/null
  as_pg "$PG_BIN/pg_ctl" -D "$WORK/data" -o "-k $WORK -p 54329 -c listen_addresses=''" -l "$WORK/log" -w start >/dev/null
  cleanup() { as_pg "$PG_BIN/pg_ctl" -D "$WORK/data" -m fast stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
  DATABASE_URL="postgresql://postgres@/postgres?host=$WORK&port=54329"
fi

PSQL=(psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1)

if [ "${SUPABASE_LOCAL:-}" != "1" ]; then
  echo "== Supabase stand-in"
  "${PSQL[@]}" -f "$HERE/stub_supabase.sql" >/dev/null

  echo "== Migrations"
  for f in "$ROOT"/supabase/migrations/*.sql; do
    echo "   $(basename "$f")"
    "${PSQL[@]}" -f "$f" >/dev/null
  done
fi

echo "== Checks"
"${PSQL[@]}" -f "$HERE/helpers.sql" >/dev/null
for t in "$HERE"/*_test.sql; do
  echo "-- $(basename "$t")"
  "${PSQL[@]}" -o /dev/null -f "$t" 2>&1 | sed -e 's/^psql:[^:]*:[0-9]*: NOTICE:  /   /' -e 's/^NOTICE:  /   /'
done

echo "== Two-device convergence (packages/sync, against this database)"
DATABASE_URL="$DATABASE_URL" pnpm --dir "$ROOT" --filter @pantry/sync exec vitest run --reporter=dot 2>&1 | tail -60

echo "== MCP server (packages/server, against this database)"
DATABASE_URL="$DATABASE_URL" pnpm --dir "$ROOT" --filter @pantry/server exec vitest run --reporter=dot src/mcp.db.test.ts 2>&1 | tail -40
