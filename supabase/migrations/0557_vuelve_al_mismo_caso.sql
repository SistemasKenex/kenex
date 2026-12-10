-- 0557: «Vuelve al mismo caso» (PEN-15681).
--  * setting reopen_same_case_hours (default 24; 0 turns the window off): a customer who writes within that time after
--    the latest conversation of the brand was resolved goes back to THAT conversation, on any channel, instead of a new one.
--  * ONE lookup, public.motor_returning_conversation(contact, brand, country), used by meta.ts (Instagram/Messenger/WhatsApp
--    inbound), wa_conversation.ts (advisor templates) and motor_webchat_start (known phone). It also folds the 0492 notice
--    rule (closed conversation answered to a shipping template within 15 days). Never test-labeled conversations, merged
--    contacts, or a conversation that already has a newer one after it.
--  * motor_ingest (redefined from the live 0556 body, pending branch kept): when the last advisor is not available but a
--    person had answered the case, kenex_meta.reopen_attended_case gives it to another eligible advisor of the queue through
--    assign_conversation (handled_by human, never Nova) or leaves it human-handled and unassigned in its queue.
--  * reopen_to_last_advisor looks back at least as far as the window (it was a fixed 7 days).
-- Metrics: the case is measured as a reopened case (resolved_at cleared, human_replied_at reset, first-reply timers restart,
-- the 0556 survey stays one per case and comes back if it was cancelled). Apply outside the migrate.py registry, like 0440–0556.

insert into public.settings (key, value) values ('reopen_same_case_hours', '24'::jsonb)
on conflict (key) do nothing;

create or replace function public.motor_returning_conversation(p_contact_id uuid, p_brand text, p_country text)
 returns uuid
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  with cfg as (
    select coalesce((select (s.value #>> '{}')::numeric from public.settings s where s.key = 'reopen_same_case_hours'), 24) as hours
  ), last_case as (
    select c.* from public.conversations c
      join public.contacts ct on ct.id = c.contact_id and ct.merged_into is null
     where c.contact_id = p_contact_id and c.country = p_country and c.brand is not distinct from p_brand
     order by c.created_at desc limit 1
  )
  select l.id from last_case l, cfg
   where l.status = 'resolved'
     and not ('test' = any (coalesce(l.labels, '{}')))
     and ((cfg.hours > 0 and coalesce(l.resolved_at, l.last_message_at, l.created_at) > now() - make_interval(secs => (cfg.hours * 3600)::double precision))
          or exists (select 1 from public.messages m where m.conversation_id = l.id and m.direction = 'out' and m.kind = 'template'
                      and m.created_at > now() - interval '15 days'))
$function$;

create or replace function kenex_meta.reopen_attended_case(p_conversation_id uuid)
 returns boolean
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare c public.conversations%rowtype; v_last uuid; v_user uuid; v_last_name text; v_name text; v_body text;
begin
  select * into c from public.conversations where id = p_conversation_id;
  if not found or 'test' = any (coalesce(c.labels, '{}')) then return false; end if;
  -- a person answered this case publicly at some point
  select m.author_id into v_last from public.messages m
   where m.conversation_id = c.id and m.author_type = 'user' and m.author_id is not null and not m.is_private
     and m.kind not in ('note', 'event')
   order by m.created_at desc limit 1;
  if v_last is null then return false; end if;

  v_user := public.assign_conversation(c.id, 'new');
  -- assign_conversation already leaves it human-handled in the queue when nobody is eligible; make that certain
  update public.conversations
     set handled_by = 'human', ai_paused = false, human_replied_at = null,
         assignee_user_id = v_user, assigned_at = case when v_user is null then null else assigned_at end
   where id = c.id;

  select coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)) into v_last_name from public.profiles p where p.id = v_last;
  if v_user is not null then
    select coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)) into v_name from public.profiles p where p.id = v_user;
    v_body := case when v_user = v_last then 'El cliente volvió a escribir: asignada a ' || coalesce(v_name, 'su último asesor') || ' (último que le respondió)'
                   else 'El cliente volvió a escribir: ' || coalesce(v_last_name, 'el último asesor') || ' no está disponible, asignada a '
                        || coalesce(v_name, 'otro asesor') || ' (misma cola)' end;
  else
    v_body := 'El cliente volvió a escribir: ' || coalesce(v_last_name, 'el último asesor') || ' no está disponible y no hay otro asesor libre; el caso espera en la cola';
  end if;
  insert into public.messages (conversation_id, country, direction, author_type, kind, is_private, body, payload)
  values (c.id, c.country, 'out', 'system', 'event', true, v_body,
          jsonb_build_object('type', 'assignment', 'to', v_user, 'rule', 'reopen_attended_case'));
  return true;
end $function$;

