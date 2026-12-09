-- 0527 · Reparto: solo cuenta como disponible en una cola quien atiende su marca y su embudo (9-dic-2026, cliente:
-- «hay 916 leads por asignar, pero los vendedores no tienen cola ni tope de leads»).
-- Diagnóstico: los 916 eran pedidos (Pedidos → Pendientes), no conversaciones. Las conversaciones que sí esperaban asesor
-- (8) estaban en «VE · Información general», cuyos miembros conectados (Sofía Cabrita, Kevin Bellingham) tienen en su
-- alcance solo los embudos Ventas y Pedidos. assign_conversation ya filtra por user_scope_ok y no se las asigna, pero
-- eligible_members solo miraba la marca: el header decía «Sigue Sofía», «N cupos libres», y nadie veía por qué esperaban.
-- Ahora una sola regla (kenex_meta.member_covers_queue) decide si el alcance de la persona cubre la cola; la usan
-- eligible_members (reparto, header, «Sigue …», cupos, reordenamiento) y admin_round_robin_queues, que además cuenta
-- los conectados que no la atienden para explicarlo en el panel de Reparto.

create or replace function kenex_meta.member_covers_queue(p_user uuid, p_country text, p_brand text, p_vertical text)
returns boolean language sql stable security definer set search_path = '' as $$
  select (p_brand is null
          or kenex_meta.user_brands(p_user, p_country) is null
          or p_brand = any (kenex_meta.user_brands(p_user, p_country)))
     and (p_vertical is null
          or exists (select 1 from public.memberships m
                      where m.user_id = p_user and m.active and (m.country is null or m.country = p_country)
                        and (m.verticals is null or p_vertical = any (m.verticals))))
$$;
revoke all on function kenex_meta.member_covers_queue(uuid, text, text, text) from public, anon, authenticated;

create or replace function kenex_meta.eligible_members(p_queue_id uuid, p_exclude_user uuid, p_brand text)
returns table(queue_member_id uuid, user_id uuid, last_assigned_at timestamptz, open_count integer, max_concurrent integer)
language sql stable set search_path = '' as $$
  with loc as (
    select q.id, q.country, coalesce(p_brand, q.brand) as brand, q.vertical from public.queues q where q.id = p_queue_id and q.active
  ),
  cand as (
    select qm.id as queue_member_id, qm.user_id, qm.last_assigned_at,
           (select count(*) from public.conversations cv
             where cv.assignee_user_id = qm.user_id and cv.status in ('open','pending'))::int as open_count,
           (select m.max_concurrent from public.memberships m
             where m.user_id = qm.user_id and m.active and m.role in ('agent','supervisor','admin')
               and (m.country = loc.country or m.country is null)
             order by (m.country is null), array_position(array['agent','supervisor','admin'], m.role)
             limit 1) as max_concurrent
      from loc
      join public.queue_members qm on qm.queue_id = loc.id and qm.active
      join public.profiles p on p.id = qm.user_id and p.active
      join public.user_presence up on up.user_id = qm.user_id
                                  and up.status = 'online'
                                  and up.last_seen_at > now() - interval '3 minutes'
     where (p_exclude_user is null or qm.user_id <> p_exclude_user)
       and kenex_meta.in_shift(qm.user_id, loc.country)
       and not exists (
         select 1 from public.absences a
          where a.user_id = qm.user_id and now() >= a.starts_at and now() < a.ends_at)
       -- 0463: out of the round robin after an inactivity release, until they write or press «Volver al reparto»
       and not exists (
         select 1 from public.advisor_idle_marks im
          where im.user_id = qm.user_id and im.country = loc.country and im.cleared_at is null)
       -- 0527: brand and funnel of the queue inside the person's scope
       and kenex_meta.member_covers_queue(qm.user_id, loc.country, loc.brand, loc.vertical)
  )
  select queue_member_id, user_id, last_assigned_at, open_count, max_concurrent
    from cand
   where max_concurrent is not null and open_count < max_concurrent
   order by last_assigned_at asc nulls first, open_count asc, user_id
$$;

