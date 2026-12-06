-- 0445 · Cambiar el asesor desde la conversación (Gabriel, 6-dic-2026): al tocar el asesor asignado se despliegan los
-- asesores activos y se reasigna ahí mismo. Lo puede hacer admin o supervisor del país (como antes) y ahora también el
-- asesor que la tiene asignada, para pasársela a otro compañero o devolverla a la cola.
-- 1) conversation_transfer_targets: a quién se le puede pasar (personas activas con rol agent/supervisor/admin en el
--    país), con conectado, ausente y carga. Las cuentas @kenex.test solo aparecen si quien pregunta también es de prueba.
-- 2) reassign_conversation: suma el permiso del asesor asignado y deja un evento en el hilo («Reasignada a … por …»).

create or replace function public.conversation_transfer_targets(p_conversation_id uuid)
returns table (user_id uuid, full_name text, role text, online boolean, absent boolean, open_count int, is_current boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  c public.conversations%rowtype;
  v_test boolean;
begin
  select * into c from public.conversations where id = p_conversation_id;
  if not found then raise exception 'conversation % not found', p_conversation_id using errcode = 'no_data_found'; end if;
  if not (app.is_platform_admin() or app.has_role(c.country, array['admin','supervisor'])
          or coalesce(v_uid is not null and c.assignee_user_id = v_uid, false)) then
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
   order by 2;
end $$;

revoke all on function public.conversation_transfer_targets(uuid) from public, anon;
grant execute on function public.conversation_transfer_targets(uuid) to authenticated;

create or replace function public.reassign_conversation(p_conversation_id uuid, p_user_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  c public.conversations%rowtype;
  v_to text;
  v_by text;
begin
  select * into c from public.conversations where id = p_conversation_id for update;
  if not found then raise exception 'conversation % not found', p_conversation_id using errcode = 'no_data_found'; end if;
  -- admin/supervisor of the country, or the advisor who holds it (to pass it on or send it back to the queue)
  if v_uid is not null and not (app.is_platform_admin() or app.has_role(c.country, array['admin','supervisor'])
                                or coalesce(c.assignee_user_id = v_uid, false)) then  -- coalesce: an unassigned conversation (NULL) must not let any agent through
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
end $$;

revoke all on function public.reassign_conversation(uuid, uuid) from public, anon;
grant execute on function public.reassign_conversation(uuid, uuid) to authenticated, service_role;

notify pgrst, 'reload schema';
