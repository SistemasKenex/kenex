-- 0469 · La etapa es el estado del lead (Gabriel, 8-dic-2026).
--  · Etapa cerrada (won / lost / closed) = conversación cerrada; etapa abierta = conversación abierta. Un trigger
--    mantiene status al mover la etapa (IA, persona, tablero de Etapas). Las cerradas ya no cuentan como «esperan asesor».
--  · Pedidos · Respondida pasa a ser etapa cerrada: Nova responde el estado y la conversación se cierra.
--  · Si el cliente vuelve a escribir en una cerrada: vuelve a la primera etapa de su embudo y Nova la atiende otra vez.
--  · Conversaciones (de Nova o de un asesor; Pedidos e Información) sin respuesta del cliente en 3 h se cierran solas.
--  · Limpieza de las que hoy están en etapa cerrada pero abiertas.
--  · Arreglo: tilde dañada («fallÃ³») en el traspaso por errores repetidos de motor_save_turn.
-- Aplicar por archivo (python -I scripts/supa_sql.py - < este archivo); va en una sola transacción.
begin;

update public.pipeline_stages s set kind = 'closed'
  from public.pipelines p
 where p.id = s.pipeline_id and p.vertical = 'pedidos' and s.key = 'answered' and s.kind <> 'closed';

create or replace function kenex_meta.stage_kind(p_country text, p_vertical text, p_key text)
returns text language sql stable set search_path to '' as $$
  select s.kind from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id
   where p.country = p_country and p.vertical = p_vertical and p.active and s.key = p_key and s.active limit 1
$$;

create or replace function kenex_meta.sync_status_with_stage()
returns trigger language plpgsql set search_path to '' as $$
declare v_kind text;
begin
  if new.stage_id is null or new.stage_id is not distinct from old.stage_id then return new; end if;
  select s.kind into v_kind from public.pipeline_stages s where s.id = new.stage_id;
  if v_kind in ('won', 'lost', 'closed') and new.status <> 'resolved' then
    new.status := 'resolved';
    new.resolved_at := now();
    new.snoozed_until := null;
  elsif v_kind = 'open' and new.status = 'resolved' then
    new.status := 'open';
    new.resolved_at := null;
  end if;
  return new;
end $$;
drop trigger if exists trg_conversations_stage_status on public.conversations;
create trigger trg_conversations_stage_status before update of stage_id on public.conversations
  for each row execute function kenex_meta.sync_status_with_stage();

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
    if v_ai_mode <> 'off' then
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

CREATE OR REPLACE FUNCTION public.close_conversation(p_conversation_id uuid, p_stage_key text DEFAULT NULL::text, p_reason text DEFAULT NULL::text)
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
      -- shipping-label photo (0452): same media row as images sent from the inbox, so the inbox and the public chat render it
      if not v_shadow and v_r->>'kind' = 'image'
         and v_r->'payload'->>'storage_path' like 'inbox/' || c.country || '/' || c.id::text || '/%' then
        insert into public.media (message_id, conversation_id, country, kind, source, storage_path, mime, bytes)
        values (v_mid, c.id, c.country, 'image', 'ai', v_r->'payload'->>'storage_path',
                coalesce(v_r->'payload'->'media'->>'mime', 'image/png'), nullif(v_r->'payload'->'media'->>'bytes', '')::bigint);
      end if;
      if not v_shadow and c.channel_kind in ('whatsapp','instagram') then
        insert into kenex_motor.outbox (conversation_id, message_id, message_created_at, channel_kind, payload)
        values (c.id, v_mid, v_mat, c.channel_kind, v_r);
      end if;
    end loop;
  end if;

  update public.conversations set
    vertical    = case when stage_actor = 'user' then vertical else coalesce(p->>'vertical', vertical) end,  -- a person chose the funnel (0451)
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

  -- 0469: a closing stage closes the conversation (trigger). Nova does not close it while a person owes the reply
  -- (she covers after a handoff) nor in the same turn she hands it to a person.
  if v_still_ai and not v_shadow and v_stage is not null and v_stage->>'key' is not null
     and not ((c.handled_by = 'human' or (v_handoff is not null and jsonb_typeof(v_handoff) = 'object'))
              and kenex_meta.stage_kind(c.country, coalesce(v_stage->>'vertical', c.vertical), v_stage->>'key') in ('won', 'lost', 'closed')) then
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
      update public.conversations set vertical = case when stage_actor = 'user' then vertical else coalesce(v_vertical, vertical) end, queue_id = coalesce(v_queue, queue_id), agent_due_at = null,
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
    -- last inbound this run read (0458); without it (older caller) fall back to the AI's reply as the cutoff
    ai_seen_until = case when v_still_ai and v_outcome in ('answered','handoff','blocked')
                         then (p->>'seen_until')::timestamptz else ai_seen_until end,
    agent_due_at = case
      when not app.ai_active(handled_by, ai_paused, human_replied_at, status) then null
      when v_outcome = 'error' and v_fail < 3 then now() + interval '20 seconds'
      when agent_due_at is not null and v_due is not null and agent_due_at > v_due then agent_due_at  -- new messages arrived
      else null end
  where id = c.id;

  return jsonb_build_object('ai_run_id', v_run, 'message_ids', v_ids, 'assigned_to', v_assigned,
                            'handoff', v_handoff is not null and v_still_ai and not v_shadow, 'outcome', v_outcome);
