-- Wish Board v2 RLS and RPC assertions. Throwaway database only.
-- Expects psql variables: code1 (first claim code), code2 (second), legacy (1 if
-- migrated from v1 data, else 0).
\set ON_ERROR_STOP 1
\o /dev/null
select set_config('test.code1', :'code1', false);
select set_config('test.code2', :'code2', false);
select set_config('test.legacy', :'legacy', false);

\o
set client_min_messages = warning;
create schema if not exists test_data;
grant usage on schema test_data to authenticated, anon;

-- Test users (auth.users is a stub of Supabase's table).
insert into auth.users (id, email, is_anonymous) values
  ('00000000-0000-0000-0000-0000000000d0', 'parent-one@example.test', false),
  ('00000000-0000-0000-0000-0000000000a1', null, true),
  ('00000000-0000-0000-0000-0000000000a2', null, true),
  ('00000000-0000-0000-0000-0000000000a3', null, true),
  ('00000000-0000-0000-0000-0000000000a4', null, true),
  ('00000000-0000-0000-0000-0000000000a5', null, true),
  ('00000000-0000-0000-0000-0000000000a6', null, true),
  ('00000000-0000-0000-0000-0000000000a7', null, true),
  ('00000000-0000-0000-0000-0000000000a8', null, true),
  ('00000000-0000-0000-0000-0000000000b0', 'parent-two@example.test', false)
on conflict (id) do nothing;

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

do $$
declare
  DON constant text := '00000000-0000-0000-0000-0000000000d0';
  KID constant text := '00000000-0000-0000-0000-0000000000a1';
  GIVER constant text := '00000000-0000-0000-0000-0000000000a2';
  STRANGER constant text := '00000000-0000-0000-0000-0000000000a3';
  R1 constant text := '00000000-0000-0000-0000-0000000000a4';
  R2 constant text := '00000000-0000-0000-0000-0000000000a5';
  R3 constant text := '00000000-0000-0000-0000-0000000000a6';
  SPAMMER constant text := '00000000-0000-0000-0000-0000000000a7';
  KID2 constant text := '00000000-0000-0000-0000-0000000000a8';
  P2 constant text := '00000000-0000-0000-0000-0000000000b0';
  v_legacy boolean := current_setting('test.legacy') = '1';
  v_board uuid;
  v_board2 uuid;
  v_res json;
  v_code text;
  v_old_code text;
  v_wish uuid;
  v_wish2 uuid;
  v_p2wish uuid;
  v_n integer;
  v_i integer;
  v_snap integer;
begin
  perform test_data.logout();

  -- ---------------- structure ----------------
  perform test_data.check(
    (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace where e.extname = 'pgcrypto') = 'extensions',
    'pgcrypto lives in extensions');
  perform test_data.check(not exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity), 'RLS on every public table');
  perform test_data.check(not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prosecdef
      and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c = 'search_path=""')),
    'every security definer function pins search_path to empty');
  perform test_data.check(to_regprocedure('public.list_wishes()') is null, 'legacy list_wishes dropped');
  perform test_data.check(to_regprocedure('public.set_parent_pin(text)') is null, 'legacy set_parent_pin dropped');
  perform test_data.check(to_regprocedure('public.unlock_parent(text)') is null, 'legacy unlock_parent dropped');
  perform test_data.check(not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like '\_%' escape '\'
      and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))),
    'internal _functions are not callable by anon or authenticated');
  perform test_data.check(not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and column_name ~* '(surname|last_name|school|address|location|email)'),
    'no surname, school, location or email columns');
  perform test_data.check(public.wishboard_version() = 2, 'version 2');

  -- ---------------- migrated data ----------------
  select id into v_board from public.boards where legacy_key = 'carino-family-v1';
  if v_legacy then
    perform test_data.check(v_board is not null, 'Carino Family board created');
    perform test_data.check((select name from public.boards where id = v_board) = 'Carino Family', 'board name');
    perform test_data.check((select count(*) from public.boards where legacy_key = 'carino-family-v1') = 1, 'one legacy board after re-runs');
    select count(*) into v_snap from test_data.snapshot;
    perform test_data.check(v_snap = 3, 'seed made 3 wishes');
    perform test_data.check((select count(*) from public.wishes) = v_snap, 'wish count preserved');
    perform test_data.check(not exists (select 1 from public.wishes where board_id is distinct from v_board), 'all wishes on Carino board');
    perform test_data.check(not exists (select 1 from public.grants where board_id is distinct from v_board), 'all grants on Carino board');
    perform test_data.check(not exists (
      select s.id, s.name, s.age, s.wish, s.why, s.avatar, s.created_at, s.received, s.hidden, s.is_granted, s.granted_by, s.note
      from test_data.snapshot s
      except
      select w.id, w.name, w.age, w.wish, w.why, w.avatar, w.created_at, w.received, w.hidden, w.is_granted, g.granted_by, g.note
      from public.wishes w left join public.grants g on g.wish_id = w.id), 'every wish and grant field intact');
    perform test_data.check((select count(*) from public.parent_settings) = 1, 'old PIN row kept, not deleted');
    perform test_data.check(not exists (select 1 from public.board_members where board_id = v_board), 'board unclaimed before claim');
    perform test_data.check(exists (select 1 from public.board_secrets where board_id = v_board), 'legacy board has a share code');
    perform test_data.check(not exists (select 1 from public.board_claims where code_hash ~* current_setting('test.code2')), 'claim code stored hashed, not raw');
  else
    perform test_data.check(v_board is null, 'fresh install has no legacy board');
  end if;

  -- ---------------- claim (single use) ----------------
  if v_legacy then
    perform test_data.login(KID, true);
    perform test_data.expect_error(format('select public.claim_board(%L, %L)', current_setting('test.code2'), 'Don'), 'sign in with your email');
    perform test_data.login(DON, false);
    v_res := public.claim_board(current_setting('test.code1'), 'Don');
    perform test_data.check((v_res->>'ok')::boolean = false, 'old claim code (from first run) no longer works');
    v_res := public.claim_board(current_setting('test.code2'), 'Don');
    perform test_data.check((v_res->>'ok')::boolean and v_res->>'role' = 'parent', 'claim with latest code works: ' || v_res::text);
    perform test_data.login(P2, false);
    v_res := public.claim_board(current_setting('test.code2'), 'Pat');
    perform test_data.check((v_res->>'ok')::boolean = false, 'claim code is single use');
    perform test_data.check(not public.is_board_member(v_board), 'second claimer did not join');
  else
    perform test_data.login(DON, false);
    v_res := public.create_board('Carino Family', 'Don');
    v_board := (v_res->>'board_id')::uuid;
    perform public.board_add_wish(v_board, 'Alex', 8, 'a paper kite', '', '⭐');
    perform public.board_add_wish(v_board, 'Bea Rose', 7, 'paints', '', '🎀');
    v_wish := public.board_add_wish(v_board, 'Cal', null, 'a secret book', '', '🦊');
    perform public.board_set_hidden(v_wish, true);
  end if;

  -- ---------------- parent view ----------------
  perform test_data.login(DON, false);
  perform test_data.check((select count(*) from public.board_wishes(v_board)) = 3, 'parent sees all 3 wishes incl hidden');
  if v_legacy then
    perform test_data.check((select granted_by from public.board_wishes(v_board) where name = 'Alex') = 'Uncle Sam', 'parent sees giver name');
  end if;
  perform test_data.check((select count(*) from public.my_boards()) = 1, 'my_boards lists the board');
  perform test_data.login(DON, true);
  perform test_data.expect_error('select public.create_board(''Anon board'', ''Kid'')', 'sign in with your email');
  perform test_data.login(DON, false);
  perform test_data.expect_error(format('select public.board_remove_member(%L, %L)', v_board, DON), 'at least one parent');

  -- ---------------- joining ----------------
  v_code := public.board_get_share_code(v_board);
  perform test_data.check(char_length(v_code) = 22 and v_code ~ '^[A-Za-z0-9_-]+$', 'share code is 22 url-safe chars (128-bit)');

  perform test_data.login(KID, true);
  perform test_data.check((select count(*) from public.board_wishes(v_board)) = 0, 'non-member sees nothing before joining');
  perform test_data.expect_error(format('select public.join_board(%L, %L, %L)', v_code, 'kid', 'Mia Smith Jones'), 'first name');
  perform test_data.expect_error(format('select public.join_board(%L, %L, %L)', v_code, 'parent', 'Mia'), 'kid or giver');
  v_res := public.join_board(v_code, 'kid', 'Mia');
  perform test_data.check((v_res->>'ok')::boolean and v_res->>'role' = 'kid', 'kid joins: ' || v_res::text);
  v_res := public.join_board(v_code, 'giver', 'Mia');
  perform test_data.check(v_res->>'role' = 'kid', 'existing member keeps role on re-join');
  perform test_data.expect_error(format('select public.board_get_share_code(%L)', v_board), 'do not have access');

  perform test_data.login(GIVER, true);
  v_res := public.join_board(v_code, 'giver', 'Aunty');
  perform test_data.check((v_res->>'ok')::boolean and v_res->>'role' = 'giver', 'giver joins');

  -- ---------------- kid view: no giver names, no hidden ----------------
  perform test_data.login(KID, true);
  perform test_data.check((select count(*) from public.board_wishes(v_board)) = 2, 'kid sees 2 visible wishes, not the hidden one');
  perform test_data.check(not exists (select 1 from public.board_wishes(v_board) where granted_by is not null or grant_note is not null), 'kid sees no giver names');
  perform test_data.check((select count(*) from public.grants) = 0, 'kid cannot select grants table');
  perform test_data.check((select count(*) from public.board_members) = 1, 'kid sees only own membership row');
  perform test_data.check((select count(*) from public.reports) = 0, 'kid cannot see reports');
  v_wish := public.board_add_wish(v_board, 'Mia', 6, 'a puppy plush', 'so cuddly', '🐻');
  perform test_data.expect_error(format('select public.board_grant_wish(%L, %L, %L)', v_wish, 'Mia', ''), 'do not have access');
  perform test_data.expect_error(format('select public.board_delete_wish(%L)', v_wish), 'do not have access');
  perform test_data.expect_error(format('select public.board_set_public(%L, true)', v_wish), 'do not have access');
  perform test_data.expect_error(format('select public.board_add_wish(%L, %L, 6, %L, %L, %L)', v_board, 'Mia', 'a sh1t toy', '', '🐻'), 'kind and festive');
  perform test_data.expect_error('insert into public.wishes (board_id, name, wish) values (' || quote_literal(v_board) || ', ''X'', ''y'')', 'permission denied');
  perform test_data.expect_error('update public.wishes set wish = ''hacked''', 'permission denied');

  -- ---------------- giver ----------------
  perform test_data.login(GIVER, true);
  perform test_data.expect_error(format('select public.board_add_wish(%L, %L, 6, %L, %L, %L)', v_board, 'Aunty', 'a car', '', '🐻'), 'do not have access');
  perform test_data.expect_error(format('select public.board_grant_wish(%L, %L, %L)', v_wish, 'Aunty', 'call 0412 345 678'), 'links, emails, and phone');
  perform public.board_grant_wish(v_wish, 'Aunty Jo', 'wrapped and ready');
  perform test_data.check((select granted_by from public.board_wishes(v_board) where id = v_wish) = 'Aunty Jo', 'giver sees own grant');
  perform test_data.check((select grant_mine from public.board_wishes(v_board) where id = v_wish), 'grant_mine true for giver');
  perform test_data.expect_error(format('select public.board_grant_wish(%L, %L, %L)', v_wish, 'Aunty', ''), 'already being granted');

  perform test_data.login(KID, true);
  perform test_data.check((select is_granted and granted_by is null from public.board_wishes(v_board) where id = v_wish), 'kid sees granted flag but not giver name');
  perform test_data.expect_error(format('select public.board_undo_grant(%L)', v_wish), 'Only the person who granted');
  perform test_data.login(GIVER, true);
  perform public.board_undo_grant(v_wish);
  perform test_data.check(not (select is_granted from public.wishes where id = v_wish), 'giver can undo own grant');
  perform public.board_grant_wish(v_wish, 'Aunty Jo', '');

  -- ---------------- cross-family isolation ----------------
  perform test_data.login(P2, false);
  v_res := public.create_board('Other Family', 'Pat');
  v_board2 := (v_res->>'board_id')::uuid;
  perform test_data.check(char_length(v_res->>'share_code') = 22, 'create_board returns share code');
  v_p2wish := public.board_add_wish(v_board2, 'Zed', 9, 'a drum', '', '🔔');
  perform test_data.check((select count(*) from public.wishes) = 1, 'other parent sees only own wishes in table');
  perform test_data.check((select count(*) from public.grants) = 0, 'other parent sees no Carino grants');
  perform test_data.check((select count(*) from public.board_wishes(v_board)) = 0, 'other parent cannot read Carino board');
  perform test_data.check((select count(*) from public.boards) = 1, 'other parent sees only own board');
  perform test_data.check((select count(*) from public.board_members) = 1, 'other parent sees only own members');
  perform test_data.expect_error(format('select public.board_delete_wish(%L)', v_wish), 'do not have access');
  perform test_data.expect_error(format('select public.board_update_wish(%L, %L, 6, %L, %L, %L)', v_wish, 'Mia', 'x', '', '🐻'), 'do not have access');
  perform test_data.expect_error(format('select public.board_get_share_code(%L)', v_board), 'do not have access');
  perform test_data.expect_error(format('select public.board_rotate_share_code(%L)', v_board), 'do not have access');
  perform test_data.expect_error(format('select public.board_clear_wishes(%L)', v_board), 'do not have access');

  perform test_data.login(DON, false);
  perform test_data.check(not exists (select 1 from public.wishes where id = v_p2wish), 'Don cannot see the other family');
  perform test_data.expect_error(format('select public.board_delete_wish(%L)', v_p2wish), 'do not have access');
  perform test_data.check((select granted_by from public.board_wishes(v_board) where id = v_wish) = 'Aunty Jo', 'parent sees giver names');

  -- ---------------- members ----------------
  perform test_data.check((select count(*) from public.board_members_list(v_board)) = 3, 'parent sees 3 members');
  perform test_data.expect_error(format('select public.board_set_member_role(%L, %L, %L)', v_board, KID, 'parent'), 'email can be a parent');
  perform public.board_set_member_role(v_board, KID::uuid, 'giver');
  perform public.board_set_member_role(v_board, KID::uuid, 'kid');

  -- ---------------- rotate share code ----------------
  v_old_code := v_code;
  v_code := public.board_rotate_share_code(v_board);
  perform test_data.check(v_code <> v_old_code, 'rotation makes a new code');
  perform test_data.login(STRANGER, true);
  v_res := public.join_board(v_old_code, 'giver', 'Bob');
  perform test_data.check((v_res->>'ok')::boolean = false, 'old code stops working after rotation');
  perform test_data.check(not public.is_board_member(v_board), 'stranger not a member');
  v_res := public.join_board(v_code, 'giver', 'Bob');
  perform test_data.check((v_res->>'ok')::boolean, 'new code works');
  perform test_data.login(DON, false);
  perform public.board_remove_member(v_board, STRANGER::uuid);
  perform test_data.login(STRANGER, true);
  perform test_data.check((select count(*) from public.board_wishes(v_board)) = 0, 'removed member loses access');

  -- ---------------- public community board ----------------
  perform test_data.login(DON, false);
  select id into v_wish2 from public.wishes where board_id = v_board and name = 'Bea Rose';
  perform public.board_set_public(v_wish2, true);
  perform public.board_set_public(v_wish, true);
  perform test_data.check((select public_status from public.wishes where id = v_wish2) = 'pending', 'shared wish starts pending');
  perform test_data.as_anon();
  perform test_data.check((select count(*) from public.public_wishes()) = 0, 'pending wishes not public');
  perform test_data.expect_error('select count(*) from public.wishes', 'permission denied');
  perform test_data.expect_error(format('select * from public.board_wishes(%L)', v_board), 'permission denied');
  perform test_data.expect_error(format('select public.join_board(%L, %L, %L)', v_code, 'kid', 'Al'), 'permission denied');
  perform test_data.login(DON, false);
  perform public.board_review_public(v_wish2, true);
  perform public.board_review_public(v_wish, true);
  perform public.board_set_hidden(v_wish, true);
  perform test_data.as_anon();
  perform test_data.check((select count(*) from public.public_wishes()) = 1, 'only approved and not hidden wishes are public');
  perform test_data.check((select first_name from public.public_wishes()) = 'Bea', 'public shows first name only');
  perform test_data.check((select count(*) from information_schema.routines r
     join information_schema.parameters p on p.specific_name = r.specific_name
     where r.routine_schema = 'public' and r.routine_name = 'public_wishes' and p.parameter_mode = 'OUT') = 3,
     'public_wishes returns exactly id, first_name, wish');
  perform test_data.login(DON, false);
  perform public.board_set_hidden(v_wish, false);
  perform public.board_update_wish(v_wish, 'Mia', 6, 'a bigger puppy plush', '', '🐻');
  perform test_data.check((select public_status from public.wishes where id = v_wish) = 'pending', 'editing an approved wish sends it back to pending');

  -- ---------------- reports ----------------
  perform test_data.login(R1, true);
  v_res := public.report_public_wish(v_wish2, 'not a real wish');
  perform test_data.check((v_res->>'ok')::boolean, 'report accepted');
  v_res := public.report_public_wish(v_wish2, 'again');
  perform test_data.check((select count(*) from public.reports) = 0, 'reporter cannot read reports');
  perform test_data.login(R2, true);
  perform public.report_public_wish(v_wish2, '');
  perform test_data.as_anon();
  perform test_data.check((select count(*) from public.public_wishes()) = 1, 'two reports do not hide yet');
  perform test_data.login(R3, true);
  perform public.report_public_wish(v_wish2, '');
  perform test_data.as_anon();
  perform test_data.check((select count(*) from public.public_wishes()) = 0, 'three reports auto-hide the wish');
  perform test_data.login(DON, false);
  perform test_data.check((select count(*) from public.board_reports(v_board) where resolved_at is null) = 3, 'parent sees 3 open reports (duplicate ignored)');
  perform test_data.check((select public_status from public.wishes where id = v_wish2) = 'flagged', 'wish flagged');
  perform public.board_review_public(v_wish2, true);
  perform test_data.check((select count(*) from public.board_reports(v_board) where resolved_at is null) = 0, 'review resolves reports');
  perform test_data.as_anon();
  perform test_data.check((select count(*) from public.public_wishes()) = 1, 're-approved wish is public again');
  perform test_data.login(P2, false);
  perform test_data.check((select count(*) from public.board_reports(v_board)) = 0, 'other parent cannot see Carino reports');

  -- ---------------- rate limits ----------------
  perform test_data.login(SPAMMER, true);
  for v_i in 1..10 loop
    v_res := public.join_board('not-a-real-code-' || v_i, 'kid', 'Spam');
    perform test_data.check((v_res->>'ok')::boolean = false, 'bad code rejected');
  end loop;
  perform test_data.expect_error(format('select public.join_board(%L, %L, %L)', v_code, 'kid', 'Spam'), 'Slow down');

  perform test_data.login(R1, true);
  for v_i in 1..3 loop
    perform public.report_public_wish(gen_random_uuid(), '');
  end loop;
  perform test_data.expect_error(format('select public.report_public_wish(%L, %L)', gen_random_uuid(), ''), 'Slow down');

  perform test_data.login(KID2, true);
  perform public.join_board(v_code, 'kid', 'Ollie');
  for v_i in 1..8 loop
    perform public.board_add_wish(v_board, 'Ollie', 5, 'toy number ' || v_i, '', '🎁');
  end loop;
  perform test_data.expect_error(format('select public.board_add_wish(%L, %L, 5, %L, %L, %L)', v_board, 'Ollie', 'one more', '', '🎁'), 'Slow down');

  perform test_data.login(GIVER, true);
  -- GIVER made 2 successful grants in this window (failed calls roll back and do not count).
  v_n := 0;
  for v_wish2 in select id from public.wishes where board_id = v_board and name = 'Ollie' order by created_at loop
    begin
      perform public.board_grant_wish(v_wish2, 'Aunty Jo', '');
      v_n := v_n + 1;
    exception when others then
      if SQLERRM !~ 'Slow down' then raise; end if;
      exit;
    end;
  end loop;
  perform test_data.check(v_n = 6, 'grant rate limit fires after 8 in 2 minutes, got ' || v_n);

  perform test_data.login(P2, false);
  for v_i in 1..4 loop
    perform public.create_board('Board ' || v_i, 'Pat');
  end loop;
  perform test_data.expect_error('select public.create_board(''Board 6'', ''Pat'')', 'Slow down');

  -- ---------------- clear stays inside one board ----------------
  perform test_data.login(DON, false);
  v_n := public.board_clear_wishes(v_board);
  perform test_data.check(v_n >= 3, 'clear removed Carino wishes');
  perform test_data.logout();
  perform test_data.check(exists (select 1 from public.wishes where id = v_p2wish), 'clear did not touch the other family');
  perform test_data.check(not exists (select 1 from public.grants where board_id = v_board), 'clear removed Carino grants');

  raise warning 'v2 assertions passed (legacy=%)', v_legacy;
end $$;
