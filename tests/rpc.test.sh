#!/usr/bin/env bash
# Exercise the database on throwaway local Postgres databases that mimic
# Supabase: pgcrypto lives only in the extensions schema, and a small auth
# stub provides auth.users, auth.uid() and auth.jwt() from request.jwt.claims.
# Never point this at the live project.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SCHEMA="$ROOT/supabase/schema.sql"
MIGRATION_002="$ROOT/supabase/migrations/002_parent_edit_delete.sql"
MIGRATION_003="$ROOT/supabase/migrations/003_fix_pgcrypto_schema.sql"
FIXTURE_ORIGINAL="$ROOT/tests/fixtures/schema-original-unqualified.sql"
FIXTURE_WITH_002="$ROOT/tests/fixtures/schema-with-002-unqualified.sql"
MIGRATION_004="$ROOT/supabase/migrations/004_multi_family.sql"
V1_ASSERTIONS="$ROOT/tests/sql/v1-assertions.sql"
LEGACY_SEED="$ROOT/tests/sql/legacy-seed.sql"
V2_ASSERTIONS="$ROOT/tests/sql/v2-assertions.sql"
MIMIC="$ROOT/tests/sql/supabase-mimic.sql"
MIGRATION_005="$ROOT/supabase/migrations/005_owner_dashboard.sql"
MIGRATION_006="$ROOT/supabase/migrations/006_admin_parents.sql"
ADMIN_ASSERTIONS="$ROOT/tests/sql/admin-assertions.sql"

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
  psql_db "$1" -q -f "$MIMIC"
}

# Runs 004 and prints only the claim code from its final result row.
run_004() {
  local name="$1"
  psql_db "$name" -q -At -F '|' -f "$MIGRATION_004" 2>/dev/null | tail -n 1 | cut -d '|' -f 2
}

expect_failure() {
  local label="$1" pattern="$2"
  shift 2
  local out status
  set +e
  out="$("$@" 2>&1)"
  status=$?
  set -e
  if [ "$status" -eq 0 ] || ! grep -qi "$pattern" <<<"$out"; then
    echo "FAILED: $label (expected an error matching '$pattern')"
    echo "$out"
    exit 1
  fi
  echo "ok: $label"
}

echo "=== Scenario L: live v1 state (original + 002 + 003), sample data, then 004 twice ==="
DB=wishboard_v2_legacy
create_db "$DB"
prepare_mimic "$DB"
psql_db "$DB" -q -f "$FIXTURE_WITH_002" >/dev/null
psql_db "$DB" -q -f "$MIGRATION_003" >/dev/null
psql_db "$DB" -q -f "$LEGACY_SEED" >/dev/null
CODE1="$(run_004 "$DB")"
CODE2="$(run_004 "$DB")"
if ! [[ "$CODE1" =~ ^[0-9A-F]{4}(-[0-9A-F]{4}){7}$ ]] || ! [[ "$CODE2" =~ ^[0-9A-F]{4}(-[0-9A-F]{4}){7}$ ]] || [ "$CODE1" = "$CODE2" ]; then
  echo "FAILED: 004 should print a fresh XXXX-XXXX claim code each run while unclaimed (got '$CODE1' and '$CODE2')"
  exit 1
fi
echo "ok: 004 ran twice and printed two different claim codes"
psql_db "$DB" -q -v code1="$CODE1" -v code2="$CODE2" -v legacy=1 -f "$V2_ASSERTIONS"
CODE3="$(run_004 "$DB")"
if [ -n "$CODE3" ]; then
  echo "FAILED: after the board is claimed, re-running 004 must not issue a new code (got '$CODE3')"
  exit 1
fi
echo "ok: re-running 004 after claim issues no new code and keeps data"
psql_db "$DB" -q -At -c "select count(*) from public.wishes" | grep -qx '[0-9]*'
expect_failure "003 refuses to run after 004" "Wish Board v2" psql_db "$DB" -q -f "$MIGRATION_003"
expect_failure "002 refuses to run after 004" "Wish Board v2" psql_db "$DB" -q -f "$MIGRATION_002"
drop_db "$DB"
echo "Scenario L passed."

