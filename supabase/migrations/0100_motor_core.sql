-- 0100 · Motor (agent engine): private state, inbound dedupe, outbox, turn claim, turn persistence.
--
-- Everything the Edge Functions do against the database goes through the RPCs below (security definer,
-- executable only by service_role). Private tables live in schema kenex_motor (not exposed by PostgREST).
--
-- Turn lifecycle:
--   inbound → motor_ingest: dedupe (kenex_motor.inbound_events, own UNIQUE: the messages unique index
--             includes created_at so it cannot dedupe), insert message, agent_due_at = now() + debounce
--   agent-turn → motor_claim: due & unlocked & handled_by = 'ai' & not paused → agent_lock_until (skip locked)
--             → motor_context → engine → motor_save_turn: one transaction (ai_run, tool_calls,
--             order_lookups, replies, outbox write-ahead, handoff + assign_conversation, stage, state);
--             if new messages arrived during the turn (agent_due_at moved), the conversation stays due.
--   pg_cron every 10 s → motor_sweep → pg_net POST agent-turn (secret read from Vault, never in SQL).

create schema if not exists kenex_motor;
revoke all on schema kenex_motor from public;
grant usage on schema kenex_motor to service_role;

create table if not exists kenex_motor.conversation_state (
  conversation_id uuid primary key references public.conversations(id) on delete cascade,
  identity        jsonb not null default '{"level":0,"partnerIds":[],"verifiedRefs":[],"failedAttempts":0}'::jsonb,
  fail_count      int not null default 0,
  turns           int not null default 0,
  last_turn_at    timestamptz,
  updated_at      timestamptz not null default now()
);

create table if not exists kenex_motor.inbound_events (
  source          text not null,      -- 'webchat' | 'wa:<phone_number_id>' | 'ig:<ig_user_id>'
  external_key    text not null,      -- client_msg_id (scoped by session) | wamid | mid
  conversation_id uuid,
  message_id      uuid,
  created_at      timestamptz not null default now(),
  primary key (source, external_key)
);
create index if not exists inbound_events_created_idx on kenex_motor.inbound_events (created_at);

create table if not exists kenex_motor.outbox (
  id                 uuid primary key default gen_random_uuid(),
  conversation_id    uuid not null,
  message_id         uuid not null,
  message_created_at timestamptz not null,
  channel_kind       text not null check (channel_kind in ('whatsapp','instagram')),
  payload            jsonb not null,
  status             text not null default 'pending' check (status in ('pending','sending','sent','failed')),
  attempts           int not null default 0,
  last_error         text,
  created_at         timestamptz not null default now(),
  sent_at            timestamptz
);
create index if not exists outbox_pending_idx on kenex_motor.outbox (created_at) where status in ('pending','sending');

create table if not exists kenex_motor.webhook_events (
  id           uuid primary key default gen_random_uuid(),
  source       text not null,          -- 'meta'
  body         jsonb not null,
  processed_at timestamptz,
  error        text,
  created_at   timestamptz not null default now()
);
create index if not exists webhook_events_pending_idx on kenex_motor.webhook_events (created_at) where processed_at is null;

create table if not exists kenex_motor.rate_limits (
  key    text not null,
  bucket timestamptz not null,
  hits   int not null default 0,
  primary key (key, bucket)
);

grant select, insert, update, delete on all tables in schema kenex_motor to service_role;

-- ── helpers ────────────────────────────────────────────────────────────────

create or replace function public.motor_rate_hit(p_key text, p_window_s int, p_max int)
returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_bucket timestamptz := to_timestamp(floor(extract(epoch from now()) / p_window_s) * p_window_s);
  v_hits int;
begin
  insert into kenex_motor.rate_limits (key, bucket, hits) values (p_key, v_bucket, 1)
  on conflict (key, bucket) do update set hits = kenex_motor.rate_limits.hits + 1
  returning hits into v_hits;
  if random() < 0.01 then
    delete from kenex_motor.rate_limits where bucket < now() - interval '1 hour';
  end if;
  return v_hits <= p_max;
