-- 0498: the queue of an UNASSIGNED conversation follows its current funnel (brand/vertical/channel).
-- Before: queue_id was sticky. A conversation that went from Garantías/Información to «pedidos» stayed in the old
-- queue, whose members' scope (verticals) no longer covered it, so nobody could take it (9-dic: 6 waiting with
-- people online in Pedidos y postventa).
create or replace function kenex_meta.queue_for_attrs(p_conversation_id uuid)
returns uuid language sql stable set search_path = '' as $$
  select q.id from public.conversations c
    join public.queues q on q.country = c.country and q.active
         and (q.brand is null or q.brand = c.brand)
         and (q.vertical is null or q.vertical = c.vertical)
         and (q.channel_kind is null or q.channel_kind = c.channel_kind)
         and (q.brand is not null or q.vertical is not null or q.channel_kind is not null)
   where c.id = p_conversation_id
   order by ((q.vertical is not null)::int * 4 + (q.brand is not null)::int * 2 + (q.channel_kind is not null)::int) desc,
            q.created_at
   limit 1
$$;
revoke all on function kenex_meta.queue_for_attrs(uuid) from public, anon, authenticated;

create or replace function kenex_meta.assign_queued_sweep()
returns integer language plpgsql security definer set search_path = '' as $$
declare r record; v_queue uuid; v_match uuid; v_n int := 0;
begin
  for r in select id, brand, country, vertical, labels, queue_id from public.conversations
     where handled_by = 'human' and assignee_user_id is null and status in ('open','pending')
       and not ('test' = any (coalesce(labels, '{}')))
     order by coalesce(last_inbound_at, created_at) asc limit 200
  loop
    -- 0498: realign the queue with the current funnel before looking for someone
    v_match := kenex_meta.queue_for_attrs(r.id);
    if v_match is not null and v_match is distinct from r.queue_id then
      update public.conversations set queue_id = v_match where id = r.id and assignee_user_id is null;
    end if;
    v_queue := kenex_meta.resolve_queue(r.id);
    continue when v_queue is null;
    -- 0484: someone eligible whose scope (brands, funnels, labels) covers it; otherwise it waits without logging every minute
    continue when not exists (select 1 from kenex_meta.eligible_members(v_queue, null, r.brand) e
                               where kenex_meta.user_scope_ok(e.user_id, r.country, r.brand, r.vertical, r.labels));
    if public.assign_conversation(r.id, 'new') is not null then v_n := v_n + 1; end if;
  end loop;
  return v_n;
end $$;