end $function$;


-- Conversations where the customer did not answer in N hours (setting quiet_close_hours, default 3) close by
-- themselves (Gabriel, 8-dic): Nova's in the funnel's «Respondida», an advisor's (Pedidos) in «Resuelta». The
-- advisor's also free their slot (the cap of 50 counted them). Only Pedidos and Información: a silent sale is not
-- lost and a warranty waits for paperwork.
create or replace function kenex_meta.close_quiet_sweep()
returns int language plpgsql security definer set search_path to '' as $$
declare
  v_hours int := coalesce((select (value #>> '{}')::int from public.settings where key = 'quiet_close_hours'), 3);
  r record;
  v_n int := 0;
begin
  for r in
    select c.id, c.vertical, c.handled_by
      from public.conversations c
      left join public.pipeline_stages s on s.id = c.stage_id
     where c.status = 'open'
       and c.last_message_direction = 'out'
       and c.last_message_at < now() - make_interval(hours => v_hours)
       and c.agent_due_at is null
       and not c.awaiting_advisor
       and (c.vertical is null or c.vertical in ('pedidos', 'info'))
       and coalesce(s.kind, 'open') = 'open'
       and ((c.handled_by = 'ai' and not coalesce(c.ai_paused, false))
            or (c.handled_by = 'human' and c.human_replied_at is not null))
     order by c.last_message_at
     limit 500
  loop
    begin
      if r.vertical is not null then
        perform public.move_stage(r.id,
          case when r.handled_by = 'human' and r.vertical = 'pedidos' then 'resolved' else 'answered' end,
          'rule', format('sin respuesta del cliente en %s h', v_hours));
      end if;
      update public.conversations set status = 'resolved', resolved_at = now() where id = r.id and status <> 'resolved';
      v_n := v_n + 1;
    exception when others then
      null;
    end;
  end loop;
  return v_n;
end $$;
revoke all on function kenex_meta.close_quiet_sweep() from public, anon, authenticated;
select cron.schedule('kenex-close-quiet', '*/5 * * * *', 'select kenex_meta.close_quiet_sweep()');

-- ── Limpieza (una vez) ─────────────────────────────────────────────────────────────────────────────
select set_config('kenex.skip_csat', 'on', true);
create temp table _k469 on commit drop as
select c.id, c.country, c.vertical, c.stage_actor, s.pipeline_id,
       case when c.last_message_direction = 'in' then 'nova'
            when c.handled_by = 'human' and c.human_replied_at is null and c.stage_actor = 'ai' then 'traspaso'
            else 'cerrar' end as cat
  from public.conversations c join public.pipeline_stages s on s.id = c.stage_id
 where c.status <> 'resolved' and s.kind in ('won', 'lost', 'closed');

-- a) Nova put «Respondida» while a person still owed the reply: back to «Escalada a humano», still waiting
select public.move_stage(id, 'escalated', 'rule', 'traspaso pendiente (0469)', 'pedidos') from _k469 where cat = 'traspaso' and vertical = 'pedidos';
-- b) the customer wrote last (Gabriel: «que vuelva Nova y les escriba»): first stage of the funnel and Nova answers
select public.move_stage(k.id, (select s.key from public.pipeline_stages s where s.pipeline_id = k.pipeline_id and s.kind = 'open' and s.active order by s.position limit 1),
                         'rule', 'el cliente escribió de último (0469)', k.vertical)
  from _k469 k where k.cat = 'nova';
update public.conversations c
   set handled_by = 'ai', ai_paused = false, assignee_user_id = null, assigned_at = null, human_replied_at = null,
       status = 'open', resolved_at = null, agent_due_at = now()
  from _k469 k where k.id = c.id and k.cat = 'nova';
-- c) the rest: closed (no survey)
update public.conversations c set status = 'resolved', resolved_at = now(), snoozed_until = null
  from _k469 k where k.id = c.id and k.cat in ('cerrar', 'traspaso') and c.status <> 'resolved'
   and exists (select 1 from public.pipeline_stages s where s.id = c.stage_id and s.kind in ('won', 'lost', 'closed'));

select cat, count(*) from _k469 group by 1 order by 1;
commit;