echo "=== Scenario O: original live schema only (no 002/003), sample rows, then 004 twice ==="
DB=wishboard_v2_original
create_db "$DB"
prepare_mimic "$DB"
psql_db "$DB" -q -f "$FIXTURE_ORIGINAL" >/dev/null
psql_db "$DB" -q -c "insert into public.wishes (name, wish) values ('Alex', 'a kite'), ('Bea Rose', 'paints'), ('Cal', 'a book');
  update public.wishes set hidden = true where name = 'Cal';
  update public.wishes set received = true where name = 'Bea Rose';
  insert into public.grants (wish_id, granted_by, note) select id, 'Uncle Sam', 'I will wrap it' from public.wishes where name = 'Alex';
  update public.wishes set is_granted = true where name = 'Alex';
  insert into public.parent_settings (pin_hash) values ('legacy-hash');
  create schema test_data;
  create table test_data.snapshot as select w.id, w.name, w.age, w.wish, w.why, w.avatar, w.created_at, w.received, w.hidden, w.is_granted, g.granted_by, g.note, g.id as grant_id from public.wishes w left join public.grants g on g.wish_id = w.id;" >/dev/null
CODE1="$(run_004 "$DB")"
CODE2="$(run_004 "$DB")"
psql_db "$DB" -q -v code1="$CODE1" -v code2="$CODE2" -v legacy=1 -f "$V2_ASSERTIONS"
drop_db "$DB"
echo "Scenario O passed."

echo "=== Scenario F: fresh install from schema.sql, run twice ==="
DB=wishboard_v2_fresh
create_db "$DB"
prepare_mimic "$DB"
psql_db "$DB" -q -f "$SCHEMA" >/dev/null
OUT="$(psql_db "$DB" -q -At -f "$SCHEMA" 2>/dev/null | tail -n 1)"
if ! grep -q 'No existing board' <<<"$OUT"; then
  echo "FAILED: fresh install should not issue a claim code (got '$OUT')"
  exit 1
fi
psql_db "$DB" -q -v code1=none -v code2=none -v legacy=0 -f "$V2_ASSERTIONS"
drop_db "$DB"
echo "Scenario F passed."

echo "=== Scenario V1: legacy v1 RPCs still behave before 004 (original + 003) ==="
DB=wishboard_v1_regression
create_db "$DB"
prepare_mimic "$DB"
psql_db "$DB" -q -f "$FIXTURE_ORIGINAL" >/dev/null
psql_db "$DB" -q -f "$MIGRATION_003" >/dev/null
psql_db "$DB" -q -f "$V1_ASSERTIONS"
drop_db "$DB"
echo "Scenario V1 passed."

echo "=== Scenario E: claim by typing your own email in the SQL Editor ==="
DB=wishboard_v2_email
create_db "$DB"
prepare_mimic "$DB"
psql_db "$DB" -q -f "$FIXTURE_ORIGINAL" >/dev/null
psql_db "$DB" -q -c "insert into public.wishes (name, wish) values ('Alex', 'a kite');" >/dev/null
run_004 "$DB" >/dev/null
OUT="$(psql_db "$DB" -q -At -c "select public._assign_legacy_board_by_email('parent@example.test', 'Don');")"
grep -q 'Sign in on the site once' <<<"$OUT" || { echo "FAILED: unknown email should be refused: $OUT"; exit 1; }
psql_db "$DB" -q -c "insert into auth.users (id, email, is_anonymous) values ('00000000-0000-0000-0000-00000000000e', 'Parent@Example.test', false);" >/dev/null
OUT="$(psql_db "$DB" -q -At -c "select public._assign_legacy_board_by_email('parent@example.test', 'Don');")"
grep -q '^Done' <<<"$OUT" || { echo "FAILED: assign by email: $OUT"; exit 1; }
OUT="$(psql_db "$DB" -q -At -c "select public._assign_legacy_board_by_email('parent@example.test', 'Don');")"
grep -q 'already been claimed' <<<"$OUT" || { echo "FAILED: assign is single use: $OUT"; exit 1; }
OUT="$(psql_db "$DB" -q -At -c "select role from public.board_members m join public.boards b on b.id = m.board_id where b.legacy_key = 'carino-family-v1';")"
[ "$OUT" = "parent" ] || { echo "FAILED: parent membership missing: $OUT"; exit 1; }
CODE="$(run_004 "$DB")"
[ -z "$CODE" ] || { echo "FAILED: no claim code after email assignment"; exit 1; }
drop_db "$DB"
echo "Scenario E passed."

