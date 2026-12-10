-- 0556: «Esperando al cliente» (PEN-15684) and no instant close by Nova (PEN-15687).
--  * A case whose last public message (advisor or Nova) is an unanswered question does not close: it waits for the
--    customer in status 'pending' (already active everywhere: inbox filters, caps, round robin, sweeps that need
--    awaiting_advisor skip it). Manual close says so and the advisor can still close on purpose (p_force); the quiet
--    sweep parks it and closes it after waiting_customer_close_hours (default 24). The customer writing opens it again.
--  * A stage move by Nova (stage_actor = 'ai') into a closing stage no longer resolves the conversation at once
--    (the customer's «Ok» 13 min later opened a new case without context); the quiet sweep closes it later.

-- ONE rule for "is a question", used by both paths: the text, trimmed of trailing emojis/punctuation, ends with '?',
-- or its last «¿…?» is followed only by a very short tail without sentence punctuation («¿Me confirmas? gracias»).
create or replace function kenex_meta.is_question(p_body text)
returns boolean
language sql immutable
set search_path = ''
as $$
  select b ~ '\?$' or b ~ '¿[^?]*\?[^?.!¿]{0,12}$'
    from (select regexp_replace(btrim(coalesce(p_body, '')), '[^[:alnum:]?¿]+$', '') as b) t
$$;

-- True when the last PUBLIC message (not a private note, not a system event/notice) was written by an advisor or
-- Nova and is a question: the customer has not answered it.
create or replace function kenex_meta.last_public_is_question(p_conversation_id uuid)
returns boolean
language sql stable
set search_path = ''
as $$
  select coalesce((select m.direction = 'out' and m.author_type in ('user', 'ai') and kenex_meta.is_question(m.body)
                     from public.messages m
                    where m.conversation_id = p_conversation_id
                      and not m.is_private and m.kind not in ('note', 'event') and m.author_type <> 'system'
                    order by m.created_at desc, m.id desc
                    limit 1), false)
$$;
revoke all on function kenex_meta.is_question(text) from public, anon, authenticated;
revoke all on function kenex_meta.last_public_is_question(uuid) from public, anon, authenticated;
grant execute on function kenex_meta.is_question(text), kenex_meta.last_public_is_question(uuid) to service_role;

insert into public.settings (key, value) values ('waiting_customer_close_hours', to_jsonb(24))
on conflict (key) do nothing;

-- Manual close: new p_force (default false). The question check goes first (before the stage choice).
drop function if exists public.close_conversation(uuid, text, text);
CREATE OR REPLACE FUNCTION public.close_conversation(p_conversation_id uuid, p_stage_key text DEFAULT NULL::text, p_reason text DEFAULT NULL::text, p_force boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  c public.conversations%rowtype;
  v_cur_kind text;
  v_target text;
  v_n int;
begin
  select * into c from public.conversations where id = p_conversation_id for update;
  if not found then raise exception 'conversation not found' using errcode = 'no_data_found'; end if;
  if auth.uid() is not null and not app.can_update_conversation(c.id) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  -- 0556: the last public message is a question nobody answered: wait for the customer instead of closing,
  -- unless the advisor closes on purpose (p_force)
  if not coalesce(p_force, false) and c.status <> 'resolved' and kenex_meta.last_public_is_question(c.id) then
    update public.conversations set status = 'pending', snoozed_until = null where id = c.id and status <> 'pending';
    return jsonb_build_object('ok', true, 'waiting', true,
      'hours', coalesce((select (value #>> '{}')::int from public.settings where key = 'waiting_customer_close_hours'), 24));
  end if;
  select s.kind into v_cur_kind from public.pipeline_stages s where s.id = c.stage_id;
  if c.vertical is not null then
    if p_stage_key is not null then
      select s.key into v_target from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id
       where p.country = c.country and p.vertical = c.vertical and p.active and s.active
         and s.key = p_stage_key and s.kind in ('won', 'lost', 'closed');
      if v_target is null then raise exception 'not a closing stage of this funnel' using errcode = 'invalid_parameter_value'; end if;
    elsif coalesce(v_cur_kind, '') not in ('won', 'lost', 'closed') then
      select count(*), min(s.key) into v_n, v_target from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id
       where p.country = c.country and p.vertical = c.vertical and p.active and s.active and s.kind in ('won', 'lost', 'closed');
      if v_n > 1 then
        -- 0469: Pedidos has two closing stages (Respondida is Nova's, Resuelta a person's): a person closes as Resuelta
        select s.key into v_target from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id
         where p.country = c.country and p.vertical = c.vertical and p.active and s.active and s.kind = 'closed' and s.key = 'resolved';
        if v_target is null then
          return jsonb_build_object('error', 'choose_stage');  -- the screen asks which closing stage
        end if;
      end if;
    end if;
    if v_target is not null then
      perform public.move_stage(c.id, v_target, 'user', coalesce(p_reason, 'cerrar conversación'));
    end if;
  end if;
  update public.conversations set status = 'resolved', resolved_at = now(), snoozed_until = null where id = c.id;
  return jsonb_build_object('ok', true, 'stage_key', v_target);
end $function$;
revoke all on function public.close_conversation(uuid, text, text, boolean) from public, anon;
grant execute on function public.close_conversation(uuid, text, text, boolean) to authenticated, service_role;

-- A stage move by Nova into a closing stage leaves the conversation open (the quiet sweep closes it later).
-- Persons and rules keep resolving at once, except a person's move with an unanswered question (waits for the customer).
create or replace function kenex_meta.sync_status_with_stage()
 returns trigger
 language plpgsql
 set search_path = ''
as $function$
declare v_kind text;
begin
  if new.stage_id is null or new.stage_id is not distinct from old.stage_id then return new; end if;
  select s.kind into v_kind from public.pipeline_stages s where s.id = new.stage_id;
  if v_kind in ('won', 'lost', 'closed') and new.status <> 'resolved' and new.stage_actor = 'user'
     and kenex_meta.last_public_is_question(new.id) then
    -- a person moving it to a closing stage with an unanswered question: it waits for the customer
    -- (close_conversation with p_force sets 'resolved' right after the move)
    new.status := 'pending';
    new.snoozed_until := null;
  elsif v_kind in ('won', 'lost', 'closed') and new.status <> 'resolved' and new.stage_actor is distinct from 'ai' then
    new.status := 'resolved';
    new.resolved_at := now();
    new.snoozed_until := null;
  elsif v_kind = 'open' and new.status = 'resolved' then
    new.status := 'open';
    new.resolved_at := null;
  end if;
  return new;
end $function$;

-- Quiet close. Open case, last message outbound for quiet_close_hours (3 h): closes as before, EXCEPT when the last
-- public message is a question: it goes to «Esperando al cliente» ('pending') and closes after
-- waiting_customer_close_hours (24 h) of silence. Also picks up cases a Nova stage move left open in a closing stage.
create or replace function kenex_meta.close_quiet_sweep()
 returns integer
 language plpgsql
 security definer
 set search_path = ''
as $function$
declare
  v_hours int := coalesce((select (value #>> '{}')::int from public.settings where key = 'quiet_close_hours'), 3);
  v_wait  int := coalesce((select (value #>> '{}')::int from public.settings where key = 'waiting_customer_close_hours'), 24);
  r record;
  v_n int := 0;
begin
  for r in
    select c.id, c.vertical, c.handled_by, c.status
      from public.conversations c
      left join public.pipeline_stages s on s.id = c.stage_id
     where c.status in ('open', 'pending')
       and c.last_message_direction = 'out'
       and c.last_message_at < now() - make_interval(hours => case when c.status = 'pending' then v_wait else v_hours end)
       and c.agent_due_at is null
       and not c.awaiting_advisor
       and (c.vertical is null or c.vertical in ('pedidos', 'info'))
       and (coalesce(s.kind, 'open') = 'open' or c.stage_actor = 'ai')
       and ((c.handled_by = 'ai' and not coalesce(c.ai_paused, false))
            or (c.handled_by = 'human' and c.human_replied_at is not null))
     order by c.last_message_at
     limit 500
  loop
    begin
      if r.status = 'open' and kenex_meta.last_public_is_question(r.id) then
        update public.conversations set status = 'pending' where id = r.id and status = 'open';
        continue;
      end if;
      if r.vertical is not null then
        perform public.move_stage(r.id,
          case when r.handled_by = 'human' and r.vertical = 'pedidos' then 'resolved' else 'answered' end,
          'rule', format('sin respuesta del cliente en %s h', case when r.status = 'pending' then v_wait else v_hours end));
      end if;
      update public.conversations set status = 'resolved', resolved_at = now() where id = r.id and status <> 'resolved';
      v_n := v_n + 1;
    exception when others then
      null;
    end;
  end loop;
  return v_n;
end $function$;

-- The survey is scheduled when the case is really resolved, not when Nova moves it to a closing stage.
CREATE OR REPLACE FUNCTION kenex_meta.csat_on_close()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_close text;
  v_kind text;
  v_key text;
  v_name text;
  v_delay int;
begin
  -- 0469: bulk clean-ups close old conversations without sending surveys
  if current_setting('kenex.skip_csat', true) = 'on' then return null; end if;
  if new.status = 'resolved' and old.status is distinct from 'resolved' then
    v_close := 'resolved';
  end if;
  if new.stage_id is not null then
    select s.kind, s.key, s.name into v_kind, v_key, v_name from public.pipeline_stages s where s.id = new.stage_id;
    if new.stage_id is distinct from old.stage_id and v_kind in ('won', 'lost', 'closed') then
      v_close := v_kind;
    elsif v_close is not null and v_kind in ('won', 'lost', 'closed') then
      v_close := v_kind;  -- resolved while already in a closing stage: keep the stage's kind (won/lost) for the analytics
    end if;
  end if;
  if v_close is null then return null; end if;
  -- 0556: a stage move by Nova no longer resolves the case; the survey waits until it is really closed
  if new.status is distinct from 'resolved' then return null; end if;
  if new.last_inbound_at is null then return null; end if;               -- the customer never wrote
  if new.channel_kind not in ('webchat', 'whatsapp', 'instagram') then return null; end if;
  -- one survey per conversation; a survey cancelled because the conversation reopened comes back when it closes again
  if exists (select 1 from public.csat_surveys x where x.conversation_id = new.id and x.status <> 'cancelled') then return null; end if;
  select coalesce((select (value #>> '{}')::int from public.settings where key = 'csat_delay_minutes'), 10) into v_delay;
  insert into public.csat_surveys (conversation_id, country, brand, channel_kind, contact_id, assignee_user_id, handled_by,
                                   close_kind, stage_key, stage_name, due_at, is_test)
  values (new.id, new.country, new.brand, new.channel_kind, new.contact_id, new.assignee_user_id, new.handled_by,
          v_close, v_key, v_name, now() + make_interval(mins => greatest(v_delay, 0)), coalesce('test' = any(new.labels), false))
  on conflict (conversation_id) do update
     set status = 'pending', skip_reason = null, due_at = excluded.due_at, close_kind = excluded.close_kind,
         stage_key = excluded.stage_key, stage_name = excluded.stage_name, contact_id = excluded.contact_id,
         assignee_user_id = excluded.assignee_user_id, handled_by = excluded.handled_by, is_test = excluded.is_test
   where public.csat_surveys.status = 'cancelled';
  return null;
end $function$;

-- A waiting case opens again when the customer writes.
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
  elsif c.status in ('snoozed', 'pending') then
    -- 0556: a case waiting for the customer («Esperando al cliente») opens again when the customer writes;
    -- same assignee and same handler, nothing else changes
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
