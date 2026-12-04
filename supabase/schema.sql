-- Wish Board v2: full setup for a NEW Supabase project.
--
-- Run this whole file once in the Supabase SQL Editor. It is generated from
-- supabase/migrations/004_multi_family.sql, 005_owner_dashboard.sql and
-- 006_admin_parents.sql (same bodies, in order), so it is also safe to run on an
-- existing board. Do not edit below the marker by hand: edit the migrations and
-- run "npm run build:schema".
--
-- After running it, to use the owner dashboard: sign in on the site once, then
-- run  select public.grant_app_admin('your email');  and open the site with #admin.
--
-- Privacy: no email address, surname, school or location is stored in wish board
-- tables. Parent emails live only in auth.users and are returned only by
-- admin_parents, which is limited to app admins.
-- ==== SHARED BODY (keep supabase/schema.sql in sync: npm run build:schema) ====

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.boards (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 40),
  legacy_key text unique,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.board_secrets (
  board_id uuid primary key references public.boards (id) on delete cascade,
  share_code text not null unique,
  rotated_at timestamptz not null default now()
);

create table if not exists public.board_claims (
  board_id uuid primary key references public.boards (id) on delete cascade,
  code_hash text not null,
  issued_at timestamptz not null default now(),
  used_at timestamptz,
  used_by uuid references auth.users (id) on delete set null
);

create table if not exists public.board_members (
  board_id uuid not null references public.boards (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('parent', 'kid', 'giver')),
  display_name text not null check (char_length(btrim(display_name)) between 1 and 20),
  joined_at timestamptz not null default now(),
  primary key (board_id, user_id)
);

create table if not exists public.wishes (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 20),
  age smallint check (age is null or (age >= 1 and age <= 17)),
  wish text not null check (char_length(trim(wish)) between 1 and 140),
  why text not null default '' check (char_length(why) <= 220),
  avatar text not null default '🎄',
  created_at timestamptz not null default now(),
  received boolean not null default false,
  received_at timestamptz,
  hidden boolean not null default false,
  is_granted boolean not null default false
);

create table if not exists public.grants (
  id uuid primary key default gen_random_uuid(),
  wish_id uuid not null unique references public.wishes (id) on delete cascade,
  granted_by text not null check (char_length(trim(granted_by)) between 1 and 30),
  note text not null default '' check (char_length(note) <= 160),
  granted_at timestamptz not null default now(),
  undo_token uuid not null default gen_random_uuid()
);

create table if not exists public.action_log (
  id bigserial primary key,
  kind text not null,
  at timestamptz not null default now()
);

alter table public.wishes add column if not exists board_id uuid references public.boards (id) on delete cascade;
alter table public.wishes add column if not exists created_by uuid references auth.users (id) on delete set null;
alter table public.wishes add column if not exists share_public boolean not null default false;
alter table public.wishes add column if not exists public_status text not null default 'none';
alter table public.wishes add column if not exists report_count integer not null default 0;
alter table public.grants add column if not exists board_id uuid references public.boards (id) on delete cascade;
alter table public.grants add column if not exists granted_by_user uuid references auth.users (id) on delete set null;
alter table public.action_log add column if not exists user_id uuid;

create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  wish_id uuid not null references public.wishes (id) on delete cascade,
  board_id uuid not null references public.boards (id) on delete cascade,
  reporter uuid not null references auth.users (id) on delete cascade,
  reason text not null default '' check (char_length(reason) <= 200),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique (wish_id, reporter)
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'wishes_public_status_check') then
    alter table public.wishes
      add constraint wishes_public_status_check
      check (public_status in ('none', 'pending', 'approved', 'flagged'));
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Small pure helpers (no table access)
-- ---------------------------------------------------------------------------

create or replace function public._allowed_avatars()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    '🎄','🎁','⭐','❄️','🎅','🦌','⛄','🔔','🍪',
    '🧸','🦄','🦊','🐧','🐻','🎀','🌟','🍭','🕊️'
  ];
$$;