echo "=== Scenario A: owner dashboard (005 + 006) on top of the migrated v1 data, run twice ==="
DB=wishboard_v2_admin
create_db "$DB"
prepare_mimic "$DB"
psql_db "$DB" -q -f "$FIXTURE_WITH_002" >/dev/null
psql_db "$DB" -q -f "$MIGRATION_003" >/dev/null
psql_db "$DB" -q -f "$LEGACY_SEED" >/dev/null
expect_failure "005 refuses to run before 004" "Run 004" psql_db "$DB" -q -f "$MIGRATION_005"
expect_failure "006 refuses to run before 005" "Run 005" psql_db "$DB" -q -f "$MIGRATION_006"
run_004 "$DB" >/dev/null
expect_failure "006 still refuses after 004 only" "Run 005" psql_db "$DB" -q -f "$MIGRATION_006"
psql_db "$DB" -q -1 -f "$MIGRATION_005" >/dev/null 2>&1
OUT="$(psql_db "$DB" -q -At -f "$MIGRATION_005" 2>/dev/null | tail -n 1)"
grep -q 'grant_app_admin' <<<"$OUT" || { echo "FAILED: 005 should end with next-step text, got '$OUT'"; exit 1; }
echo "ok: 005 ran twice"
psql_db "$DB" -q -1 -f "$MIGRATION_006" >/dev/null 2>&1
OUT="$(psql_db "$DB" -q -At -f "$MIGRATION_006" 2>/dev/null | tail -n 1)"
grep -q 'Parents list installed' <<<"$OUT" || { echo "FAILED: 006 should end with next-step text, got '$OUT'"; exit 1; }
echo "ok: 006 ran twice"
psql_db "$DB" -q -f "$ADMIN_ASSERTIONS"
psql_db "$DB" -q -f "$MIGRATION_005" >/dev/null 2>&1
psql_db "$DB" -q -f "$MIGRATION_006" >/dev/null 2>&1
psql_db "$DB" -q -At -c "select count(*) from public.app_admins" | grep -qx 1
psql_db "$DB" -q -At -c "select to_regprocedure('public.admin_parents(integer,integer,text)') is not null" | grep -qx t
echo "ok: re-running 005 and 006 keeps the allowlist and the parents list"
drop_db "$DB"
echo "Scenario A passed."

echo "=== Scenario F2: fresh schema.sql also contains the dashboard and parents list ==="
DB=wishboard_v2_fresh_admin
create_db "$DB"
prepare_mimic "$DB"
psql_db "$DB" -q -f "$SCHEMA" >/dev/null
psql_db "$DB" -q -c "select public.grant_app_admin('x@example.test')" >/dev/null
psql_db "$DB" -q -f "$MIGRATION_005" >/dev/null 2>&1
psql_db "$DB" -q -f "$MIGRATION_006" >/dev/null 2>&1
psql_db "$DB" -q -At -c "select to_regprocedure('public.admin_stats()') is not null and to_regclass('public.app_admins') is not null and to_regprocedure('public.admin_parents(integer,integer,text)') is not null" | grep -qx t
drop_db "$DB"
echo "Scenario F2 passed."

echo "SQL tests passed."
