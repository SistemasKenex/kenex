-- 0501: a customer who writes again after the conversation was closed goes back to the advisor who last answered,
-- when that person is active in the round robin (Gabriel, 9-dic). Window: last human reply within 7 days.
-- «Active in the round robin» = same rules as eligible_members: profile active, online (3 min), in shift, not absent,
-- not released for inactivity, under their cap, an active queue membership in the country, and the brand.
-- Nova covers until that person writes (same as a handoff). If nobody qualifies, as before (Nova attends and a later
-- handoff prefers that advisor: assign_conversation now also looks at this same conversation).
create or replace function kenex_meta.reopen_to_last_advisor(p_conversation_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare c public.conversations%rowtype; v_user uuid; v_name text; v_max int; v_tb text[];
begin
  select * into c from public.conversations where id = p_conversation_id;
  if not found or 'test' = any (coalesce(c.labels, '{}')) then return null; end if;
  select m.author_id into v_user from public.messages m
   where m.conversation_id = c.id and m.author_type = 'user' and m.author_id is not null and not m.is_private
     and m.kind not in ('note','event') and m.created_at > now() - interval '7 days'
   order by m.created_at desc limit 1;
  if v_user is null then return null; end if;
  if not exists (select 1 from public.profiles p where p.id = v_user and p.active) then return null; end if;
  if not exists (select 1 from public.user_presence up where up.user_id = v_user and up.status = 'online'
                  and up.last_seen_at > now() - interval '3 minutes') then return null; end if;
  if not kenex_meta.in_shift(v_user, c.country) then return null; end if;
  if exists (select 1 from public.absences a where a.user_id = v_user and now() >= a.starts_at and now() < a.ends_at) then return null; end if;
  if exists (select 1 from public.advisor_idle_marks im where im.user_id = v_user and im.country = c.country and im.cleared_at is null) then return null; end if;
  if not exists (select 1 from public.queue_members qm join public.queues q on q.id = qm.queue_id
                  where qm.user_id = v_user and qm.active and q.active and q.country = c.country) then return null; end if;
  v_tb := kenex_meta.user_brands(v_user, c.country);
  if c.brand is not null and v_tb is not null and not (c.brand = any (v_tb)) then return null; end if;
  select m.max_concurrent into v_max from public.memberships m
   where m.user_id = v_user and m.active and m.role in ('agent','supervisor','admin') and (m.country = c.country or m.country is null)
   order by (m.country is null), array_position(array['agent','supervisor','admin'], m.role) limit 1;
  if v_max is null or (select count(*) from public.conversations cv
                        where cv.assignee_user_id = v_user and cv.status in ('open','pending')) >= v_max then return null; end if;

  update public.conversations
     set assignee_user_id = v_user, assigned_at = now(), handled_by = 'human', ai_paused = false, human_replied_at = null
   where id = c.id;
  update public.handoffs set taken_by = v_user, taken_at = now() where conversation_id = c.id and taken_at is null;
  insert into public.assignment_events (conversation_id, country, queue_id, user_id, reason, result, eligible_count, actor_id, detail)
  values (c.id, c.country, c.queue_id, v_user, 'returning', 'assigned', 1, null,
          jsonb_build_object('rule', 'reopen_last_advisor', 'previous_assignee', c.assignee_user_id));
  select coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)) into v_name from public.profiles p where p.id = v_user;
  insert into public.messages (conversation_id, country, direction, author_type, kind, is_private, body, payload)
  values (c.id, c.country, 'out', 'system', 'event', true,
          'El cliente volvió a escribir: asignada a ' || coalesce(v_name, 'su último asesor') || ' (último que le respondió)',
          jsonb_build_object('type', 'assignment', 'to', v_user, 'rule', 'reopen_last_advisor'));
  return v_user;
