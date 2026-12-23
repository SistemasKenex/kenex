-- 0604 · Two warranty funnels (Andrés, 22-dic-2026, PEN-15838): «Garantías retail» (the one that existed, `garantias`) and
-- «Garantías al mayor» (new, `garantias_mayor`), each with its queue. 0594 kept both in one funnel and told them apart by
-- the label «Al mayor»; now the funnel decides who receives, and the label only says why it got there.
-- Nova still knows one warranty topic: motor_context gives it `garantias` and motor_save_turn chooses the funnel.
-- Needs 0603. kb_documents and learned_rules keep the four topics: the knowledge about warranties is the same for both.

begin;

-- the funnel, with the same stages, and its queue
update public.pipelines set name = 'Garantías retail' where vertical = 'garantias';
insert into public.pipelines (country, vertical, name)
select country, 'garantias_mayor', 'Garantías al mayor' from public.pipelines where vertical = 'garantias' and active;
insert into public.pipeline_stages (pipeline_id, key, name, kind, position, color, sla_minutes)
select n.id, s.key, s.name, s.kind, s.position, s.color, s.sla_minutes
  from public.pipelines n
  join public.pipelines g on g.country = n.country and g.vertical = 'garantias'
  join public.pipeline_stages s on s.pipeline_id = g.id and s.active
 where n.vertical = 'garantias_mayor';
update public.queues set name = country || ' · Garantías retail' where vertical = 'garantias' and name = country || ' · Garantías';
insert into public.queues (country, brand, vertical, channel_kind, name, sla_first_reply_min)
select country, brand, 'garantias_mayor', channel_kind, country || ' · Garantías al mayor', sla_first_reply_min
  from public.queues where vertical = 'garantias' and active;

-- Team: who received wholesale warranties until now (in the queue and with «Al mayor» in their labels, or without label
-- limits) receives them in the new queue. Who only attended «Al mayor» stays with the new funnel alone.
create temp table t_0604 on commit drop as
select m.id as membership_id, m.user_id, m.country, q.id as retail_queue, n.id as mayor_queue, m.verticals, m.labels,
       coalesce(m.labels = array[d.key] and m.verticals = array['garantias'], false) as only_mayor
  from public.queues q
  join public.queues n on n.country = q.country and n.vertical = 'garantias_mayor'
  join public.conversation_label_defs d on d.country = q.country and d.auto_rule = 'mayor'
  join public.queue_members qm on qm.queue_id = q.id and qm.active
  join public.memberships m on m.user_id = qm.user_id and m.active and m.country = q.country
 where q.vertical = 'garantias' and q.active
   and (m.verticals is null or 'garantias' = any (m.verticals))
   and (m.labels is null or d.key = any (m.labels));
insert into public.queue_members (queue_id, user_id, active) select mayor_queue, user_id, true from t_0604;
update public.queue_members qm set active = false from t_0604 t where t.only_mayor and qm.queue_id = t.retail_queue and qm.user_id = t.user_id;
update public.memberships m
   set verticals = case when t.only_mayor then array['garantias_mayor'] when m.verticals is null then null else m.verticals || 'garantias_mayor'::text end,
       labels = case when t.only_mayor then null else m.labels end
  from t_0604 t where m.id = t.membership_id;
insert into public.audit_log (action, entity, entity_id, detail)
select 'user.update', 'user', t.user_id::text,
       jsonb_build_object('country', t.country, 'source', '0604', 'verticals', to_jsonb(m.verticals), 'labels', to_jsonb(m.labels),
                          'before', jsonb_build_object('verticals', to_jsonb(t.verticals), 'labels', to_jsonb(t.labels)))
  from t_0604 t join public.memberships m on m.id = t.membership_id;

-- Which warranty funnel a conversation belongs to. What a person chose stays; a country without the wholesale funnel has one.
create or replace function kenex_meta.warranty_funnel(c public.conversations, p_wholesale boolean)
returns text language sql stable security definer set search_path = '' as $$
  select case
    when c.vertical = 'garantias_mayor' then 'garantias_mayor'
    when c.vertical = 'garantias' and c.stage_actor = 'user' then 'garantias'
    when (p_wholesale or exists (select 1 from public.conversation_label_defs d
                                  where d.country = c.country and d.auto_rule = 'mayor' and d.active and d.key = any (coalesce(c.labels, '{}'))))
         and exists (select 1 from public.pipelines p where p.country = c.country and p.vertical = 'garantias_mayor' and p.active) then 'garantias_mayor'
    else 'garantias' end
$$;
revoke all on function kenex_meta.warranty_funnel(public.conversations, boolean) from public, anon, authenticated;

