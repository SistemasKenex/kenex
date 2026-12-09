drop function if exists public.admin_round_robin_queues(text);
-- 0468: Reparto por cola. Cuántas conversaciones esperan asesor en cada cola, desde cuándo,
-- y a quién le toca después en esa cola (mismo orden que assign_conversation, sin la preferencia
-- por el asesor de los últimos 60 días, que depende de cada cliente).
create or replace function public.admin_round_robin_queues(p_country text)
returns table(queue_id uuid, name text, brand text, vertical text, waiting int, oldest_wait_at timestamptz,
              members int, members_online int, eligible int, next_names text[], free_slots int, member_ids uuid[])
language plpgsql stable security definer set search_path to ''
as $$
begin
  if not (app.is_platform_admin() or app.has_role(p_country, array['admin','supervisor'])) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  return query
  with w as (
    select c.queue_id as qid, count(*)::int as n, min(coalesce(c.last_inbound_at, c.created_at)) as oldest
      from public.conversations c
     where c.country = p_country and c.handled_by = 'human' and c.assignee_user_id is null
       and c.status in ('open','pending') and not ('test' = any (c.labels))
     group by c.queue_id
  )
  select q.id, q.name, q.brand, q.vertical,
         coalesce(w.n, 0), w.oldest,
         (select count(*) from public.queue_members qm join public.profiles p on p.id = qm.user_id and p.active
           where qm.queue_id = q.id and qm.active)::int,
         (select count(*) from public.queue_members qm join public.profiles p on p.id = qm.user_id and p.active
            join public.user_presence up on up.user_id = qm.user_id and up.status = 'online' and up.last_seen_at > now() - interval '3 minutes'
           where qm.queue_id = q.id and qm.active)::int,
         (select count(*) from kenex_meta.eligible_members(q.id, null, q.brand))::int,
         (select array_agg(coalesce(nullif(split_part(p.full_name, ' ', 1), ''), p.email) order by e.last_assigned_at asc nulls first, e.open_count asc, e.user_id)
            from kenex_meta.eligible_members(q.id, null, q.brand) e join public.profiles p on p.id = e.user_id),
         (select coalesce(sum(e.max_concurrent - e.open_count), 0) from kenex_meta.eligible_members(q.id, null, q.brand) e)::int,
         (select array_agg(qm.user_id) from public.queue_members qm join public.profiles p on p.id = qm.user_id and p.active
           where qm.queue_id = q.id and qm.active)
    from public.queues q
    left join w on w.qid = q.id
   where q.country = p_country and q.active
  union all
  -- conversaciones sin cola (ninguna regla las tomó): se muestran para que no se pierdan
  select null::uuid, 'Sin cola'::text, null::text, null::text, w.n, w.oldest, 0, 0, 0, null::text[], 0, null::uuid[]
    from w where w.qid is null
   order by 5 desc, 2;
end $$;

revoke all on function public.admin_round_robin_queues(text) from public, anon;
grant execute on function public.admin_round_robin_queues(text) to authenticated;
