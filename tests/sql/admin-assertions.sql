-- Owner dashboard (005) and parents list (006) assertions. Throwaway database only.
-- Run after 004, 005 and 006, on a database that holds the legacy sample data
-- (3 wishes: one hidden, one received, one granted by 'Uncle Sam').
\set ON_ERROR_STOP 1
\ir helpers.sql

insert into auth.users (id, email, is_anonymous, last_sign_in_at) values
  ('00000000-0000-0000-0000-00000000ad01', 'Owner@Example.test', false, '2026-12-04 08:00:00+11'),
  ('00000000-0000-0000-0000-00000000ad02', 'pat@example.test', false, '2026-12-01 09:00:00+11'),
  ('00000000-0000-0000-0000-00000000ad03', null, true, null),
  ('00000000-0000-0000-0000-00000000ad04', null, true, null),
  ('00000000-0000-0000-0000-00000000ad05', null, true, null),
  ('00000000-0000-0000-0000-00000000ad06', null, true, null),
  ('00000000-0000-0000-0000-00000000ad07', null, true, null),
  ('00000000-0000-0000-0000-00000000ad08', null, true, null)
on conflict (id) do nothing;

-- Carino board belongs to the owner (the assign helper is SQL Editor only).
select public._assign_legacy_board_by_email('owner@example.test', 'Owner') \g /dev/null

do $$
declare
  OWNER constant text := '00000000-0000-0000-0000-00000000ad01';
  PAT constant text := '00000000-0000-0000-0000-00000000ad02';
  KID constant text := '00000000-0000-0000-0000-00000000ad03';
  GIVER constant text := '00000000-0000-0000-0000-00000000ad04';
  R1 constant text := '00000000-0000-0000-0000-00000000ad05';
  R2 constant text := '00000000-0000-0000-0000-00000000ad06';
  R3 constant text := '00000000-0000-0000-0000-00000000ad07';
  v_board uuid;
  v_code text;
  v_zed uuid;
  v_yan uuid;
  v_res json;
  v_stats json;
  v_everything text;
  v_n integer;
  v_text text;
  r record;
