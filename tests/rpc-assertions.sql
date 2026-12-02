-- Shared assertions for a throwaway database only. Never run against the live project.
do $$
declare
  v_token uuid;
  v_token2 uuid;
  v_bad uuid := pg_catalog.gen_random_uuid();
  v_wish public.wishes;
  v_updated public.wishes;
  v_grant uuid;
  v_count integer;
  v_grants integer;
  v_ext_schema text;
begin
  select n.nspname into v_ext_schema
  from pg_extension e
  join pg_namespace n on n.oid = e.extnamespace
  where e.extname = 'pgcrypto';
  if v_ext_schema is distinct from 'extensions' then
    raise exception 'pgcrypto should be installed in schema extensions, found %', v_ext_schema;
  end if;
  if exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('crypt', 'gen_salt')
  ) then
    raise exception 'crypt/gen_salt must not exist in public when mimicking Supabase';
  end if;

  -- Set a PIN only on this throwaway database, never on the live project.
  v_token := public.set_parent_pin('2468');

  begin
    perform public.unlock_parent('0000');
    raise exception 'expected a wrong PIN to be rejected';
  exception
    when others then
      if SQLERRM not like 'That PIN is not correct.%' then
        raise;
      end if;
  end;

  v_token2 := public.unlock_parent('2468');
  if v_token2 is null then
    raise exception 'unlock with the correct PIN should return a session token';
  end if;

  perform public.change_parent_pin(v_token2, '1357');
  v_token := public.unlock_parent('1357');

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
