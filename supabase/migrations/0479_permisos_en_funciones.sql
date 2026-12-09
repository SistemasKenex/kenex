-- 0479 · Permisos en las funciones (sigue a 0477/0478): las funciones que miraban el rol ahora miran el permiso del
-- módulo. Asignar o reasignar a otros = conversaciones.assign; tomar de la cola respeta embudos y etiquetas;
-- reparto y ausencias = equipo; pedidos = pedidos.ver; alertas = alertas; analítica = analitica.ver.
-- Generado desde pg_get_functiondef (9-dic-2026) con sustituciones puntuales.
begin;
CREATE OR REPLACE FUNCTION public.next_eligible(p_queue_id uuid, p_n integer DEFAULT 3)
 RETURNS TABLE(pos integer, user_id uuid, full_name text, open_count integer, max_concurrent integer, last_assigned_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_country text;
begin
  select q.country into v_country from public.queues q where q.id = p_queue_id;
  if v_country is null then return; end if;
  if auth.uid() is not null and not (app.is_platform_admin() or app.can(v_country, 'conversaciones', 'assign')) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  return query
    select x.pos, x.user_id, x.full_name, x.open_count, x.max_concurrent, x.last_assigned_at
      from (select (row_number() over (order by e.last_assigned_at asc nulls first, e.open_count asc, e.user_id))::int as pos,
                   e.user_id, p.full_name, e.open_count, e.max_concurrent, e.last_assigned_at
              from kenex_meta.eligible_members(p_queue_id) e
              join public.profiles p on p.id = e.user_id) x
     order by x.pos
     limit greatest(coalesce(p_n, 3), 0);
end $function$;

CREATE OR REPLACE FUNCTION public.assign_conversation(p_conversation_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid     uuid := auth.uid();
  c         public.conversations%rowtype;
  v_reason  text;
  v_exclude uuid;
  v_queue   uuid;
  v_prev    uuid;
  v_count   int := 0;
  v_user    uuid;
  v_qm      uuid;
  r         record;
begin
  select * into c from public.conversations where id = p_conversation_id for update;
  if not found then
    raise exception 'conversation % not found', p_conversation_id using errcode = 'no_data_found';
  end if;
  if v_uid is not null and not (app.is_platform_admin() or app.can(c.country, 'conversaciones', 'assign')) then
    raise exception 'not allowed to assign conversations in %', c.country using errcode = 'insufficient_privilege';
  end if;

  v_reason := coalesce(p_reason,
                       case when c.assignee_user_id is not null then 'reassign_idle'
                            when c.handled_by = 'ai' then 'ai_handoff'
                            else 'new' end);
  if v_reason not in ('ai_handoff','new','reassign_idle','manual','shift_end') then
    raise exception 'invalid reason %', v_reason using errcode = 'invalid_parameter_value';
  end if;
  if v_reason in ('reassign_idle','shift_end') then
    v_exclude := c.assignee_user_id;
  end if;

  begin
    v_queue := kenex_meta.resolve_queue(c.id);
    if v_queue is null then
      update public.conversations
         set assignee_user_id = null, assigned_at = null, handled_by = 'human'
       where id = c.id;
      insert into public.assignment_events (conversation_id, country, queue_id, user_id, reason, result, eligible_count, actor_id, detail)
      values (c.id, c.country, null, null, v_reason, 'queued', 0, v_uid, jsonb_build_object('note', 'no queue matches'));
      return null;
    end if;

    -- one assignment at a time per queue
    perform pg_advisory_xact_lock(hashtextextended('kenex.queue:' || v_queue::text, 0));

    select count(*) into v_count from kenex_meta.eligible_members(v_queue, v_exclude, c.brand);

    select c2.assignee_user_id into v_prev
      from public.conversations c2
     where c2.contact_id = c.contact_id and c2.id <> c.id and c2.assignee_user_id is not null
       and coalesce(c2.last_message_at, c2.created_at) > now() - interval '60 days'
     order by coalesce(c2.last_message_at, c2.created_at) desc
     limit 1;

    for r in
      select e.* from kenex_meta.eligible_members(v_queue, v_exclude, c.brand) e
       order by (e.user_id = v_prev) desc nulls last, e.last_assigned_at asc nulls first, e.open_count asc, e.user_id
    loop
      perform 1 from public.queue_members qm where qm.id = r.queue_member_id for update skip locked;
      continue when not found;
      -- the same user may be getting a conversation from another queue right now
      continue when not pg_try_advisory_xact_lock(hashtextextended('kenex.user:' || r.user_id::text, 0));
      continue when (select count(*) from public.conversations cv
                      where cv.assignee_user_id = r.user_id and cv.status in ('open','pending')) >= r.max_concurrent;
      v_user := r.user_id;
      v_qm   := r.queue_member_id;
      exit;
    end loop;

    if v_user is not null then
      update public.conversations
         set assignee_user_id = v_user, queue_id = v_queue, handled_by = 'human', assigned_at = now()
       where id = c.id;
      update public.queue_members set last_assigned_at = now() where id = v_qm;
      update public.handoffs set taken_by = v_user, taken_at = now()
       where conversation_id = c.id and taken_at is null;
      insert into public.assignment_events (conversation_id, country, queue_id, user_id, reason, result, eligible_count, actor_id, detail)
      values (c.id, c.country, v_queue, v_user,
              case when v_user = v_prev and v_reason in ('ai_handoff','new') then 'returning' else v_reason end,
              'assigned', v_count, v_uid,
              jsonb_build_object('previous_assignee', c.assignee_user_id, 'previous_agent_60d', v_prev));
    else
      update public.conversations
         set assignee_user_id = null, assigned_at = null, queue_id = v_queue, handled_by = 'human'
       where id = c.id;
      insert into public.assignment_events (conversation_id, country, queue_id, user_id, reason, result, eligible_count, actor_id, detail)
      values (c.id, c.country, v_queue, null, v_reason, 'queued', v_count, v_uid,
              jsonb_build_object('previous_assignee', c.assignee_user_id));
    end if;
    return v_user;
  exception when others then
    -- nothing above is kept (no turn consumed); record the failure
    insert into public.assignment_events (conversation_id, country, queue_id, user_id, reason, result, eligible_count, actor_id, detail)
    values (c.id, c.country, v_queue, null, v_reason, 'failed', v_count, v_uid,
            jsonb_build_object('error', sqlerrm, 'sqlstate', sqlstate));
    return null;
  end;
end $function$;

CREATE OR REPLACE FUNCTION public.take_conversation(p_conversation_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := auth.uid();
  c public.conversations%rowtype;
  v_sup boolean;
begin
  if v_uid is null then raise exception 'user session required' using errcode = 'insufficient_privilege'; end if;
  select * into c from public.conversations where id = p_conversation_id for update;
  if not found then raise exception 'conversation % not found', p_conversation_id using errcode = 'no_data_found'; end if;
  v_sup := app.is_platform_admin() or app.can(c.country, 'conversaciones', 'see_others');
  if not v_sup and not ((app.can(c.country, 'conversaciones', 'edit') and app.can_see_conversation(c.id))
                        and c.assignee_user_id is null and c.queue_id = any (app.my_queue_ids())) then
    raise exception 'not allowed to take this conversation' using errcode = 'insufficient_privilege';
  end if;
  if not app.brand_ok(c.country, c.brand) then
    raise exception 'not allowed to take this conversation' using errcode = 'insufficient_privilege';
  end if;
  if c.assignee_user_id = v_uid then return v_uid; end if;

  update public.conversations
     set assignee_user_id = v_uid, handled_by = 'human', assigned_at = now()
   where id = c.id;
  update public.queue_members set last_assigned_at = now()
   where queue_id = c.queue_id and user_id = v_uid;
  update public.handoffs set taken_by = v_uid, taken_at = now()
   where conversation_id = c.id and taken_at is null;
  insert into public.assignment_events (conversation_id, country, queue_id, user_id, reason, result, eligible_count, actor_id, detail)
  values (c.id, c.country, c.queue_id, v_uid, 'take', 'assigned', 0, v_uid,
          jsonb_build_object('previous_assignee', c.assignee_user_id));
  return v_uid;
end $function$;

CREATE OR REPLACE FUNCTION public.admin_assign_queued(p_country text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r record; v_n int := 0;
begin
  if not (app.is_platform_admin() or app.can(p_country, 'equipo', 'edit')) then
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
end $function$;

CREATE OR REPLACE FUNCTION public.admin_delete_contacts(p_contact_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_ids   uuid[];
  v_convs uuid[];
  v_paths text[];
  v_n_msg bigint;
begin
  select array_agg(distinct x) into v_ids from unnest(coalesce(p_contact_ids, '{}')) x where x is not null;
  if v_ids is null then
    return jsonb_build_object('contacts', 0, 'conversations', 0, 'messages', 0, 'storage_paths', '[]'::jsonb);
  end if;
  if cardinality(v_ids) > 200 then
    raise exception 'too many contacts (max 200)' using errcode = '22023';
  end if;
  if exists (select 1 from public.contacts k where k.id = any (v_ids) and not app.can(k.country, 'contactos', 'delete')) then
    raise exception 'forbidden: only an admin of the contact''s country can delete it' using errcode = '42501';
  end if;

  select coalesce(array_agg(id), '{}') into v_convs from public.conversations where contact_id = any (v_ids);
  select coalesce(array_agg(storage_path) filter (where storage_path is not null), '{}') into v_paths
    from public.media where conversation_id = any (v_convs);

  delete from kenex_motor.outbox where conversation_id = any (v_convs);
  delete from kenex_motor.inbound_events where conversation_id = any (v_convs);
  delete from public.media where conversation_id = any (v_convs);
  delete from public.campaign_recipients where conversation_id = any (v_convs) or contact_id = any (v_ids);
  delete from public.tool_calls where conversation_id = any (v_convs);
  delete from public.ai_runs where conversation_id = any (v_convs);
  delete from public.order_lookups where conversation_id = any (v_convs);
  delete from public.stage_events where conversation_id = any (v_convs);
  delete from public.assignment_events where conversation_id = any (v_convs);
  delete from public.handoffs where conversation_id = any (v_convs);
  delete from public.webchat_sessions where conversation_id = any (v_convs) or contact_id = any (v_ids);
  delete from public.messages where conversation_id = any (v_convs);
  get diagnostics v_n_msg = row_count;
  delete from public.conversations where id = any (v_convs);  -- conversation_state and cart items cascade
  update public.contacts set merged_into = null where merged_into = any (v_ids);
  delete from public.contacts where id = any (v_ids);         -- identities, memory and consents cascade

  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (auth.uid(), 'contacts.delete', 'contact', null,
          jsonb_build_object('contacts', cardinality(v_ids), 'conversations', cardinality(v_convs), 'messages', v_n_msg,
                             'contact_ids', to_jsonb(v_ids)));

  return jsonb_build_object('contacts', cardinality(v_ids), 'conversations', cardinality(v_convs), 'messages', v_n_msg,
                            'storage_paths', to_jsonb(v_paths));
end $function$;

CREATE OR REPLACE FUNCTION public.admin_set_round_robin(p_country text, p_user_id uuid, p_active boolean)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_n int;
begin
  if not (app.is_platform_admin() or app.can(p_country, 'equipo', 'edit')) then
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
end $function$;

CREATE OR REPLACE FUNCTION public.admin_round_robin(p_country text)
 RETURNS TABLE(user_id uuid, full_name text, email text, role text, rr_active boolean, queues_active integer, queues_total integer, online boolean, last_seen_at timestamp with time zone, has_shifts boolean, in_shift boolean, absent boolean, open_count integer, max_concurrent integer, last_assigned_at timestamp with time zone, eligible boolean, next_pos integer, reason text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not (app.is_platform_admin() or app.can(p_country, 'equipo', 'view')) then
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
           exists (select 1 from public.advisor_idle_marks im where im.user_id = t.id and im.country = p_country and im.cleared_at is null) as idle_out,
           (select count(*) from public.conversations cv where cv.assignee_user_id = t.id and cv.status in ('open','pending'))::int as open_count
      from team t
      left join public.user_presence up on up.user_id = t.id
     where t.role is not null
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
         case when not ev.rr_on then 'Desactivado del reparto'
              when not ev.online then 'Desconectado'
              when ev.idle_out then 'Fuera por inactividad'
              when ev.absent then 'Ausente'
              when not ev.in_shift then 'Fuera de turno'
              when ev.open_count >= coalesce(ev.max_concurrent, 0) then 'Llegó a su tope'
              else null end
    from ev
   order by ev.ok desc, 17 nulls last, ev.rr_on desc, ev.full_name;
end $function$;

CREATE OR REPLACE FUNCTION public.conversation_transfer_targets(p_conversation_id uuid)
 RETURNS TABLE(user_id uuid, full_name text, role text, online boolean, absent boolean, open_count integer, is_current boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := auth.uid();
  c public.conversations%rowtype;
  v_test boolean;
begin
  select * into c from public.conversations where id = p_conversation_id;
  if not found then raise exception 'conversation % not found', p_conversation_id using errcode = 'no_data_found'; end if;
  if not ((app.is_platform_admin() or app.can(c.country, 'conversaciones', 'assign')
           or coalesce(v_uid is not null and c.assignee_user_id = v_uid, false))
          and app.brand_ok(c.country, c.brand)) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  select coalesce(p.email ilike '%@kenex.test', false) into v_test from public.profiles p where p.id = v_uid;
  return query
  select p.id,
         coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)),
         (select m.role from public.memberships m
           where m.user_id = p.id and m.active and m.role in ('agent','supervisor','admin') and (m.country = c.country or m.country is null)
           order by (m.country is null), array_position(array['agent','supervisor','admin'], m.role) limit 1),
         coalesce(up.status = 'online' and up.last_seen_at > now() - interval '3 minutes', false),
         exists (select 1 from public.absences a where a.user_id = p.id and now() >= a.starts_at and now() < a.ends_at),
         (select count(*) from public.conversations cv where cv.assignee_user_id = p.id and cv.status in ('open','pending'))::int,
         p.id is not distinct from c.assignee_user_id
    from public.profiles p
    left join public.user_presence up on up.user_id = p.id
   where p.active
     and exists (select 1 from public.memberships m
                  where m.user_id = p.id and m.active and m.role in ('agent','supervisor','admin')
                    and (m.country = c.country or m.country is null))
     and (coalesce(v_test, false) or not coalesce(p.email ilike '%@kenex.test', false) or p.id = c.assignee_user_id)
     and (c.brand is null or kenex_meta.user_brands(p.id, c.country) is null or c.brand = any (kenex_meta.user_brands(p.id, c.country))
          or p.id = c.assignee_user_id)
   order by 2;
end $function$;

CREATE OR REPLACE FUNCTION public.reassign_conversation(p_conversation_id uuid, p_user_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := auth.uid();
  c public.conversations%rowtype;
  v_to text;
  v_by text;
  v_tb text[];
begin
  select * into c from public.conversations where id = p_conversation_id for update;
  if not found then raise exception 'conversation % not found', p_conversation_id using errcode = 'no_data_found'; end if;
  -- admin/supervisor of the country, or the advisor who holds it (to pass it on or send it back to the queue);
  -- coalesce: an unassigned conversation (NULL) must not let any agent through
  if v_uid is not null and not ((app.is_platform_admin() or app.can(c.country, 'conversaciones', 'assign')
                                 or coalesce(c.assignee_user_id = v_uid, false))
                                and app.brand_ok(c.country, c.brand)) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  if p_user_id is not distinct from c.assignee_user_id then
    return p_user_id;  -- same person: nothing to do
  end if;
  if p_user_id is not null and not exists (
       select 1 from public.memberships m join public.profiles p on p.id = m.user_id
        where m.user_id = p_user_id and m.active and p.active
          and m.role in ('agent','supervisor','admin')
          and (m.country is null or m.country = c.country)) then
    raise exception 'user % cannot handle conversations in %', p_user_id, c.country using errcode = 'invalid_parameter_value';
  end if;
  if p_user_id is not null and c.brand is not null then
    v_tb := kenex_meta.user_brands(p_user_id, c.country);
    if v_tb is not null and not (c.brand = any (v_tb)) then
      raise exception 'user % does not handle brand %', p_user_id, c.brand using errcode = 'invalid_parameter_value';
    end if;
  end if;

  update public.conversations
     set assignee_user_id = p_user_id,
         assigned_at = case when p_user_id is null then null else now() end,
         handled_by = 'human'
   where id = c.id;
  if p_user_id is not null then
    update public.queue_members set last_assigned_at = now()
     where queue_id = c.queue_id and user_id = p_user_id;
  end if;
  insert into public.assignment_events (conversation_id, country, queue_id, user_id, reason, result, eligible_count, actor_id, detail)
  values (c.id, c.country, c.queue_id, p_user_id, 'manual',
          case when p_user_id is null then 'queued' else 'assigned' end, 0, v_uid,
          jsonb_build_object('previous_assignee', c.assignee_user_id));

  -- event in the thread so the team sees who moved it (private: never reaches the customer)
  select coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)) into v_to from public.profiles p where p.id = p_user_id;
  select coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)) into v_by from public.profiles p where p.id = v_uid;
  insert into public.messages (conversation_id, country, direction, author_type, author_id, kind, is_private, body, payload)
  values (c.id, c.country, 'out', 'system', v_uid, 'event', true,
          case when p_user_id is null then 'Devuelta a la cola' else 'Reasignada a ' || coalesce(v_to, 'otro asesor') end
            || coalesce(' por ' || v_by, ''),
          jsonb_build_object('type', 'assignment', 'from', c.assignee_user_id, 'to', p_user_id, 'by', v_uid));
  return p_user_id;
end $function$;

CREATE OR REPLACE FUNCTION public.admin_kb_gaps(p_country text, p_brand text, p_from date, p_to date, p_limit integer DEFAULT 300)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_tz text;
  v_brands text[];
  v_t0 timestamptz;
  v_t1 timestamptz;
  v_out jsonb;
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or app.can(p_country, 'conocimiento', 'edit')) then
    raise exception 'Solo admin y supervisión ven la analítica' using errcode = '42501';
  end if;
  if greatest(p_from, p_to) - least(p_from, p_to) > 400 then raise exception 'Periodo máximo: 400 días' using errcode = '22023'; end if;
  if p_brand is not null and not app.brand_ok(p_country, p_brand) then
    raise exception 'No tienes acceso a esa marca' using errcode = '42501';
  end if;
  v_brands := app.my_brands(p_country);
  select c.timezone into v_tz from public.countries c where c.code = p_country;
  v_tz := coalesce(v_tz, 'UTC');
  v_t0 := least(p_from, p_to)::timestamp at time zone v_tz;
  v_t1 := (greatest(p_from, p_to) + 1)::timestamp at time zone v_tz;

  with ok_conv as (
    select cv.id, cv.number, cv.brand from public.conversations cv
     where cv.country = p_country
       and (p_brand is null or cv.brand = p_brand) and (v_brands is null or cv.brand = any (v_brands))
       and not ('test' = any (coalesce(cv.labels, '{}')))
  ),
  ev as (
    select h.created_at as at, h.conversation_id, 'traspaso'::text as kind, h.reason as sub, h.summary as detail
      from public.handoffs h join ok_conv o on o.id = h.conversation_id
     where h.reason in ('kb_sin_respuesta', 'fuera_de_alcance_repetido') and h.created_at >= v_t0 and h.created_at < v_t1
    union all
    select t.created_at, t.conversation_id, case when t.tool = 'catalog_search' then 'catalogo' else 'kb' end, t.tool, t.args->>'query'
      from public.tool_calls t join ok_conv o on o.id = t.conversation_id
     where t.tool in ('catalog_search', 'kb_search') and t.result_summary like '{"resultados":[]%'
       and t.created_at >= v_t0 and t.created_at < v_t1
    union all
    select m.created_at, m.conversation_id, 'sin_dato', null, left(m.body, 400)
      from public.messages m join ok_conv o on o.id = m.conversation_id
     where m.author_type = 'ai' and m.direction = 'out' and m.created_at >= v_t0 and m.created_at < v_t1
       and m.body ~* '(no (tengo|cuento con|manejo|dispongo de) (esa |ese |la |el )?(informaci[oó]n|dato)|con la informaci[oó]n que tengo no puedo|no tengo c[oó]mo (saber|confirmar))'
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'at', e.at, 'conversation_id', e.conversation_id, 'number', o.number, 'brand', o.brand,
           'kind', e.kind, 'sub', e.sub, 'detail', e.detail,
           'question', (select left(mi.body, 400) from public.messages mi
                         where mi.conversation_id = e.conversation_id and mi.author_type = 'contact' and mi.created_at <= e.at
                           and coalesce(mi.body, '') <> '' order by mi.created_at desc limit 1)
         ) order by e.at desc), '[]')
    into v_out
    from (select * from ev order by at desc limit greatest(1, least(coalesce(p_limit, 300), 1000))) e
    join ok_conv o on o.id = e.conversation_id;
  return v_out;
