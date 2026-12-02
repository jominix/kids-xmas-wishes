-- Wish Board v2: owner dashboard (site-wide, read-mostly admin view).
--
-- Run this whole file once in the Supabase SQL Editor, AFTER 004_multi_family.sql:
--   https://supabase.com/dashboard/project/taxvjwiovibvdyfxbhqv/sql/new
-- It is idempotent: running it again is safe and changes no wish, grant or board.
--
-- Then, after you have signed in on the site at least once with your email, run
-- this ONE line yourself in the SQL Editor, typing your own email (it is never
-- stored in the repo):
--
--   select public.grant_app_admin('you@example.com');
--
-- and open https://jominix.github.io/kids-xmas-wishes/#admin
--
-- Design:
--   * app_admins is an allowlist of auth user ids. RLS is on and there is no
--     client policy and no grant, so the API can never read or change it.
--   * Every admin_* function is SECURITY DEFINER with search_path = '' and raises
--     "Not authorised." unless auth.uid() is in app_admins. They are read-only
--     (stats and paginated lists), except two small moderation actions that are
--     recorded in admin_audit.
--   * grant_app_admin and revoke_app_admin are for the SQL Editor only: execute
--     is revoked from public, anon and authenticated.
--   * Privacy: kids appear by first name only. Share codes, claim hashes and
--     grant notes are never returned. Parent emails are masked (d***@host).
--     Secret Santa names are left out unless admin_wishes is called with
--     p_show_givers = true, and each such call is logged in admin_audit.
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
-- ==== END SHARED BODY ====

select 'Owner dashboard installed. Next: sign in on the site once, then run  select public.grant_app_admin(''your email'');' as next_step;