begin
  perform test_data.logout();

  -- ---------------- structure ----------------
  perform test_data.check((select relrowsecurity from pg_class where oid = 'public.app_admins'::regclass), 'RLS on app_admins');
  perform test_data.check((select relrowsecurity from pg_class where oid = 'public.admin_audit'::regclass), 'RLS on admin_audit');
  perform test_data.check((select count(*) from pg_policies where tablename in ('app_admins', 'admin_audit')) = 0, 'no client policies on admin tables');
  perform test_data.check(not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prosecdef
      and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c = 'search_path=""')),
    'every security definer function pins search_path to empty');
  perform test_data.check(not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('grant_app_admin', 'revoke_app_admin')
      and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))),
    'grant/revoke_app_admin not executable by clients');
  perform test_data.check(not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'admin\_%' escape '\' and has_function_privilege('anon', p.oid, 'execute')),
    'anon cannot execute any admin_ function');
  perform test_data.check(not exists (
    select 1 from information_schema.table_privileges
    where table_schema = 'public' and table_name in ('app_admins', 'admin_audit') and grantee in ('anon', 'authenticated', 'PUBLIC')),
    'no client grants on admin tables');

  -- ---------------- build some data ----------------
  select id into v_board from public.boards where legacy_key = 'carino-family-v1';
  perform test_data.login(PAT, false);
  v_res := public.create_board('Other Family', 'Pat');
  v_code := v_res->>'share_code';
  v_zed := public.board_add_wish((v_res->>'board_id')::uuid, 'Zed Zee', 9, 'a drum', '', '🔔');
  perform test_data.login(KID, true);
  perform public.join_board(v_code, 'kid', 'Kay');
  v_yan := public.board_add_wish((v_res->>'board_id')::uuid, 'Yan', 7, 'a 100% real telescope', '', '⭐');
  perform test_data.login(GIVER, true);
  perform public.join_board(v_code, 'giver', 'Aunty');
  perform public.board_grant_wish(v_zed, 'Aunty Jo', 'secret note xyz');
  perform test_data.login(PAT, false);
  perform public.board_set_public(v_zed, true);
  perform public.board_review_public(v_zed, true);
  perform test_data.login(R1, true);
  perform public.report_public_wish(v_zed, 'bad');
  perform test_data.login(R2, true);
  perform public.report_public_wish(v_zed, 'bad');
  perform test_data.login(R3, true);
  perform public.report_public_wish(v_zed, 'bad');
  perform test_data.logout();
  perform test_data.check((select public_status from public.wishes where id = v_zed) = 'flagged', 'setup: wish flagged by 3 reports');

  -- ---------------- everyone is denied before any grant ----------------
  perform test_data.as_anon();
  perform test_data.expect_error('select public.admin_stats()', 'permission denied');
  perform test_data.expect_error('select * from public.admin_boards()', 'permission denied');
  perform test_data.expect_error('select * from public.admin_wishes()', 'permission denied');
  perform test_data.expect_error('select * from public.admin_parents()', 'permission denied');
  perform test_data.expect_error('select public.is_app_admin()', 'permission denied');
  perform test_data.expect_error('select count(*) from public.app_admins', 'permission denied');

  foreach v_text in array array[PAT, KID, OWNER] loop
    perform test_data.login(v_text, v_text = KID);
    perform test_data.check(public.is_app_admin() = false, 'is_app_admin false for non-admin ' || v_text);
    perform test_data.expect_error('select public.admin_stats()', 'Not authorised');
    perform test_data.expect_error('select * from public.admin_boards()', 'Not authorised');
    perform test_data.expect_error('select * from public.admin_wishes()', 'Not authorised');
    perform test_data.expect_error('select * from public.admin_parents()', 'Not authorised');
    perform test_data.expect_error(format('select public.admin_set_wish_hidden(%L, true)', v_zed), 'Not authorised');
    perform test_data.expect_error(format('select public.admin_clear_reports(%L)', v_zed), 'Not authorised');
    perform test_data.expect_error('select public.grant_app_admin(''pat@example.test'')', 'permission denied');
    perform test_data.expect_error('select public.revoke_app_admin(''pat@example.test'')', 'permission denied');
    perform test_data.expect_error('select public._require_admin()', 'permission denied');
    perform test_data.expect_error('select count(*) from public.app_admins', 'permission denied');
    perform test_data.expect_error('insert into public.app_admins (user_id) values (auth.uid())', 'permission denied');
    perform test_data.expect_error('select count(*) from public.admin_audit', 'permission denied');
  end loop;
  perform test_data.as_anon();
  perform test_data.expect_error('select public.grant_app_admin(''pat@example.test'')', 'permission denied');
  perform test_data.logout();
  perform test_data.check((select count(*) from public.app_admins) = 0, 'nobody became admin through the client');

  -- ---------------- SQL Editor helper ----------------
  perform test_data.check(public.grant_app_admin('') like 'Please type%', 'empty email rejected');
  perform test_data.check(public.grant_app_admin('nobody@example.test') like 'No signed-in user%', 'unknown email reported');
  perform test_data.check((select count(*) from public.app_admins) = 0, 'unknown email added nobody');
  perform test_data.check(public.grant_app_admin(' OWNER@example.test ') like 'Done%', 'grant works, case and spaces ignored');
  perform test_data.check(public.grant_app_admin('owner@example.test') like 'That account was already%', 'grant is idempotent');
  perform test_data.check((select count(*) from public.app_admins) = 1, 'exactly one admin');

  -- ---------------- admin sees correct counts ----------------
  perform test_data.login(OWNER, false);
  perform test_data.check(public.is_app_admin(), 'is_app_admin true for the admin');
  perform test_data.login(PAT, false);
  perform test_data.check(public.is_app_admin() = false, 'other users stay non-admin');
  perform test_data.expect_error('select public.admin_stats()', 'Not authorised');
  perform test_data.login(OWNER, false);

  v_stats := public.admin_stats();
  perform test_data.check((v_stats->>'total_users')::int = 8, 'total users 8, got ' || (v_stats->>'total_users'));
  perform test_data.check((v_stats->>'parents_with_email')::int = 2, 'parents with email 2');
  perform test_data.check((v_stats->>'anonymous_users')::int = 6, 'anonymous users 6');
  perform test_data.check((v_stats->>'boards')::int = 2, 'boards 2');
  perform test_data.check((v_stats->>'members_parent')::int = 2 and (v_stats->>'members_kid')::int = 1 and (v_stats->>'members_giver')::int = 1, 'member totals by role');
  perform test_data.check((v_stats->>'wishes')::int = 5, 'wishes 5, got ' || (v_stats->>'wishes'));
  perform test_data.check((v_stats->>'wishes_granted')::int = 2, 'granted 2');
  perform test_data.check((v_stats->>'wishes_received')::int = 1, 'received 1');
  perform test_data.check((v_stats->>'wishes_hidden')::int = 1, 'hidden 1');
  perform test_data.check((v_stats->>'community_flagged')::int = 1 and (v_stats->>'community_approved')::int = 0 and (v_stats->>'community_pending')::int = 0, 'community counts');
  perform test_data.check((v_stats->>'open_reports')::int = 3, 'open reports 3');

  perform test_data.check((select count(*) from public.admin_boards()) = 2, 'two boards listed');
  select * into r from public.admin_boards() where name = 'Carino Family';
  perform test_data.check(r.parents = 1 and r.kids = 0 and r.givers = 0 and r.wishes = 3 and r.granted = 1
    and r.is_migrated and r.claimed and r.open_reports = 0 and r.total_count = 2, 'Carino row correct');
  perform test_data.check(r.parents_masked = array['O***@Example.test'], 'owner email masked: ' || r.parents_masked::text);
  select * into r from public.admin_boards() where name = 'Other Family';
  perform test_data.check(r.parents = 1 and r.kids = 1 and r.givers = 1 and r.wishes = 2 and r.granted = 1
    and not r.is_migrated and r.claimed and r.open_reports = 3, 'Other Family row correct');
  perform test_data.check(r.parents_masked = array['p***@example.test'], 'other parent masked');
  perform test_data.check((select count(*) from public.admin_boards(1, 0)) = 1 and (select count(*) from public.admin_boards(1, 1)) = 1
    and (select count(*) from public.admin_boards(1, 2)) = 0, 'boards paginate');
  perform test_data.check((select count(*) from public.admin_boards(50, 0, 'other')) = 1, 'boards search');
  perform test_data.check((select count(*) from public.admin_boards(50, 0, '%')) = 0, 'boards search escapes wildcards');

  -- ---------------- parents list (full emails, admin only) ----------------
  perform test_data.check((select count(*) from public.admin_parents()) = 2, 'two email users listed');
  select * into r from public.admin_parents() where email = 'pat@example.test';
  perform test_data.check(r.email = 'pat@example.test', 'full pat email is returned to the admin');
  perform test_data.check(r.display_name = 'Pat', 'pat display name');
  perform test_data.check(r.boards @> '[{"board_name":"Other Family","role":"parent"}]'::jsonb
    and jsonb_array_length(r.boards) = 1, 'pat board role');
  perform test_data.check(r.last_sign_in_at is not null and r.first_seen_at is not null, 'pat first-seen and last sign-in present');
  select * into r from public.admin_parents() where email = 'Owner@Example.test';
  perform test_data.check(r.display_name = 'Owner'
    and r.boards @> '[{"board_name":"Carino Family","role":"parent"}]'::jsonb, 'owner row and board role');
  perform test_data.check((select email from public.admin_parents() limit 1) = 'Owner@Example.test', 'parents ordered by last sign-in desc');
  perform test_data.check((select count(*) from public.admin_parents(50, 0, 'pat@')) = 1, 'search by email');
  perform test_data.check((select count(*) from public.admin_parents(50, 0, 'other')) = 1, 'search by board name');
  perform test_data.check((select count(*) from public.admin_parents(50, 0, 'Owner')) = 1, 'search by name');
  perform test_data.check((select count(*) from public.admin_parents(50, 0, '%')) = 0, 'parents search escapes wildcards');
  perform test_data.check((select count(*) from public.admin_parents(1, 0)) = 1
    and (select min(total_count) from public.admin_parents(1, 0)) = 2, 'parents paginate with total_count');
  perform test_data.check((select count(*) from public.admin_parents(1, 1)) = 1, 'parents page 2');
  perform test_data.check(not exists (
    select 1 from public.admin_parents() p
    where p.user_id in (KID::uuid, GIVER::uuid, R1::uuid, R2::uuid, R3::uuid, '00000000-0000-0000-0000-00000000ad08'::uuid)
  ), 'anonymous users are excluded');

  perform test_data.logout();
  insert into auth.users (id, email, is_anonymous, created_at, last_sign_in_at)
  values ('00000000-0000-0000-0000-00000000ad09', 'newparent@example.test', false, now() - interval '2 days', null);
  perform test_data.check((select count(*) from public.admin_audit where action = 'list_parents' and admin_id = OWNER::uuid) > 0, 'listing parents is logged');
  perform test_data.login(OWNER, false);
  perform test_data.check((select count(*) from public.admin_parents()) = 3, 'a signed-in user with no board is still listed');
  select * into r from public.admin_parents() where email = 'newparent@example.test';
  perform test_data.check(r.display_name is null and r.boards = '[]'::jsonb and r.last_sign_in_at is null, 'no-board parent has empty role');

  -- ---------------- wishes table ----------------
  perform test_data.check((select count(*) from public.admin_wishes()) = 5, 'five wishes listed');
  perform test_data.check((select first_name from public.admin_wishes(50, 0, 'bea')) = 'Bea', 'kid shown by first name only');
  perform test_data.check((select first_name from public.admin_wishes(50, 0, 'zed')) = 'Zed', 'two-word name cut to first name');
  perform test_data.check(not exists (select 1 from public.admin_wishes() where granted_by is not null), 'giver names hidden by default');
  perform test_data.check((select count(*) from public.admin_wishes(50, 0, null, null, 'open')) = 2, 'status open: Cal and Yan');
  perform test_data.check((select count(*) from public.admin_wishes(50, 0, null, null, 'granted')) = 2, 'status granted');
  perform test_data.check((select count(*) from public.admin_wishes(50, 0, null, null, 'received')) = 1, 'status received');
  perform test_data.check((select count(*) from public.admin_wishes(50, 0, null, null, null, 'flagged')) = 1, 'community flagged');
  perform test_data.check((select count(*) from public.admin_wishes(50, 0, null, null, null, 'none')) = 4, 'community none');
  perform test_data.check((select count(*) from public.admin_wishes(50, 0, null, null, null, null, true)) = 1, 'hidden only');
  perform test_data.check((select count(*) from public.admin_wishes(50, 0, null, null, null, null, false)) = 4, 'not hidden');
  perform test_data.check((select count(*) from public.admin_wishes(50, 0, null, null, null, null, null, true)) = 1, 'reported only');
  perform test_data.check((select report_count from public.admin_wishes(50, 0, 'drum')) = 3, 'report count shown');
  perform test_data.check((select count(*) from public.admin_wishes(50, 0, null, v_board)) = 3, 'board filter');
  perform test_data.check((select count(*) from public.admin_wishes(50, 0, 'kite')) = 1, 'search wish text');
  perform test_data.check((select count(*) from public.admin_wishes(50, 0, 'other family')) = 2, 'search board name');
  perform test_data.check((select count(*) from public.admin_wishes(50, 0, '100%')) = 1, 'percent in search is literal');
  perform test_data.check((select count(*) from public.admin_wishes(50, 0, '%')) = 1, 'a lone percent matches only the wish that has one');
  perform test_data.check((select count(*) from public.admin_wishes(2, 0)) = 2 and (select min(total_count) from public.admin_wishes(2, 0)) = 5, 'page size and total_count');
  perform test_data.check((select count(*) from public.admin_wishes(2, 4)) = 1, 'last page');
  perform test_data.check((select count(*) from public.admin_wishes(0, 0)) = 1, 'limit clamps up to 1');
  perform test_data.check((select count(*) from public.admin_wishes(100000, 0)) = 5, 'limit clamps down');
  perform test_data.expect_error('select * from public.admin_wishes(50, 0, null, null, ''bogus'')', 'Unknown status');
  perform test_data.expect_error('select * from public.admin_wishes(50, 0, null, null, null, ''bogus'')', 'Unknown community');

  -- explicit toggle reveals giver names, and is logged
  perform test_data.logout();
  perform test_data.check((select count(*) from public.admin_audit where action = 'reveal_givers') = 0, 'no reveal logged yet');
  perform test_data.login(OWNER, false);
  perform test_data.check((select count(*) from public.admin_wishes(50, 0, null, null, null, null, null, null, true) where granted_by is not null) = 2, 'givers shown with the toggle');
  perform test_data.check((select granted_by from public.admin_wishes(50, 0, 'kite', null, null, null, null, null, true)) = 'Uncle Sam', 'giver name correct');
  perform test_data.logout();
  perform test_data.check((select count(*) from public.admin_audit where action = 'reveal_givers' and admin_id = OWNER::uuid) = 2, 'each reveal is logged');
  perform test_data.login(OWNER, false);

  -- ---------------- nothing sensitive in any non-parents output ----------------
  -- admin_parents is the only function allowed to return a full email, and only
  -- to an app admin (checked above). Every other admin RPC must still mask or omit them.
  select string_agg(x, ' ') into v_everything from (
    select public.admin_stats()::text as x
    union all select to_jsonb(b)::text from public.admin_boards() b
    union all select to_jsonb(w)::text from public.admin_wishes(200, 0, null, null, null, null, null, null, true) w
  ) t;
  perform test_data.logout();
  perform test_data.check(v_everything not ilike '%owner@example.test%' and v_everything not ilike '%pat@example.test%'
    and v_everything not ilike '%newparent@example.test%', 'no full emails in stats, boards or wishes');
  perform test_data.check(v_everything not like '%secret note xyz%' and v_everything not like '%I will wrap it%', 'no grant notes in admin output');
  perform test_data.check(not exists (select 1 from public.board_secrets s where position(s.share_code in v_everything) > 0), 'no share codes in admin output');
  perform test_data.check(not exists (select 1 from public.board_claims c where position(c.code_hash in v_everything) > 0), 'no claim hashes in admin output');
  perform test_data.check(v_everything not like '%Zed Zee%', 'no second names in admin output');

  perform test_data.check(not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and column_name ilike '%email%'
  ), 'no email column on any public table or view');

  perform test_data.login(PAT, false);
  perform test_data.expect_error('select email from auth.users', 'permission denied');
  select string_agg(to_jsonb(m)::text, ' ') into v_text from public.board_members_list((select id from public.boards where name = 'Other Family')) m;
  perform test_data.check(coalesce(v_text, '') not ilike '%@%', 'family member list has no emails');
  perform test_data.as_anon();
  select string_agg(to_jsonb(w)::text, ' ') into v_text from public.public_wishes() w;
  perform test_data.check(coalesce(v_text, '') not ilike '%@%', 'community board has no emails');
  perform test_data.logout();

  -- the admin has no special access to family tables
  perform test_data.login(OWNER, false);
  perform test_data.check((select count(*) from public.wishes where board_id <> v_board) = 0, 'admin still cannot read other families through tables');
  perform test_data.expect_error(format('select public.board_get_share_code(%L)', (select id from public.boards where name = 'Other Family')), 'do not have access');

  -- ---------------- moderation ----------------
  perform public.admin_set_wish_hidden(v_yan, true);
  perform test_data.logout();
  perform test_data.check((select hidden from public.wishes where id = v_yan), 'admin hid a wish');
  perform test_data.login(OWNER, false);
  perform public.admin_set_wish_hidden(v_yan, false);
  perform test_data.logout();
  perform test_data.check(not (select hidden from public.wishes where id = v_yan), 'admin unhid a wish');
  perform test_data.login(OWNER, false);
  perform test_data.expect_error(format('select public.admin_set_wish_hidden(%L, true)', gen_random_uuid()), 'could not be found');
  perform test_data.expect_error(format('select public.admin_clear_reports(%L)', gen_random_uuid()), 'could not be found');
  perform public.admin_clear_reports(v_zed);
  perform test_data.logout();
  perform test_data.check((select public_status = 'approved' and report_count = 0 from public.wishes where id = v_zed), 'clearing reports restores a flagged wish');
  perform test_data.check((select count(*) from public.reports where wish_id = v_zed and resolved_at is null) = 0, 'reports resolved');
  perform test_data.check((select count(*) from public.admin_audit where action in ('hide_wish', 'unhide_wish', 'clear_reports')) = 3, 'moderation is logged');
  perform test_data.as_anon();
  perform test_data.check((select count(*) from public.public_wishes()) = 1, 'restored wish is back on the community board');
  perform test_data.logout();

  -- ---------------- revoke ----------------
  perform test_data.check(public.revoke_app_admin('owner@example.test') like 'Done%', 'revoke works');
  perform test_data.check(public.revoke_app_admin('owner@example.test') like 'That email was not%', 'revoke is idempotent');
  perform test_data.login(OWNER, false);
  perform test_data.expect_error('select public.admin_stats()', 'Not authorised');
  perform test_data.expect_error('select * from public.admin_parents()', 'Not authorised');
  perform test_data.logout();
  perform test_data.check(public.grant_app_admin('owner@example.test') like 'Done%', 're-grant works');
  perform test_data.login(OWNER, false);
  perform test_data.check((select count(*) from public.admin_parents()) = 3, 'parents list works again after re-grant');
  perform test_data.logout();

  raise warning 'admin assertions passed';
end $$;