CREATE OR REPLACE FUNCTION kenex_meta.reopen_to_last_advisor(p_conversation_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare c public.conversations%rowtype; v_user uuid; v_name text; v_max int; v_tb text[];
begin
  select * into c from public.conversations where id = p_conversation_id;
  if not found or 'test' = any (coalesce(c.labels, '{}')) then return null; end if;
  select m.author_id into v_user from public.messages m
   where m.conversation_id = c.id and m.author_type = 'user' and m.author_id is not null and not m.is_private
     and m.kind not in ('note','event')
     and m.created_at > now() - greatest(interval '7 days', make_interval(hours => coalesce((select (s.value #>> '{}')::numeric from public.settings s where s.key = 'reopen_same_case_hours'), 24)::int))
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
end $function$
;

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
  v_attended boolean;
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
    -- 0557 (PEN-15681): the last advisor is not available but a person had answered this case: another eligible advisor
    -- of the same queue takes it (or it waits in the queue as human-handled); never Nova. Never fails the ingest.
    v_attended := false;
    if v_back_user is null then
      begin
        v_attended := kenex_meta.reopen_attended_case(c.id);
      exception when others then
        v_attended := false;
      end;
    end if;
    if v_back_user is not null or v_attended then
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
end $function$
;

CREATE OR REPLACE FUNCTION public.motor_webchat_start(p_slug text, p_token_hash text, p_name text DEFAULT NULL::text, p_phone text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_test boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  l public.chat_links%rowtype;
  i public.inboxes%rowtype;
  v_contact uuid;
  v_conv uuid;
  v_session uuid := gen_random_uuid();
  v_phone text := case when p_phone is null or btrim(p_phone) = '' then null else app.phone_e164(p_phone) end;
  v_welcome text;
begin
  select * into l from public.chat_links where slug = lower(p_slug) and active;
  if not found then return jsonb_build_object('error', 'link_not_found'); end if;
  select * into i from public.inboxes where id = l.inbox_id and active;
  if not found then return jsonb_build_object('error', 'inbox_inactive'); end if;

  -- 0557: a returning customer who gives a known phone and wrote within the reopen window goes back to that case
  -- (no new contact, no welcome); motor_ingest reopens it when the first message arrives
  if v_phone is not null and not p_test then
    select ct.id into v_contact from public.contacts ct
     where ct.country = l.country and ct.phone_e164 = v_phone and ct.merged_into is null
     order by ct.created_at asc limit 1;
    if v_contact is not null then
      v_conv := public.motor_returning_conversation(v_contact, l.brand, l.country);
    end if;
    if v_conv is not null then
      insert into public.contact_identities (contact_id, channel_account_id, external_id, verified_level)
      values (v_contact, i.channel_account_id, 'wc:' || v_session::text, 0);
      insert into public.webchat_sessions (id, chat_link_id, contact_id, conversation_id, token_hash, user_agent)
      values (v_session, l.id, v_contact, v_conv, p_token_hash, left(p_user_agent, 300));
      insert into kenex_motor.conversation_state (conversation_id) values (v_conv) on conflict do nothing;
      perform public.motor_conversation_use_channel(v_conv, i.id, 'webchat', 'inbound');
      return jsonb_build_object('conversation_id', v_conv,
                                'welcome', coalesce(nullif(l.welcome_text, ''), '¡Hola! ¿En qué te podemos ayudar?'),
                                'brand', l.brand, 'title', l.title, 'country', l.country, 'debounce_ms', i.debounce_ms,
                                'returning', true);
    end if;
    v_contact := null;
  end if;

  insert into public.contacts (country, name, phone_e164, attrs)
  values (l.country, nullif(left(btrim(coalesce(p_name, '')), 80), ''), v_phone,
          jsonb_build_object('source', 'webchat', 'chat_link', l.slug) || case when p_test then '{"test": true}'::jsonb else '{}'::jsonb end)
  returning id into v_contact;
  insert into public.contact_identities (contact_id, channel_account_id, external_id, verified_level)
  values (v_contact, i.channel_account_id, 'wc:' || v_session::text, 0);

  insert into public.conversations (country, brand, inbox_id, contact_id, channel_kind, chat_link_id, handled_by, labels)
  values (l.country, l.brand, i.id, v_contact, 'webchat', l.id,
          case when i.ai_mode = 'off' then 'human' else 'ai' end,
          case when p_test then array['test'] else '{}'::text[] end)
  returning id into v_conv;
  insert into kenex_motor.conversation_state (conversation_id) values (v_conv);

  insert into public.webchat_sessions (id, chat_link_id, contact_id, conversation_id, token_hash, user_agent)
  values (v_session, l.id, v_contact, v_conv, p_token_hash, left(p_user_agent, 300));

  v_welcome := coalesce(nullif(l.welcome_text, ''), '¡Hola! ¿En qué te podemos ayudar?');
  insert into public.messages (conversation_id, country, direction, author_type, kind, body, delivery_status)
  values (v_conv, l.country, 'out', 'system', 'text', v_welcome, 'delivered');

  if i.ai_mode = 'off' then
    perform public.assign_conversation(v_conv, 'new');
  end if;

  return jsonb_build_object('conversation_id', v_conv, 'welcome', v_welcome, 'brand', l.brand, 'title', l.title,
                            'country', l.country, 'debounce_ms', i.debounce_ms);
end $function$
;


revoke all on function public.motor_returning_conversation(uuid, text, text) from public, anon, authenticated;
grant execute on function public.motor_returning_conversation(uuid, text, text) to service_role;
revoke all on function kenex_meta.reopen_attended_case(uuid) from public, anon, authenticated;
grant execute on function kenex_meta.reopen_attended_case(uuid) to service_role;