end $$;

-- ── webchat ────────────────────────────────────────────────────────────────

create or replace function public.motor_webchat_start(
  p_slug text, p_token_hash text, p_name text default null, p_phone text default null,
  p_user_agent text default null, p_test boolean default false)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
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
end $$;

create or replace function public.motor_webchat_session(p_token_hash text)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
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
                            'debounce_ms', v_debounce, 'handled_by', c.handled_by);
end $$;

create or replace function public.motor_webchat_poll(p_token_hash text, p_after text default null, p_limit int default 50)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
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
           'body', m.body, 'payload', m.payload, 'created_at', m.created_at, 'client_msg_id', m.client_msg_id) order by m.created_at, m.id), '[]'::jsonb)
    into v_msgs
    from (select * from public.messages
           where conversation_id = v_conv and created_at > v_after and not is_private and kind not in ('note','event')
           order by created_at, id limit greatest(1, least(p_limit, 200))) m;
  select (c.handled_by = 'ai' and not c.ai_paused and (c.agent_due_at is not null or c.agent_lock_until > now()))
    into v_typing from public.conversations c where c.id = v_conv;
  return jsonb_build_object('conversation_id', v_conv, 'messages', v_msgs, 'typing', coalesce(v_typing, false));
end $$;

-- ── inbound (all channels) ─────────────────────────────────────────────────

create or replace function public.motor_ingest(
  p_conversation_id uuid, p_source text, p_external_key text, p_kind text, p_body text,
  p_payload jsonb default null, p_client_msg_id text default null, p_external_id text default null)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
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
  end if;

  if c.handled_by = 'ai' and not c.ai_paused and v_ai_mode <> 'off' then
    v_due := now() + make_interval(secs => coalesce(v_debounce, 2000) / 1000.0);
    update public.conversations set agent_due_at = v_due where id = c.id;
  end if;

  return jsonb_build_object('duplicate', false, 'message_id', v_id, 'created_at', v_at, 'due_at', v_due,
                            'debounce_ms', v_debounce, 'handled_by', c.handled_by);
end $$;

create or replace function public.motor_webchat_send(p_token_hash text, p_client_msg_id text, p_text text)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_s jsonb := public.motor_webchat_session(p_token_hash);
  v_r jsonb;
  m record;
begin
  if v_s ? 'error' then return v_s; end if;
  v_r := public.motor_ingest((v_s->>'conversation_id')::uuid, 'webchat:' || (v_s->>'session_id'), p_client_msg_id,
                             'text', p_text, null, p_client_msg_id, null);
  if (v_r->>'message_id') is not null then
    select id, direction, author_type, kind, body, payload, created_at, client_msg_id into m
      from public.messages where conversation_id = (v_s->>'conversation_id')::uuid and id = (v_r->>'message_id')::uuid;
    v_r := v_r || jsonb_build_object('message', to_jsonb(m));
  end if;
  return v_r || jsonb_build_object('conversation_id', v_s->>'conversation_id');
end $$;

-- ── turn claim / context / save ────────────────────────────────────────────

create or replace function public.motor_claim(p_conversation_id uuid default null, p_limit int default 5, p_lock_seconds int default 120)
returns table (conversation_id uuid, due_at timestamptz)
language plpgsql volatile security definer set search_path = '' as $$
begin
  return query
  with due as (
    select c.id from public.conversations c
     where (p_conversation_id is null or c.id = p_conversation_id)
       and c.agent_due_at is not null and c.agent_due_at <= now()
       and (c.agent_lock_until is null or c.agent_lock_until < now())
       and c.handled_by = 'ai' and not c.ai_paused
     order by c.agent_due_at
     limit greatest(1, least(p_limit, 20))
     for update skip locked)
  update public.conversations x set agent_lock_until = now() + make_interval(secs => p_lock_seconds)
    from due where x.id = due.id
  returning x.id, x.agent_due_at;
end $$;

