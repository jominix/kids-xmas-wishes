-- Shared helpers for the SQL assertion files. Throwaway database only.
set client_min_messages = warning;
create schema if not exists test_data;
grant usage on schema test_data to authenticated, anon;

create or replace function test_data.login(p_uid text, p_anon boolean)
returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_uid, 'role', 'authenticated', 'is_anonymous', p_anon)::text, false);
  execute 'set role authenticated';
end $$;

create or replace function test_data.logout()
returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', '', false);
end $$;

create or replace function test_data.as_anon()
returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', '{"role":"anon"}', false);
  execute 'set role anon';
end $$;

-- Runs p_sql and requires it to fail with a message matching p_pattern.
create or replace function test_data.expect_error(p_sql text, p_pattern text)
returns void language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if SQLERRM !~* p_pattern then
      raise exception 'expected error /%/ from [%], got: %', p_pattern, p_sql, SQLERRM;
    end if;
    return;
  end;
  raise exception 'expected error /%/ but [%] succeeded', p_pattern, p_sql;
end $$;

create or replace function test_data.check(p_ok boolean, p_what text)
returns void language plpgsql as $$
begin
  if p_ok is not true then
    raise exception 'FAILED: %', p_what;
  end if;
end $$;

grant execute on all functions in schema test_data to authenticated, anon;
grant select on all tables in schema test_data to authenticated, anon;
