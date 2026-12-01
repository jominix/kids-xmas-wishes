#!/usr/bin/env bash
# Apply schema.sql plus the parent edit/delete migration on a throwaway
# Postgres database and exercise the parent RPCs with SQL.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SCHEMA="$ROOT/supabase/schema.sql"
MIGRATION="$ROOT/supabase/migrations/002_parent_edit_delete.sql"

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

PSQL=(psql --no-psqlrc -v ON_ERROR_STOP=1 -X)
if [ -n "${DATABASE_URL:-}" ]; then
  PSQL+=("$DATABASE_URL")
fi

ADMIN_DB="${ADMIN_DATABASE_URL:-${DATABASE_URL:-postgres}}"
DB_NAME="${TEST_DATABASE_NAME:-wishboard_rpc_test}"

# Create a throwaway database when we can connect as a superuser/createdb role.
if [ -z "${SKIP_CREATE_DB:-}" ]; then
  drop_sql="SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${DB_NAME}' AND pid <> pg_backend_pid();"
  # Best-effort drop; ignore if the role cannot do it and TEST_DATABASE_NAME already exists.
  psql --no-psqlrc -X -v ON_ERROR_STOP=0 "$ADMIN_DB" -c "$drop_sql" >/dev/null 2>&1 || true
  psql --no-psqlrc -X -v ON_ERROR_STOP=0 "$ADMIN_DB" -c "DROP DATABASE IF EXISTS ${DB_NAME};" >/dev/null 2>&1 || true
  if psql --no-psqlrc -X -v ON_ERROR_STOP=1 "$ADMIN_DB" -c "CREATE DATABASE ${DB_NAME};" >/dev/null 2>&1; then
    if [ -n "${DATABASE_URL:-}" ]; then
      # Rewrite the path of DATABASE_URL to the throwaway database.
      export DATABASE_URL="$(python3 - << PY
from urllib.parse import urlparse, urlunparse
import os
u = urlparse(os.environ['DATABASE_URL'])
print(urlunparse(u._replace(path='/${DB_NAME}')))
PY
)"
      PSQL=(psql --no-psqlrc -v ON_ERROR_STOP=1 -X "$DATABASE_URL")
    else
      PSQL=(psql --no-psqlrc -v ON_ERROR_STOP=1 -X -d "$DB_NAME")
    fi
    echo "Using throwaway database ${DB_NAME}"
  else
    echo "Could not create ${DB_NAME}; running against the current database."
  fi
fi

# Minimal stand-ins so schema.sql can run outside a full Supabase project.
"${PSQL[@]}" << 'SQL'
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
SQL

echo "Applying schema.sql..."
"${PSQL[@]}" -f "$SCHEMA"
echo "Re-applying 002_parent_edit_delete.sql (idempotency check)..."
"${PSQL[@]}" -f "$MIGRATION"
"${PSQL[@]}" -f "$MIGRATION"

echo "Running RPC assertions..."
"${PSQL[@]}" << 'SQL'
do $$
declare
  v_token uuid;
  v_bad uuid := gen_random_uuid();
  v_wish public.wishes;
  v_updated public.wishes;
  v_grant uuid;
  v_count integer;
  v_grants integer;
begin
  -- Set a PIN only on this throwaway database, never on the live project.
  v_token := public.set_parent_pin('2468');

  v_wish := public.add_wish('Alex', 8, 'a paper kite', 'to fly in the park', '⭐');
  perform public.add_wish('Bea', 7, 'paints', '', '🎀');
  v_grant := public.grant_wish(v_wish.id, 'Sam', 'I will wrap it');

  begin
    perform public.parent_update_wish(v_bad, v_wish.id, 'Alex', 8, 'a red kite', '', '⭐');
    raise exception 'expected wrong token to be rejected';
  exception
    when others then
      if SQLERRM not like 'Parent mode is locked%' then
        raise;
      end if;
  end;

  begin
    perform public.parent_update_wish(v_token, v_wish.id, '', 8, 'a red kite', '', '⭐');
    raise exception 'expected empty name to be rejected';
  exception
    when others then
      if SQLERRM not like 'Please add a first name or nickname.%' then
        raise;
      end if;
  end;

  begin
    perform public.parent_update_wish(v_token, v_wish.id, 'Alex the Great King', 8, 'a red kite', '', '⭐');
    raise exception 'expected long name to be rejected';
  exception
    when others then
      if SQLERRM not like 'Please use a first name or nickname only%' then
        raise;
      end if;
  end;

  begin
    perform public.parent_update_wish(v_token, v_wish.id, 'Alex', 99, 'a red kite', '', '⭐');
    raise exception 'expected bad age to be rejected';
  exception
    when others then
      if SQLERRM not like 'Age, if you add one%' then
        raise;
      end if;
  end;

  v_updated := public.parent_update_wish(v_token, v_wish.id, 'Alexa', 9, 'a red kite', 'I lost the last one', '🦌');
  if v_updated.name <> 'Alexa' or v_updated.age <> 9 or v_updated.wish <> 'a red kite'
     or v_updated.why <> 'I lost the last one' or v_updated.avatar <> '🦌' then
    raise exception 'update did not persist the new fields: %', v_updated;
  end if;
  if v_updated.is_granted is not true then
    raise exception 'editing a granted wish should keep the grant';
  end if;

  -- Hide already existed; confirm it still works.
  perform public.parent_hide_wish(v_token, v_wish.id, true);
  if not (select hidden from public.wishes where id = v_wish.id) then
    raise exception 'hide did not set hidden = true';
  end if;
  perform public.parent_hide_wish(v_token, v_wish.id, false);

  perform public.parent_delete_wish(v_token, v_wish.id);
  if exists (select 1 from public.wishes where id = v_wish.id) then
    raise exception 'delete left the wish in place';
  end if;
  if exists (select 1 from public.grants where wish_id = v_wish.id) then
    raise exception 'delete left a grants row behind';
  end if;

  begin
    perform public.parent_delete_wish(v_token, v_wish.id);
    raise exception 'expected missing wish delete to fail';
  exception
    when others then
      if SQLERRM not like 'That wish could not be found.%' then
        raise;
      end if;
  end;

  v_count := public.parent_clear_wishes(v_token);
  if v_count < 1 then
    raise exception 'clear should remove remaining wishes, got %', v_count;
  end if;
  if exists (select 1 from public.wishes) then
    raise exception 'clear left wishes behind';
  end if;
  select count(*) into v_grants from public.grants;
  if v_grants <> 0 then
    raise exception 'clear left grants behind';
  end if;

  raise notice 'RPC tests passed';
end $$;
SQL

echo "SQL RPC tests passed."
