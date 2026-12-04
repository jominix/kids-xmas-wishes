-- Wish Board v2: owner-only parents list (full email addresses).
--
-- Run this whole file once in the Supabase SQL Editor, AFTER 005_owner_dashboard.sql:
--   https://supabase.com/dashboard/project/taxvjwiovibvdyfxbhqv/sql/new
-- It is idempotent: running it again is safe and changes no wish, grant, board
-- or admin allowlist.
--
-- Then open https://jominix.github.io/kids-xmas-wishes/#admin and use the
-- Parents section (and Download CSV). You must already be an app admin
-- (see 005:  select public.grant_app_admin('your email');  typed only in the
-- SQL Editor, never stored in the repo).
--
-- Design:
--   * Emails are not copied into a public table. They stay in auth.users and
--     are read only by admin_parents, a SECURITY DEFINER function with
--     search_path = '' that calls _require_admin() first and raises
--     "Not authorised." otherwise.
--   * Execute is revoked from public and anon, and granted only to
--     authenticated. The function still refuses anyone not in app_admins.
--   * admin_stats, admin_boards and admin_wishes still never return a full
--     email. Family settings, the community board, member lists and realtime
--     are unchanged and still have no email column.
--   * Each successful call is recorded in admin_audit as list_parents.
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
-- ==== END SHARED BODY ====

select 'Parents list installed. Open the owner dashboard (#admin) to see emails. They are visible only to app admins.' as next_step;
