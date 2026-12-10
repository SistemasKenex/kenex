-- 0541 · Popup de Reparto: alcance real (marcas, embudos, canales/etiquetas), presencia diferenciada y orden por cola
-- (Gabriel, 10-dic-2026: rediseño del popup de Reparto para ver el round robin real, activos/pausados/inactivos y canales).
--
-- 1) admin_round_robin: devuelve presence_status ('online' | 'away' | 'away_offline' | 'offline'), idle_out,
--    alcance (brands, verticals, labels), colas cubiertas (queue_ids) y última asignación por cola (queue_last_assigned)
--    para mostrar el orden real del round robin por cola y canal, y separar «Ausente (manual)» de «Desconectado».
-- 2) admin_round_robin_queues: agrega waiting_labels (desglose por canal/etiqueta de las conversaciones en espera)
--    para diagnosticar cuando nadie conectado cubre un canal específico (ej. Cashea vs Shopify).
-- 3) admin_set_round_robin: al activar a una persona, solo la activa en las colas que cubre su alcance
--    (kenex_meta.member_covers_queue), evitando meterla en colas de otra marca o embudo.
-- 4) Limpieza única de queue_members activos fuera de alcance (causados por el toggle anterior).

drop function if exists public.admin_round_robin(text);
create function public.admin_round_robin(p_country text)
returns table(
  user_id uuid,
  full_name text,
  email text,
  role text,
  rr_active boolean,
  queues_active integer,
  queues_total integer,
  online boolean,
  last_seen_at timestamptz,
  has_shifts boolean,
  in_shift boolean,
  absent boolean,
  open_count integer,
  max_concurrent integer,
  last_assigned_at timestamptz,
  eligible boolean,
  next_pos integer,
  reason text,
  presence_status text,
  idle_out boolean,
  brands text[],
  verticals text[],
  labels text[],
  queue_ids uuid[],
  queue_last_assigned jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (app.is_platform_admin() or app.can(p_country, 'equipo', 'view')) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  return query
  with team as (
    select p.id, p.full_name, p.email,
           pm.role, pm.max_concurrent,
           case when pm.role = 'admin' then null else pm.brands end as brands,
           case when pm.role = 'admin' then null else pm.verticals end as verticals,
           case when pm.role = 'admin' then null else pm.labels end as labels
      from public.profiles p
      join lateral (
        select m.role, m.max_concurrent, m.brands, m.verticals, m.labels
          from public.memberships m
         where m.user_id = p.id and m.active and m.role in ('agent','supervisor','admin')
           and (m.country = p_country or m.country is null)
         order by (m.country is null), array_position(array['admin','supervisor','agent'], m.role)
         limit 1
      ) pm on true
     where p.active
  ),
  qm_cov as (
    select qm.user_id, q.id as queue_id, qm.last_assigned_at
      from public.queue_members qm
      join public.queues q on q.id = qm.queue_id and q.active and q.country = p_country
     where qm.active
       and kenex_meta.member_covers_queue(qm.user_id, q.country, q.brand, q.vertical)
  ),
  st as (
    select t.*,
           coalesce((select count(*)::int from qm_cov c where c.user_id = t.id), 0) as queues_active,
           (select count(*)::int from public.queues q where q.active and q.country = p_country) as queues_total,
           (select array_agg(c.queue_id order by c.queue_id) from qm_cov c where c.user_id = t.id) as queue_ids,
           coalesce(
             (select jsonb_object_agg(c.queue_id::text, c.last_assigned_at) from qm_cov c where c.user_id = t.id),
             '{}'::jsonb
           ) as queue_last_assigned,
           (select max(c.last_assigned_at) from qm_cov c where c.user_id = t.id) as last_assigned_at,
           coalesce(up.status = 'online' and up.last_seen_at > now() - interval '3 minutes', false) as online,
           case
             when up.status = 'online' and up.last_seen_at > now() - interval '3 minutes' then 'online'
             when up.status = 'away' and up.last_seen_at > now() - interval '3 minutes' then 'away'
             when up.status = 'away' then 'away_offline'
             else 'offline'
           end as presence_status,
           up.last_seen_at,
           exists (select 1 from public.shifts s where s.user_id = t.id) as has_shifts,
           kenex_meta.in_shift(t.id, p_country) as in_shift,
           exists (select 1 from public.absences a where a.user_id = t.id and now() >= a.starts_at and now() < a.ends_at) as absent,
           exists (select 1 from public.advisor_idle_marks im where im.user_id = t.id and im.country = p_country and im.cleared_at is null) as idle_out,
           (select count(*)::int from public.conversations cv where cv.assignee_user_id = t.id and cv.status in ('open','pending')) as open_count
      from team t
      left join public.user_presence up on up.user_id = t.id
  ),
  ev as (
    select st.*,
           st.queues_active > 0 as rr_on,
           (st.queues_active > 0 and st.online and st.in_shift and not st.absent and not st.idle_out and st.open_count < coalesce(st.max_concurrent, 0)) as ok
      from st
  )
  select ev.id, ev.full_name, ev.email, ev.role, ev.rr_on, ev.queues_active, ev.queues_total, ev.online, ev.last_seen_at,
         ev.has_shifts, ev.in_shift, ev.absent, ev.open_count, ev.max_concurrent, ev.last_assigned_at, ev.ok,
         case when ev.ok then (row_number() over (partition by ev.ok order by ev.last_assigned_at asc nulls first, ev.open_count asc, ev.id))::int end,
         case
           when not ev.rr_on then 'Desactivado del reparto'
           when ev.presence_status = 'away' then 'Ausente (manual)'
           when ev.presence_status = 'away_offline' then 'Ausente (desconectado)'
           when not ev.online then 'Desconectado'
           when ev.idle_out then 'Fuera por inactividad'
           when ev.absent then 'Ausencia programada'
           when not ev.in_shift then 'Fuera de turno'
           when ev.open_count >= coalesce(ev.max_concurrent, 0) then 'Llegó a su tope'
           else null
         end,
         ev.presence_status,
         ev.idle_out,
         ev.brands,
         ev.verticals,
         ev.labels,
         ev.queue_ids,
         ev.queue_last_assigned
    from ev
   order by ev.ok desc, 17 nulls last, ev.rr_on desc, ev.full_name;
end $$;
revoke all on function public.admin_round_robin(text) from public, anon;
grant execute on function public.admin_round_robin(text) to authenticated, service_role;

drop function if exists public.admin_round_robin_queues(text);
create function public.admin_round_robin_queues(p_country text)
returns table(
  queue_id uuid,
  name text,
  brand text,
  vertical text,
  waiting integer,
  oldest_wait_at timestamptz,
  members integer,
  members_online integer,
  eligible integer,
  next_names text[],
  free_slots integer,
  member_ids uuid[],
  members_out_of_scope integer,
  waiting_labels jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (app.is_platform_admin() or app.can(p_country, 'equipo', 'view')) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  return query
  with w_raw as (
    select c.id, c.queue_id as qid, coalesce(c.last_inbound_at, c.created_at) as wait_at,
           coalesce(c.labels, '{}'::text[]) as labels
      from public.conversations c
     where c.country = p_country and c.handled_by = 'human' and c.assignee_user_id is null
       and c.status in ('open','pending') and not ('test' = any (coalesce(c.labels, '{}'::text[])))
  ),
  w as (
    select qid, count(*)::int as n, min(wait_at) as oldest
      from w_raw
     group by qid
  ),
  active_defs as (
    select d.key from public.conversation_label_defs d where d.country = p_country and d.active
  ),
  w_lbl_rows as (
    select r.qid,
           coalesce(
             (select d.key from active_defs d where d.key = any (r.labels) limit 1),
             'sin'
           ) as lbl
      from w_raw r
  ),
  w_lbl as (
    select qid, jsonb_object_agg(lbl, cnt) as j
      from (select qid, lbl, count(*)::int as cnt from w_lbl_rows group by 1, 2) t
     group by qid
  ),
  online as (
    select qm.queue_id, qm.user_id
      from public.queue_members qm
      join public.profiles p on p.id = qm.user_id and p.active
      join public.user_presence up on up.user_id = qm.user_id
                                  and up.status = 'online'
                                  and up.last_seen_at > now() - interval '3 minutes'
     where qm.active
  )
  select q.id, q.name, q.brand, q.vertical,
         coalesce(w.n, 0), w.oldest,
         (select count(*)::int from public.queue_members qm join public.profiles p on p.id = qm.user_id and p.active
           where qm.queue_id = q.id and qm.active
             and kenex_meta.member_covers_queue(qm.user_id, q.country, q.brand, q.vertical)),
         (select count(*)::int from online o
           where o.queue_id = q.id
             and kenex_meta.member_covers_queue(o.user_id, q.country, q.brand, q.vertical)),
         (select count(*)::int from kenex_meta.eligible_members(q.id, null, q.brand)),
         (select array_agg(coalesce(nullif(split_part(p.full_name, ' ', 1), ''), p.email) order by e.last_assigned_at asc nulls first, e.open_count asc, e.user_id)
            from kenex_meta.eligible_members(q.id, null, q.brand) e join public.profiles p on p.id = e.user_id),
         (select coalesce(sum(e.max_concurrent - e.open_count), 0)::int from kenex_meta.eligible_members(q.id, null, q.brand) e),
         (select array_agg(qm.user_id) from public.queue_members qm join public.profiles p on p.id = qm.user_id and p.active
           where qm.queue_id = q.id and qm.active
             and kenex_meta.member_covers_queue(qm.user_id, q.country, q.brand, q.vertical)),
         (select count(*)::int from online o
           where o.queue_id = q.id and not kenex_meta.member_covers_queue(o.user_id, q.country, q.brand, q.vertical)),
         coalesce(wl.j, '{}'::jsonb)
    from public.queues q
    left join w on w.qid = q.id
    left join w_lbl wl on wl.qid = q.id
   where q.country = p_country and q.active
  union all
  select null::uuid, 'Sin cola'::text, null::text, null::text, w.n, w.oldest, 0, 0, 0, null::text[], 0, null::uuid[], 0,
         coalesce((select wl.j from w_lbl wl where wl.qid is null), '{}'::jsonb)
    from w where w.qid is null
   order by 5 desc, 2;
end $$;
revoke all on function public.admin_round_robin_queues(text) from public, anon;
grant execute on function public.admin_round_robin_queues(text) to authenticated, service_role;

-- Switch an advisor on/off in the active queues of the country that their scope actually covers (0527/0541).
create or replace function public.admin_set_round_robin(p_country text, p_user_id uuid, p_active boolean)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare v_n int;
begin
  if not (app.is_platform_admin() or app.can(p_country, 'equipo', 'edit')) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  if p_active then
    -- Only activate queues covered by this person's brand/vertical scope; deactivate any out-of-scope rows.
    insert into public.queue_members (queue_id, user_id, active)
    select q.id, p_user_id, true
      from public.queues q
     where q.active and q.country = p_country
       and kenex_meta.member_covers_queue(p_user_id, q.country, q.brand, q.vertical)
    on conflict (queue_id, user_id) do update set active = true;
    get diagnostics v_n = row_count;
    update public.queue_members qm set active = false
      from public.queues q
     where q.id = qm.queue_id and q.country = p_country and qm.user_id = p_user_id and qm.active
       and not kenex_meta.member_covers_queue(p_user_id, q.country, q.brand, q.vertical);
  else
    update public.queue_members qm set active = false
      from public.queues q where q.id = qm.queue_id and q.country = p_country and qm.user_id = p_user_id;
    get diagnostics v_n = row_count;
  end if;
  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (auth.uid(), case when p_active then 'round_robin.on' else 'round_robin.off' end, 'user', p_user_id::text,
          jsonb_build_object('country', p_country, 'queues', v_n));
  return v_n;
end $$;
revoke all on function public.admin_set_round_robin(text, uuid, boolean) from public, anon;
grant execute on function public.admin_set_round_robin(text, uuid, boolean) to authenticated, service_role;

-- One-time cleanup: deactivate out-of-scope queue_members left over from earlier round-robin toggles.
update public.queue_members qm
   set active = false
  from public.queues q
 where q.id = qm.queue_id and q.active and qm.active
   and not kenex_meta.member_covers_queue(qm.user_id, q.country, q.brand, q.vertical);

notify pgrst, 'reload schema';
