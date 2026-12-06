-- 0430 · The AI keeps answering after a handoff until a person writes or takes the conversation (Gabriel, 6-dic-2026).
--
-- Before: a handoff set handled_by = 'human' and the AI went silent, even out of hours with nobody assigned, while its
-- own last message said "envíamelo y lo reviso mientras tanto". Now:
--   app.ai_active = not ai_paused and (handled_by = 'ai' or (handled_by = 'human' and no person has replied since the
--                   handoff and the conversation is open/pending)).
--   "Tomar" sets ai_paused (admin) → silent. A person's first public reply sets conversations.human_replied_at → silent.
--   A second handoff while waiting adds the handoff + note but keeps queue and assignee (no reassignment).
-- Function bodies are the live definitions (pg_get_functiondef, 6-dic) with only the AI condition changed.

alter table public.conversations add column if not exists human_replied_at timestamptz;
comment on column public.conversations.human_replied_at is
  'First public reply of a person after the last AI handoff; null while nobody answered (the AI keeps answering).';

create or replace function app.ai_active(p_handled_by text, p_ai_paused boolean, p_human_replied_at timestamptz, p_status text)
returns boolean language sql immutable set search_path to '' as $$
  select not coalesce(p_ai_paused, false)
     and (p_handled_by = 'ai'
          or (p_handled_by = 'human' and p_human_replied_at is null and p_status in ('open', 'pending')))
$$;
grant execute on function app.ai_active(text, boolean, timestamptz, text) to authenticated, service_role;

create or replace function kenex_meta.mark_human_replied() returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if new.direction = 'out' and new.author_type = 'user' and not coalesce(new.is_private, false) and new.kind not in ('note', 'event') then
    update public.conversations set human_replied_at = new.created_at
     where id = new.conversation_id and human_replied_at is null and handled_by = 'human';
  end if;
  return null;
end $$;
revoke all on function kenex_meta.mark_human_replied() from public;

drop trigger if exists messages_mark_human_replied on public.messages;
create trigger messages_mark_human_replied after insert on public.messages
  for each row execute function kenex_meta.mark_human_replied();

-- Conversations a person already answered before this migration stay silent.
update public.conversations c set human_replied_at = (
    select min(m.created_at) from public.messages m
     where m.conversation_id = c.id and m.direction = 'out' and m.author_type = 'user' and not m.is_private and m.kind not in ('note', 'event'))
 where c.handled_by = 'human' and c.human_replied_at is null
   and exists (select 1 from public.messages m
                where m.conversation_id = c.id and m.direction = 'out' and m.author_type = 'user' and not m.is_private and m.kind not in ('note', 'event'));