drop function if exists public.admin_round_robin_queues(text);
create function public.admin_round_robin_queues(p_country text)
returns table(queue_id uuid, name text, brand text, vertical text, waiting integer, oldest_wait_at timestamptz, members integer,
              members_online integer, eligible integer, next_names text[], free_slots integer, member_ids uuid[],
              members_out_of_scope integer)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not (app.is_platform_admin() or app.can(p_country, 'equipo', 'view')) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  return query
  with w as (
    select c.queue_id as qid, count(*)::int as n, min(coalesce(c.last_inbound_at, c.created_at)) as oldest
      from public.conversations c
     where c.country = p_country and c.handled_by = 'human' and c.assignee_user_id is null
       and c.status in ('open','pending') and not ('test' = any (c.labels))
     group by c.queue_id
  ),
  online as (
    select qm.queue_id, qm.user_id from public.queue_members qm
      join public.profiles p on p.id = qm.user_id and p.active
      join public.user_presence up on up.user_id = qm.user_id and up.status = 'online' and up.last_seen_at > now() - interval '3 minutes'
     where qm.active
  )
  select q.id, q.name, q.brand, q.vertical,
         coalesce(w.n, 0), w.oldest,
         (select count(*) from public.queue_members qm join public.profiles p on p.id = qm.user_id and p.active
           where qm.queue_id = q.id and qm.active)::int,
         (select count(*) from online o where o.queue_id = q.id)::int,
         (select count(*) from kenex_meta.eligible_members(q.id, null, q.brand))::int,
         (select array_agg(coalesce(nullif(split_part(p.full_name, ' ', 1), ''), p.email) order by e.last_assigned_at asc nulls first, e.open_count asc, e.user_id)
            from kenex_meta.eligible_members(q.id, null, q.brand) e join public.profiles p on p.id = e.user_id),
         (select coalesce(sum(e.max_concurrent - e.open_count), 0) from kenex_meta.eligible_members(q.id, null, q.brand) e)::int,
         (select array_agg(qm.user_id) from public.queue_members qm join public.profiles p on p.id = qm.user_id and p.active
           where qm.queue_id = q.id and qm.active),
         (select count(*) from online o
           where o.queue_id = q.id and not kenex_meta.member_covers_queue(o.user_id, q.country, q.brand, q.vertical))::int
    from public.queues q
    left join w on w.qid = q.id
   where q.country = p_country and q.active
  union all
  -- conversaciones sin cola (ninguna regla las tomó): se muestran para que no se pierdan
  select null::uuid, 'Sin cola'::text, null::text, null::text, w.n, w.oldest, 0, 0, 0, null::text[], 0, null::uuid[], 0
    from w where w.qid is null
   order by 5 desc, 2;
end $$;
revoke all on function public.admin_round_robin_queues(text) from public, anon;
grant execute on function public.admin_round_robin_queues(text) to authenticated, service_role;

-- Colas alineadas con el alcance de cada persona (una sola vez; el alcance es lo que se configuró a mano del 6 al 9-dic).
-- Al 9-dic «Información general» tenía como miembros a quienes no atienden Información, y quienes sí la atienden
-- (Yeisy, Gianfranco, Sebastián, McKervin, Andrés Moguea) no estaban en la cola. En adelante Usuarios → Editar avisa en
-- cada cola que el alcance de la persona no cubre.
-- 1) Fuera de las colas que su alcance no cubre (nunca recibían de ellas: assign_conversation ya filtraba por alcance).
update public.queue_members qm
   set active = false
  from public.queues q
 where q.id = qm.queue_id and q.active and qm.active
   and not kenex_meta.member_covers_queue(qm.user_id, q.country, q.brand, q.vertical);
-- 2) Dentro de las colas cuyo embudo eligió expresamente en su alcance (asesores y supervisores que ven conversaciones).
--    Quien fue sacado a propósito de una cola (fila inactiva) se respeta.
insert into public.queue_members (queue_id, user_id, active)
select q.id, m.user_id, true
  from public.queues q
  join public.memberships m on m.active and m.country = q.country and m.role in ('agent','supervisor')
                           and m.verticals is not null and q.vertical = any (m.verticals)
  join public.roles r on r.id = m.role_id and coalesce((r.permissions->'conversaciones'->>'view')::boolean, false)
  join public.profiles p on p.id = m.user_id and p.active
 where q.active
   and kenex_meta.member_covers_queue(m.user_id, q.country, q.brand, q.vertical)
on conflict (queue_id, user_id) do nothing;
