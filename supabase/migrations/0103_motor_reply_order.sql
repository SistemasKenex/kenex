-- 0103 · Replies of one turn keep their order: each message gets clock_timestamp() (now() is the same for the
-- whole transaction, so text and product cards tied on created_at and the client ordered them by id).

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

