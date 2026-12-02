-- Parent-mode edit, delete cleanup, and clear-all RPCs.
-- Idempotent: safe to run more than once in the Supabase SQL Editor.
-- Superseded by 004_multi_family.sql. It refuses to run once 004 is applied.
-- On the live project, prefer 003_fix_pgcrypto_schema.sql instead: it includes
-- these functions and also fixes the pgcrypto schema qualification so Set parent
-- PIN works. This file does not set or change the parent PIN.
--
-- pgcrypto lives in the extensions schema on Supabase. Installing it here (if
-- needed) keeps a later setup from putting it in public.

-- Wish Board v2 guard: this file is for the old single-board setup only.
do $guard$
begin
  if to_regclass('public.boards') is not null then
    raise exception 'This database already has Wish Board v2 (004_multi_family.sql). Do not run this older file.';
  end if;
end $guard$;

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;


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
