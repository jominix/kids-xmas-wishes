-- Fix pgcrypto calls in parent PIN functions, and include the parent edit,
-- delete, and clear-all RPCs so this file can be run on its own.
--
-- Idempotent: safe to run more than once in the Supabase SQL Editor.
-- Superseded by 004_multi_family.sql. It refuses to run once 004 is applied.
-- Run this in https://supabase.com/dashboard/project/taxvjwiovibvdyfxbhqv/sql/new
-- This file does not set or change the parent PIN, and it does not write any
-- wish or grant data.
--
-- On Supabase, pgcrypto lives in the extensions schema. The original PIN
-- functions used search_path = public (or later '') and called gen_salt/crypt
-- without a schema, which raises: function gen_salt(unknown, integer) does not exist.
--
-- If you have already applied the original schema.sql, running this file is
-- enough. You do not also need to run 002_parent_edit_delete.sql. If 002 was
-- already applied, this file is still safe to run.

-- Wish Board v2 guard: this file is for the old single-board setup only.
do $guard$
begin
  if to_regclass('public.boards') is not null then
    raise exception 'This database already has Wish Board v2 (004_multi_family.sql). Do not run this older file.';
  end if;
end $guard$;

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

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

revoke all on function public._prepare_wish(text, integer, text, text, text) from public;
revoke all on function public.parent_update_wish(uuid, uuid, text, integer, text, text, text) from public;
revoke all on function public.parent_clear_wishes(uuid) from public;
revoke all on function public.parent_delete_wish(uuid, uuid) from public;

grant execute on function public.add_wish(text, integer, text, text, text) to anon, authenticated;
grant execute on function public.parent_update_wish(uuid, uuid, text, integer, text, text, text) to anon, authenticated;
grant execute on function public.parent_delete_wish(uuid, uuid) to anon, authenticated;
grant execute on function public.parent_clear_wishes(uuid) to anon, authenticated;

grant execute on function public.set_parent_pin(text) to anon, authenticated;
grant execute on function public.unlock_parent(text) to anon, authenticated;
grant execute on function public.change_parent_pin(uuid, text) to anon, authenticated;