-- A warranty that got the label «Al mayor» after it was classified: to the wholesale funnel and its queue. True when moved.
create or replace function kenex_meta.route_wholesale_warranty(p_conversation_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare c public.conversations%rowtype;
begin
  select * into c from public.conversations where id = p_conversation_id;
  if c.vertical is distinct from 'garantias' or kenex_meta.warranty_funnel(c, false) <> 'garantias_mayor' then return false; end if;
  if not kenex_meta.start_funnel(c.id, 'garantias_mayor', 'rule', auth.uid(), 'Garantía de un cliente al mayor') then return false; end if;
  update public.conversations set queue_id = coalesce(kenex_meta.queue_for_attrs(c.id), queue_id) where id = c.id;
  return true;
end $$;
revoke all on function kenex_meta.route_wholesale_warranty(uuid) from public, anon, authenticated;

-- the person's scope is this funnel and nothing else
create or replace function kenex_meta.only_attends_funnel(p_user uuid, p_country text, p_vertical text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships m
                  where m.user_id = p_user and m.active and (m.country is null or m.country = p_country) and m.verticals = array[p_vertical])
$$;
revoke all on function kenex_meta.only_attends_funnel(uuid, text, text) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION kenex_meta.move_to_member_queue(p_conversation_id uuid, p_user_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  c public.conversations%rowtype;
  q public.queues%rowtype;
  v_topic text;
begin
  select * into c from public.conversations where id = p_conversation_id;
  if c.status = 'resolved' or exists (select 1 from public.queue_members qm where qm.queue_id = c.queue_id and qm.user_id = p_user_id and qm.active) then
    return c.queue_id;
  end if;
  v_topic := case split_part(coalesce(c.intent, ''), '.', 1) when 'pedido' then 'pedidos' when 'ventas' then 'ventas' when 'garantia' then kenex_meta.warranty_funnel(c, false) end;
  select q2.* into q
    from public.queue_members qm join public.queues q2 on q2.id = qm.queue_id
   where qm.user_id = p_user_id and qm.active and q2.active and q2.country = c.country
     and (q2.brand is null or q2.brand = c.brand)
     and (q2.channel_kind is null or q2.channel_kind = c.channel_kind)
     and kenex_meta.member_covers_queue(p_user_id, c.country, c.brand, q2.vertical)
   order by coalesce(q2.vertical = c.vertical, false) desc, coalesce(q2.vertical = v_topic, false) desc,
            array_position(array['pedidos', 'ventas', 'garantias', 'garantias_mayor', 'info'], q2.vertical) nulls last, (q2.brand is not null) desc, q2.created_at
   limit 1;
  if q.id is null then return c.queue_id; end if;

  if q.vertical is null or q.vertical is not distinct from c.vertical then
    update public.conversations set queue_id = q.id where id = c.id;
    return q.id;
  end if;
  -- another funnel: it starts in that funnel's first open stage; a person decided it, so the AI does not take it back (0451)
  update public.conversations set queue_id = q.id, vertical = q.vertical where id = c.id;
  perform kenex_meta.start_funnel(c.id, q.vertical, 'user', auth.uid(), 'Pasada a un asesor de otro equipo');
  return q.id;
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
    if kenex_meta.route_wholesale_warranty(c.id) then  -- 0604
      select * into c from public.conversations where id = c.id;
    end if;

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
       order by -- 0604: wholesale warranties go first to who only attends that funnel, before the last advisor
                (c.vertical = 'garantias_mayor' and kenex_meta.only_attends_funnel(e.user_id, c.country, c.vertical)) desc,
                (e.user_id = v_prev) desc nulls last, e.last_assigned_at asc nulls first, e.open_count asc, e.user_id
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
  v_warranty text;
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
  -- 0604: Nova knows one warranty topic; the funnel (retail or wholesale) is decided here
  -- (a warranty that already waits for a person moves when it is assigned, with its stage and queue)
  v_warranty := case when c.vertical = 'garantias' and c.handled_by = 'human' then 'garantias'
                     else kenex_meta.warranty_funnel(c, coalesce((p->>'wholesale')::boolean, false)) end;
  if p->>'vertical' = 'garantias' then p := jsonb_set(p, '{vertical}', to_jsonb(v_warranty)); end if;
  if p->'run'->>'vertical' = 'garantias' then p := jsonb_set(p, '{run,vertical}', to_jsonb(v_warranty)); end if;
  if v_stage->>'vertical' = 'garantias' then v_stage := jsonb_set(v_stage, '{vertical}', to_jsonb(v_warranty)); end if;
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
    -- 0594: «garantia_reclamo» with an order intent (invoice, exchange, change) is a matter of Pedidos (conv. 17563)
    v_vertical := case when v_handoff->>'reason' = 'garantia_reclamo'
                       then case when p->>'intent' like 'pedido.%' then 'pedidos' else v_warranty end
                       else coalesce(p->>'vertical', c.vertical) end;
    select q.id into v_queue from public.queues q
     where q.country = c.country and q.active and (q.brand is null or q.brand = c.brand)
       and (q.vertical = v_vertical) and (q.channel_kind is null or q.channel_kind = c.channel_kind)
     order by (q.brand is not null) desc, (q.channel_kind is not null) desc limit 1;
    if c.handled_by = 'ai' then
      update public.conversations set vertical = case when stage_actor = 'user' then vertical else coalesce(v_vertical, vertical) end, queue_id = coalesce(v_queue, queue_id), agent_due_at = null,
             human_replied_at = null
       where id = c.id;
      -- 0594: the stage Nova chose this turn may be of the other funnel; the case starts in the one that attends it
      if exists (select 1 from public.conversations x join public.pipeline_stages s on s.id = x.stage_id join public.pipelines pl on pl.id = s.pipeline_id
                  where x.id = c.id and x.stage_actor is distinct from 'user' and pl.vertical is distinct from x.vertical) then
        perform kenex_meta.start_funnel(c.id, (select x.vertical from public.conversations x where x.id = c.id), 'ai', null, 'Traspaso al equipo que lo atiende');
      end if;
      -- 0594: the customer said they buy wholesale: label before the assignment, which reads it
      if coalesce((p->>'wholesale')::boolean, false) then perform kenex_meta.add_auto_label(c.id, 'mayor'); end if;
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

CREATE OR REPLACE FUNCTION public.motor_context(p_conversation_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  c public.conversations%rowtype;
  v_last_out timestamptz;
  v_last_ai timestamptz;
  v_wa text;
begin
  select * into c from public.conversations where id = p_conversation_id;
  if not found then return null; end if;
  -- What is new for the AI: inbound after the last person's reply and after the last inbound the AI already read
  -- (ai_seen_until, 0458). Before 0458 the cutoff was the AI's own reply, so a message sent while the model was
  -- thinking (conv 1244, 6-dic: «SCU 29995» two seconds after «Saber mi compra») was never answered.
  select max(created_at) filter (where author_type = 'user'), max(created_at) filter (where author_type = 'ai')
    into v_last_out, v_last_ai from public.messages
   where conversation_id = c.id and direction = 'out' and author_type in ('ai','user') and not is_private and kind not in ('note','event');
  v_last_out := greatest(v_last_out, coalesce(c.ai_seen_until, v_last_ai));
  if c.channel_kind = 'whatsapp' then
    select ci.external_id into v_wa from public.contact_identities ci
      join public.inboxes i on i.channel_account_id = ci.channel_account_id
     where ci.contact_id = c.contact_id and i.id = c.inbox_id limit 1;
  end if;
  return jsonb_build_object(
    'conversation', jsonb_build_object('id', c.id, 'country', c.country, 'brand', c.brand, 'channel', c.channel_kind,
       'status', c.status, 'handled_by', c.handled_by, 'ai_paused', c.ai_paused, 'human_replied_at', c.human_replied_at, 
       -- 0604: for Nova both warranty funnels are one topic; motor_save_turn puts it back in its own
       'vertical', case when c.vertical = 'garantias_mayor' then 'garantias' else c.vertical end, 'intent', c.intent,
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
    'recent_cases', public.motor_recent_cases(c.id, c.contact_id, c.country, c.brand),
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

CREATE OR REPLACE FUNCTION app.analytics_build(p_country text, p_brand text, p_brands text[], p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_tz     text;
  v_brands text[];
  v_d0     date := least(p_from, p_to);
  v_d1     date := greatest(p_from, p_to);
  v_t0     timestamptz;
  v_t1     timestamptz;
  v_len    int;
  v_out    jsonb;
begin
  v_brands := p_brands;  -- null = todas
  select c.timezone into v_tz from public.countries c where c.code = p_country;
  v_tz := coalesce(v_tz, 'UTC');
  v_t0 := v_d0::timestamp at time zone v_tz;
  v_t1 := (v_d1 + 1)::timestamp at time zone v_tz;
  v_len := v_d1 - v_d0 + 1;

  with ok_conv as (
    select cv.* from public.conversations cv
     where cv.country = p_country
       and (p_brand is null or cv.brand = p_brand) and (v_brands is null or cv.brand = any (v_brands))
       and not ('test' = any (coalesce(cv.labels, '{}')))
  ),
  c as (select * from ok_conv where created_at >= v_t0 and created_at < v_t1),
  days as (select g::date as d from generate_series(v_d0, v_d1, interval '1 day') g),
  hand as (
    -- 0549: one lookup of the first advisor message per handoff, and the queue SLA from the joined conversation
    -- (it used to scan every conversation once per handoff: 10 s for a week, over the 8 s limit)
    select h.*, (h.created_at at time zone v_tz)::date as d, fa.created_at as answered_at, fa.author_id as answered_by,
      coalesce((select q.sla_first_reply_min from public.queues q where q.id = o.queue_id), 15) as sla_min
    from public.handoffs h join ok_conv o on o.id = h.conversation_id
    left join lateral (
      select m.created_at, m.author_id from public.messages m
       where m.conversation_id = h.conversation_id and m.author_type = 'user' and m.created_at >= h.created_at
       order by m.created_at limit 1) fa on true
    where h.created_at >= v_t0 and h.created_at < v_t1
  ),
  firsts as (
    select c.id, c.channel_kind, c.created_at,
      (select min(m.created_at) from public.messages m where m.conversation_id = c.id and m.author_type = 'contact') as first_in,
      (select min(m.created_at) from public.messages m where m.conversation_id = c.id and m.author_type = 'ai' and m.direction = 'out') as first_ai,
      exists (select 1 from public.handoffs h where h.conversation_id = c.id) as handed,
      exists (select 1 from public.messages m where m.conversation_id = c.id and m.author_type = 'user') as human
    from c
  ),
  umsg0 as (  -- advisor messages of the period + since when the customer is waiting for a person: the later of the
              -- previous advisor message and the previous handoff (AI holding messages do not stop the clock)
    select m.id, m.conversation_id, m.author_id, m.created_at,
      greatest(
        (select max(mo.created_at) from public.messages mo
          where mo.conversation_id = m.conversation_id and mo.author_type = 'user' and mo.direction = 'out'
            and not coalesce(mo.is_private, false) and mo.created_at < m.created_at),
        (select max(h.created_at) from public.handoffs h where h.conversation_id = m.conversation_id and h.created_at < m.created_at)
      ) as since
    from public.messages m join ok_conv o on o.id = m.conversation_id
    where m.author_type = 'user' and m.direction = 'out' and not coalesce(m.is_private, false)
      and m.created_at >= v_t0 and m.created_at < v_t1
  ),
  umsg as (  -- first customer message after that point = what this advisor message answers (null = advisor spoke first)
    select u.*,
      (select min(mi.created_at) from public.messages mi
        where mi.conversation_id = u.conversation_id and mi.author_type = 'contact'
          and mi.created_at < u.created_at and mi.created_at > u.since) as waiting_since
    from umsg0 u
  ),
  inb as (
    select m.created_at from public.messages m join ok_conv o on o.id = m.conversation_id
     where m.author_type = 'contact' and m.created_at >= v_t0 and m.created_at < v_t1
  ),
  won as (
    select distinct on (se.conversation_id) se.conversation_id, se.actor, se.actor_id, se.created_at, o.brand
      from public.stage_events se join ok_conv o on o.id = se.conversation_id
     where se.to_key = 'won' and se.created_at >= v_t0 and se.created_at < v_t1
     order by se.conversation_id, se.created_at
  ),
  won_amt as (
    select w.*, coalesce((select sum(i.qty * i.price_usd) from public.conversation_cart_items i where i.conversation_id = w.conversation_id), 0) as usd
      from won w
  ),
  lost as (
    select distinct on (se.conversation_id) se.conversation_id, se.reason
      from public.stage_events se join ok_conv o on o.id = se.conversation_id
     where se.to_key = 'lost' and se.created_at >= v_t0 and se.created_at < v_t1
     order by se.conversation_id, se.created_at
  ),
  links as (
    select m.conversation_id, m.created_at, (m.created_at at time zone v_tz)::date as d, o.brand,
           nullif(m.payload->'cart_checkout'->>'subtotal_usd', '')::numeric as usd
      from public.messages m join ok_conv o on o.id = m.conversation_id
     where m.created_at >= v_t0 and m.created_at < v_t1 and m.payload ? 'cart_checkout'
  ),
  ords as (
    select co.*, o.brand, app.order_usd(p_country, co.summary, (co.linked_at at time zone v_tz)::date) as usd
      from public.conversation_orders co join ok_conv o on o.id = co.conversation_id
     where co.linked_at >= v_t0 and co.linked_at < v_t1 and co.source in ('manual', 'auto')
  ),
  ventas_stages as (
    select s.key, s.name, s.kind, s.position
      from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id
     where p.country = p_country and p.vertical = 'ventas' and p.active and s.active
  ),
  ventas_reach as (  -- furthest open stage each sales conversation of the period reached
    select c.id,
      greatest(
        coalesce((select max(vs.position) from public.stage_events se join ventas_stages vs on vs.key = se.to_key
                   where se.conversation_id = c.id and vs.kind = 'open'), -1),
        coalesce((select vs.position from public.pipeline_stages ps join ventas_stages vs on vs.key = ps.key
                   where ps.id = c.stage_id and vs.kind = 'open' and c.vertical = 'ventas'), -1)
      ) as maxpos,
      exists (select 1 from public.stage_events se where se.conversation_id = c.id and se.to_key = 'won') as is_won,
      exists (select 1 from public.stage_events se where se.conversation_id = c.id and se.to_key = 'lost') as is_lost
    from c
    where c.vertical = 'ventas'
       or exists (select 1 from public.stage_events se join ventas_stages vs on vs.key = se.to_key where se.conversation_id = c.id)
  ),
  cs as (
    select s.* from public.csat_surveys s
     where s.country = p_country and not s.is_test
       and (p_brand is null or s.brand = p_brand) and (v_brands is null or s.brand = any (v_brands))
       and coalesce(s.sent_at, s.created_at) >= v_t0 and coalesce(s.sent_at, s.created_at) < v_t1
  ),
  staff as (  -- advisors of the country (support roles or round-robin members), test accounts out
    select m.user_id from public.memberships m join public.profiles pr on pr.id = m.user_id
     where m.active and m.country = p_country and m.role in ('agent', 'supervisor') and coalesce(pr.email, '') not ilike '%@kenex.test'
    union
    select qm.user_id from public.queue_members qm join public.queues q on q.id = qm.queue_id join public.profiles pr on pr.id = qm.user_id
     where qm.active and q.country = p_country and coalesce(pr.email, '') not ilike '%@kenex.test'
  ),
  pres as (  -- distinct advisors online per local day-hour (5-minute heartbeat slots, 0455)
    select date_trunc('hour', ps.slot at time zone v_tz) as hh, count(distinct ps.user_id) as n
      from public.presence_slots ps join staff s on s.user_id = ps.user_id
     where ps.status = 'online' and ps.slot >= v_t0 and ps.slot < v_t1
     group by 1
  ),
  people as (
    select u.user_id from (
      select a.user_id from public.assignment_events a join ok_conv o on o.id = a.conversation_id
       where a.user_id is not null and a.result = 'assigned' and a.created_at >= v_t0 and a.created_at < v_t1
      union select author_id from umsg where author_id is not null
      union select actor_id from won where actor = 'user' and actor_id is not null
    ) u group by u.user_id
  )
  select jsonb_build_object(
    'tz', v_tz, 'from', v_d0, 'to', v_d1, 'days_n', v_len,
    'brands', to_jsonb(v_brands),
    'kpis', app.analytics_kpis(p_country, p_brand, v_brands, v_t0, v_t1),
    'prev', app.analytics_kpis(p_country, p_brand, v_brands, v_t0 - make_interval(days => v_len), v_t0),
    'daily', (select jsonb_agg(jsonb_build_object(
        'd', dd.d,
        'convs', (select count(*) from c where (c.created_at at time zone v_tz)::date = dd.d),
        'ai_only', (select count(*) from firsts f where (f.created_at at time zone v_tz)::date = dd.d and not f.handed and not f.human),
        'handoffs', (select count(*) from hand h where h.d = dd.d),
        'won', (select count(*) from won w where (w.created_at at time zone v_tz)::date = dd.d),
        'links', (select count(*) from links l where l.d = dd.d)
      ) order by dd.d) from days dd),
    'heat', (select coalesce(jsonb_agg(jsonb_build_object('dow', dow, 'h', h, 'n', n)), '[]') from (
        select extract(isodow from created_at at time zone v_tz)::int as dow, extract(hour from created_at at time zone v_tz)::int as h, count(*) as n
          from inb group by 1, 2) x),
    'by_channel', (select coalesce(jsonb_agg(jsonb_build_object('k', k, 'n', n, 'ai_only', a)), '[]') from (
        select f.channel_kind as k, count(*) as n, count(*) filter (where not f.handed and not f.human) as a from firsts f group by 1 order by 2 desc) x),
    'by_brand', (select coalesce(jsonb_agg(jsonb_build_object('k', k, 'n', n)), '[]') from (
        select c.brand as k, count(*) as n from c group by 1 order by 2 desc) x),
    'by_vertical', (select coalesce(jsonb_agg(jsonb_build_object('k', k, 'n', n)), '[]') from (
        select coalesce(c.vertical, 'sin_tema') as k, count(*) as n from c group by 1 order by 2 desc) x),
    'handoff_reasons', (select coalesce(jsonb_agg(jsonb_build_object('k', k, 'n', n)), '[]') from (
        select h.reason as k, count(*) as n from hand h group by 1 order by 2 desc) x),
    'ai', (select jsonb_build_object(
        'turns', count(*),
        'cost', coalesce(sum(a.cost_usd), 0),
        'latency_p50', percentile_cont(0.5) within group (order by a.latency_ms),
        'latency_p90', percentile_cont(0.9) within group (order by a.latency_ms),
        'outcomes', (select coalesce(jsonb_agg(jsonb_build_object('k', k, 'n', n)), '[]') from (
            select a2.outcome as k, count(*) as n from public.ai_runs a2 join ok_conv o on o.id = a2.conversation_id
             where a2.created_at >= v_t0 and a2.created_at < v_t1 group by 1 order by 2 desc) y),
        'first_p50', (select percentile_cont(0.5) within group (order by extract(epoch from first_ai - first_in)) from firsts where first_ai > first_in),
        'first_p90', (select percentile_cont(0.9) within group (order by extract(epoch from first_ai - first_in)) from firsts where first_ai > first_in),
        'msgs', (select count(*) from public.messages m join ok_conv o on o.id = m.conversation_id
                  where m.author_type = 'ai' and m.direction = 'out' and m.created_at >= v_t0 and m.created_at < v_t1)
      ) from public.ai_runs a join ok_conv o on o.id = a.conversation_id where a.created_at >= v_t0 and a.created_at < v_t1),
    'times', jsonb_build_object(
        'human_first_p50', (select percentile_cont(0.5) within group (order by extract(epoch from answered_at - created_at)) from hand where answered_at is not null),
        'human_first_p90', (select percentile_cont(0.9) within group (order by extract(epoch from answered_at - created_at)) from hand where answered_at is not null),
        'handoffs', (select count(*) from hand),
        'handoffs_answered', (select count(*) from hand where answered_at is not null),
        'handoffs_in_sla', (select count(*) from hand where answered_at is not null and answered_at - created_at <= make_interval(mins => sla_min)),
        'reply_p50', (select percentile_cont(0.5) within group (order by extract(epoch from created_at - waiting_since)) from umsg where waiting_since is not null),
        'reply_p90', (select percentile_cont(0.9) within group (order by extract(epoch from created_at - waiting_since)) from umsg where waiting_since is not null),
        'resolution_p50', (select percentile_cont(0.5) within group (order by extract(epoch from resolved_at - created_at)) from c where resolved_at is not null),
        'resolution_p90', (select percentile_cont(0.9) within group (order by extract(epoch from resolved_at - created_at)) from c where resolved_at is not null)
      ),
    'now', jsonb_build_object(  -- snapshot, not the period
        'open', (select count(*) from ok_conv where status <> 'resolved'),
        'open_ai', (select count(*) from ok_conv where status <> 'resolved' and handled_by = 'ai'),
        'awaiting', (select count(*) from ok_conv where awaiting_advisor),
        'oldest_wait_s', (select extract(epoch from now() - min(last_inbound_at)) from ok_conv where awaiting_advisor),
        'unassigned', (select count(*) from ok_conv where status <> 'resolved' and handled_by = 'human' and assignee_user_id is null)
      ),
    -- 0549: one grouped pass per source joined by person (it ran every per-person subquery twice and rescanned
    -- every conversation for each advisor)
    'advisors', (select coalesce(jsonb_agg(t.x order by t.msgs desc), '[]') from (
        select coalesce(um.msgs, 0) as msgs, jsonb_build_object(
          'user_id', p.user_id,
          'name', coalesce(pr.full_name, pr.email, 'Sin nombre'),
          'assigned', coalesce(ae.n, 0),
          'attended', coalesce(um.attended, 0),
          'msgs', coalesce(um.msgs, 0),
          'first_p50', hf.first_p50,
          'reply_p50', um.reply_p50,
          'resolved', coalesce(oc.resolved, 0),
          'open_now', coalesce(oc.open_now, 0),
          'won', coalesce(wa.n, 0),
          'won_usd', coalesce(wa.usd, 0),
          'orders', coalesce(od.n, 0),
          'csat_n', coalesce(cq.n, 0),
          'csat_avg', cq.avg
        ) as x
        from people p
        left join public.profiles pr on pr.id = p.user_id
        left join (select a.user_id, count(distinct a.conversation_id) as n from public.assignment_events a join ok_conv o on o.id = a.conversation_id
                    where a.result = 'assigned' and a.created_at >= v_t0 and a.created_at < v_t1 group by 1) ae on ae.user_id = p.user_id
        left join (select u.author_id, count(distinct u.conversation_id) as attended, count(*) as msgs,
                          percentile_cont(0.5) within group (order by extract(epoch from u.created_at - u.waiting_since)) filter (where u.waiting_since is not null) as reply_p50
                     from umsg u group by 1) um on um.author_id = p.user_id
        left join (select h.answered_by, percentile_cont(0.5) within group (order by extract(epoch from h.answered_at - h.created_at)) as first_p50
                     from hand h where h.answered_by is not null group by 1) hf on hf.answered_by = p.user_id
        left join (select o.assignee_user_id, count(*) filter (where o.resolved_at >= v_t0 and o.resolved_at < v_t1) as resolved,
                          count(*) filter (where o.status <> 'resolved') as open_now
                     from ok_conv o where o.assignee_user_id is not null group by 1) oc on oc.assignee_user_id = p.user_id
        left join (select w.actor_id, count(*) as n, sum(w.usd) as usd from won_amt w where w.actor = 'user' group by 1) wa on wa.actor_id = p.user_id
        left join (select linked_by, count(*) as n from ords group by 1) od on od.linked_by = p.user_id
        left join (select assignee_user_id, count(*) as n, avg(score) as avg from cs where score is not null group by 1) cq on cq.assignee_user_id = p.user_id
      ) t),
    'sales', jsonb_build_object(
        'funnel', (select coalesce(jsonb_agg(jsonb_build_object('key', vs.key, 'name', vs.name, 'n',
                      (select count(*) from ventas_reach r where r.maxpos >= vs.position or r.is_won)) order by vs.position), '[]')
                    from ventas_stages vs where vs.kind = 'open'),
        'convs', (select count(*) from ventas_reach),
        'won_any', (select count(*) from ventas_reach where is_won),
        'lost_any', (select count(*) from ventas_reach where is_lost),
        'won', (select count(*) from won_amt),
        'won_usd', (select coalesce(sum(usd), 0) from won_amt),
        'won_by_ai', (select count(*) from won_amt where actor = 'ai'),
        'won_by_user', (select count(*) from won_amt where actor = 'user'),
        'lost', (select count(*) from lost),
        'lost_reasons', (select coalesce(jsonb_agg(jsonb_build_object('k', k, 'n', n)), '[]') from (
            select coalesce(nullif(btrim(reason), ''), 'Sin motivo') as k, count(*) as n from lost group by 1 order by 2 desc limit 8) x),
        'links', (select count(*) from links),
        'links_convs', (select count(distinct conversation_id) from links),
        'links_usd', (select coalesce(sum(usd), 0) from links),
        'orders', (select count(*) from ords),
        'orders_convs', (select count(distinct conversation_id) from ords),
        'orders_usd', (select coalesce(sum(usd), 0) from ords),
        'orders_auto', (select count(*) from ords where source = 'auto'),
        'orders_from_links', (select count(distinct o.conversation_id) from ords o where exists (select 1 from links l where l.conversation_id = o.conversation_id)),
        'pago_asistido', (select count(*) from hand where reason = 'pago_asistido'),
        'by_brand', (select coalesce(jsonb_agg(jsonb_build_object('k', b, 'won', w, 'won_usd', wu, 'links', l, 'orders', od, 'orders_usd', ou)), '[]') from (
            select b.b,
              (select count(*) from won_amt where brand = b.b) as w,
              (select coalesce(sum(usd), 0) from won_amt where brand = b.b) as wu,
              (select count(*) from links where brand = b.b) as l,
              (select count(*) from ords where brand = b.b) as od,
              (select coalesce(sum(usd), 0) from ords where brand = b.b) as ou
            from (select distinct brand as b from c union select brand from won_amt union select brand from ords) b where b.b is not null) x),
        'top_products', (select coalesce(jsonb_agg(jsonb_build_object('k', k, 'qty', q, 'usd', u)), '[]') from (
            select i.product_title as k, sum(i.qty) as q, sum(i.qty * i.price_usd) as u
              from won_amt w join public.conversation_cart_items i on i.conversation_id = w.conversation_id
             group by 1 order by 3 desc nulls last limit 8) x)
      ),
    'service', (select coalesce(jsonb_agg(jsonb_build_object('vertical', v, 'stages', st) order by array_position(array['pedidos', 'garantias', 'garantias_mayor'], v)), '[]') from (
        select p.vertical as v, (
          select jsonb_agg(jsonb_build_object('key', s.key, 'name', s.name, 'kind', s.kind,
                   'now', (select count(*) from ok_conv o where o.stage_id = s.id and o.status <> 'resolved'),
                   'period', (select count(distinct se.conversation_id) from public.stage_events se join ok_conv o on o.id = se.conversation_id
                               where se.to_key = s.key and o.vertical = p.vertical and se.created_at >= v_t0 and se.created_at < v_t1))
                 order by s.position)
            from public.pipeline_stages s where s.pipeline_id = p.id and s.active) as st
        from public.pipelines p where p.country = p_country and p.active and p.vertical in ('pedidos', 'garantias', 'garantias_mayor')) x),
    'topics', jsonb_build_object(
        'intents', (select coalesce(jsonb_agg(jsonb_build_object('k', k, 'n', n)), '[]') from (
            select coalesce(c.intent, 'otro') as k, count(*) as n from c group by 1 order by 2 desc limit 10) x),
        'offered', (select coalesce(jsonb_agg(jsonb_build_object('k', k, 'n', n, 'convs', cv, 'usd', u)), '[]') from (
            select m.payload->>'title' as k, count(*) as n, count(distinct m.conversation_id) as cv, max(nullif(m.payload->>'price_usd', '')::numeric) as u
              from public.messages m join ok_conv o on o.id = m.conversation_id
             where m.author_type = 'ai' and m.payload ? 'product_id' and m.created_at >= v_t0 and m.created_at < v_t1
             group by 1 order by 3 desc, 2 desc limit 10) x),
        'interest', (select coalesce(jsonb_agg(jsonb_build_object('k', k, 'n', n)), '[]') from (
            select p as k, count(distinct c.id) as n from c, unnest(coalesce(c.products, '{}')) p group by 1 order by 2 desc limit 10) x),
        'carts', (select coalesce(jsonb_agg(jsonb_build_object('k', k, 'n', n, 'qty', q)), '[]') from (
            select i.product_title as k, count(distinct i.conversation_id) as n, sum(i.qty) as q
              from public.conversation_cart_items i join ok_conv o on o.id = i.conversation_id
             where i.created_at >= v_t0 and i.created_at < v_t1 group by 1 order by 2 desc limit 10) x)
      ),
    'staffing', jsonb_build_object(
        'presence_since', (select min(slot) from public.presence_slots),
        'presence_days', (select count(distinct (hh)::date) from pres),
        -- 0549: grouped by hour once instead of 24 scans of each set
        'hours', (select jsonb_agg(jsonb_build_object(
            'h', hr,
            'inbound', coalesce(ib.n, 0),
            'handoffs', coalesce(hd.n, 0),
            'online', coalesce(pn.n, 0),
            'writers', coalesce(wr.n, 0)
          ) order by hr)
          from generate_series(0, 23) hr
          left join (select extract(hour from created_at at time zone v_tz)::int as h, count(*) as n from inb group by 1) ib on ib.h = hr
          left join (select extract(hour from created_at at time zone v_tz)::int as h, count(*) as n from hand group by 1) hd on hd.h = hr
          left join (select extract(hour from hh)::int as h, sum(n) as n from pres group by 1) pn on pn.h = hr
          left join (select extract(hour from w.hh)::int as h, count(*) as n
                       from (select distinct date_trunc('hour', u.created_at at time zone v_tz) as hh, u.author_id from umsg u) w group by 1) wr on wr.h = hr)
      ),
    'service_orders', jsonb_build_object(  -- orders customers asked about (postventa), by when Nova found them
        'n', (select count(*) from public.conversation_orders co join ok_conv o on o.id = co.conversation_id
               where co.source = 'consulta' and co.linked_at >= v_t0 and co.linked_at < v_t1),
        'convs', (select count(distinct co.conversation_id) from public.conversation_orders co join ok_conv o on o.id = co.conversation_id
               where co.source = 'consulta' and co.linked_at >= v_t0 and co.linked_at < v_t1)
      ),
    'gaps_n', (select count(*) from public.handoffs h join ok_conv o on o.id = h.conversation_id
                where h.reason in ('kb_sin_respuesta', 'fuera_de_alcance_repetido') and h.created_at >= v_t0 and h.created_at < v_t1)
            + (select count(*) from public.tool_calls t join ok_conv o on o.id = t.conversation_id
                where t.tool in ('catalog_search', 'kb_search') and t.result_summary like '{"resultados":[]%' and t.created_at >= v_t0 and t.created_at < v_t1),
    'csat', jsonb_build_object(
        'sent', (select count(*) from cs where sent_at is not null),
        'answered', (select count(*) from cs where score is not null),
        'avg', (select avg(score) from cs where score is not null),
        'nps', (select case when count(*) = 0 then null else round(100.0 * (count(*) filter (where score >= 9) - count(*) filter (where score <= 6)) / count(*)) end from cs where score is not null),
        'dist', (select coalesce(jsonb_agg(jsonb_build_object('s', s, 'n', n) order by s), '[]') from (select score as s, count(*) as n from cs where score is not null group by 1) x),
        'ai', (select avg(score) from cs where score is not null and handled_by = 'ai'),
        'human', (select avg(score) from cs where score is not null and handled_by = 'human')
      )
  ) into v_out;
  return v_out;
end
$function$;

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
    -- 0604: labelled «Al mayor» while it waited
    if kenex_meta.route_wholesale_warranty(r.id) then
      select id, brand, country, vertical, labels, queue_id into r from public.conversations where id = r.id;
    end if;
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

-- wholesale warranties still open at this moment
select kenex_meta.route_wholesale_warranty(id) from public.conversations where vertical = 'garantias' and status <> 'resolved';

-- replaced by only_attends_funnel
drop function kenex_meta.only_attends_label(uuid, text, text);

commit;
