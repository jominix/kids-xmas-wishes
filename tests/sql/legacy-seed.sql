-- Sample data written through the OLD v1 RPCs, on a throwaway database only.
-- Never run against the live project.
create schema if not exists test_data;
drop table if exists test_data.snapshot;

do $$
declare
  v_token uuid;
  w1 public.wishes;
  w2 public.wishes;
  w3 public.wishes;
begin
  v_token := public.set_parent_pin('2468');
  w1 := public.add_wish('Alex', 8, 'a paper kite', 'to fly in the park', '⭐');
  w2 := public.add_wish('Bea Rose', 7, 'paints', '', '🎀');
  w3 := public.add_wish('Cal', null, 'a secret book', 'shh', '🦊');
  perform public.grant_wish(w1.id, 'Uncle Sam', 'I will wrap it');
  perform public.parent_hide_wish(v_token, w3.id, true);
  perform public.parent_mark_received(v_token, w2.id, true);
end $$;

create table test_data.snapshot as
select w.id, w.name, w.age, w.wish, w.why, w.avatar, w.created_at, w.received,
       w.hidden, w.is_granted, g.granted_by, g.note, g.id as grant_id
from public.wishes w
left join public.grants g on g.wish_id = w.id;
