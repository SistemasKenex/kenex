-- 0437 · Round-robin widget (Gabriel, 6-dic-2026): see the advisors, switch each one on/off and who gets the next
--        conversation. Also makes shifts optional: nobody had shifts configured, so nobody was ever eligible and every
--        handoff stayed "Sin asignar" (36 queued vs 3 assigned in assignment_events).
--
-- Eligible (unchanged except shifts): active queue membership + active profile + active membership in the country
-- + online (heartbeat < 3 min) + inside a shift WHEN THE USER HAS SHIFTS (no shifts = always) + no absence + load < max.
-- "On/off" in the widget = queue_members.active in every active queue of the country.

create or replace function kenex_meta.in_shift(p_user_id uuid, p_country text)
returns boolean
language sql stable
set search_path = ''
as $$
  with loc as (select (now() at time zone c.timezone) as lt from public.countries c where c.code = p_country)
  select not exists (select 1 from public.shifts s where s.user_id = p_user_id)
      or exists (
        select 1 from public.shifts s, loc
         where s.user_id = p_user_id
           and (   (s.start_time < s.end_time
                    and s.weekday = extract(dow from loc.lt)::int
                    and loc.lt::time >= s.start_time and loc.lt::time < s.end_time)
                or (s.start_time > s.end_time          -- overnight shift
                    and (   (s.weekday = extract(dow from loc.lt)::int and loc.lt::time >= s.start_time)
                         or (s.weekday = (extract(dow from loc.lt)::int + 6) % 7 and loc.lt::time < s.end_time)))))
$$;
revoke all on function kenex_meta.in_shift(uuid, text) from public;

create or replace function kenex_meta.eligible_members(p_queue_id uuid, p_exclude_user uuid default null)
returns table (queue_member_id uuid, user_id uuid, last_assigned_at timestamptz, open_count int, max_concurrent int)
language sql stable
set search_path = ''
as $$
  with loc as (
    select q.id, q.country from public.queues q where q.id = p_queue_id and q.active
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
  )
  select queue_member_id, user_id, last_assigned_at, open_count, max_concurrent
    from cand
   where max_concurrent is not null and open_count < max_concurrent
   order by last_assigned_at asc nulls first, open_count asc, user_id
$$;
revoke all on function kenex_meta.eligible_members(uuid, uuid) from public;

