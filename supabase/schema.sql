-- Christmas Wish Board schema for a free Supabase project.
-- Run this once in the Supabase SQL Editor (Dashboard > SQL Editor > New query).
-- Do not put the service_role key in the website. The anon key is public by design.
-- pgcrypto is installed in the extensions schema, as on Supabase. PIN functions
-- must call extensions.crypt and extensions.gen_salt, not the unqualified names.
--
-- Privacy: Secret Santa names and notes live in public.grants, which has no
-- public SELECT policy. The public only sees wishes.is_granted. Parents read
-- granter details through a PIN-protected RPC that issues a short session token.

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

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
  wish_id uuid not null unique references public.wishes(id) on delete cascade,
  granted_by text not null check (char_length(trim(granted_by)) between 1 and 30),
  note text not null default '' check (char_length(note) <= 160),
  granted_at timestamptz not null default now(),
  undo_token uuid not null default gen_random_uuid()
);

create table if not exists public.parent_settings (
  id integer primary key default 1 check (id = 1),
  pin_hash text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.parent_sessions (
  token uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create table if not exists public.pin_attempts (
  id bigserial primary key,
  attempted_at timestamptz not null default now(),
  success boolean not null
);

create table if not exists public.action_log (
  id bigserial primary key,
  kind text not null,
  at timestamptz not null default now()
);

create index if not exists wishes_created_at_idx on public.wishes (created_at desc);
create index if not exists action_log_kind_at_idx on public.action_log (kind, at);
create index if not exists pin_attempts_at_idx on public.pin_attempts (attempted_at);
create index if not exists parent_sessions_expires_idx on public.parent_sessions (expires_at);

alter table public.wishes enable row level security;
alter table public.grants enable row level security;
alter table public.parent_settings enable row level security;
alter table public.parent_sessions enable row level security;
alter table public.pin_attempts enable row level security;
alter table public.action_log enable row level security;

revoke all on table public.wishes from public, anon, authenticated;
revoke all on table public.grants from public, anon, authenticated;
revoke all on table public.parent_settings from public, anon, authenticated;
revoke all on table public.parent_sessions from public, anon, authenticated;
revoke all on table public.pin_attempts from public, anon, authenticated;
revoke all on table public.action_log from public, anon, authenticated;

grant select on table public.wishes to anon, authenticated;

drop policy if exists "public can read visible wishes" on public.wishes;
create policy "public can read visible wishes"
  on public.wishes
  for select
  to anon, authenticated
  using (hidden = false);

-- Realtime: clients only receive wish rows they can SELECT (no granter names).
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

create or replace function public._allowed_avatars()
returns text[]
language sql
immutable
as $$
  select array[
    '🎄','🎁','⭐','❄️','🎅','🦌','⛄','🔔','🍪',
    '🧸','🦄','🦊','🐧','🐻','🎀','🌟','🍭','🕊️'
  ];
$$;

create or replace function public._purge_old_logs()
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.action_log where at < now() - interval '3 days';
  delete from public.pin_attempts where attempted_at < now() - interval '3 days';
  delete from public.parent_sessions where expires_at < now();
$$;

create or replace function public._assert_rate(p_kind text, p_max integer, p_within interval, p_message text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._purge_old_logs();
  if (select count(*) from public.action_log where kind = p_kind and at > now() - p_within) >= p_max then
    raise exception '%', p_message;
  end if;
end;
$$;

create or replace function public._log_action(p_kind text)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.action_log (kind) values (p_kind);
$$;

create or replace function public._require_parent(p_token uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._purge_old_logs();
  if p_token is null or not exists (
    select 1 from public.parent_sessions
    where token = p_token and expires_at > now()
  ) then
    raise exception 'Parent mode is locked. Please unlock with the parent PIN.';
  end if;
end;
$$;

create or replace function public._valid_pin(p_pin text)
returns boolean
language sql
immutable
as $$
  select p_pin is not null and p_pin ~ '^[0-9]{4,8}$';
$$;

create or replace function public.list_wishes()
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
  is_granted boolean
)
language sql
stable
security definer
set search_path = public
as $$
  select w.id, w.name, w.age, w.wish, w.why, w.avatar,
         w.created_at, w.received, w.received_at, w.is_granted
  from public.wishes w
  where w.hidden = false
  order by w.created_at desc;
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
  v_name := trim(p_name);
  v_wish := trim(p_wish);
  v_why := coalesce(trim(p_why), '');
  v_avatar := coalesce(p_avatar, '🎄');
  v_age := p_age;

  if v_name is null or char_length(v_name) < 1 then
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
  if v_wish is null or char_length(v_wish) < 1 then
    raise exception 'Please write the gift you wish for.';
  end if;
  if char_length(v_wish) > 140 or char_length(v_why) > 220 then
    raise exception 'Please shorten that a little.';
  end if;
  if p_age is not null and (p_age < 1 or p_age > 17) then
    raise exception 'Age, if you add one, should be a number from 1 to 17.';
  end if;
  if v_avatar <> all (public._allowed_avatars()) then
    v_avatar := '🎄';
  end if;
end;
$$;

create or replace function public.add_wish(
  p_name text,
  p_age integer,
  p_wish text,
  p_why text,
  p_avatar text
)
returns public.wishes
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.wishes;
  v_name text;
  v_age integer;
  v_wish text;
  v_why text;
  v_avatar text;
begin
  perform public._assert_rate('wish', 8, interval '2 minutes', 'The board is a little busy. Please wait a minute and try again.');
  perform public._assert_rate('wish', 80, interval '1 day', 'This board has had a lot of wishes today. Please try again tomorrow, or ask a parent to tidy the board.');

  select p.v_name, p.v_age, p.v_wish, p.v_why, p.v_avatar
    into v_name, v_age, v_wish, v_why, v_avatar
  from public._prepare_wish(p_name, p_age, p_wish, p_why, p_avatar) p;

  insert into public.wishes (name, age, wish, why, avatar)
  values (v_name, v_age, v_wish, v_why, v_avatar)
  returning * into v_row;

  perform public._log_action('wish');
  return v_row;
end;
$$;

create or replace function public.grant_wish(
  p_wish_id uuid,
  p_granted_by text,
  p_note text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token uuid;
  v_by text := trim(p_granted_by);
  v_note text := coalesce(trim(p_note), '');
begin
  perform public._assert_rate('grant', 8, interval '2 minutes', 'Please wait a little before granting another wish.');
  perform public._assert_rate('grant', 80, interval '1 day', 'There have been a lot of grants today. Please try again later.');

  if v_by is null or char_length(v_by) < 1 then
    v_by := 'Secret Santa';
  end if;
  if char_length(v_by) > 30 or char_length(v_note) > 160 then
    raise exception 'Please shorten that a little.';
  end if;

  if not exists (select 1 from public.wishes where id = p_wish_id and hidden = false) then
    raise exception 'That wish could not be found.';
  end if;
  if exists (select 1 from public.wishes where id = p_wish_id and (is_granted or received)) then
    raise exception 'This wish is already being granted or has been received.';
  end if;

  insert into public.grants (wish_id, granted_by, note)
  values (p_wish_id, v_by, v_note)
  returning undo_token into v_token;

  update public.wishes
     set is_granted = true
   where id = p_wish_id;

  perform public._log_action('grant');
  return v_token;
end;
$$;

create or replace function public.undo_grant(
  p_wish_id uuid,
  p_undo_token uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_undo_token is null or not exists (
    select 1 from public.grants
    where wish_id = p_wish_id and undo_token = p_undo_token
  ) then
    raise exception 'You can only undo a grant from the browser that made it, or from parent mode.';
  end if;

  delete from public.grants where wish_id = p_wish_id and undo_token = p_undo_token;
  update public.wishes
     set is_granted = false
   where id = p_wish_id and received = false;
end;
$$;

create or replace function public.has_parent_pin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.parent_settings where id = 1);
$$;

create or replace function public.set_parent_pin(p_pin text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token uuid;
begin
  if not public._valid_pin(p_pin) then
    raise exception 'Please use a PIN of 4 to 8 digits.';
  end if;
  if exists (select 1 from public.parent_settings where id = 1) then
    raise exception 'A parent PIN is already set. Unlock with that PIN, then change it if you need to.';
  end if;

  insert into public.parent_settings (id, pin_hash)
  values (1, extensions.crypt(p_pin, extensions.gen_salt('bf'::text, 10)));

  insert into public.parent_sessions (expires_at)
  values (now() + interval '8 hours')
  returning token into v_token;

  return v_token;
end;
$$;

create or replace function public.unlock_parent(p_pin text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hash text;
  v_token uuid;
  v_failures integer;
begin
  perform public._purge_old_logs();

  select count(*) into v_failures
  from public.pin_attempts
  where success = false and attempted_at > now() - interval '10 minutes';

  if v_failures >= 5 then
    raise exception 'Too many PIN tries. Please wait a few minutes and try again.';
  end if;

  if not public._valid_pin(p_pin) then
    insert into public.pin_attempts (success) values (false);
    raise exception 'Please use a PIN of 4 to 8 digits.';
  end if;

  select pin_hash into v_hash from public.parent_settings where id = 1;
  if v_hash is null then
    raise exception 'No parent PIN is set yet.';
  end if;

  if v_hash <> extensions.crypt(p_pin, v_hash) then
    insert into public.pin_attempts (success) values (false);
    raise exception 'That PIN is not correct.';
  end if;

  insert into public.pin_attempts (success) values (true);
  insert into public.parent_sessions (expires_at)
  values (now() + interval '8 hours')
  returning token into v_token;
  return v_token;
end;
$$;

create or replace function public.change_parent_pin(p_token uuid, p_new_pin text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._require_parent(p_token);
  if not public._valid_pin(p_new_pin) then
    raise exception 'Please use a PIN of 4 to 8 digits.';
  end if;
  update public.parent_settings
     set pin_hash = extensions.crypt(p_new_pin, extensions.gen_salt('bf'::text, 10)),
         updated_at = now()
   where id = 1;
end;
$$;

create or replace function public.parent_board(p_token uuid)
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
  granted_by text,
  grant_note text
)
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._require_parent(p_token);
  return query
    select w.id, w.name, w.age, w.wish, w.why, w.avatar,
           w.created_at, w.received, w.received_at, w.hidden, w.is_granted,
           g.granted_by, g.note
    from public.wishes w
    left join public.grants g on g.wish_id = w.id
    order by w.created_at desc;
end;
$$;

create or replace function public.parent_delete_wish(p_token uuid, p_wish_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public._require_parent(p_token);
  if not exists (select 1 from public.wishes where id = p_wish_id) then
    raise exception 'That wish could not be found.';
  end if;
  delete from public.grants where wish_id = p_wish_id;
  delete from public.wishes where id = p_wish_id;
end;
$$;

create or replace function public.parent_update_wish(
  p_token uuid,
  p_wish_id uuid,
  p_name text,
  p_age integer,
  p_wish text,
  p_why text,
  p_avatar text
)
returns public.wishes
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.wishes;
  v_name text;
  v_age integer;
  v_wish text;
  v_why text;
  v_avatar text;
begin
  perform public._require_parent(p_token);
  if not exists (select 1 from public.wishes where id = p_wish_id) then
    raise exception 'That wish could not be found.';
  end if;

  select p.v_name, p.v_age, p.v_wish, p.v_why, p.v_avatar
    into v_name, v_age, v_wish, v_why, v_avatar
  from public._prepare_wish(p_name, p_age, p_wish, p_why, p_avatar) p;

  update public.wishes
     set name = v_name,
         age = v_age,
         wish = v_wish,
         why = v_why,
         avatar = v_avatar
   where id = p_wish_id
  returning * into v_row;

  return v_row;
end;
$$;

create or replace function public.parent_clear_wishes(p_token uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  perform public._require_parent(p_token);
  delete from public.grants;
  delete from public.wishes;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.parent_hide_wish(p_token uuid, p_wish_id uuid, p_hidden boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._require_parent(p_token);
  update public.wishes set hidden = coalesce(p_hidden, true) where id = p_wish_id;
  if not found then
    raise exception 'That wish could not be found.';
  end if;
end;
$$;

create or replace function public.parent_mark_received(p_token uuid, p_wish_id uuid, p_received boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._require_parent(p_token);
  update public.wishes
     set received = coalesce(p_received, true),
         received_at = case when coalesce(p_received, true) then now() else null end
   where id = p_wish_id;
  if not found then
    raise exception 'That wish could not be found.';
  end if;
end;
$$;

create or replace function public.parent_undo_grant(p_token uuid, p_wish_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._require_parent(p_token);
  delete from public.grants where wish_id = p_wish_id;
  update public.wishes
     set is_granted = false
   where id = p_wish_id and received = false;
end;
$$;

revoke all on function public._prepare_wish(text, integer, text, text, text) from public;
revoke all on function public._allowed_avatars() from public;
revoke all on function public._purge_old_logs() from public;
revoke all on function public._assert_rate(text, integer, interval, text) from public;
revoke all on function public._log_action(text) from public;
revoke all on function public._require_parent(uuid) from public;
revoke all on function public._valid_pin(text) from public;

grant execute on function public.list_wishes() to anon, authenticated;
grant execute on function public.add_wish(text, integer, text, text, text) to anon, authenticated;
grant execute on function public.grant_wish(uuid, text, text) to anon, authenticated;
grant execute on function public.undo_grant(uuid, uuid) to anon, authenticated;
grant execute on function public.has_parent_pin() to anon, authenticated;
grant execute on function public.set_parent_pin(text) to anon, authenticated;
grant execute on function public.unlock_parent(text) to anon, authenticated;
grant execute on function public.change_parent_pin(uuid, text) to anon, authenticated;
grant execute on function public.parent_board(uuid) to anon, authenticated;
grant execute on function public.parent_delete_wish(uuid, uuid) to anon, authenticated;
grant execute on function public.parent_update_wish(uuid, uuid, text, integer, text, text, text) to anon, authenticated;
grant execute on function public.parent_clear_wishes(uuid) to anon, authenticated;
grant execute on function public.parent_hide_wish(uuid, uuid, boolean) to anon, authenticated;
grant execute on function public.parent_mark_received(uuid, uuid, boolean) to anon, authenticated;
grant execute on function public.parent_undo_grant(uuid, uuid) to anon, authenticated;