create or replace function public.motor_context(p_conversation_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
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
       'status', c.status, 'handled_by', c.handled_by, 'ai_paused', c.ai_paused, 'vertical', c.vertical, 'intent', c.intent,
       'labels', c.labels, 'inbox_id', c.inbox_id, 'contact_id', c.contact_id,
       'stage_key', (select s.key from public.pipeline_stages s where s.id = c.stage_id)),
    'contact', (select jsonb_build_object('name', ct.name, 'attrs', ct.attrs) from public.contacts ct where ct.id = c.contact_id),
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
    'fx', (select jsonb_build_object('rate', f.rate, 'valid_on', f.valid_on, 'source', f.source) from public.fx_rates f
            where f.country = c.country order by f.valid_on desc, f.created_at desc limit 1),
    'forbidden_tokens', coalesce((select value from public.settings where key = 'ai_forbidden_tokens'), '[]'::jsonb),
    'odoo_connection_id', (select cc.id from public.commerce_connections cc where cc.country = c.country and cc.kind = 'odoo' and cc.status = 'active' limit 1),
    'messages', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'author_type', m.author_type, 'direction', m.direction,
                   'kind', m.kind, 'body', m.body, 'payload', m.payload, 'created_at', m.created_at,
                   'is_new', (m.direction = 'in' and (v_last_out is null or m.created_at > v_last_out))) order by m.created_at), '[]'::jsonb)
                  from (select * from public.messages
                         where conversation_id = c.id and not is_private and kind not in ('note','event') and author_type <> 'system'
                         order by created_at desc limit 40) m),
    'media', (select coalesce(jsonb_agg(jsonb_build_object('message_id', md.message_id, 'transcript', md.transcript, 'stt_status', md.stt_status,
                'duration_s', md.duration_s)), '[]'::jsonb)
                from public.media md where md.conversation_id = c.id and md.created_at > now() - interval '1 day')
  );
end $$;

create or replace function public.motor_save_turn(p jsonb)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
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
  v_still_ai := c.handled_by = 'ai' and not c.ai_paused;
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
      insert into public.messages (conversation_id, country, direction, author_type, kind, body, payload, is_private, ai_run_id, delivery_status)
      values (c.id, c.country, 'out', 'ai',
              case when v_shadow then 'note' else coalesce(v_r->>'kind', 'text') end,
              case when v_shadow then 'Sugerencia de la IA (modo sombra): ' || coalesce(v_r->>'body', '') else v_r->>'body' end,
              v_r->'payload', v_shadow, v_run,
              case when v_shadow or c.channel_kind = 'webchat' then 'delivered' else 'pending' end)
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
    update public.conversations set vertical = coalesce(v_vertical, vertical), queue_id = coalesce(v_queue, queue_id), agent_due_at = null
     where id = c.id;
    v_assigned := public.assign_conversation(c.id, 'ai_handoff');
  end if;

  update public.conversations set
    agent_lock_until = null,
    agent_due_at = case
      when handled_by <> 'ai' or ai_paused then null
      when v_outcome = 'error' and v_fail < 3 then now() + interval '20 seconds'
      when agent_due_at is not null and v_due is not null and agent_due_at > v_due then agent_due_at  -- new messages arrived
      else null end
  where id = c.id;

  return jsonb_build_object('ai_run_id', v_run, 'message_ids', v_ids, 'assigned_to', v_assigned,
                            'handoff', v_handoff is not null and v_still_ai and not v_shadow, 'outcome', v_outcome);
end $$;

create or replace function public.motor_release(p_conversation_id uuid, p_reason text default null)
returns void
language sql volatile security definer set search_path = '' as $$
  update public.conversations set agent_lock_until = null,
         agent_due_at = case when p_reason = 'retry' then now() + interval '20 seconds' else null end
   where id = p_conversation_id;
$$;

-- ── outbox (WhatsApp / Instagram) ──────────────────────────────────────────

create or replace function public.motor_outbox_claim(p_limit int default 20)
returns setof kenex_motor.outbox
language sql volatile security definer set search_path = '' as $$
  update kenex_motor.outbox o set status = 'sending', attempts = attempts + 1
   where o.id in (select id from kenex_motor.outbox
                   where (status = 'pending') or (status = 'sending' and created_at < now() - interval '2 minutes' and attempts < 5)
                   order by created_at limit p_limit for update skip locked)
  returning o.*;
