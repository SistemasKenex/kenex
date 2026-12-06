-- 0451 · Cerrar conversación, reabrir y cambio de embudo (Gabriel, 6-dic-2026)
-- * «Resolver» pasa a «Cerrar conversación»: close_conversation mueve a la etapa de cierre del embudo (si hay varias,
--   la elige la persona: Ganada/Perdida, aprobada/rechazada) y marca la conversación resuelta. reopen_conversation la
--   reabre y la devuelve a la etapa abierta en la que estaba antes del cierre (o a la primera del embudo).
-- * Cambio de embudo desde el selector de etapa (move_stage con p_vertical, que ya existía): la conversación pasa
--   también a la cola de ese embudo, y la IA ya no le cambia el embudo ni la etapa después de una decisión de una
--   persona (antes motor_save_turn reescribía `vertical` en cada turno y move_stage solo protegía el mismo embudo).

CREATE OR REPLACE FUNCTION public.move_stage(p_conversation_id uuid, p_stage_key text, p_actor text DEFAULT 'user'::text, p_reason text DEFAULT NULL::text, p_vertical text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid      uuid := auth.uid();
  c          public.conversations%rowtype;
  v_actor    text := coalesce(p_actor, 'user');
  v_vertical text;
  v_stage    public.pipeline_stages%rowtype;
  v_from_key text;
begin
  if v_actor not in ('ai','rule','user') then
    raise exception 'invalid actor %', v_actor using errcode = 'invalid_parameter_value';
  end if;
  select * into c from public.conversations where id = p_conversation_id for update;
  if not found then raise exception 'conversation % not found', p_conversation_id using errcode = 'no_data_found'; end if;
  if v_uid is not null then
    if not app.can_see_conversation(c.id) then
      raise exception 'not allowed' using errcode = 'insufficient_privilege';
    end if;
    v_actor := 'user';
  end if;

  v_vertical := coalesce(p_vertical, c.vertical);
  if v_vertical is null then
    raise exception 'conversation % has no vertical; pass p_vertical', c.id using errcode = 'invalid_parameter_value';
  end if;

  select s.* into v_stage
    from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id
   where p.country = c.country and p.vertical = v_vertical and p.active
     and s.key = p_stage_key and s.active;
  if not found then
    raise exception 'stage % not found for %/%', p_stage_key, c.country, v_vertical using errcode = 'invalid_parameter_value';
  end if;

  if v_stage.id = c.stage_id then
    return c.stage_id;
  end if;

  -- a person's decision wins over the AI, also across funnels (0451: Gabriel moves a lead from Garantías to Ventas
  -- and the AI must not take it back on the next turn)
  if v_actor = 'ai' and c.stage_id is not null and c.stage_actor = 'user' then
    return c.stage_id;
  end if;

  select s.key into v_from_key from public.pipeline_stages s where s.id = c.stage_id;

  update public.conversations
     set stage_id = v_stage.id, stage_entered_at = now(), stage_actor = v_actor, vertical = v_vertical
   where id = c.id;
  -- a person moved it to another funnel: it also goes to that funnel's queue (the assignee stays)
  if v_actor = 'user' and v_vertical is distinct from c.vertical then
    update public.conversations x set queue_id = coalesce((
      select q.id from public.queues q
       where q.country = c.country and q.active and (q.brand is null or q.brand = c.brand)
         and q.vertical = v_vertical and (q.channel_kind is null or q.channel_kind = c.channel_kind)
       order by (q.brand is not null) desc, (q.channel_kind is not null) desc limit 1), x.queue_id)
     where x.id = c.id;
  end if;

  insert into public.stage_events (conversation_id, country, from_stage, to_stage, from_key, to_key, actor, actor_id, reason)
  values (c.id, c.country, c.stage_id, v_stage.id, v_from_key, v_stage.key, v_actor, v_uid, p_reason);

  return v_stage.id;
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
    agent_due_at = case
      when not app.ai_active(handled_by, ai_paused, human_replied_at, status) then null
      when v_outcome = 'error' and v_fail < 3 then now() + interval '20 seconds'
      when agent_due_at is not null and v_due is not null and agent_due_at > v_due then agent_due_at  -- new messages arrived
      else null end
  where id = c.id;

  return jsonb_build_object('ai_run_id', v_run, 'message_ids', v_ids, 'assigned_to', v_assigned,
                            'handoff', v_handoff is not null and v_still_ai and not v_shadow, 'outcome', v_outcome);
end $function$;

-- ---------- who may close/reopen: same rule as the conversations UPDATE policy ----------
create or replace function app.can_update_conversation(p_conversation_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.conversations c
     where c.id = p_conversation_id
       and app.brand_ok(c.country, c.brand)
       and (c.country = any (app.my_countries(array['admin','supervisor']))
            or (c.country = any (app.my_countries(array['agent']))
                and (c.assignee_user_id = auth.uid()
                     or (c.assignee_user_id is null and c.queue_id = any (app.my_queue_ids()))))))
$$;
revoke all on function app.can_update_conversation(uuid) from public, anon;
grant execute on function app.can_update_conversation(uuid) to authenticated, service_role;

create or replace function public.close_conversation(p_conversation_id uuid, p_stage_key text default null, p_reason text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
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
        return jsonb_build_object('error', 'choose_stage');  -- the screen asks which closing stage
      end if;
    end if;
    if v_target is not null then
      perform public.move_stage(c.id, v_target, 'user', coalesce(p_reason, 'cerrar conversación'));
    end if;
  end if;
  update public.conversations set status = 'resolved', resolved_at = now(), snoozed_until = null where id = c.id;
  return jsonb_build_object('ok', true, 'stage_key', v_target);
end $$;
revoke all on function public.close_conversation(uuid, text, text) from public, anon;
grant execute on function public.close_conversation(uuid, text, text) to authenticated, service_role;

create or replace function public.reopen_conversation(p_conversation_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c public.conversations%rowtype;
  v_cur_kind text;
  v_pipeline uuid;
  v_back text;
begin
  select * into c from public.conversations where id = p_conversation_id for update;
  if not found then raise exception 'conversation not found' using errcode = 'no_data_found'; end if;
  if auth.uid() is not null and not app.can_update_conversation(c.id) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  select s.kind, s.pipeline_id into v_cur_kind, v_pipeline from public.pipeline_stages s where s.id = c.stage_id;
  if v_cur_kind in ('won', 'lost', 'closed') then
    -- the open stage it was in before closing (same funnel), else the first stage of the funnel
    select fs.key into v_back from public.stage_events e join public.pipeline_stages fs on fs.id = e.from_stage
     where e.conversation_id = c.id and e.to_stage = c.stage_id and fs.kind = 'open' and fs.pipeline_id = v_pipeline and fs.active
     order by e.created_at desc limit 1;
    if v_back is null then
      select s.key into v_back from public.pipeline_stages s
       where s.pipeline_id = v_pipeline and s.kind = 'open' and s.active order by s.position limit 1;
    end if;
    if v_back is not null then
      perform public.move_stage(c.id, v_back, 'user', 'reabrir conversación');
    end if;
  end if;
  update public.conversations set status = 'open', resolved_at = null where id = c.id;
  return jsonb_build_object('ok', true, 'stage_key', v_back);
end $$;
revoke all on function public.reopen_conversation(uuid) from public, anon;
grant execute on function public.reopen_conversation(uuid) to authenticated, service_role;
