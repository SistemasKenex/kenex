-- 0529 · Conversaciones sin embudo que pasan a un asesor (9-dic-2026, al publicar 0527): la IA las entregó antes de
-- clasificarlas (vertical vacío), resolve_queue las manda a la cola de la bandeja («VE · Información general»), pero
-- user_scope_ok exige que el embudo de la conversación esté en el alcance de la persona y un embudo vacío no coincide
-- con ninguno: solo podía tomarlas alguien con «todos los embudos» y quedaban esperando (#3716, #3728, #3733).
-- Ahora, al ubicarla en una cola, la conversación adopta el embudo de esa cola (una sola función, la usan
-- assign_conversation y el barrido de cada minuto), y todo lo que mira el embudo (reparto, visibilidad, avisos,
-- reordenamiento) queda coherente. La regla de alcance no se relaja.

create or replace function kenex_meta.adopt_queue_vertical(p_conversation_id uuid, p_queue_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare v text;
begin
  update public.conversations c
     set vertical = q.vertical
    from public.queues q
   where c.id = p_conversation_id and q.id = p_queue_id and c.vertical is null and q.vertical is not null;
  select c.vertical into v from public.conversations c where c.id = p_conversation_id;
  return v;
end $$;
revoke all on function kenex_meta.adopt_queue_vertical(uuid, uuid) from public, anon, authenticated;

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

    -- 0529: a conversation the AI did not classify takes the funnel of the queue that receives it
    c.vertical := kenex_meta.adopt_queue_vertical(c.id, v_queue);

    select count(*) into v_count from kenex_meta.eligible_members(v_queue, v_exclude, c.brand) e
     where kenex_meta.user_scope_ok(e.user_id, c.country, c.brand, c.vertical, c.labels);

    -- 0501: the person who last answered this same conversation (reopened by the customer) comes first
    select m.author_id into v_prev from public.messages m
     where m.conversation_id = c.id and m.author_type = 'user' and m.author_id is not null and not m.is_private
       and m.created_at > now() - interval '60 days'
     order by m.created_at desc limit 1;
    if v_prev is null then
    select c2.assignee_user_id into v_prev
      from public.conversations c2
     where c2.contact_id = c.contact_id and c2.id <> c.id and c2.assignee_user_id is not null
       and coalesce(c2.last_message_at, c2.created_at) > now() - interval '60 days'
     order by coalesce(c2.last_message_at, c2.created_at) desc
     limit 1;
    end if;

    for r in
      select e.* from kenex_meta.eligible_members(v_queue, v_exclude, c.brand) e
       order by (e.user_id = v_prev) desc nulls last, e.last_assigned_at asc nulls first, e.open_count asc, e.user_id
    loop
      perform 1 from public.queue_members qm where qm.id = r.queue_member_id for update skip locked;
      continue when not found;
      -- 0480: only people whose scope (brands, funnels, labels) covers this conversation
      continue when not kenex_meta.user_scope_ok(r.user_id, c.country, c.brand, c.vertical, c.labels);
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

CREATE OR REPLACE FUNCTION kenex_meta.assign_queued_sweep()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    -- 0529: unclassified conversations take the queue's funnel, so the scope check below can match someone
    r.vertical := kenex_meta.adopt_queue_vertical(r.id, v_queue);
    -- 0484: someone eligible whose scope (brands, funnels, labels) covers it; otherwise it waits without logging every minute
    continue when not exists (select 1 from kenex_meta.eligible_members(v_queue, null, r.brand) e
                               where kenex_meta.user_scope_ok(e.user_id, r.country, r.brand, r.vertical, r.labels));
    if public.assign_conversation(r.id, 'new') is not null then v_n := v_n + 1; end if;
  end loop;
  return v_n;
end $function$;