CREATE OR REPLACE FUNCTION public.motor_claim(p_conversation_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 5, p_lock_seconds integer DEFAULT 120)
 RETURNS TABLE(conversation_id uuid, due_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  return query
  with due as (
    select c.id from public.conversations c
     where (p_conversation_id is null or c.id = p_conversation_id)
       and c.agent_due_at is not null and c.agent_due_at <= now()
       and (c.agent_lock_until is null or c.agent_lock_until < now())
       and app.ai_active(c.handled_by, c.ai_paused, c.human_replied_at, c.status)
       and not exists (select 1 from public.media md
                        where md.conversation_id = c.id and md.stt_status = 'pending'
                          and md.created_at > now() - interval '25 seconds')
     order by c.agent_due_at
     limit greatest(1, least(p_limit, 20))
     for update skip locked)
  update public.conversations x set agent_lock_until = now() + make_interval(secs => p_lock_seconds)
    from due where x.id = due.id
  returning x.id, x.agent_due_at;
end $function$;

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

  if c.status in ('resolved', 'snoozed') then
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

CREATE OR REPLACE FUNCTION public.motor_save_turn(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  c public.conversations%rowtype;
  v_run uuid := gen_random_uuid();
  v_run_at timestamptz := now();
  v_due timestamptz := (p->>'due_at')::timestamptz;
  v_outcome text := p->'run'->>'outcome';
  v_shadow boolean := coalesce((p->>'shadow')::boolean, false);
  v_handoff jsonb := p->'handoff';
  v_stage jsonb := p->'stage';
  v_r jsonb;
  v_mid uuid;
  v_mat timestamptz;
  v_ids jsonb := '[]'::jsonb;
  v_assigned uuid;
  v_queue uuid;
  v_vertical text;
  v_fail int;
  v_still_ai boolean;
  v_flags text[] := coalesce((select array_agg(x) from jsonb_array_elements_text(p->'run'->'guard_flags') x), '{}');
begin
  select * into c from public.conversations where id = (p->>'conversation_id')::uuid for update;
  if not found then raise exception 'conversation not found'; end if;
  -- A person may have taken the conversation while the model was thinking: then nothing is sent.
  -- After a handoff the AI keeps answering until a person writes or takes the conversation (Gabriel, 6-dic).
  v_still_ai := app.ai_active(c.handled_by, c.ai_paused, c.human_replied_at, c.status);
  if not v_still_ai and v_outcome in ('answered','handoff','blocked') then
    v_flags := v_flags || 'human_took_over';
    v_outcome := 'silent';
  end if;

  insert into public.ai_runs (id, conversation_id, country, brand, model, profile_version, vertical, intent, stage_key,
                              tokens_in, tokens_cache_read, tokens_cache_write, tokens_out, cost_usd, latency_ms, tools,
                              outcome, guard_flags, error, created_at)
  values (v_run, c.id, c.country, c.brand, p->'run'->>'model', (p->'run'->>'profile_version')::int,
          p->'run'->>'vertical', p->'run'->>'intent', p->'run'->>'stage_key',
          coalesce((p->'run'->>'tokens_in')::int, 0), coalesce((p->'run'->>'tokens_cache_read')::int, 0),
          coalesce((p->'run'->>'tokens_cache_write')::int, 0), coalesce((p->'run'->>'tokens_out')::int, 0),
          coalesce((p->'run'->>'cost_usd')::numeric, 0), (p->'run'->>'latency_ms')::int, p->'run'->'tools',
          case when v_shadow and v_outcome <> 'error' then 'shadow' else v_outcome end, v_flags, p->'run'->>'error', v_run_at);

  insert into public.tool_calls (ai_run_id, conversation_id, country, tool, args, ok, latency_ms, result_summary)
  select v_run, c.id, c.country, t->>'tool', t->'args', (t->>'ok')::boolean, (t->>'latency_ms')::int, left(t->>'summary', 500)
    from jsonb_array_elements(coalesce(p->'tool_calls', '[]'::jsonb)) t;

  insert into public.order_lookups (conversation_id, country, connection_id, query, identity_level, found)
  select c.id, c.country, nullif(p->>'odoo_connection_id', '')::uuid, o->'query', coalesce((o->>'identity_level')::smallint, 0), (o->>'found')::boolean
    from jsonb_array_elements(coalesce(p->'order_lookups', '[]'::jsonb)) o;

  -- replies (write-ahead: the row exists before any channel send; WA/IG go through the outbox)
  if v_still_ai and v_outcome in ('answered','handoff','blocked') then
    for v_r in select * from jsonb_array_elements(coalesce(p->'replies', '[]'::jsonb)) loop
      insert into public.messages (conversation_id, country, direction, author_type, kind, body, payload, is_private, ai_run_id, delivery_status, created_at)
      values (c.id, c.country, 'out', 'ai',
              case when v_shadow then 'note' else coalesce(v_r->>'kind', 'text') end,
              case when v_shadow then 'Sugerencia de la IA (modo sombra): ' || coalesce(v_r->>'body', '') else v_r->>'body' end,
              v_r->'payload', v_shadow, v_run,
              case when v_shadow or c.channel_kind = 'webchat' then 'delivered' else 'pending' end, clock_timestamp())
      returning id, created_at into v_mid, v_mat;
      v_ids := v_ids || to_jsonb(v_mid);
      if not v_shadow and c.channel_kind in ('whatsapp','instagram') then
        insert into kenex_motor.outbox (conversation_id, message_id, message_created_at, channel_kind, payload)
        values (c.id, v_mid, v_mat, c.channel_kind, v_r);
      end if;
    end loop;
  end if;

  update public.conversations set
    vertical    = coalesce(p->>'vertical', vertical),
    intent      = coalesce(p->>'intent', intent),
    products    = (select coalesce(array_agg(distinct x), '{}') from unnest(products || coalesce((select array_agg(y) from jsonb_array_elements_text(p->'products') y), '{}')) x),
    order_refs  = (select coalesce(array_agg(distinct x), '{}') from unnest(order_refs || coalesce((select array_agg(y) from jsonb_array_elements_text(p->'order_refs') y), '{}')) x),
    identity_level = greatest(identity_level, coalesce((p->'identity'->>'level')::smallint, 0)),
    cost_ai_usd = cost_ai_usd + coalesce((p->'run'->>'cost_usd')::numeric, 0)
  where id = c.id;

  insert into kenex_motor.conversation_state (conversation_id, identity, fail_count, turns, last_turn_at, updated_at)
  values (c.id, coalesce(p->'identity', '{}'::jsonb), case when v_outcome = 'error' then 1 else 0 end, 1, now(), now())
  on conflict (conversation_id) do update set
    identity = coalesce(p->'identity', kenex_motor.conversation_state.identity),
    fail_count = case when v_outcome = 'error' then kenex_motor.conversation_state.fail_count + 1 else 0 end,
    turns = kenex_motor.conversation_state.turns + 1,
    last_turn_at = now(), updated_at = now()
  returning fail_count into v_fail;

  if v_still_ai and not v_shadow and v_stage is not null and v_stage->>'key' is not null then
    begin
      perform public.move_stage(c.id, v_stage->>'key', 'ai', 'agente', v_stage->>'vertical');
    exception when others then
      v_flags := v_flags || ('stage_error:' || left(sqlerrm, 80));
      update public.ai_runs set guard_flags = v_flags where id = v_run and created_at = v_run_at;
    end;
  end if;

  -- repeated technical errors: stop retrying, a person takes it
  if v_outcome = 'error' and v_still_ai then
    if v_fail >= 3 then
      v_handoff := jsonb_build_object('reason', 'error_sistema', 'summary', 'El asistente falló 3 veces seguidas al responder: ' || coalesce(p->'run'->>'error', ''));
    end if;
  end if;

  if v_still_ai and not v_shadow and v_handoff is not null and jsonb_typeof(v_handoff) = 'object' then
    insert into public.handoffs (conversation_id, country, reason, summary, ai_run_id)
    values (c.id, c.country, v_handoff->>'reason', v_handoff->>'summary', v_run);
    insert into public.messages (conversation_id, country, direction, author_type, kind, body, is_private, ai_run_id)
    values (c.id, c.country, 'out', 'ai', 'note',
            'Traspaso de la IA (' || coalesce(v_handoff->>'reason', 'otro') || '): ' || coalesce(v_handoff->>'summary', ''), true, v_run);
    v_vertical := case when v_handoff->>'reason' = 'garantia_reclamo' then 'garantias' else coalesce(p->>'vertical', c.vertical) end;
    select q.id into v_queue from public.queues q
     where q.country = c.country and q.active and (q.brand is null or q.brand = c.brand)
       and (q.vertical = v_vertical) and (q.channel_kind is null or q.channel_kind = c.channel_kind)
     order by (q.brand is not null) desc, (q.channel_kind is not null) desc limit 1;
    if c.handled_by = 'ai' then
      update public.conversations set vertical = coalesce(v_vertical, vertical), queue_id = coalesce(v_queue, queue_id), agent_due_at = null,
             human_replied_at = null
       where id = c.id;
      v_assigned := public.assign_conversation(c.id, 'ai_handoff');
    else
      -- already waiting for a person (the AI answers in the meantime): the new note informs the advisor; queue and assignee stay
      v_assigned := c.assignee_user_id;
    end if;
  end if;

  update public.conversations set
    agent_lock_until = null,
    agent_due_at = case
      when not app.ai_active(handled_by, ai_paused, human_replied_at, status) then null
      when v_outcome = 'error' and v_fail < 3 then now() + interval '20 seconds'
      when agent_due_at is not null and v_due is not null and agent_due_at > v_due then agent_due_at  -- new messages arrived
      else null end
  where id = c.id;

  return jsonb_build_object('ai_run_id', v_run, 'message_ids', v_ids, 'assigned_to', v_assigned,
                            'handoff', v_handoff is not null and v_still_ai and not v_shadow, 'outcome', v_outcome);
end $function$;

CREATE OR REPLACE FUNCTION public.motor_sweep()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare n int;
begin
  -- due flags left on conversations a person handles now
  update public.conversations set agent_due_at = null
   where agent_due_at is not null and not app.ai_active(handled_by, ai_paused, human_replied_at, status);
  select count(*) into n from public.conversations
   where agent_due_at is not null and agent_due_at <= now() and (agent_lock_until is null or agent_lock_until < now())
     and app.ai_active(handled_by, ai_paused, human_replied_at, status);
  if n > 0 or exists (select 1 from kenex_motor.outbox where status = 'pending')
     or exists (select 1 from kenex_motor.webhook_events where processed_at is null and created_at < now() - interval '30 seconds') then
    perform public.motor_call('agent-turn', jsonb_build_object('sweep', true, 'due', n));
  end if;
  return n;
end $function$;

CREATE OR REPLACE FUNCTION public.motor_webchat_poll(p_token_hash text, p_after text DEFAULT NULL::text, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_s jsonb := public.motor_webchat_session(p_token_hash);
  v_conv uuid;
  v_after timestamptz;
  v_msgs jsonb;
  v_typing boolean;
begin
  if v_s ? 'error' then return v_s; end if;
  v_conv := (v_s->>'conversation_id')::uuid;
  if p_after is null or p_after = '' then
    v_after := '-infinity';
  elsif p_after ~ '^[0-9a-f-]{36}$' then
    select created_at into v_after from public.messages where conversation_id = v_conv and id = p_after::uuid;
    v_after := coalesce(v_after, '-infinity');
  else
    v_after := p_after::timestamptz;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'direction', m.direction, 'author_type', m.author_type, 'kind', m.kind,
           'body', m.body, 'payload', m.payload, 'created_at', m.created_at, 'client_msg_id', m.client_msg_id,
           'media', (select jsonb_build_object('storage_path', md.storage_path, 'mime', md.mime, 'bytes', md.bytes,
                              'duration_s', md.duration_s, 'transcript', md.transcript, 'stt_status', md.stt_status)
                       from public.media md where md.message_id = m.id and md.conversation_id = v_conv
                       order by md.created_at limit 1)) order by m.created_at, m.id), '[]'::jsonb)
    into v_msgs
    from (select * from public.messages
           where conversation_id = v_conv and created_at > v_after and not is_private and kind not in ('note','event')
           order by created_at, id limit greatest(1, least(p_limit, 200))) m;
  select (app.ai_active(c.handled_by, c.ai_paused, c.human_replied_at, c.status) and (c.agent_due_at is not null or c.agent_lock_until > now()))
    into v_typing from public.conversations c where c.id = v_conv;
  return jsonb_build_object('conversation_id', v_conv, 'messages', v_msgs, 'typing', coalesce(v_typing, false));