$$;

create or replace function public.motor_outbox_done(p_id uuid, p_ok boolean, p_external_id text default null, p_error text default null)
returns void
language plpgsql volatile security definer set search_path = '' as $$
declare o kenex_motor.outbox%rowtype;
begin
  update kenex_motor.outbox set status = case when p_ok then 'sent' when attempts >= 5 then 'failed' else 'pending' end,
         sent_at = case when p_ok then now() end, last_error = p_error
   where id = p_id returning * into o;
  update public.messages set delivery_status = case when p_ok then 'sent' when o.status = 'failed' then 'failed' else 'pending' end,
         external_id = coalesce(p_external_id, external_id)
   where id = o.message_id and created_at = o.message_created_at;
end $$;

-- ── catalog mirror ─────────────────────────────────────────────────────────

create or replace function public.motor_catalog_upsert(p_connection_id uuid, p_items jsonb)
returns int
language plpgsql volatile security definer set search_path = '' as $$
declare
  cc public.commerce_connections%rowtype;
  it jsonb;
  v jsonb;
  v_pid uuid;
  n int := 0;
begin
  select * into cc from public.commerce_connections where id = p_connection_id and kind = 'shopify';
  if not found then raise exception 'shopify connection % not found', p_connection_id; end if;
  for it in select * from jsonb_array_elements(p_items) loop
    insert into public.catalog_products (connection_id, country, brand, product_gid, handle, title, product_type, vendor, tags, status, url,
                                         description_text, specs, family_code, image_url, search_text, updated_at)
    values (cc.id, cc.country, cc.brand, it->>'product_gid', it->>'handle', it->>'title', it->>'product_type', it->>'vendor',
            coalesce((select array_agg(x) from jsonb_array_elements_text(it->'tags') x), '{}'), it->>'status', it->>'url',
            it->>'description_text', coalesce(it->'specs', '{}'::jsonb), it->>'family_code', it->>'image_url', it->>'search_text', now())
    on conflict (product_gid) do update set handle = excluded.handle, title = excluded.title, product_type = excluded.product_type,
      vendor = excluded.vendor, tags = excluded.tags, status = excluded.status, url = excluded.url, description_text = excluded.description_text,
      specs = excluded.specs, family_code = excluded.family_code, image_url = excluded.image_url, search_text = excluded.search_text, updated_at = now()
    returning id into v_pid;
    for v in select * from jsonb_array_elements(coalesce(it->'variants', '[]'::jsonb)) loop
      insert into public.catalog_variants (product_id, variant_gid, legacy_id, sku, title, options, color_es, price_usd, compare_at_usd,
                                           available, low_stock, image_url, updated_at)
      values (v_pid, v->>'variant_gid', (v->>'legacy_id')::bigint, v->>'sku', v->>'title', coalesce(v->'options', '{}'::jsonb), v->>'color_es',
              (v->>'price_usd')::numeric, nullif(v->>'compare_at_usd', '')::numeric, coalesce((v->>'available')::boolean, false),
              coalesce((v->>'low_stock')::boolean, false), v->>'image_url', now())
      on conflict (variant_gid) do update set product_id = excluded.product_id, legacy_id = excluded.legacy_id, sku = excluded.sku,
        title = excluded.title, options = excluded.options, color_es = excluded.color_es, price_usd = excluded.price_usd,
        compare_at_usd = excluded.compare_at_usd, available = excluded.available, low_stock = excluded.low_stock,
        image_url = excluded.image_url, updated_at = now();
    end loop;
    delete from public.catalog_variants cv where cv.product_id = v_pid
       and not exists (select 1 from jsonb_array_elements(coalesce(it->'variants', '[]'::jsonb)) x where x->>'variant_gid' = cv.variant_gid);
    n := n + 1;
  end loop;
  return n;
end $$;