-- Same word list and normalising rules as validation.js (base64 keeps the repo tidy).
create or replace function public._has_bad_words(p_text text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_norm text;
  v_word text;
begin
  v_norm := translate(lower(coalesce(p_text, '')), '@01!$537', 'ooiisset');
  v_norm := regexp_replace(v_norm, '[^a-z0-9[:space:]'']', ' ', 'g');
  v_norm := btrim(regexp_replace(v_norm, '[[:space:]]+', ' ', 'g'));
  if v_norm = '' then
    return false;
  end if;
  foreach v_word in array string_to_array(convert_from(decode(
    'YXJzZSxhc3Nob2xlLGJhc3RhcmQsYml0Y2gsYm9sbG9ja3MsYnVsbHNoaXQsY3JhcCxjdW50LGRhbW4sZGljayxkaWNraGVhZCxmYWcsZmFnZ290LGZ1Y2ssZnVja2VyLGZ1Y2tpbmcsZ29kZGFtbixtb3RoZXJmdWNrZXIsbmlnZ2VyLG5pZ2dhLHBpc3MscHVzc3ksc2hpdCxzaGl0dHksc2x1dCx0d2F0LHdhbmssd2Fua2VyLHdob3Jl',
    'base64'), 'UTF8'), ',')
  loop
    if v_norm ~ ('(^| )' || v_word || '(s|es|ed|ing)?( |$)') then
      return true;
    end if;
  end loop;
  return false;
end;
$$;

create or replace function public._has_contact_details(p_text text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_text, '') ~* '(https?:|www\.|@|[0-9][0-9 ()+-]{7,}[0-9])';
$$;

create or replace function public._clean_first_name(p_name text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_name text := btrim(coalesce(p_name, ''));
begin
  if char_length(v_name) < 1 then
    raise exception 'Please add a first name or nickname.';
  end if;
  if char_length(v_name) > 20 then
    raise exception 'Please keep the name to 20 characters.';
  end if;
  if v_name !~ '^[A-Za-z][A-Za-z ''-]*$' then
    raise exception 'Please use letters only in the name, with an optional hyphen or apostrophe.';
  end if;
  if array_length(regexp_split_to_array(v_name, '\s+'), 1) > 2 then
    raise exception 'Please use a first name or nickname only, not a full name.';
  end if;
  if v_name ~* '(street|school|college|address|suburb|postcode|phone|email|http|www|@)' then
    raise exception 'Please do not enter a surname, address, school, or contact details.';
  end if;
  if public._has_bad_words(v_name) then
    raise exception 'Let us keep this wish list kind and festive. Please try different words.';
  end if;
  return v_name;
end;
$$;

create or replace function public._clean_short_text(p_text text, p_max integer, p_default text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_text text := btrim(coalesce(p_text, ''));
begin
  if v_text = '' then
    v_text := coalesce(p_default, '');
  end if;
  if char_length(v_text) > p_max then
    raise exception 'Please shorten that a little.';
  end if;
  if public._has_bad_words(v_text) then
    raise exception 'Let us keep this wish list kind and festive. Please try different words.';
  end if;
  if public._has_contact_details(v_text) then
    raise exception 'Please leave out links, emails, and phone numbers.';
  end if;
  return v_text;
end;
$$;

create or replace function public._prepare_wish(
  p_name text,
  p_age integer,
  p_wish text,
  p_why text,
  p_avatar text,
  out v_name text,
  out v_age integer,
  out v_wish text,
  out v_why text,
  out v_avatar text
)
language plpgsql
immutable
set search_path = ''
as $$
begin
  v_name := public._clean_first_name(p_name);
  v_wish := btrim(coalesce(p_wish, ''));
  v_why := btrim(coalesce(p_why, ''));
  v_avatar := coalesce(p_avatar, '🎄');
  v_age := p_age;

  if char_length(v_wish) < 1 then
    raise exception 'Please write the gift you wish for.';
  end if;
  if char_length(v_wish) > 140 or char_length(v_why) > 220 then
    raise exception 'Please shorten that a little.';
  end if;
  if p_age is not null and (p_age < 1 or p_age > 17) then
    raise exception 'Age, if you add one, should be a number from 1 to 17.';
  end if;
  if public._has_bad_words(v_wish || ' ' || v_why) then
    raise exception 'Let us keep this wish list kind and festive. Please try different words.';
  end if;
  if v_avatar <> all (public._allowed_avatars()) then
    v_avatar := '🎄';
  end if;
end;
$$;

create or replace function public._new_share_code()
returns text
language sql
volatile
set search_path = ''
as $$
  -- 128 random bits, URL-safe base64 without padding (22 characters).
  select replace(replace(rtrim(encode(extensions.gen_random_bytes(16), 'base64'), '='), '+', '-'), '/', '_');
$$;

create or replace function public._hash_claim_code(p_code text)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(
    extensions.digest(upper(regexp_replace(coalesce(p_code, ''), '[^0-9A-Fa-f]', '', 'g')), 'sha256'::text),
    'hex'
  );
$$;

create or replace function public.wishboard_version()
returns integer
language sql
immutable
set search_path = ''
as $$
  select 2;
$$;

-- ---------------------------------------------------------------------------
-- Move existing wishes and grants into the "Carino Family" board
-- ---------------------------------------------------------------------------

do $$
declare
  v_board uuid;
  v_orphans integer;
begin
  select count(*) into v_orphans from public.wishes where board_id is null;
  select id into v_board from public.boards where legacy_key = 'carino-family-v1';

  if v_board is null and (v_orphans > 0 or to_regclass('public.parent_settings') is not null) then
    insert into public.boards (name, legacy_key)
    values ('Carino Family', 'carino-family-v1')
    returning id into v_board;
  end if;

  if v_board is not null then
    update public.wishes set board_id = v_board where board_id is null;
    insert into public.board_secrets (board_id, share_code)
    values (v_board, public._new_share_code())
    on conflict (board_id) do nothing;
  end if;

  update public.grants g
     set board_id = w.board_id
    from public.wishes w
   where g.wish_id = w.id
     and g.board_id is null;
end $$;

alter table public.wishes alter column board_id set not null;
alter table public.grants alter column board_id set not null;

create index if not exists wishes_created_at_idx on public.wishes (created_at desc);
create index if not exists wishes_board_created_idx on public.wishes (board_id, created_at desc);
create index if not exists wishes_public_idx on public.wishes (created_at desc) where public_status = 'approved';
create index if not exists grants_board_idx on public.grants (board_id);
create index if not exists grants_user_idx on public.grants (granted_by_user);
create index if not exists board_members_user_idx on public.board_members (user_id);
create index if not exists reports_board_idx on public.reports (board_id);
create index if not exists reports_wish_idx on public.reports (wish_id);
create index if not exists action_log_user_kind_at_idx on public.action_log (user_id, kind, at);
create index if not exists action_log_at_idx on public.action_log (at);

-- ---------------------------------------------------------------------------
-- Membership helpers (security definer so policies do not recurse)
-- ---------------------------------------------------------------------------

create or replace function public.is_board_member(p_board uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.board_members m
    where m.board_id = p_board and m.user_id = (select auth.uid())
  );
$$;

create or replace function public.is_board_parent(p_board uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.board_members m
    where m.board_id = p_board and m.user_id = (select auth.uid()) and m.role = 'parent'
  );
$$;

create or replace function public._require_user()
returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Please sign in or join a board first.';
  end if;
  return v_uid;
end;
$$;

create or replace function public._require_email_user()
returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  v_uid uuid := public._require_user();
begin
  if coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise exception 'Please sign in with your email to do that.';
  end if;
  return v_uid;
end;
$$;

create or replace function public._require_role(p_board uuid, p_roles text[])
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_role text;
begin
  select m.role into v_role
  from public.board_members m
  where m.board_id = p_board and m.user_id = public._require_user();
  if v_role is null or v_role <> all (p_roles) then
    raise exception 'You do not have access to do that on this board.';
  end if;
  return v_role;
end;
$$;

create or replace function public._wish_board(p_wish uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_board uuid;
begin
  select w.board_id into v_board from public.wishes w where w.id = p_wish;
  if v_board is null then
    raise exception 'That wish could not be found.';
  end if;
  return v_board;
end;
$$;

-- Per-user rate limit. Raises once the caller has done p_kind p_max times in p_within.
create or replace function public._rate_limit(p_kind text, p_max integer, p_within interval)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public._require_user();
begin
  delete from public.action_log where at < now() - interval '3 days';
  if (
    select count(*) from public.action_log
    where user_id = v_uid and kind = p_kind and at > now() - p_within
  ) >= p_max then
    raise exception 'Slow down a little. Please wait a few minutes and try again.';
  end if;
  insert into public.action_log (kind, user_id) values (p_kind, v_uid);
end;
$$;

-- ---------------------------------------------------------------------------
-- Row Level Security: every table, select-only for signed-in members.
-- All writes go through the functions below.
-- ---------------------------------------------------------------------------

alter table public.boards enable row level security;
alter table public.board_secrets enable row level security;
alter table public.board_claims enable row level security;
alter table public.board_members enable row level security;
alter table public.wishes enable row level security;
alter table public.grants enable row level security;
alter table public.reports enable row level security;
alter table public.action_log enable row level security;

do $$
declare
  v_table text;
begin
  foreach v_table in array array['parent_settings', 'parent_sessions', 'pin_attempts'] loop
    if to_regclass('public.' || v_table) is not null then
      execute format('alter table public.%I enable row level security', v_table);
      execute format('revoke all on table public.%I from public, anon, authenticated', v_table);
    end if;
  end loop;
end $$;

revoke all on table public.boards from public, anon, authenticated;
revoke all on table public.board_secrets from public, anon, authenticated;
revoke all on table public.board_claims from public, anon, authenticated;
revoke all on table public.board_members from public, anon, authenticated;
revoke all on table public.wishes from public, anon, authenticated;
revoke all on table public.grants from public, anon, authenticated;
revoke all on table public.reports from public, anon, authenticated;
revoke all on table public.action_log from public, anon, authenticated;

grant select on table public.boards to authenticated;
grant select on table public.board_members to authenticated;
grant select on table public.wishes to authenticated;
grant select on table public.grants to authenticated;
grant select on table public.reports to authenticated;

drop policy if exists "public can read visible wishes" on public.wishes;
drop policy if exists "members read their boards" on public.boards;
drop policy if exists "members read own membership, parents read all" on public.board_members;
drop policy if exists "members read board wishes" on public.wishes;
drop policy if exists "parents and the giver read grants" on public.grants;
drop policy if exists "parents read board reports" on public.reports;

create policy "members read their boards"
  on public.boards for select to authenticated
  using (public.is_board_member(id));

create policy "members read own membership, parents read all"
  on public.board_members for select to authenticated
  using (user_id = (select auth.uid()) or public.is_board_parent(board_id));

create policy "members read board wishes"
  on public.wishes for select to authenticated
  using (public.is_board_member(board_id) and (hidden = false or public.is_board_parent(board_id)));

-- Kids never match this policy, so giver names and notes stay private.
create policy "parents and the giver read grants"
  on public.grants for select to authenticated
  using (public.is_board_parent(board_id) or granted_by_user = (select auth.uid()));

create policy "parents read board reports"
  on public.reports for select to authenticated
  using (public.is_board_parent(board_id));

-- Realtime only sends rows the subscriber can select (no giver names).
alter table public.wishes replica identity full;
do $$
begin
  begin
    execute 'alter publication supabase_realtime add table public.wishes';
  exception
    when duplicate_object then null;
    when undefined_object then null;
  end;
end $$;

-- ---------------------------------------------------------------------------
-- Boards, joining, sharing, claiming
-- ---------------------------------------------------------------------------

create or replace function public.create_board(p_name text, p_parent_name text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public._require_email_user();
  v_name text := btrim(coalesce(p_name, ''));
  v_parent text := public._clean_first_name(p_parent_name);
  v_board uuid;
  v_code text := public._new_share_code();
begin
  perform public._rate_limit('board', 5, interval '1 day');
  if char_length(v_name) < 1 or char_length(v_name) > 40 then
    raise exception 'Please give the board a name of up to 40 characters.';
  end if;
  if public._has_bad_words(v_name) or public._has_contact_details(v_name)
     or v_name ~* '(street|school|college|address|suburb|postcode)' then
    raise exception 'Please use a simple board name, without a school, address, or contact details.';
  end if;

  insert into public.boards (name, created_by) values (v_name, v_uid) returning id into v_board;
  insert into public.board_secrets (board_id, share_code) values (v_board, v_code);
  insert into public.board_members (board_id, user_id, role, display_name)
  values (v_board, v_uid, 'parent', v_parent);

  return json_build_object('board_id', v_board, 'name', v_name, 'role', 'parent', 'share_code', v_code);
end;
$$;

-- Bad codes return ok=false instead of raising, so each attempt still counts
-- toward the rate limit.
create or replace function public.join_board(p_code text, p_role text, p_first_name text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public._require_user();
  v_board uuid;
  v_board_name text;
  v_existing text;
  v_name text;
begin
  if p_role not in ('kid', 'giver') then
    raise exception 'Please choose kid or giver.';
  end if;
  v_name := public._clean_first_name(p_first_name);
  perform public._rate_limit('join', 10, interval '10 minutes');

  select s.board_id, b.name into v_board, v_board_name
  from public.board_secrets s
  join public.boards b on b.id = s.board_id
  where s.share_code = btrim(coalesce(p_code, ''));

  if v_board is null then
    return json_build_object('ok', false, 'message', 'That board code did not work. Ask a grown-up for the latest link.');
  end if;

  select m.role into v_existing
  from public.board_members m
  where m.board_id = v_board and m.user_id = v_uid;

  if v_existing is not null then
    return json_build_object('ok', true, 'board_id', v_board, 'name', v_board_name, 'role', v_existing, 'already_member', true);
  end if;

  insert into public.board_members (board_id, user_id, role, display_name)
  values (v_board, v_uid, p_role, v_name);

  return json_build_object('ok', true, 'board_id', v_board, 'name', v_board_name, 'role', p_role, 'already_member', false);
end;
$$;

create or replace function public.my_boards()
returns table (board_id uuid, name text, role text, display_name text)
language sql
stable
security invoker
set search_path = ''
as $$
  select m.board_id, b.name, m.role, m.display_name
  from public.board_members m
  join public.boards b on b.id = m.board_id
  where m.user_id = (select auth.uid())
  order by b.name;
$$;

create or replace function public.board_get_share_code(p_board uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code text;
begin
  perform public._require_role(p_board, array['parent']);
  select s.share_code into v_code from public.board_secrets s where s.board_id = p_board;
  if v_code is null then
    v_code := public._new_share_code();
    insert into public.board_secrets (board_id, share_code) values (p_board, v_code);
  end if;
  return v_code;
end;
$$;

create or replace function public.board_rotate_share_code(p_board uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code text := public._new_share_code();
begin
  perform public._require_role(p_board, array['parent']);
  insert into public.board_secrets (board_id, share_code, rotated_at)
  values (p_board, v_code, now())
  on conflict (board_id) do update set share_code = excluded.share_code, rotated_at = now();
  return v_code;
end;
$$;

create or replace function public.claim_board(p_code text, p_display_name text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public._require_email_user();
  v_name text := public._clean_first_name(p_display_name);
  v_board uuid;
  v_board_name text;
begin
  perform public._rate_limit('claim', 5, interval '10 minutes');

  select c.board_id into v_board
  from public.board_claims c
  where c.code_hash = public._hash_claim_code(p_code)
    and c.used_at is null
  for update;

  if v_board is null then
    return json_build_object('ok', false, 'message', 'That claim code did not work, or it has already been used.');
  end if;

  update public.board_claims set used_at = now(), used_by = v_uid where board_id = v_board;

  insert into public.board_members (board_id, user_id, role, display_name)
  values (v_board, v_uid, 'parent', v_name)
  on conflict (board_id, user_id) do update set role = 'parent';

  select b.name into v_board_name from public.boards b where b.id = v_board;
  return json_build_object('ok', true, 'board_id', v_board, 'name', v_board_name, 'role', 'parent');
end;
$$;

-- SQL Editor only (not callable from the website). Makes a fresh one-time
-- claim code for the migrated board while it is still unclaimed.
create or replace function public._issue_legacy_claim_code()
returns table (board_name text, claim_code text, note text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_board uuid;
  v_name text;
  v_raw text;
begin
  select b.id, b.name into v_board, v_name from public.boards b where b.legacy_key = 'carino-family-v1';
  if v_board is null then
    return query select null::text, null::text, 'No existing board needed a claim code.'::text;
    return;
  end if;
  if exists (select 1 from public.board_claims c where c.board_id = v_board and c.used_at is not null) then
    return query select v_name, null::text, 'This board has already been claimed. No new code was made.'::text;
    return;
  end if;

  v_raw := upper(encode(extensions.gen_random_bytes(16), 'hex'));
  insert into public.board_claims (board_id, code_hash, issued_at)
  values (v_board, public._hash_claim_code(v_raw), now())
  on conflict (board_id) do update
    set code_hash = excluded.code_hash, issued_at = now(), used_at = null, used_by = null;

  return query select
    v_name,
    regexp_replace(v_raw, '(.{4})(?!$)', '\1-', 'g'),
    'Copy this code now. It is shown once, works once, and is stored only as a hash.'::text;
end;
$$;

-- SQL Editor only. Alternative to the claim code: after signing in on the site
-- once, run: select public._assign_legacy_board_by_email('you@example.com', 'YourFirstName');
create or replace function public._assign_legacy_board_by_email(p_email text, p_display_name text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_board uuid;
  v_uid uuid;
  v_name text := public._clean_first_name(p_display_name);
begin
  select b.id into v_board from public.boards b where b.legacy_key = 'carino-family-v1';
  if v_board is null then
    return 'No migrated board was found.';
  end if;
  if exists (select 1 from public.board_claims c where c.board_id = v_board and c.used_at is not null) then
    return 'This board has already been claimed.';
  end if;
  select u.id into v_uid
  from auth.users u
  where lower(u.email) = lower(btrim(p_email)) and coalesce(u.is_anonymous, false) = false;
  if v_uid is null then
    return 'No signed-in user with that email yet. Sign in on the site once, then run this again.';
  end if;

  insert into public.board_claims (board_id, code_hash, used_at, used_by)
  values (v_board, 'assigned-by-email', now(), v_uid)
  on conflict (board_id) do update set used_at = now(), used_by = v_uid;
  insert into public.board_members (board_id, user_id, role, display_name)
  values (v_board, v_uid, 'parent', v_name)
  on conflict (board_id, user_id) do update set role = 'parent';
  return 'Done. That account is now the parent of the board.';
end;
$$;

-- ---------------------------------------------------------------------------
-- Members (parents only)
-- ---------------------------------------------------------------------------

create or replace function public.board_members_list(p_board uuid)
returns table (user_id uuid, role text, display_name text, joined_at timestamptz, is_self boolean)
language sql
stable
security invoker
set search_path = ''
as $$
  select m.user_id, m.role, m.display_name, m.joined_at, m.user_id = (select auth.uid())
  from public.board_members m
  where m.board_id = p_board
  order by case m.role when 'parent' then 0 when 'kid' then 1 else 2 end, m.display_name;
$$;

create or replace function public.board_set_member_role(p_board uuid, p_user uuid, p_role text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_current text;
begin
  perform public._require_role(p_board, array['parent']);
  if p_role not in ('parent', 'kid', 'giver') then
    raise exception 'Please choose parent, kid, or giver.';
  end if;
  select m.role into v_current from public.board_members m where m.board_id = p_board and m.user_id = p_user;
  if v_current is null then
    raise exception 'That person is not on this board.';
  end if;
  if p_role = 'parent' and exists (
    select 1 from auth.users u where u.id = p_user and coalesce(u.is_anonymous, false)
  ) then
    raise exception 'Only someone who signed in with an email can be a parent.';
  end if;
  if v_current = 'parent' and p_role <> 'parent' and (
    select count(*) from public.board_members m where m.board_id = p_board and m.role = 'parent'
  ) <= 1 then
    raise exception 'A board needs at least one parent.';
  end if;
  update public.board_members set role = p_role where board_id = p_board and user_id = p_user;
end;
$$;

create or replace function public.board_remove_member(p_board uuid, p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_current text;
begin
  perform public._require_role(p_board, array['parent']);
  select m.role into v_current from public.board_members m where m.board_id = p_board and m.user_id = p_user;
  if v_current is null then
    raise exception 'That person is not on this board.';
  end if;
  if v_current = 'parent' and (
    select count(*) from public.board_members m where m.board_id = p_board and m.role = 'parent'
  ) <= 1 then
    raise exception 'A board needs at least one parent.';
  end if;
  delete from public.board_members where board_id = p_board and user_id = p_user;
end;
$$;

-- ---------------------------------------------------------------------------
-- Wishes and grants
-- ---------------------------------------------------------------------------

-- Security invoker: RLS decides what each member sees. Kids get null giver
-- columns because the grants policy does not match them.
create or replace function public.board_wishes(p_board uuid)
returns table (
  id uuid,
  name text,
  age smallint,
  wish text,
  why text,
  avatar text,
  created_at timestamptz,
  received boolean,
  received_at timestamptz,
  hidden boolean,
  is_granted boolean,
  share_public boolean,
  public_status text,
  report_count integer,
  grant_id uuid,
  granted_by text,
  grant_note text,
  grant_mine boolean
)
language sql
stable
security invoker
set search_path = ''
as $$
  select w.id, w.name, w.age, w.wish, w.why, w.avatar, w.created_at, w.received,
         w.received_at, w.hidden, w.is_granted, w.share_public, w.public_status,
         w.report_count, g.id, g.granted_by, g.note,
         coalesce(g.granted_by_user = (select auth.uid()), false)
  from public.wishes w
  left join public.grants g on g.wish_id = w.id
  where w.board_id = p_board
  order by w.created_at desc;
$$;

create or replace function public.board_add_wish(
  p_board uuid,
  p_name text,
  p_age integer,
  p_wish text,
  p_why text,
  p_avatar text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_name text;
  v_age integer;
  v_wish text;
  v_why text;
  v_avatar text;
begin
  perform public._require_role(p_board, array['parent', 'kid']);
  select p.v_name, p.v_age, p.v_wish, p.v_why, p.v_avatar
    into v_name, v_age, v_wish, v_why, v_avatar
  from public._prepare_wish(p_name, p_age, p_wish, p_why, p_avatar) p;
  perform public._rate_limit('wish', 8, interval '2 minutes');
  perform public._rate_limit('wish_day', 60, interval '1 day');

  insert into public.wishes (board_id, created_by, name, age, wish, why, avatar)
  values (p_board, auth.uid(), v_name, v_age, v_wish, v_why, v_avatar)
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.board_update_wish(
  p_wish uuid,
  p_name text,
  p_age integer,
  p_wish_text text,
  p_why text,
  p_avatar text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_board uuid := public._wish_board(p_wish);
  v_name text;
  v_age integer;
  v_wish text;
  v_why text;
  v_avatar text;
begin
  perform public._require_role(v_board, array['parent']);
  select p.v_name, p.v_age, p.v_wish, p.v_why, p.v_avatar
    into v_name, v_age, v_wish, v_why, v_avatar
  from public._prepare_wish(p_name, p_age, p_wish_text, p_why, p_avatar) p;

  update public.wishes w
     set public_status = case
           when w.public_status = 'approved' and (w.name <> v_name or w.wish <> v_wish) then 'pending'
           else w.public_status
         end,
         name = v_name,
         age = v_age,
         wish = v_wish,
         why = v_why,
         avatar = v_avatar
   where w.id = p_wish;
end;
$$;

create or replace function public.board_delete_wish(p_wish uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_board uuid := public._wish_board(p_wish);
begin
  perform public._require_role(v_board, array['parent']);
  delete from public.grants where wish_id = p_wish;
  delete from public.wishes where id = p_wish;
end;
$$;

create or replace function public.board_clear_wishes(p_board uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  perform public._require_role(p_board, array['parent']);
  delete from public.grants where board_id = p_board;
  delete from public.wishes where board_id = p_board;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.board_set_hidden(p_wish uuid, p_hidden boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_board uuid := public._wish_board(p_wish);
begin
  perform public._require_role(v_board, array['parent']);
  update public.wishes set hidden = coalesce(p_hidden, true) where id = p_wish;
end;
$$;

create or replace function public.board_mark_received(p_wish uuid, p_received boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_board uuid := public._wish_board(p_wish);
begin
  perform public._require_role(v_board, array['parent']);
  update public.wishes
     set received = coalesce(p_received, true),
         received_at = case when coalesce(p_received, true) then now() else null end
   where id = p_wish;
end;
$$;

create or replace function public.board_grant_wish(p_wish uuid, p_granted_by text, p_note text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_board uuid := public._wish_board(p_wish);
  v_by text;
  v_note text;
  v_id uuid;
begin
  perform public._require_role(v_board, array['parent', 'giver']);
  v_by := public._clean_short_text(p_granted_by, 30, 'Secret Santa');
  v_note := public._clean_short_text(p_note, 160, '');
  perform public._rate_limit('grant', 8, interval '2 minutes');

  if exists (select 1 from public.wishes w where w.id = p_wish and w.hidden) then
    raise exception 'That wish could not be found.';
  end if;
  if exists (select 1 from public.wishes w where w.id = p_wish and (w.is_granted or w.received)) then
    raise exception 'This wish is already being granted or has been received.';
  end if;

  insert into public.grants (wish_id, board_id, granted_by, note, granted_by_user)
  values (p_wish, v_board, v_by, v_note, auth.uid())
  returning id into v_id;
  update public.wishes set is_granted = true where id = p_wish;
  return v_id;
end;
$$;

create or replace function public.board_undo_grant(p_wish uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_board uuid := public._wish_board(p_wish);
  v_role text := public._require_role(v_board, array['parent', 'giver', 'kid']);
begin
  if v_role <> 'parent' and not exists (
    select 1 from public.grants g where g.wish_id = p_wish and g.granted_by_user = auth.uid()
  ) then
    raise exception 'Only the person who granted it, or a parent, can undo this.';
  end if;
  delete from public.grants where wish_id = p_wish;
  update public.wishes set is_granted = false where id = p_wish and received = false;
end;
$$;

-- ---------------------------------------------------------------------------
-- Community board
-- ---------------------------------------------------------------------------

create or replace function public.board_set_public(p_wish uuid, p_share boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_board uuid := public._wish_board(p_wish);
begin
  perform public._require_role(v_board, array['parent']);
  if coalesce(p_share, false) then
    update public.wishes
       set share_public = true,
           public_status = case when public_status = 'approved' then 'approved' else 'pending' end
     where id = p_wish;
  else
    update public.wishes set share_public = false, public_status = 'none' where id = p_wish;
  end if;
end;
$$;

create or replace function public.board_review_public(p_wish uuid, p_approve boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_board uuid := public._wish_board(p_wish);
begin
  perform public._require_role(v_board, array['parent']);
  if coalesce(p_approve, false) then
    if not exists (select 1 from public.wishes w where w.id = p_wish and w.share_public) then
      raise exception 'Turn on sharing for this wish first.';
    end if;
    update public.wishes set public_status = 'approved', report_count = 0 where id = p_wish;
  else
    update public.wishes set share_public = false, public_status = 'none', report_count = 0 where id = p_wish;
  end if;
  update public.reports set resolved_at = now() where wish_id = p_wish and resolved_at is null;
end;
$$;

create or replace function public.board_reports(p_board uuid)
returns table (id uuid, wish_id uuid, name text, wish text, reason text, created_at timestamptz, resolved_at timestamptz)
language sql
stable
security invoker
set search_path = ''
as $$
  select r.id, r.wish_id, w.name, w.wish, r.reason, r.created_at, r.resolved_at
  from public.reports r
  join public.wishes w on w.id = r.wish_id
  where r.board_id = p_board
  order by r.resolved_at nulls first, r.created_at desc;
$$;

-- Public view: approved wishes only, first name and wish text only.
create or replace function public.public_wishes()
returns table (id uuid, first_name text, wish text)
language sql
stable
security definer
set search_path = ''
as $$
  select w.id, split_part(btrim(w.name), ' ', 1), w.wish
  from public.wishes w
  where w.share_public
    and w.public_status = 'approved'
    and w.hidden = false
  order by w.created_at desc
  limit 200;
$$;

create or replace function public.report_public_wish(p_wish uuid, p_reason text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public._require_user();
  v_reason text := public._clean_short_text(p_reason, 200, '');
  v_board uuid;
  v_open integer;
begin
  perform public._rate_limit('report', 5, interval '10 minutes');
  perform public._rate_limit('report_day', 20, interval '1 day');

  select w.board_id into v_board
  from public.wishes w
  where w.id = p_wish and w.share_public and w.public_status = 'approved' and w.hidden = false;
  if v_board is null then
    return json_build_object('ok', false, 'message', 'That wish is not on the community board any more.');
  end if;

  insert into public.reports (wish_id, board_id, reporter, reason)
  values (p_wish, v_board, v_uid, v_reason)
  on conflict (wish_id, reporter) do nothing;
  if not found then
    return json_build_object('ok', true, 'message', 'Thanks. You already reported this wish.');
  end if;

  select count(*) into v_open from public.reports r where r.wish_id = p_wish and r.resolved_at is null;
  update public.wishes
     set report_count = v_open,
         public_status = case when v_open >= 3 then 'flagged' else public_status end
   where id = p_wish;

  return json_build_object('ok', true, 'message', 'Thanks for letting us know. A grown-up will take a look.');
end;
$$;

-- ---------------------------------------------------------------------------
-- Retire the old single-board PIN functions. Tables and data are kept.
-- ---------------------------------------------------------------------------

drop function if exists public.list_wishes();
drop function if exists public.add_wish(text, integer, text, text, text);
drop function if exists public.grant_wish(uuid, text, text);
drop function if exists public.undo_grant(uuid, uuid);
drop function if exists public.has_parent_pin();
drop function if exists public.set_parent_pin(text);
drop function if exists public.unlock_parent(text);
drop function if exists public.change_parent_pin(uuid, text);
drop function if exists public.parent_board(uuid);
drop function if exists public.parent_delete_wish(uuid, uuid);
drop function if exists public.parent_hide_wish(uuid, uuid, boolean);
drop function if exists public.parent_mark_received(uuid, uuid, boolean);
drop function if exists public.parent_undo_grant(uuid, uuid);
drop function if exists public.parent_update_wish(uuid, uuid, text, integer, text, text, text);
drop function if exists public.parent_clear_wishes(uuid);
drop function if exists public._require_parent(uuid);
drop function if exists public._valid_pin(text);
drop function if exists public._assert_rate(text, integer, interval, text);
drop function if exists public._log_action(text);
drop function if exists public._purge_old_logs();

-- ---------------------------------------------------------------------------
-- Function privileges: revoke the default PUBLIC execute, then grant narrowly.
-- ---------------------------------------------------------------------------

revoke all on function public._allowed_avatars() from public, anon, authenticated;
revoke all on function public._has_bad_words(text) from public, anon, authenticated;
revoke all on function public._has_contact_details(text) from public, anon, authenticated;
revoke all on function public._clean_first_name(text) from public, anon, authenticated;
revoke all on function public._clean_short_text(text, integer, text) from public, anon, authenticated;
revoke all on function public._prepare_wish(text, integer, text, text, text) from public, anon, authenticated;
revoke all on function public._new_share_code() from public, anon, authenticated;
revoke all on function public._hash_claim_code(text) from public, anon, authenticated;
revoke all on function public._require_user() from public, anon, authenticated;
revoke all on function public._require_email_user() from public, anon, authenticated;
revoke all on function public._require_role(uuid, text[]) from public, anon, authenticated;
revoke all on function public._wish_board(uuid) from public, anon, authenticated;
revoke all on function public._rate_limit(text, integer, interval) from public, anon, authenticated;
revoke all on function public._issue_legacy_claim_code() from public, anon, authenticated;
revoke all on function public._assign_legacy_board_by_email(text, text) from public, anon, authenticated;

revoke all on function public.wishboard_version() from public;
revoke all on function public.public_wishes() from public;
revoke all on function public.is_board_member(uuid) from public, anon;
revoke all on function public.is_board_parent(uuid) from public, anon;
revoke all on function public.create_board(text, text) from public, anon;
revoke all on function public.join_board(text, text, text) from public, anon;
revoke all on function public.my_boards() from public, anon;
revoke all on function public.board_get_share_code(uuid) from public, anon;
revoke all on function public.board_rotate_share_code(uuid) from public, anon;
revoke all on function public.claim_board(text, text) from public, anon;
revoke all on function public.board_members_list(uuid) from public, anon;
revoke all on function public.board_set_member_role(uuid, uuid, text) from public, anon;
revoke all on function public.board_remove_member(uuid, uuid) from public, anon;
revoke all on function public.board_wishes(uuid) from public, anon;
revoke all on function public.board_add_wish(uuid, text, integer, text, text, text) from public, anon;
revoke all on function public.board_update_wish(uuid, text, integer, text, text, text) from public, anon;
revoke all on function public.board_delete_wish(uuid) from public, anon;
revoke all on function public.board_clear_wishes(uuid) from public, anon;
revoke all on function public.board_set_hidden(uuid, boolean) from public, anon;
revoke all on function public.board_mark_received(uuid, boolean) from public, anon;
revoke all on function public.board_grant_wish(uuid, text, text) from public, anon;
revoke all on function public.board_undo_grant(uuid) from public, anon;
revoke all on function public.board_set_public(uuid, boolean) from public, anon;
revoke all on function public.board_review_public(uuid, boolean) from public, anon;
revoke all on function public.board_reports(uuid) from public, anon;
revoke all on function public.report_public_wish(uuid, text) from public, anon;

grant execute on function public.wishboard_version() to anon, authenticated;
grant execute on function public.public_wishes() to anon, authenticated;
grant execute on function public.is_board_member(uuid) to authenticated;
grant execute on function public.is_board_parent(uuid) to authenticated;
grant execute on function public.create_board(text, text) to authenticated;
grant execute on function public.join_board(text, text, text) to authenticated;
grant execute on function public.my_boards() to authenticated;
grant execute on function public.board_get_share_code(uuid) to authenticated;
grant execute on function public.board_rotate_share_code(uuid) to authenticated;
grant execute on function public.claim_board(text, text) to authenticated;
grant execute on function public.board_members_list(uuid) to authenticated;
grant execute on function public.board_set_member_role(uuid, uuid, text) to authenticated;
grant execute on function public.board_remove_member(uuid, uuid) to authenticated;
grant execute on function public.board_wishes(uuid) to authenticated;
grant execute on function public.board_add_wish(uuid, text, integer, text, text, text) to authenticated;
grant execute on function public.board_update_wish(uuid, text, integer, text, text, text) to authenticated;
grant execute on function public.board_delete_wish(uuid) to authenticated;
grant execute on function public.board_clear_wishes(uuid) to authenticated;
grant execute on function public.board_set_hidden(uuid, boolean) to authenticated;
grant execute on function public.board_mark_received(uuid, boolean) to authenticated;
grant execute on function public.board_grant_wish(uuid, text, text) to authenticated;
grant execute on function public.board_undo_grant(uuid) to authenticated;
grant execute on function public.board_set_public(uuid, boolean) to authenticated;
grant execute on function public.board_review_public(uuid, boolean) to authenticated;
grant execute on function public.board_reports(uuid) to authenticated;
grant execute on function public.report_public_wish(uuid, text) to authenticated;


-- ==== SHARED BODY (keep supabase/schema.sql in sync: npm run build:schema) ====

do $guard$
begin
  if to_regclass('public.boards') is null or to_regclass('public.wishes') is null then
    raise exception 'Run 004_multi_family.sql before this file.';
  end if;
end $guard$;

-- ---------------------------------------------------------------------------
-- Tables (RLS on, no policies, no grants: reachable only through the functions)
-- ---------------------------------------------------------------------------

create table if not exists public.app_admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  granted_at timestamptz not null default now()
);

create table if not exists public.admin_audit (
  id bigserial primary key,
  admin_id uuid references auth.users (id) on delete set null,
  action text not null,
  target uuid,
  at timestamptz not null default now()
);

create index if not exists admin_audit_at_idx on public.admin_audit (at desc);

alter table public.app_admins enable row level security;
alter table public.admin_audit enable row level security;

revoke all on table public.app_admins from public, anon, authenticated;
revoke all on table public.admin_audit from public, anon, authenticated;
revoke all on sequence public.admin_audit_id_seq from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------

create or replace function public._mask_email(p_email text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_email is null or position('@' in p_email) < 2 then null
    else left(p_email, 1) || '***@' || split_part(p_email, '@', 2)
  end;
$$;

create or replace function public._escape_like(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select replace(replace(replace(coalesce(p_text, ''), '\', '\\'), '%', '\%'), '_', '\_');
$$;

create or replace function public._require_admin()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not exists (select 1 from public.app_admins a where a.user_id = v_uid) then
    raise exception 'Not authorised.' using errcode = '42501';
  end if;
  return v_uid;
end;
$$;

-- ---------------------------------------------------------------------------
-- SQL Editor only: manage the allowlist by typing an email yourself
-- ---------------------------------------------------------------------------

create or replace function public.grant_app_admin(p_email text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_added integer;
begin
  if p_email is null or btrim(p_email) = '' then
    return 'Please type an email address.';
  end if;
  insert into public.app_admins (user_id)
  select u.id
  from auth.users u
  where lower(u.email) = lower(btrim(p_email))
    and coalesce(u.is_anonymous, false) = false
  on conflict (user_id) do nothing;
  get diagnostics v_added = row_count;

  if exists (
    select 1 from public.app_admins a
    join auth.users u on u.id = a.user_id
    where lower(u.email) = lower(btrim(p_email))
  ) then
    return case when v_added > 0 then 'Done. That account is now an app admin.'
                else 'That account was already an app admin. Nothing changed.' end;
  end if;
  return 'No signed-in user with that email yet. Sign in on the site once, then run this again.';
end;
$$;

create or replace function public.revoke_app_admin(p_email text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_removed integer;
begin
  delete from public.app_admins a
  using auth.users u
  where u.id = a.user_id and lower(u.email) = lower(btrim(coalesce(p_email, '')));
  get diagnostics v_removed = row_count;
  return case when v_removed > 0 then 'Done. That account is no longer an app admin.'
              else 'That email was not an app admin. Nothing changed.' end;
end;
$$;

-- ---------------------------------------------------------------------------
-- Admin API (all raise "Not authorised." for anyone not in app_admins)
-- ---------------------------------------------------------------------------

-- Lets the site decide whether to show the dashboard link. Reveals only the
-- caller's own status.
create or replace function public.is_app_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.app_admins a where a.user_id = (select auth.uid())
  );
$$;

create or replace function public.admin_stats()
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public._require_admin();
  return json_build_object(
    'total_users', (select count(*) from auth.users),
    'parents_with_email', (select count(*) from auth.users u where not coalesce(u.is_anonymous, false)),
    'anonymous_users', (select count(*) from auth.users u where coalesce(u.is_anonymous, false)),
    'new_users_7d', (select count(*) from auth.users u where u.created_at > now() - interval '7 days'),
    'boards', (select count(*) from public.boards),
    'members_parent', (select count(*) from public.board_members m where m.role = 'parent'),
    'members_kid', (select count(*) from public.board_members m where m.role = 'kid'),
    'members_giver', (select count(*) from public.board_members m where m.role = 'giver'),
    'wishes', (select count(*) from public.wishes),
    'wishes_granted', (select count(*) from public.wishes w where w.is_granted),
    'wishes_received', (select count(*) from public.wishes w where w.received),
    'wishes_hidden', (select count(*) from public.wishes w where w.hidden),
    'community_pending', (select count(*) from public.wishes w where w.public_status = 'pending'),
    'community_approved', (select count(*) from public.wishes w where w.public_status = 'approved'),
    'community_flagged', (select count(*) from public.wishes w where w.public_status = 'flagged'),
    'open_reports', (select count(*) from public.reports r where r.resolved_at is null),
    'generated_at', now()
  );
end;
$$;

create or replace function public.admin_boards(
  p_limit integer default 50,
  p_offset integer default 0,
  p_search text default null
)
returns table (
  board_id uuid,
  name text,
  created_at timestamptz,
  is_migrated boolean,
  claimed boolean,
  parents integer,
  kids integer,
  givers integer,
  wishes integer,
  granted integer,
  open_reports integer,
  parents_masked text[],
  total_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_like text := '%' || public._escape_like(btrim(coalesce(p_search, ''))) || '%';
begin
  perform public._require_admin();
  return query
  select b.id,
         b.name,
         b.created_at,
         b.legacy_key is not null,
         (b.legacy_key is null or exists (
            select 1 from public.board_claims c where c.board_id = b.id and c.used_at is not null)),
         coalesce(m.parents, 0)::integer,
         coalesce(m.kids, 0)::integer,
         coalesce(m.givers, 0)::integer,
         coalesce(w.total, 0)::integer,
         coalesce(w.granted, 0)::integer,
         coalesce(r.open, 0)::integer,
         pm.emails,
         count(*) over ()
  from public.boards b
  left join lateral (
    select count(*) filter (where bm.role = 'parent') as parents,
           count(*) filter (where bm.role = 'kid') as kids,
           count(*) filter (where bm.role = 'giver') as givers
    from public.board_members bm where bm.board_id = b.id
  ) m on true
  left join lateral (
    select count(*) as total, count(*) filter (where wi.is_granted) as granted
    from public.wishes wi where wi.board_id = b.id
  ) w on true
  left join lateral (
    select count(*) as open
    from public.reports rp where rp.board_id = b.id and rp.resolved_at is null
  ) r on true
  left join lateral (
    select array_agg(public._mask_email(u.email) order by u.email) as emails
    from public.board_members bm
    join auth.users u on u.id = bm.user_id
    where bm.board_id = b.id and bm.role = 'parent' and u.email is not null
  ) pm on true
  where btrim(coalesce(p_search, '')) = '' or b.name ilike v_like
  order by b.created_at desc, b.id
  limit v_limit offset v_offset;
end;
$$;

-- Kids appear by their first name only. Grant notes are never returned.
-- Secret Santa names only appear when p_show_givers is true (and that is logged).
create or replace function public.admin_wishes(
  p_limit integer default 50,
  p_offset integer default 0,
  p_search text default null,
  p_board uuid default null,
  p_status text default null,
  p_community text default null,
  p_hidden boolean default null,
  p_reported boolean default null,
  p_show_givers boolean default false
)
returns table (
  wish_id uuid,
  board_id uuid,
  board_name text,
  first_name text,
  wish text,
  status text,
  is_granted boolean,
  received boolean,
  hidden boolean,
  share_public boolean,
  public_status text,
  report_count integer,
  created_at timestamptz,
  granted_by text,
  total_count bigint
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_admin uuid := public._require_admin();
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_like text := '%' || public._escape_like(btrim(coalesce(p_search, ''))) || '%';
  v_show boolean := coalesce(p_show_givers, false);
begin
  if p_status is not null and p_status not in ('open', 'granted', 'received') then
    raise exception 'Unknown status filter.';
  end if;
  if p_community is not null and p_community not in ('none', 'pending', 'approved', 'flagged') then
    raise exception 'Unknown community filter.';
  end if;
  if v_show then
    insert into public.admin_audit (admin_id, action, target)
    values (v_admin, 'reveal_givers', p_board);
  end if;

  return query
  select w.id,
         w.board_id,
         b.name,
         split_part(btrim(w.name), ' ', 1),
         w.wish,
         case when w.received then 'received' when w.is_granted then 'granted' else 'open' end,
         w.is_granted,
         w.received,
         w.hidden,
         w.share_public,
         w.public_status,
         w.report_count,
         w.created_at,
         case when v_show then g.granted_by end,
         count(*) over ()
  from public.wishes w
  join public.boards b on b.id = w.board_id
  left join public.grants g on g.wish_id = w.id
  where (p_board is null or w.board_id = p_board)
    and (p_status is null
         or p_status = case when w.received then 'received' when w.is_granted then 'granted' else 'open' end)
    and (p_community is null or w.public_status = p_community)
    and (p_hidden is null or w.hidden = p_hidden)
    and (p_reported is null or (w.report_count > 0) = p_reported)
    and (btrim(coalesce(p_search, '')) = ''
         or w.wish ilike v_like
         or split_part(btrim(w.name), ' ', 1) ilike v_like
         or b.name ilike v_like)
  order by w.created_at desc, w.id
  limit v_limit offset v_offset;
end;
$$;

-- Moderation: simple, admin-checked and recorded in admin_audit.
create or replace function public.admin_set_wish_hidden(p_wish uuid, p_hidden boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_admin uuid := public._require_admin();
begin
  update public.wishes set hidden = coalesce(p_hidden, true) where id = p_wish;
  if not found then
    raise exception 'That wish could not be found.';
  end if;
  insert into public.admin_audit (admin_id, action, target)
  values (v_admin, case when coalesce(p_hidden, true) then 'hide_wish' else 'unhide_wish' end, p_wish);
end;
$$;

-- Dismisses all open reports on a wish. A wish that was auto-hidden by reports
-- goes back to the community board.
create or replace function public.admin_clear_reports(p_wish uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_admin uuid := public._require_admin();
begin
  if not exists (select 1 from public.wishes w where w.id = p_wish) then
    raise exception 'That wish could not be found.';
  end if;
  update public.reports set resolved_at = now() where wish_id = p_wish and resolved_at is null;
  update public.wishes
     set report_count = 0,
         public_status = case when public_status = 'flagged' then 'approved' else public_status end
   where id = p_wish;
  insert into public.admin_audit (admin_id, action, target) values (v_admin, 'clear_reports', p_wish);
end;
$$;

-- ---------------------------------------------------------------------------
-- Function privileges (Supabase grants EXECUTE to PUBLIC by default)
-- ---------------------------------------------------------------------------

revoke all on function public._mask_email(text) from public, anon, authenticated;
revoke all on function public._escape_like(text) from public, anon, authenticated;
revoke all on function public._require_admin() from public, anon, authenticated;
revoke all on function public.grant_app_admin(text) from public, anon, authenticated;
revoke all on function public.revoke_app_admin(text) from public, anon, authenticated;

revoke all on function public.is_app_admin() from public, anon;
revoke all on function public.admin_stats() from public, anon;
revoke all on function public.admin_boards(integer, integer, text) from public, anon;
revoke all on function public.admin_wishes(integer, integer, text, uuid, text, text, boolean, boolean, boolean) from public, anon;
revoke all on function public.admin_set_wish_hidden(uuid, boolean) from public, anon;
revoke all on function public.admin_clear_reports(uuid) from public, anon;

grant execute on function public.is_app_admin() to authenticated;
grant execute on function public.admin_stats() to authenticated;
grant execute on function public.admin_boards(integer, integer, text) to authenticated;
grant execute on function public.admin_wishes(integer, integer, text, uuid, text, text, boolean, boolean, boolean) to authenticated;
grant execute on function public.admin_set_wish_hidden(uuid, boolean) to authenticated;
grant execute on function public.admin_clear_reports(uuid) to authenticated;

-- ==== SHARED BODY (keep supabase/schema.sql in sync: npm run build:schema) ====

do $guard$
begin
  if to_regclass('public.app_admins') is null or to_regprocedure('public._require_admin()') is null then
    raise exception 'Run 005_owner_dashboard.sql before this file.';
  end if;
end $guard$;

-- People who have signed in with an email (not anonymous kids or Secret Santas).
-- Returns the full email, any first name on a board, when they first appeared,
-- last sign-in, and each board role. Limited to 200 rows per call.
create or replace function public.admin_parents(
  p_limit integer default 50,
  p_offset integer default 0,
  p_search text default null
)
returns table (
  user_id uuid,
  email text,
  display_name text,
  first_seen_at timestamptz,
  last_sign_in_at timestamptz,
  boards jsonb,
  total_count bigint
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_admin uuid := public._require_admin();
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_like text := '%' || public._escape_like(btrim(coalesce(p_search, ''))) || '%';
begin
  insert into public.admin_audit (admin_id, action)
  values (v_admin, 'list_parents');

  return query
  with parents as (
    select u.id as user_id,
           u.email::text as email,
           (select string_agg(distinct n, ', ' order by n)
              from (
                select nullif(btrim(m.display_name), '') as n
                from public.board_members m
                where m.user_id = u.id
              ) names
              where n is not null) as display_name,
           u.created_at as first_seen_at,
           u.last_sign_in_at,
           (select coalesce(jsonb_agg(
                      jsonb_build_object(
                        'board_id', b.id,
                        'board_name', b.name,
                        'role', m.role
                      ) order by b.name, m.role
                    ), '[]'::jsonb)
              from public.board_members m
              join public.boards b on b.id = m.board_id
             where m.user_id = u.id) as boards
    from auth.users u
    where coalesce(u.is_anonymous, false) = false
      and u.email is not null
      and btrim(u.email) <> ''
  )
  select p.user_id,
         p.email,
         p.display_name::text,
         p.first_seen_at,
         p.last_sign_in_at,
         p.boards,
         count(*) over ()::bigint
  from parents p
  where btrim(coalesce(p_search, '')) = ''
     or p.email ilike v_like
     or coalesce(p.display_name, '') ilike v_like
     or exists (
          select 1
          from jsonb_array_elements(p.boards) j
          where j->>'board_name' ilike v_like
             or j->>'role' ilike v_like
        )
  order by p.last_sign_in_at desc nulls last, p.first_seen_at desc, p.email, p.user_id
  limit v_limit offset v_offset;
end;
$$;

revoke all on function public.admin_parents(integer, integer, text) from public, anon, authenticated;
grant execute on function public.admin_parents(integer, integer, text) to authenticated;

-- Last result: the one-time claim code for the migrated board (if any).
select * from public._issue_legacy_claim_code();