end
$function$;

CREATE OR REPLACE FUNCTION public.idle_mark_clear(p_user_id uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_user uuid := coalesce(p_user_id, auth.uid()); v_n int;
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if v_user <> auth.uid() and not (app.is_platform_admin() or exists (
       select 1 from public.advisor_idle_marks im where im.user_id = v_user and im.cleared_at is null and app.can(im.country, 'equipo', 'edit'))) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update public.advisor_idle_marks set cleared_at = now(), cleared_by = case when v_user = auth.uid() then 'usuario' else 'admin' end
   where user_id = v_user and cleared_at is null;
  get diagnostics v_n = row_count;
  return v_n;
end $function$;

CREATE OR REPLACE FUNCTION public.admin_analytics(p_country text, p_brand text, p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or app.can(p_country, 'analitica', 'view')) then
    raise exception 'Solo admin y supervisión ven la analítica' using errcode = '42501';
  end if;
  if greatest(p_from, p_to) - least(p_from, p_to) > 400 then raise exception 'Periodo máximo: 400 días' using errcode = '22023'; end if;
  if p_brand is not null and not app.brand_ok(p_country, p_brand) then
    raise exception 'No tienes acceso a esa marca' using errcode = '42501';
  end if;
  return app.analytics_build(p_country, p_brand, app.my_brands(p_country), least(p_from, p_to), greatest(p_from, p_to));
end
$function$;

CREATE OR REPLACE FUNCTION public.order_queue_get(p_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r public.order_queue;
begin
  select * into r from public.order_queue where key = p_key;
  if r.key is null then return null; end if;
  if not ((select app.is_platform_admin()) or (select app.can(r.country, 'pedidos', 'view'))) then
    raise exception 'sin permiso' using errcode = '42501';
  end if;
  return to_jsonb(r);
end $function$;

CREATE OR REPLACE FUNCTION public.order_queue_find(p_ref text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  r public.order_queue;
  v text := upper(trim(coalesce(p_ref, '')));
begin
  if v = '' then return null; end if;
  select * into r from public.order_queue q
   where upper(q.odoo_name) = v or upper(q.client_ref) = v
      or (v ~ '^\d{4,18}$' and q.cashea_order_id = v::bigint)
   order by (upper(q.odoo_name) = v) desc nulls last, q.ordered_at desc nulls last
   limit 1;
  if r.key is null then return null; end if;
  if not ((select app.is_platform_admin()) or (select app.can(r.country, 'pedidos', 'view'))) then
    raise exception 'sin permiso' using errcode = '42501';
  end if;
  return to_jsonb(r);
end $function$;

CREATE OR REPLACE FUNCTION public.admin_alerts(p_country text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_brands text[];
  v_out jsonb;
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or app.can(p_country, 'alertas', 'view')) then
    raise exception 'Solo admin y supervisión ven las alertas' using errcode = '42501';
  end if;
  v_brands := app.my_brands(p_country);
  with base as (
    select cv.id, cv.number, cv.brand, cv.channel_kind, cv.assignee_user_id, cv.awaiting_advisor, cv.handled_by, cv.status,
           cv.last_inbound_at, coalesce(q.sla_first_reply_min, 15) as sla_min,
           coalesce(k.name, k.phone_e164, 'Cliente') as contact_name, pr.full_name as assignee_name
      from public.conversations cv
      left join public.queues q on q.id = cv.queue_id
      left join public.contacts k on k.id = cv.contact_id
      left join public.profiles pr on pr.id = cv.assignee_user_id
     where cv.country = p_country and cv.status <> 'resolved'
       and (v_brands is null or cv.brand = any (v_brands))
       and not ('test' = any (coalesce(cv.labels, '{}')))
  ),
  rows as (
    select b.*, case
        when b.awaiting_advisor and b.last_inbound_at < now() - make_interval(mins => b.sla_min) then 'sla'
        when b.handled_by = 'human' and b.assignee_user_id is null then 'sin_asignar'
      end as kind,
      extract(epoch from now() - b.last_inbound_at) as wait_s
    from base b
  ),
  -- one row per conversation: its latest open event
  vig as (
    select distinct on (e.conversation_id) e.id as event_id, e.conversation_id, e.kind, e.action, e.detail, e.created_at,
           cv.number, cv.brand, cv.channel_kind, coalesce(k.name, k.phone_e164, 'Cliente') as contact_name, pr.full_name as assignee_name
      from public.watchdog_events e
      join public.conversations cv on cv.id = e.conversation_id
      left join public.contacts k on k.id = cv.contact_id
      left join public.profiles pr on pr.id = cv.assignee_user_id
     where e.country = p_country and e.resolved_at is null and e.created_at > now() - interval '72 hours'
       and cv.status <> 'resolved'  -- 0470: a closed conversation (closing stage) is not an alert
       and (e.action <> 'reintento' or e.created_at < now() - interval '2 minutes')  -- a retry in progress is not an alert yet
       and (v_brands is null or cv.brand = any (v_brands))
       and not ('test' = any (coalesce(cv.labels, '{}')))
     order by e.conversation_id, e.created_at desc
  )
  select jsonb_build_object(
    'at', now(),
    'items', coalesce((select jsonb_agg(x order by (x->>'wait_s')::numeric desc nulls last) from (
        select jsonb_build_object(
          'id', r.id, 'number', r.number, 'brand', r.brand, 'channel', r.channel_kind, 'kind', r.kind,
          'contact', r.contact_name, 'assignee', r.assignee_name, 'wait_s', r.wait_s, 'sla_min', r.sla_min,
          'awaiting', r.awaiting_advisor) as x
          from rows r where r.kind is not null
        union all
        select jsonb_build_object(
          'id', v.conversation_id, 'number', v.number, 'brand', v.brand, 'channel', v.channel_kind, 'kind', 'vigilante',
          'contact', v.contact_name, 'assignee', v.assignee_name, 'wait_s', extract(epoch from now() - v.created_at),
          'event_id', v.event_id, 'event_kind', v.kind, 'event_action', v.action, 'detail', v.detail)
          from vig v) s), '[]')
  ) into v_out;
  return v_out;
end
$function$;

CREATE OR REPLACE FUNCTION public.watchdog_resolve(p_event_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_country text;
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  select country into v_country from public.watchdog_events where id = p_event_id;
  if v_country is null then raise exception 'Alerta no encontrada'; end if;
  if not (app.is_platform_admin() or app.can(v_country, 'alertas', 'edit')) then
    raise exception 'Solo admin y supervisión' using errcode = '42501';
  end if;
  update public.watchdog_events set resolved_at = now(), resolved_by = auth.uid(), resolution = 'revisada'
   where id = p_event_id and resolved_at is null;
end $function$;

CREATE OR REPLACE FUNCTION public.team_popups(p_country text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_brands text[];
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or app.can(p_country, 'conversaciones', 'view')) then
    return '[]'::jsonb;
  end if;
  v_brands := app.my_brands(p_country);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'event_id', e.id, 'conversation_id', e.conversation_id, 'number', cv.number, 'brand', cv.brand,
             'contact', coalesce(k.name, k.phone_e164, 'Cliente'), 'asesor', e.detail ->> 'asesor',
             'asesor_id', e.detail ->> 'asesor_id', 'texto', e.detail ->> 'texto', 'created_at', e.created_at,
             'assigned_at', e.anchor_at) order by e.created_at)
      from public.watchdog_events e
      join public.conversations cv on cv.id = e.conversation_id
      left join public.contacts k on k.id = cv.contact_id
     where e.country = p_country and e.kind = 'asesor_sin_responder' and e.resolved_at is null
       and cv.status <> 'resolved'  -- 0470
       and e.created_at > now() - interval '12 hours'
       and (v_brands is null or cv.brand = any (v_brands))), '[]'::jsonb);
