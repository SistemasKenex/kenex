-- 0554 · Nova stays quiet once a case is with an advisor (PEN-15680).
-- From the handoff / assignment until the advisor's first public reply (conversations.human_replied_at):
--   * Nova sends the customer nothing (the edge function runs a model-free "wait mode" turn; motor_save_turn also
--     silences any stale reply computed before the assignment).
--   * one notice when a case gets an advisor: «Tu caso ya lo tiene <first name>; te escribirá por aquí.» (trigger on
--     conversations.assignee_user_id, same message + outbox path as Nova's replies).
--   * out of business hours Nova answers once per closed period (payload.type = 'ooh_notice', period = next opening).
--   * new case data from the customer becomes one private note for the advisor (payload.type = 'wait_note',
--     merged within 10 minutes).
-- "Devolver a la IA" (handled_by = 'ai') is untouched: app.ai_active and the normal turn keep working.

create or replace function public.motor_save_turn(p jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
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
  v_waiting boolean;
  v_wait boolean;
  v_send boolean;
  v_note jsonb := p->'note';
  v_nid uuid;
  v_nbody text;
  v_flags text[] := coalesce((select array_agg(x) from jsonb_array_elements_text(p->'run'->'guard_flags') x), '{}');
begin
  select * into c from public.conversations where id = (p->>'conversation_id')::uuid for update;
  if not found then raise exception 'conversation not found'; end if;
  -- A person may have taken the conversation while the model was thinking: then nothing is sent.
  -- After a handoff the AI keeps answering until a person writes or takes the conversation (Gabriel, 6-dic).
  v_still_ai := app.ai_active(c.handled_by, c.ai_paused, c.human_replied_at, c.status);
  if not v_still_ai and v_outcome in ('answered','handoff','blocked') then
    v_flags := array_append(v_flags, 'human_took_over');
    v_outcome := 'silent';
  end if;
  -- 0554: with a person (handed off or taken) and no public reply from them yet, Nova sends the customer nothing.
  -- Only the wait-mode turn of the edge function may send, and only its out-of-hours notice. A turn that was
  -- computed before the case was assigned and saved after it is silenced here as well.
  v_waiting := c.handled_by = 'human' and c.human_replied_at is null;
  v_wait := v_waiting and v_still_ai and coalesce((p->>'wait_mode')::boolean, false);
  v_send := v_still_ai and v_outcome in ('answered','handoff','blocked') and (not v_waiting or v_wait);
  if v_waiting and not v_wait and v_still_ai and v_outcome in ('answered','handoff','blocked') then
    v_flags := array_append(v_flags, 'waiting_for_human_silenced');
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
  select v_run, c.id, c.country, t->>'tool', t->'args', (t->>'ok')::boolean, (t->>'latency_ms')::int, left(t->>'summary', 2000)
    from jsonb_array_elements(coalesce(p->'tool_calls', '[]'::jsonb)) t;

  insert into public.order_lookups (conversation_id, country, connection_id, query, identity_level, found)
  select c.id, c.country, nullif(p->>'odoo_connection_id', '')::uuid, o->'query', coalesce((o->>'identity_level')::smallint, 0), (o->>'found')::boolean
    from jsonb_array_elements(coalesce(p->'order_lookups', '[]'::jsonb)) o;

  -- replies (write-ahead: the row exists before any channel send; WA/IG go through the outbox)
  if v_send then
    for v_r in select * from jsonb_array_elements(coalesce(p->'replies', '[]'::jsonb)) loop
      -- 0554: one out-of-hours notice per closed period
      continue when v_wait and v_r->'payload'->>'type' = 'ooh_notice'
        and exists (select 1 from public.messages m
                     where m.conversation_id = c.id and m.payload->>'type' = 'ooh_notice'
                       and m.payload->>'period' = v_r->'payload'->>'period');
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

  -- 0554: what the customer adds while waiting becomes one short PRIVATE note for the advisor; notes within 10 minutes merge
  if v_wait and not v_shadow and v_note is not null and jsonb_typeof(v_note) = 'object' and nullif(trim(v_note->>'body'), '') is not null then
    v_nbody := left(v_note->>'body', 900);
    select m.id into v_nid from public.messages m
     where m.conversation_id = c.id and m.author_type = 'ai' and m.is_private and m.payload->>'type' = 'wait_note'
       and m.created_at > now() - interval '10 minutes'
     order by m.created_at desc limit 1;
    if v_nid is not null then
      update public.messages set body = left(body || E'\n' || v_nbody, 1500) where id = v_nid;
    else
      insert into public.messages (conversation_id, country, direction, author_type, kind, body, payload, is_private, ai_run_id, created_at)
      values (c.id, c.country, 'out', 'ai', 'note', v_nbody, '{"type":"wait_note"}'::jsonb, true, v_run, clock_timestamp());
    end if;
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
    ai_seen_until = case when v_wait or (v_still_ai and v_outcome in ('answered','handoff','blocked'))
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


revoke all on function public.motor_save_turn(jsonb) from public, anon, authenticated;
grant execute on function public.motor_save_turn(jsonb) to service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- Single assignment notice. Errors are swallowed: a failed notice must never roll back an assignment.
create or replace function kenex_meta.notify_assignment()
returns trigger
language plpgsql
security definer
set search_path to ''
as $fn$
declare
  v_name text;
  v_ai_mode text;
  v_body text;
  v_mid uuid;
  v_mat timestamptz;
  v_payload jsonb;
begin
  if new.handled_by is distinct from 'human' or new.human_replied_at is not null
     or new.status not in ('open', 'pending') or new.channel_kind not in ('whatsapp', 'instagram', 'webchat') then
    return null;
  end if;
  select i.ai_mode into v_ai_mode from public.inboxes i where i.id = new.inbox_id;
  if v_ai_mode in ('shadow', 'off') then return null; end if;
  select nullif(split_part(btrim(p.full_name), ' ', 1), '') into v_name from public.profiles p where p.id = new.assignee_user_id;
  if v_name is null then return null; end if;
  -- ONE notice per handoff: later reassignments (SLA, idle release, rebalance, manual) do not announce again
  if exists (select 1 from public.messages m
              where m.conversation_id = new.id and m.payload->>'type' = 'assignment_notice'
                and m.created_at >= coalesce((select max(h.created_at) from public.handoffs h where h.conversation_id = new.id),
                                             '-infinity'::timestamptz)) then
    return null;
  end if;
  v_body := 'Tu caso ya lo tiene ' || v_name || '; te escribirá por aquí.';
  v_payload := jsonb_build_object('type', 'assignment_notice', 'user_id', new.assignee_user_id);
  insert into public.messages (conversation_id, country, direction, author_type, kind, body, payload, is_private, delivery_status, created_at)
  values (new.id, new.country, 'out', 'ai', 'text', v_body, v_payload, false,
          case when new.channel_kind = 'webchat' then 'delivered' else 'pending' end, clock_timestamp())
  returning id, created_at into v_mid, v_mat;
  if new.channel_kind in ('whatsapp', 'instagram') then
    insert into kenex_motor.outbox (conversation_id, message_id, message_created_at, channel_kind, payload)
    values (new.id, v_mid, v_mat, new.channel_kind, jsonb_build_object('kind', 'text', 'body', v_body, 'payload', v_payload));
  end if;
  return null;
exception when others then
  raise warning 'notify_assignment failed for %: %', new.id, sqlerrm;
  return null;
end $fn$;

revoke all on function kenex_meta.notify_assignment() from public, anon, authenticated;

drop trigger if exists trg_conversations_notify_assignment on public.conversations;
create trigger trg_conversations_notify_assignment
  after update of assignee_user_id on public.conversations
  for each row
  when (new.assignee_user_id is not null and new.assignee_user_id is distinct from old.assignee_user_id)
  execute function kenex_meta.notify_assignment();
