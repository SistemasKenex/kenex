-- 0594 · Who receives each chat (Andrés, 21-dic-2026).
--  · PEN-15836 sales and order chats reached Garantías. (a) Nova handed off an invoice question with the warranty reason and
--    that reason alone chose the queue. (b) A chat passed by hand to someone of another team kept the old queue, so the
--    30-minute rule and the customer's next message sent it back to Garantías. Now the chat moves to the queue and funnel
--    of who receives it.
--  · PEN-15838 warranties: retail and wholesale apart. When the customer says they buy wholesale Nova adds the label
--    «Al mayor» and the chat goes first to who only attends that label.

begin;

-- the person's scope is this label and nothing else
create or replace function kenex_meta.only_attends_label(p_user uuid, p_country text, p_label text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships m
                  where m.user_id = p_user and m.active and (m.country is null or m.country = p_country) and m.labels = array[p_label])
$$;
revoke all on function kenex_meta.only_attends_label(uuid, text, text) from public, anon, authenticated;

-- Puts the conversation in the first open stage of a funnel, with its event in the history. False when it has none.
create or replace function kenex_meta.start_funnel(p_conversation_id uuid, p_vertical text, p_actor text, p_actor_id uuid, p_reason text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare c public.conversations%rowtype; v_stage uuid; v_key text; v_from_key text;
begin
  select * into c from public.conversations where id = p_conversation_id;
  select s.id, s.key into v_stage, v_key
    from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id
   where p.country = c.country and p.vertical = p_vertical and p.active and s.active and s.kind = 'open'
   order by s.position limit 1;
  if v_stage is null then return false; end if;
  select s.key into v_from_key from public.pipeline_stages s where s.id = c.stage_id;
  update public.conversations set vertical = p_vertical, stage_id = v_stage, stage_entered_at = now(), stage_actor = p_actor where id = c.id;
  insert into public.stage_events (conversation_id, country, from_stage, to_stage, from_key, to_key, actor, actor_id, reason)
  values (c.id, c.country, c.stage_id, v_stage, v_from_key, v_key, p_actor, p_actor_id, p_reason);
  return true;
end $$;
revoke all on function kenex_meta.start_funnel(uuid, text, text, uuid, text) from public, anon, authenticated;

-- When the person does not work the queue of the conversation, moves it to the one of theirs that fits best (the funnel of
-- the intent first). People without queues (supervision) change nothing. Returns the queue it ends in.
create or replace function kenex_meta.move_to_member_queue(p_conversation_id uuid, p_user_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  c public.conversations%rowtype;
  q public.queues%rowtype;
  v_topic text;
begin
  select * into c from public.conversations where id = p_conversation_id;
  if c.status = 'resolved' or exists (select 1 from public.queue_members qm where qm.queue_id = c.queue_id and qm.user_id = p_user_id and qm.active) then
    return c.queue_id;
  end if;
  v_topic := case split_part(coalesce(c.intent, ''), '.', 1) when 'pedido' then 'pedidos' when 'ventas' then 'ventas' when 'garantia' then 'garantias' end;
  select q2.* into q
    from public.queue_members qm join public.queues q2 on q2.id = qm.queue_id
   where qm.user_id = p_user_id and qm.active and q2.active and q2.country = c.country
     and (q2.brand is null or q2.brand = c.brand)
     and (q2.channel_kind is null or q2.channel_kind = c.channel_kind)
     and kenex_meta.member_covers_queue(p_user_id, c.country, c.brand, q2.vertical)
   order by coalesce(q2.vertical = c.vertical, false) desc, coalesce(q2.vertical = v_topic, false) desc,
            array_position(array['pedidos', 'ventas', 'garantias', 'info'], q2.vertical) nulls last, (q2.brand is not null) desc, q2.created_at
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
end $$;
revoke all on function kenex_meta.move_to_member_queue(uuid, uuid) from public, anon, authenticated;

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
  v_mayor   text;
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

    -- 0594: a wholesale customer in Garantías goes first to who only attends wholesale (Johan), before the last advisor
    if c.vertical = 'garantias' then
      select d.key into v_mayor from public.conversation_label_defs d
       where d.country = c.country and d.auto_rule = 'mayor' and d.active and d.key = any (coalesce(c.labels, '{}')) limit 1;
    end if;

    for r in
      select e.* from kenex_meta.eligible_members(v_queue, v_exclude, c.brand) e
       order by (v_mayor is not null and kenex_meta.only_attends_label(e.user_id, c.country, v_mayor)) desc,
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

CREATE OR REPLACE FUNCTION public.reassign_conversation(p_conversation_id uuid, p_user_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid uuid := auth.uid();
  c public.conversations%rowtype;
  v_to text;
  v_by text;
  v_tb text[];
  v_queue uuid;
begin
  select * into c from public.conversations where id = p_conversation_id for update;
  if not found then raise exception 'conversation % not found', p_conversation_id using errcode = 'no_data_found'; end if;
  -- admin/supervisor of the country, or the advisor who holds it (to pass it on or send it back to the queue);
  -- coalesce: an unassigned conversation (NULL) must not let any agent through
  if v_uid is not null and not ((app.is_platform_admin() or app.can(c.country, 'conversaciones', 'assign')
                                 or coalesce(c.assignee_user_id = v_uid, false))
                                and app.brand_ok(c.country, c.brand)) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  if p_user_id is not distinct from c.assignee_user_id then
    return p_user_id;  -- same person: nothing to do
  end if;
  if p_user_id is not null and not exists (
       select 1 from public.memberships m join public.profiles p on p.id = m.user_id
        where m.user_id = p_user_id and m.active and p.active
          and m.role in ('agent','supervisor','admin')
          and (m.country is null or m.country = c.country)) then
    raise exception 'user % cannot handle conversations in %', p_user_id, c.country using errcode = 'invalid_parameter_value';
  end if;
  if p_user_id is not null and c.brand is not null then
    v_tb := kenex_meta.user_brands(p_user_id, c.country);
    if v_tb is not null and not (c.brand = any (v_tb)) then
      raise exception 'user % does not handle brand %', p_user_id, c.brand using errcode = 'invalid_parameter_value';
    end if;
  end if;

  update public.conversations
     set assignee_user_id = p_user_id,
         assigned_at = case when p_user_id is null then null else now() end,
         handled_by = 'human'
   where id = c.id;
  if p_user_id is not null then
    -- 0594: the case goes to the team of who receives it; in the old queue it came back to that team by itself
    -- who takes it for themselves (a supervisor helping out) leaves it where it was
    v_queue := case when p_user_id = auth.uid() then c.queue_id else kenex_meta.move_to_member_queue(c.id, p_user_id) end;
    update public.queue_members set last_assigned_at = now()
     where queue_id = v_queue and user_id = p_user_id;
  else
    v_queue := c.queue_id;
  end if;
  insert into public.assignment_events (conversation_id, country, queue_id, user_id, reason, result, eligible_count, actor_id, detail)
  values (c.id, c.country, v_queue, p_user_id, 'manual',
          case when p_user_id is null then 'queued' else 'assigned' end, 0, v_uid,
          jsonb_build_object('previous_assignee', c.assignee_user_id));

  -- event in the thread so the team sees who moved it (private: never reaches the customer)
  select coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)) into v_to from public.profiles p where p.id = p_user_id;
  select coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)) into v_by from public.profiles p where p.id = v_uid;
  insert into public.messages (conversation_id, country, direction, author_type, author_id, kind, is_private, body, payload)
  values (c.id, c.country, 'out', 'system', v_uid, 'event', true,
          case when p_user_id is null then 'Devuelta a la cola' else 'Reasignada a ' || coalesce(v_to, 'otro asesor') end
            || coalesce(' por ' || v_by, ''),
          jsonb_build_object('type', 'assignment', 'from', c.assignee_user_id, 'to', p_user_id, 'by', v_uid));
  return p_user_id;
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
    -- 0594: «garantia_reclamo» with an order intent (invoice, exchange, change) is a matter of Pedidos (conv. 17563)
    v_vertical := case when v_handoff->>'reason' = 'garantia_reclamo'
                       then case when p->>'intent' like 'pedido.%' then 'pedidos' else 'garantias' end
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

commit;