-- Products not seen in a complete sync are marked REMOVED (never deleted: conversations may reference them).
create or replace function public.motor_catalog_finish(p_connection_id uuid, p_seen text[])
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_removed int;
begin
  update public.catalog_products set status = 'REMOVED', updated_at = now()
   where connection_id = p_connection_id and status is distinct from 'REMOVED' and not (product_gid = any(p_seen));
  get diagnostics v_removed = row_count;
  update public.commerce_connections set last_sync_at = now() where id = p_connection_id;
  return jsonb_build_object('removed', v_removed,
    'products', (select count(*) from public.catalog_products where connection_id = p_connection_id and status = 'ACTIVE'),
    'available', (select count(distinct p.id) from public.catalog_products p join public.catalog_variants v on v.product_id = p.id
                   where p.connection_id = p_connection_id and p.status = 'ACTIVE' and v.available));
end $$;

-- ── sweep (cron) ───────────────────────────────────────────────────────────

create or replace function public.motor_functions_base()
returns text language sql immutable set search_path = '' as $$
  select 'https://pfmorgdfdalskqetysax.supabase.co/functions/v1'::text
$$;

create or replace function public.motor_call(p_function text, p_body jsonb default '{}'::jsonb, p_timeout_ms int default 60000)
returns bigint
language plpgsql volatile security definer set search_path = '' as $$
declare v_secret text;
begin
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'kenex_internal_secret' limit 1;
  if v_secret is null then
    raise warning 'motor_call: vault secret kenex_internal_secret missing';
    return null;
  end if;
  return net.http_post(
    url := public.motor_functions_base() || '/' || p_function,
    body := p_body,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-kenex-secret', v_secret),
    timeout_milliseconds := p_timeout_ms);
end $$;

create or replace function public.motor_sweep()
returns int
language plpgsql volatile security definer set search_path = '' as $$
declare n int;
begin
  -- due flags left on conversations a person handles now
  update public.conversations set agent_due_at = null
   where agent_due_at is not null and (handled_by <> 'ai' or ai_paused);
  select count(*) into n from public.conversations
   where agent_due_at is not null and agent_due_at <= now() and (agent_lock_until is null or agent_lock_until < now())
     and handled_by = 'ai' and not ai_paused;
  if n > 0 or exists (select 1 from kenex_motor.outbox where status = 'pending')
     or exists (select 1 from kenex_motor.webhook_events where processed_at is null and created_at < now() - interval '30 seconds') then
    perform public.motor_call('agent-turn', jsonb_build_object('sweep', true, 'due', n));
  end if;
  return n;
end $$;

-- ── permissions: service role only ─────────────────────────────────────────

do $$
declare f text;
begin
  foreach f in array array[
    'motor_rate_hit(text,int,int)',
    'motor_webchat_start(text,text,text,text,text,boolean)',
    'motor_webchat_session(text)',
    'motor_webchat_poll(text,text,int)',
    'motor_ingest(uuid,text,text,text,text,jsonb,text,text)',
    'motor_webchat_send(text,text,text)',
    'motor_claim(uuid,int,int)',
    'motor_context(uuid)',
    'motor_save_turn(jsonb)',
    'motor_release(uuid,text)',
    'motor_outbox_claim(int)',
    'motor_outbox_done(uuid,boolean,text,text)',
    'motor_catalog_upsert(uuid,jsonb)',
    'motor_catalog_finish(uuid,text[])',
    'motor_call(text,jsonb,int)',
    'motor_sweep()'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
grant execute on function public.motor_functions_base() to service_role;

-- ── cron ───────────────────────────────────────────────────────────────────

select cron.unschedule(jobid) from cron.job where jobname in ('kenex-motor-sweep', 'kenex-catalog-sync');
select cron.schedule('kenex-motor-sweep', '10 seconds', $$select public.motor_sweep()$$);
-- 07:00 UTC = 03:00 Caracas
select cron.schedule('kenex-catalog-sync', '0 7 * * *', $$select public.motor_call('catalog-sync', '{"all": true}'::jsonb, 300000)$$);
