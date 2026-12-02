#!/usr/bin/env bash
# Exercise parent RPCs on throwaway databases that mimic Supabase: pgcrypto
# is installed only in the extensions schema, not in public.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SCHEMA="$ROOT/supabase/schema.sql"
MIGRATION_002="$ROOT/supabase/migrations/002_parent_edit_delete.sql"
MIGRATION_003="$ROOT/supabase/migrations/003_fix_pgcrypto_schema.sql"
FIXTURE_ORIGINAL="$ROOT/tests/fixtures/schema-original-unqualified.sql"
FIXTURE_WITH_002="$ROOT/tests/fixtures/schema-with-002-unqualified.sql"
ASSERTIONS="$ROOT/tests/rpc-assertions.sql"

if ! command -v psql >/dev/null 2>&1; then
  echo "SKIP: psql is not installed; SQL RPC tests were not run."
  exit 0
fi

if [ -z "${DATABASE_URL:-}" ]; then
  if [ -z "${PGHOST:-}" ] && ! pg_isready -q 2>/dev/null && ! pg_isready -h 127.0.0.1 -q 2>/dev/null; then
    echo "SKIP: no local Postgres is running and DATABASE_URL is unset; SQL RPC tests were not run."
    exit 0
  fi
fi

ADMIN_DB="${ADMIN_DATABASE_URL:-${DATABASE_URL:-postgres}}"
BASE_URL="${DATABASE_URL:-}"

url_for_db() {
  local name="$1"
  if [ -n "$BASE_URL" ]; then
    python3 - "$BASE_URL" "$name" << 'PY'
from urllib.parse import urlparse, urlunparse
import sys
u = urlparse(sys.argv[1])
print(urlunparse(u._replace(path='/' + sys.argv[2])))
PY
  fi
}

drop_db() {
  local name="$1"
  psql --no-psqlrc -X -v ON_ERROR_STOP=0 "$ADMIN_DB" -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${name}' AND pid <> pg_backend_pid();" >/dev/null 2>&1 || true
  psql --no-psqlrc -X -v ON_ERROR_STOP=0 "$ADMIN_DB" -c "DROP DATABASE IF EXISTS ${name};" >/dev/null 2>&1 || true
}

create_db() {
  local name="$1"
  drop_db "$name"
  psql --no-psqlrc -X -v ON_ERROR_STOP=1 "$ADMIN_DB" -c "CREATE DATABASE ${name};" >/dev/null
}

psql_db() {
  local name="$1"
  shift
  if [ -n "$BASE_URL" ]; then
    psql --no-psqlrc -v ON_ERROR_STOP=1 -X "$(url_for_db "$name")" "$@"
  else
    psql --no-psqlrc -v ON_ERROR_STOP=1 -X -d "$name" "$@"
  fi
}

prepare_mimic() {
  local name="$1"
  psql_db "$name" << 'SQL'
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
end $$;

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- Fail the test if pgcrypto leaked into public (this must mimic Supabase).
do $$
begin
  if exists (
    select 1
    from pg_extension e
    join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgcrypto' and n.nspname = 'public'
  ) or exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('crypt', 'gen_salt')
  ) then
    raise exception 'pgcrypto must be installed only in the extensions schema';
  end if;
end $$;
SQL
}

expect_gen_salt_error() {
  local name="$1"
  local out
  set +e
  out="$(psql_db "$name" -c "select public.set_parent_pin('2468');" 2>&1)"
  local status=$?
  set -e
  if [ "$status" -eq 0 ]; then
    echo "Expected set_parent_pin to fail with missing gen_salt, but it succeeded:"
    echo "$out"
    exit 1
  fi
  if ! grep -qi 'gen_salt' <<<"$out"; then
    echo "Expected a gen_salt error, got:"
    echo "$out"
    exit 1
  fi
  echo "Reproduced missing gen_salt error (as on Supabase)."
}

echo "=== Scenario A: original live schema (no 002), then 003 twice ==="
create_db wishboard_rpc_upgrade
echo "Using throwaway database wishboard_rpc_upgrade"
prepare_mimic wishboard_rpc_upgrade
psql_db wishboard_rpc_upgrade -f "$FIXTURE_ORIGINAL" >/dev/null
expect_gen_salt_error wishboard_rpc_upgrade
echo "Applying 003_fix_pgcrypto_schema.sql (first time)..."
psql_db wishboard_rpc_upgrade -f "$MIGRATION_003" >/dev/null
echo "Re-applying 003 (idempotency check)..."
psql_db wishboard_rpc_upgrade -f "$MIGRATION_003" >/dev/null
psql_db wishboard_rpc_upgrade -f "$ASSERTIONS"
echo "Scenario A passed."
drop_db wishboard_rpc_upgrade

echo "=== Scenario B: original schema plus 002 already applied, then 003 twice ==="
create_db wishboard_rpc_upgrade_002
echo "Using throwaway database wishboard_rpc_upgrade_002"
prepare_mimic wishboard_rpc_upgrade_002
psql_db wishboard_rpc_upgrade_002 -f "$FIXTURE_WITH_002" >/dev/null
expect_gen_salt_error wishboard_rpc_upgrade_002
psql_db wishboard_rpc_upgrade_002 -f "$MIGRATION_003" >/dev/null
psql_db wishboard_rpc_upgrade_002 -f "$MIGRATION_003" >/dev/null
psql_db wishboard_rpc_upgrade_002 -f "$ASSERTIONS"
echo "Scenario B passed."
drop_db wishboard_rpc_upgrade_002

echo "=== Scenario C: fresh install from current schema.sql only ==="
create_db wishboard_rpc_fresh
echo "Using throwaway database wishboard_rpc_fresh"
prepare_mimic wishboard_rpc_fresh
psql_db wishboard_rpc_fresh -f "$SCHEMA" >/dev/null
psql_db wishboard_rpc_fresh -f "$ASSERTIONS"
echo "Scenario C passed (002 and 003 are not required for a fresh setup)."
drop_db wishboard_rpc_fresh

echo "=== Scenario D: fresh schema.sql plus 002 (idempotent) ==="
create_db wishboard_rpc_fresh_002
echo "Using throwaway database wishboard_rpc_fresh_002"
prepare_mimic wishboard_rpc_fresh_002
psql_db wishboard_rpc_fresh_002 -f "$SCHEMA" >/dev/null
psql_db wishboard_rpc_fresh_002 -f "$MIGRATION_002" >/dev/null
psql_db wishboard_rpc_fresh_002 -f "$MIGRATION_002" >/dev/null
psql_db wishboard_rpc_fresh_002 -f "$ASSERTIONS"
echo "Scenario D passed."
drop_db wishboard_rpc_fresh_002

echo "SQL RPC tests passed."