-- Widget data: every agent/supervisor/admin of the country with their state and the round-robin order.
create or replace function public.admin_round_robin(p_country text)
returns table (user_id uuid, full_name text, email text, role text, rr_active boolean, queues_active int, queues_total int,
               online boolean, last_seen_at timestamptz, has_shifts boolean, in_shift boolean, absent boolean,
               open_count int, max_concurrent int, last_assigned_at timestamptz, eligible boolean, next_pos int, reason text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (app.is_platform_admin() or app.has_role(p_country, array['admin','supervisor'])) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  return query
  with team as (
    select p.id, p.full_name, p.email,
           (select m.role from public.memberships m
             where m.user_id = p.id and m.active and m.role in ('agent','supervisor','admin') and (m.country = p_country or m.country is null)
             order by (m.country is null), array_position(array['admin','supervisor','agent'], m.role) limit 1) as role,
           (select m.max_concurrent from public.memberships m
             where m.user_id = p.id and m.active and m.role in ('agent','supervisor','admin') and (m.country = p_country or m.country is null)
             order by (m.country is null), array_position(array['agent','supervisor','admin'], m.role) limit 1) as max_concurrent
      from public.profiles p
     where p.active
  ),
  st as (
    select t.*,
           (select count(*) from public.queue_members qm join public.queues q on q.id = qm.queue_id and q.active and q.country = p_country
             where qm.user_id = t.id and qm.active)::int as queues_active,
           (select count(*) from public.queues q where q.active and q.country = p_country)::int as queues_total,
           (select max(qm.last_assigned_at) from public.queue_members qm join public.queues q on q.id = qm.queue_id and q.country = p_country
             where qm.user_id = t.id) as last_assigned_at,
           coalesce(up.status = 'online' and up.last_seen_at > now() - interval '3 minutes', false) as online,
           up.last_seen_at,
           exists (select 1 from public.shifts s where s.user_id = t.id) as has_shifts,
           kenex_meta.in_shift(t.id, p_country) as in_shift,
           exists (select 1 from public.absences a where a.user_id = t.id and now() >= a.starts_at and now() < a.ends_at) as absent,
           (select count(*) from public.conversations cv where cv.assignee_user_id = t.id and cv.status in ('open','pending'))::int as open_count
      from team t
      left join public.user_presence up on up.user_id = t.id
     where t.role is not null
  ),
  ev as (
    select st.*,
           st.queues_active > 0 as rr_on,
           (st.queues_active > 0 and st.online and st.in_shift and not st.absent and st.open_count < coalesce(st.max_concurrent, 0)) as ok
      from st
  )
  select ev.id, ev.full_name, ev.email, ev.role, ev.rr_on, ev.queues_active, ev.queues_total, ev.online, ev.last_seen_at,
         ev.has_shifts, ev.in_shift, ev.absent, ev.open_count, ev.max_concurrent, ev.last_assigned_at, ev.ok,
         case when ev.ok then (row_number() over (partition by ev.ok order by ev.last_assigned_at asc nulls first, ev.open_count asc, ev.id))::int end,
         case when not ev.rr_on then 'Desactivado del reparto'
              when not ev.online then 'Desconectado'
              when ev.absent then 'Ausente'
              when not ev.in_shift then 'Fuera de turno'
              when ev.open_count >= coalesce(ev.max_concurrent, 0) then 'Llegó a su tope'
              else null end
    from ev
   order by ev.ok desc, 17 nulls last, ev.rr_on desc, ev.full_name;
end $$;
revoke all on function public.admin_round_robin(text) from public, anon;
grant execute on function public.admin_round_robin(text) to authenticated;

-- Switch an advisor on/off in every active queue of the country.
create or replace function public.admin_set_round_robin(p_country text, p_user_id uuid, p_active boolean)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare v_n int;
begin
  if not (app.is_platform_admin() or app.has_role(p_country, array['admin','supervisor'])) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  if p_active then
    insert into public.queue_members (queue_id, user_id, active)
    select q.id, p_user_id, true from public.queues q where q.active and q.country = p_country
    on conflict (queue_id, user_id) do update set active = true;
  else
    update public.queue_members qm set active = false
      from public.queues q where q.id = qm.queue_id and q.country = p_country and qm.user_id = p_user_id;
  end if;
  get diagnostics v_n = row_count;
  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (auth.uid(), case when p_active then 'round_robin.on' else 'round_robin.off' end, 'user', p_user_id::text,
          jsonb_build_object('country', p_country, 'queues', v_n));
  return v_n;
end $$;
revoke all on function public.admin_set_round_robin(text, uuid, boolean) from public, anon;
grant execute on function public.admin_set_round_robin(text, uuid, boolean) to authenticated;

-- Hand out the conversations waiting without an advisor (oldest first) with the same round robin.
create or replace function public.admin_assign_queued(p_country text)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare r record; v_n int := 0;
begin
  if not (app.is_platform_admin() or app.has_role(p_country, array['admin','supervisor'])) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  for r in
    select id from public.conversations
     where country = p_country and handled_by = 'human' and assignee_user_id is null and status in ('open','pending')
       and not ('test' = any (labels))
     order by coalesce(last_inbound_at, created_at) asc
     limit 200
  loop
    if public.assign_conversation(r.id, 'new') is not null then v_n := v_n + 1; end if;
  end loop;
  return v_n;
end $$;
revoke all on function public.admin_assign_queued(text) from public, anon;
grant execute on function public.admin_assign_queued(text) to authenticated;

-- Test accounts never receive real customers.
update public.queue_members qm set active = false
  from public.profiles p where p.id = qm.user_id and p.email like '%@kenex.test';