end $function$;

CREATE OR REPLACE FUNCTION public.admin_team_settings_set(p_key text, p_minutes integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or cardinality(app.countries_can('equipo', 'edit')) > 0) then
    raise exception 'Solo administración cambia estos minutos' using errcode = '42501';
  end if;
  if p_key = 'advisor_inactive_release_minutes' then
    if p_minutes is null or p_minutes < 0 or p_minutes > 480 or (p_minutes > 0 and p_minutes < 10) then
      raise exception 'Entre 10 y 480 minutos, o 0 para apagarlo' using errcode = '22023';
    end if;
  elsif p_key = 'advisor_idle_minutes' then
    if p_minutes is null or p_minutes < 5 or p_minutes > 480 then
      raise exception 'Entre 5 y 480 minutos' using errcode = '22023';
    end if;
  else
    raise exception 'Ajuste no permitido: %', p_key using errcode = '22023';
  end if;
  insert into public.settings (key, value, updated_at) values (p_key, to_jsonb(p_minutes), now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
end $function$;

CREATE OR REPLACE FUNCTION public.admin_release_user(p_country text, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_mark uuid; cv record; v_to uuid; v_n int := 0; v_ok int := 0;
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or app.can(p_country, 'equipo', 'edit')) then
    raise exception 'Solo administración o supervisión reasigna conversaciones' using errcode = '42501';
  end if;
  insert into public.advisor_idle_marks (user_id, country, minutes) values (p_user_id, p_country, 0)
  on conflict (user_id, country) where cleared_at is null do nothing
  returning id into v_mark;
  if v_mark is null then
    select id into v_mark from public.advisor_idle_marks where user_id = p_user_id and country = p_country and cleared_at is null;
  end if;
  for cv in
    select id from public.conversations
     where assignee_user_id = p_user_id and country = p_country and status in ('open', 'pending')
     order by coalesce(last_inbound_at, created_at)
  loop
    v_to := public.assign_conversation(cv.id, 'reassign_idle');
    v_n := v_n + 1;
    if v_to is not null then v_ok := v_ok + 1; end if;
  end loop;
  update public.advisor_idle_marks set released = released + v_n where id = v_mark;
  return jsonb_build_object('liberadas', v_n, 'asignadas', v_ok, 'en_cola', v_n - v_ok);
end $function$;

CREATE OR REPLACE FUNCTION public.admin_round_robin_queues(p_country text)
 RETURNS TABLE(queue_id uuid, name text, brand text, vertical text, waiting integer, oldest_wait_at timestamp with time zone, members integer, members_online integer, eligible integer, next_names text[], free_slots integer, member_ids uuid[])
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
end $function$;

CREATE OR REPLACE FUNCTION public.orders_queue(p_country text DEFAULT 'VE'::text, p_stage text DEFAULT NULL::text, p_brand text DEFAULT NULL::text, p_channel text DEFAULT NULL::text, p_q text DEFAULT NULL::text, p_limit integer DEFAULT 300)
 RETURNS TABLE(key text, brand text, channel text, source text, odoo_id integer, odoo_name text, client_ref text, cashea_order_id bigint, customer_name text, customer_vat text, phone text, email text, amount numeric, currency text, ordered_at timestamp with time zone, odoo_state text, stage text, stage_since timestamp with time zone, dispatch_name text, tracking_status text, shipped boolean, paid boolean, agency text, tracking_code text, urgent boolean, delivery_address text, label_at timestamp with time zone, followups integer, shop_financial_status text, shop_gateways text[], conversation_id uuid, conversation_number bigint, conversation_status text, assignee_name text, synced_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  qq text := nullif(trim(coalesce(p_q, '')), '');
  digits text := nullif(regexp_replace(coalesce(p_q, ''), '\D', '', 'g'), '');
begin
  if not ((select app.is_platform_admin()) or (select app.can(p_country, 'pedidos', 'view'))) then
    raise exception 'sin permiso' using errcode = '42501';
  end if;
  return query
  with o as (
    select q.* from public.order_queue q
     where q.country = p_country
       and (case
              -- la cola: pendientes de los últimos 7 días; los más viejos van aparte («Más de 7 días», decisión de Gabriel
              -- 8-dic: la mayoría salió por la caja sin despacho y tapaban lo del día)
              when p_stage is null then q.stage in ('missing','draft','confirmed','preparing') and q.stage_since >= now() - interval '7 days'
              when p_stage = 'stale' then q.stage in ('missing','draft','confirmed','preparing') and q.stage_since < now() - interval '7 days'
              when p_stage in ('missing','draft','confirmed','preparing') then q.stage = p_stage and q.stage_since >= now() - interval '7 days'
              when p_stage = 'all' then true
              when p_stage = 'shipped_today' then q.stage = 'shipped' and q.stage_since >= date_trunc('day', now() at time zone 'America/Caracas') at time zone 'America/Caracas'
              else q.stage = p_stage end)
       and (p_brand is null or q.brand = p_brand)
       and (p_channel is null or q.channel = p_channel)
       and (qq is null
            or upper(q.odoo_name) = upper(replace(qq, ' ', '')) or upper(q.client_ref) = upper(regexp_replace(qq, '[\s#-]', '', 'g'))
            or (digits is not null and length(digits) >= 6 and (q.cashea_order_id::text = digits or q.cashea_ref like digits || '%'
                 or regexp_replace(coalesce(q.phone, ''), '\D', '', 'g') like '%' || right(digits, 10)
                 or regexp_replace(coalesce(q.customer_vat, ''), '\D', '', 'g') = digits
                 or q.tracking_code ilike '%' || digits || '%'))
            or app.norm_text(q.customer_name) like '%' || app.norm_text(qq) || '%'
            or q.email ilike '%' || qq || '%')
     order by q.urgent desc, q.stage_since asc
     limit least(greatest(coalesce(p_limit, 300), 1), 1000)
  )
  select o.key, o.brand, o.channel, o.source, o.odoo_id, o.odoo_name, o.client_ref, o.cashea_order_id,
         o.customer_name, o.customer_vat, o.phone, o.email, o.amount, o.currency, o.ordered_at,
         o.odoo_state, o.stage, o.stage_since, o.dispatch_name, o.tracking_status, o.shipped, o.paid,
         o.agency, o.tracking_code, o.urgent, o.delivery_address, o.label_at, o.followups,
         o.shop_financial_status, o.shop_gateways,
         cv.id, cv.number::bigint, cv.status, pr.full_name, o.synced_at
    from o
    left join lateral (
      select c.id, c.number, c.status, c.assignee_user_id
        from public.conversations c
       where c.id in (
               select co.conversation_id from public.conversation_orders co where co.odoo_order_id = o.odoo_id
               union
               select co.conversation_id from public.conversation_orders co
                where upper(co.ref) in (upper(o.odoo_name), upper(o.client_ref), o.cashea_order_id::text)
               union
               select c2.id from public.contacts ct join public.conversations c2 on c2.contact_id = ct.id
                where o.phone_e164 is not null and ct.country = o.country and ct.phone_e164 = o.phone_e164)
       order by c.last_message_at desc nulls last
       limit 1
    ) cv on true
    left join public.profiles pr on pr.id = cv.assignee_user_id
   order by o.urgent desc, o.stage_since asc;
end $function$;

CREATE OR REPLACE FUNCTION public.orders_queue_summary(p_country text DEFAULT 'VE'::text, p_brand text DEFAULT NULL::text, p_channel text DEFAULT NULL::text)
 RETURNS TABLE(stage text, n bigint, oldest timestamp with time zone, over_48h bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not ((select app.is_platform_admin()) or (select app.can(p_country, 'pedidos', 'view'))) then
    raise exception 'sin permiso' using errcode = '42501';
  end if;
  return query
  select o.stage, count(*), min(o.stage_since), count(*) filter (where o.stage_since < now() - interval '48 hours')
    from public.order_queue o
   where o.country = p_country and o.stage in ('missing','draft','confirmed','preparing') and o.stage_since >= now() - interval '7 days'
     and (p_brand is null or o.brand = p_brand) and (p_channel is null or o.channel = p_channel)
   group by o.stage
  union all
  select 'stale', count(*), min(o.stage_since), count(*)
    from public.order_queue o
   where o.country = p_country and o.stage in ('missing','draft','confirmed','preparing') and o.stage_since < now() - interval '7 days'
     and (p_brand is null or o.brand = p_brand) and (p_channel is null or o.channel = p_channel)
  union all
  select 'shipped_today', count(*), min(o.stage_since), 0
    from public.order_queue o
   where o.country = p_country and o.stage = 'shipped'
     and o.stage_since >= date_trunc('day', now() at time zone 'America/Caracas') at time zone 'America/Caracas'
     and (p_brand is null or o.brand = p_brand) and (p_channel is null or o.channel = p_channel);
end $function$;

CREATE OR REPLACE FUNCTION public.integrations_overview(p_country text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_day_start timestamptz := (date_trunc('day', now() at time zone 'America/Caracas')) at time zone 'America/Caracas';
begin
  if not ((select app.is_platform_admin()) or (select app.can(p_country, 'configuracion', 'view'))) then
    raise exception 'sin permiso' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'channels', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', ca.id, 'kind', ca.kind, 'name', ca.name, 'brand', ca.brand, 'status', ca.status,
        'external_id', ca.external_id, 'waba_id', ca.waba_id, 'phone', ca.config->>'display_phone_number',
        'token', ca.token_secret_name is not null,
        'inbox', (select jsonb_build_object('id', i.id, 'name', i.name, 'active', i.active, 'ai_mode', i.ai_mode)
                    from public.inboxes i where i.channel_account_id = ca.id order by i.active desc limit 1),
        'stats', (
          select jsonb_build_object(
            'in_24h', count(*) filter (where m.direction = 'in'),
            'out_24h', count(*) filter (where m.direction = 'out' and not m.is_private),
            'ai_24h', count(*) filter (where m.author_type = 'ai' and not m.is_private),
            'failed_24h', count(*) filter (where m.direction = 'out' and m.delivery_status = 'failed'),
            'last_in', max(m.created_at) filter (where m.direction = 'in'),
            'last_out', max(m.created_at) filter (where m.direction = 'out' and not m.is_private))
            from public.messages m join public.conversations c on c.id = m.conversation_id
            join public.inboxes i on i.id = c.inbox_id
           where i.channel_account_id = ca.id and m.created_at > now() - interval '24 hours'),
        'open', (select count(*) from public.conversations c join public.inboxes i on i.id = c.inbox_id
                  where i.channel_account_id = ca.id and c.status <> 'resolved'),
        'outbox', (select jsonb_build_object(
                     'pending', count(*) filter (where o.status = 'pending'),
                     'failed_24h', count(*) filter (where o.status = 'failed'),
                     'last_error', (array_agg(o.last_error order by o.created_at desc) filter (where o.last_error is not null))[1])
                     from kenex_motor.outbox o join public.conversations c on c.id = o.conversation_id
                     join public.inboxes i on i.id = c.inbox_id
                    where i.channel_account_id = ca.id and o.created_at > now() - interval '24 hours')
      ) order by ca.kind desc, ca.brand), '[]'::jsonb)
      from public.channel_accounts ca where ca.country = p_country),
    'webhook', (select jsonb_build_object(
        'last_at', max(w.created_at),
        'n_24h', count(*) filter (where w.created_at > now() - interval '24 hours'),
        -- the «no inbox» errors before 9-dic 03:05 UTC are the hidden period (0472), not failures
        'errors_24h', count(*) filter (where w.created_at > now() - interval '24 hours' and w.error is not null
                                         and not (w.error like 'no inbox for channel account%' and w.created_at < '2026-12-09 03:05:00+00')),
        'last_error', (array_agg(w.error order by w.created_at desc) filter (where w.error is not null and w.created_at > now() - interval '24 hours'
                                         and not (w.error like 'no inbox for channel account%' and w.created_at < '2026-12-09 03:05:00+00')))[1],
        'pending', count(*) filter (where w.processed_at is null))
        from kenex_motor.webhook_events w where w.source = 'meta' and w.created_at > now() - interval '7 days'),
    'commerce', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', cc.id, 'kind', cc.kind, 'name', cc.name, 'brand', cc.brand, 'status', cc.status, 'base_url', cc.base_url,
        'store_url', cc.config->>'store_url', 'version', cc.config->>'version', 'read_only', cc.read_only, 'last_sync_at', cc.last_sync_at,
        'products', (select count(*) from public.catalog_products p where p.connection_id = cc.id and p.status = 'ACTIVE'),
        'variants_available', (select count(*) from public.catalog_variants v join public.catalog_products p on p.id = v.product_id
                                where p.connection_id = cc.id and p.status = 'ACTIVE' and v.available)
      ) order by cc.kind, cc.brand), '[]'::jsonb)
      from public.commerce_connections cc where cc.country = p_country),
    'cashea', (
      select coalesce(jsonb_agg(jsonb_build_object('brand', t.brand, 'last_sync', t.last_sync, 'orders_24h', t.n24, 'orders_15d', t.n15) order by t.brand), '[]'::jsonb)
      from (select co.brand, max(co.synced_at) last_sync, count(*) filter (where co.created_at > now() - interval '24 hours') n24, count(*) n15
              from public.cashea_orders co where co.country = p_country and co.created_at > now() - interval '15 days' group by co.brand) t),
    'orders_queue', (select jsonb_build_object('synced_at', q.synced_at, 'last_error', q.last_error,
                       'rows', (select count(*) from public.order_queue o where o.country = p_country))
                       from public.order_queue_meta q where q.country = p_country),
    'fx', (select jsonb_build_object('rate', f.rate, 'source', f.source, 'valid_on', f.valid_on, 'fetched_at', coalesce(f.fetched_at, f.created_at))
             from public.fx_rates f where f.country = p_country order by f.valid_on desc, f.created_at desc limit 1),
    'ai', (select jsonb_build_object(
        'runs_today', count(*), 'cost_today', coalesce(round(sum(r.cost_usd)::numeric, 2), 0),
        'errors_today', count(*) filter (where r.error is not null), 'last_at', max(r.created_at),
        'models', (select jsonb_agg(distinct r2.model) from public.ai_runs r2 where r2.country = p_country and r2.created_at >= v_day_start),
        'budget', (select s.value from public.settings s where s.key = 'ai_daily_budget_usd'),
        'enabled', (select s.value from public.settings s where s.key = 'ai_global_enabled'))
        from public.ai_runs r where r.country = p_country and r.created_at >= v_day_start)
  );
end $function$;
commit;