end $$;
revoke all on function kenex_meta.reopen_to_last_advisor(uuid) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.motor_ingest(p_conversation_id uuid, p_source text, p_external_key text, p_kind text, p_body text, p_payload jsonb DEFAULT NULL::jsonb, p_client_msg_id text DEFAULT NULL::text, p_external_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  c public.conversations%rowtype;
  v_debounce int;
  v_ai_mode text;
  v_id uuid;
  v_at timestamptz;
  v_prev kenex_motor.inbound_events%rowtype;
  v_due timestamptz;
  v_kind text;
  v_pipe uuid;
  v_back text;
  v_back_user uuid;
begin
  insert into kenex_motor.inbound_events (source, external_key, conversation_id)
  values (p_source, p_external_key, p_conversation_id)
  on conflict do nothing;
  if not found then
    select * into v_prev from kenex_motor.inbound_events where source = p_source and external_key = p_external_key;
    return jsonb_build_object('duplicate', true, 'message_id', v_prev.message_id);
  end if;

  select * into c from public.conversations where id = p_conversation_id for update;
  if not found then raise exception 'conversation % not found', p_conversation_id; end if;
  select debounce_ms, ai_mode into v_debounce, v_ai_mode from public.inboxes where id = c.inbox_id;

  insert into public.messages (conversation_id, country, direction, author_type, kind, body, payload, client_msg_id, external_id)
  values (c.id, c.country, 'in', 'contact', coalesce(p_kind, 'text'), left(p_body, 4000), p_payload, p_client_msg_id, p_external_id)
  returning id, created_at into v_id, v_at;
  update kenex_motor.inbound_events set message_id = v_id where source = p_source and external_key = p_external_key;

  if c.status = 'resolved' then
    -- 0469 (Gabriel, 8-dic): the customer came back. The conversation opens again in the first stage of its funnel
    -- (Consulta / Nuevo / Solicitud) and Nova attends it; if Nova passes it to a person, assign_conversation prefers
    -- the advisor of the last 60 days. Never fails the ingest.
    begin
      select s.kind, s.pipeline_id into v_kind, v_pipe from public.pipeline_stages s where s.id = c.stage_id;
      if v_pipe is not null then
        select s.key into v_back from public.pipeline_stages s
         where s.pipeline_id = v_pipe and s.kind = 'open' and s.active order by s.position limit 1;
        if v_back is not null then
          perform public.move_stage(c.id, v_back, 'rule', 'el cliente volvió a escribir',
                                    (select p.vertical from public.pipelines p where p.id = v_pipe));
        end if;
      end if;
    exception when others then
      null;
    end;
    update public.conversations set status = 'open', snoozed_until = null, resolved_at = null where id = c.id;
    -- 0501 (Gabriel, 9-dic): the advisor who last answered gets it back if active in the round robin; Nova covers until
    -- that person writes (same as a handoff). Otherwise, as before: Nova attends.
    begin
      v_back_user := kenex_meta.reopen_to_last_advisor(c.id);
    exception when others then
      v_back_user := null;
    end;
    if v_back_user is not null then
      c.handled_by := 'human';
      c.ai_paused := false;
      c.human_replied_at := null;
    elsif v_ai_mode <> 'off' then
      update public.conversations
         set handled_by = 'ai', ai_paused = false, assignee_user_id = null, assigned_at = null, human_replied_at = null
       where id = c.id;
      c.handled_by := 'ai';
      c.ai_paused := false;
      c.human_replied_at := null;
    end if;
    c.status := 'open';
  elsif c.status = 'snoozed' then
    update public.conversations set status = 'open', snoozed_until = null where id = c.id;
    c.status := 'open';
  end if;

  if app.ai_active(c.handled_by, c.ai_paused, c.human_replied_at, c.status) and v_ai_mode <> 'off' then
    v_due := now() + make_interval(secs => coalesce(v_debounce, 2000) / 1000.0);
    update public.conversations set agent_due_at = v_due where id = c.id;
  end if;

  return jsonb_build_object('duplicate', false, 'message_id', v_id, 'created_at', v_at, 'due_at', v_due,
                            'debounce_ms', v_debounce, 'handled_by', c.handled_by,
                            'ai_active', app.ai_active(c.handled_by, c.ai_paused, c.human_replied_at, c.status) and v_ai_mode <> 'off');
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