end $function$;

CREATE OR REPLACE FUNCTION public.motor_webchat_session(p_token_hash text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  s public.webchat_sessions%rowtype;
  c public.conversations%rowtype;
  v_debounce int;
begin
  select * into s from public.webchat_sessions where token_hash = p_token_hash;
  if not found then return jsonb_build_object('error', 'session_not_found'); end if;
  if s.last_seen_at < now() - interval '30 days' then return jsonb_build_object('error', 'session_expired'); end if;
  update public.webchat_sessions set last_seen_at = now() where id = s.id and last_seen_at < now() - interval '30 seconds';
  select * into c from public.conversations where id = s.conversation_id;
  select debounce_ms into v_debounce from public.inboxes where id = c.inbox_id;
  return jsonb_build_object('session_id', s.id, 'conversation_id', c.id, 'country', c.country, 'status', c.status,
                            'debounce_ms', v_debounce, 'handled_by', c.handled_by,
                            'ai_active', app.ai_active(c.handled_by, c.ai_paused, c.human_replied_at, c.status));
end $function$;

CREATE OR REPLACE FUNCTION public.motor_context(p_conversation_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  c public.conversations%rowtype;
  v_last_out timestamptz;
  v_wa text;
begin
  select * into c from public.conversations where id = p_conversation_id;
  if not found then return null; end if;
  select max(created_at) into v_last_out from public.messages
   where conversation_id = c.id and direction = 'out' and author_type in ('ai','user') and not is_private and kind not in ('note','event');
  if c.channel_kind = 'whatsapp' then
    select ci.external_id into v_wa from public.contact_identities ci
      join public.inboxes i on i.channel_account_id = ci.channel_account_id
     where ci.contact_id = c.contact_id and i.id = c.inbox_id limit 1;
  end if;
  return jsonb_build_object(
    'conversation', jsonb_build_object('id', c.id, 'country', c.country, 'brand', c.brand, 'channel', c.channel_kind,
       'status', c.status, 'handled_by', c.handled_by, 'ai_paused', c.ai_paused, 'human_replied_at', c.human_replied_at, 'vertical', c.vertical, 'intent', c.intent,
       'labels', c.labels, 'inbox_id', c.inbox_id, 'contact_id', c.contact_id, 'identity_level', c.identity_level,
       'stage_key', (select s.key from public.pipeline_stages s where s.id = c.stage_id)),
    'contact', (select jsonb_build_object('name', ct.name, 'attrs', ct.attrs, 'odoo_partner_id', ct.odoo_partner_id) from public.contacts ct where ct.id = c.contact_id),
    'wa_id', v_wa,
    'memory', (select cm.summary from public.contact_memory cm where cm.contact_id = c.contact_id),
    'state', (select to_jsonb(s) from kenex_motor.conversation_state s where s.conversation_id = c.id),
    'inbox', (select jsonb_build_object('ai_mode', i.ai_mode, 'debounce_ms', i.debounce_ms, 'channel_account_id', i.channel_account_id)
                from public.inboxes i where i.id = c.inbox_id),
    'switches', jsonb_build_object(
       'global', coalesce((select (value)::text::boolean from public.settings where key = 'ai_global_enabled'), true),
       'country', (select co.ai_enabled from public.countries co where co.code = c.country),
       'timezone', (select co.timezone from public.countries co where co.code = c.country)),
    'profile', (select to_jsonb(p) from public.ai_profiles p
                 where p.country = c.country and p.brand is not distinct from c.brand and p.active
                 order by p.version desc limit 1),
    'fx', public.motor_fx_rate(c.country),
    'hours', public.business_hours_info(c.country, c.brand, now()),
    'cart', public.motor_cart_items(c.id),
    'forbidden_tokens', coalesce((select value from public.settings where key = 'ai_forbidden_tokens'), '[]'::jsonb),
    'odoo_connection_id', (select cc.id from public.commerce_connections cc where cc.country = c.country and cc.kind = 'odoo' and cc.status = 'active' limit 1),
    'messages', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'author_type', m.author_type, 'direction', m.direction,
                   'kind', m.kind, 'body', m.body, 'payload', m.payload, 'created_at', m.created_at,
                   'is_new', (m.direction = 'in' and (v_last_out is null or m.created_at > v_last_out))) order by m.created_at), '[]'::jsonb)
                  from (select * from public.messages
                         where conversation_id = c.id and not is_private and author_type <> 'system'
                           and (kind not in ('note','event') or (kind = 'event' and payload ? 'cart'))
                         order by created_at desc limit 40) m),
    'media', (select coalesce(jsonb_agg(jsonb_build_object('id', md.id, 'message_id', md.message_id, 'kind', md.kind,
                'transcript', md.transcript, 'stt_status', md.stt_status, 'stt_confidence', md.stt_confidence,
                'duration_s', md.duration_s, 'storage_path', md.storage_path, 'mime', md.mime, 'bytes', md.bytes,
                'created_at', md.created_at) order by md.created_at), '[]'::jsonb)
                from public.media md where md.conversation_id = c.id and md.created_at > now() - interval '1 day')
  );
end $function$;
