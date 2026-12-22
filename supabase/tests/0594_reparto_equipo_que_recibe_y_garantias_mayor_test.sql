-- Test of 0594 (PEN-15836, PEN-15838). Inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0594_reparto_equipo_que_recibe_y_garantias_mayor_test.sql [supabase/migrations/0594_….sql]
-- Uses the real team by role (never by name) with webchat conversations, so nothing is queued for WhatsApp.
do $$
declare
  v_g uuid := (select id from public.queues where country = 'VE' and vertical = 'garantias' and active limit 1);
  v_p uuid := (select id from public.queues where country = 'VE' and vertical = 'pedidos' and active limit 1);
  v_retail uuid; v_whole uuid; v_orders uuid; v_nobody uuid;
  v_inbox uuid := (select id from public.inboxes where country = 'VE' and brand = 'cubitt' order by (ai_mode = 'live') desc limit 1);
  v_c uuid[]; v_ct uuid; c public.conversations; r jsonb; i int; v uuid;
begin
  select qm.user_id into v_retail from public.queue_members qm join public.memberships m on m.user_id = qm.user_id and m.active
   where qm.queue_id = v_g and qm.active and m.role = 'agent' and m.brands = array['cubitt'] and m.verticals = array['garantias'] and m.labels @> array['cashea', 'servicio'] limit 1;
  select qm.user_id into v_whole from public.queue_members qm join public.memberships m on m.user_id = qm.user_id and m.active
   where qm.queue_id = v_g and qm.active and m.verticals = array['garantias'] and m.labels = array['mayor'] limit 1;
  select qm.user_id into v_orders from public.queue_members qm join public.memberships m on m.user_id = qm.user_id and m.active
   where qm.queue_id = v_p and qm.active and 'cubitt' = any (m.brands) and m.verticals @> array['pedidos', 'ventas']
     and exists (select 1 from public.queue_members q2 join public.queues q on q.id = q2.queue_id where q2.user_id = qm.user_id and q2.active and q.vertical = 'ventas' and q.brand = 'cubitt')
     and not exists (select 1 from public.queue_members q2 where q2.queue_id = v_g and q2.user_id = qm.user_id and q2.active) limit 1;
  select p.id into v_nobody from public.profiles p join public.memberships m on m.user_id = p.id and m.active and m.role = 'admin'
   where p.active and not exists (select 1 from public.queue_members q where q.user_id = p.id and q.active) limit 1;
  if v_retail is null or v_whole is null or v_orders is null or v_inbox is null then raise exception 'SETUP: team not found % % % %', v_retail, v_whole, v_orders, v_inbox; end if;
  -- both warranty advisors are free; the rest of the queue is out of the turn
  update public.queue_members set active = false where queue_id in (v_g, v_p) and user_id not in (v_retail, v_whole, v_orders);
  insert into public.user_presence (user_id, status, last_seen_at) values (v_retail, 'online', now()), (v_whole, 'online', now()), (v_orders, 'online', now())
  on conflict (user_id) do update set status = 'online', last_seen_at = now();
  delete from public.shifts where user_id in (v_retail, v_whole, v_orders);
  delete from public.absences where user_id in (v_retail, v_whole, v_orders);
  delete from public.advisor_idle_marks where user_id in (v_retail, v_whole, v_orders);
  update public.memberships set max_concurrent = 500 where user_id in (v_retail, v_whole, v_orders);
  perform set_config('request.jwt.claims', '', true);

  for i in 1..7 loop
    insert into public.contacts (country, name) values ('VE', 'ZZT ' || i) returning id into v_ct;
    insert into public.conversations (country, brand, inbox_id, contact_id, channel_kind) values ('VE', 'cubitt', v_inbox, v_ct, 'webchat') returning id into v;
    v_c := v_c || v;
  end loop;

  -- PEN-15838: wholesale → who only attends wholesale, every time, also when the other one is next in turn
  update public.queue_members set last_assigned_at = case when user_id = v_whole then now() else '2020-01-01' end where queue_id = v_g;
  for i in 1..2 loop
    r := public.motor_save_turn(jsonb_build_object('conversation_id', v_c[i], 'vertical', 'garantias', 'intent', 'garantia.reclamo', 'wholesale', true,
           'run', '{"outcome":"handoff"}'::jsonb, 'handoff', '{"reason":"garantia_reclamo","summary":"ZZT"}'::jsonb));
    if (r->>'assigned_to')::uuid is distinct from v_whole then raise exception 'FAIL 1.%: wholesale warranty went to %, expected %', i, r->>'assigned_to', v_whole; end if;
  end loop;
  if not exists (select 1 from public.conversations where id = v_c[1] and 'mayor' = any (labels)) then raise exception 'FAIL 2: label «Al mayor» missing'; end if;
  -- even if the retail advisor answered this customer before
  insert into public.messages (conversation_id, country, direction, author_type, author_id, kind, body) values (v_c[7], 'VE', 'out', 'user', v_retail, 'text', 'ZZT');
  update public.conversations set labels = array['mayor'], vertical = 'garantias', queue_id = v_g, handled_by = 'human' where id = v_c[7];
  if public.assign_conversation(v_c[7], 'new') is distinct from v_whole then raise exception 'FAIL 3: the last advisor went before the wholesale one'; end if;
  -- retail → retail
  r := public.motor_save_turn(jsonb_build_object('conversation_id', v_c[3], 'vertical', 'garantias', 'intent', 'garantia.reclamo',
         'run', '{"outcome":"handoff"}'::jsonb, 'handoff', '{"reason":"garantia_reclamo","summary":"ZZT"}'::jsonb));
  if (r->>'assigned_to')::uuid is distinct from v_retail then raise exception 'FAIL 4: retail warranty went to %', r->>'assigned_to'; end if;
  if cardinality((select labels from public.conversations where id = v_c[3])) > 0 then raise exception 'FAIL 5: a retail customer got a label'; end if;

  -- PEN-15836 (a): the warranty reason with an order intent goes to Pedidos
  r := public.motor_save_turn(jsonb_build_object('conversation_id', v_c[4], 'vertical', 'pedidos', 'intent', 'pedido.factura',
         'run', '{"outcome":"handoff"}'::jsonb, 'handoff', '{"reason":"garantia_reclamo","summary":"ZZT"}'::jsonb));
  select * into c from public.conversations where id = v_c[4];
  if c.queue_id <> v_p or c.vertical <> 'pedidos' then raise exception 'FAIL 6: an invoice question went to queue % / %', c.queue_id, c.vertical; end if;
  -- the same when Nova had just put it in a stage of Garantías
  declare x uuid; ct uuid; v_k text; begin
    insert into public.contacts (country, name) values ('VE', 'ZZT9') returning id into ct;
    insert into public.conversations (country, brand, inbox_id, contact_id, channel_kind, status, handled_by)
    select country, brand, inbox_id, ct, channel_kind, 'open', 'ai' from public.conversations where id = v_c[4] returning id into x;
    select s.key into v_k from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id where p.country = 'VE' and p.vertical = 'garantias' and p.active and s.active and s.kind = 'open' order by s.position limit 1;
    perform public.motor_save_turn(jsonb_build_object('conversation_id', x, 'vertical', 'garantias', 'intent', 'pedido.cambio', 'stage', jsonb_build_object('key', v_k, 'vertical', 'garantias'),
           'run', '{"outcome":"handoff"}'::jsonb, 'handoff', '{"reason":"garantia_reclamo","summary":"ZZT"}'::jsonb));
    if (select co.vertical || ':' || p.vertical from public.conversations co join public.pipeline_stages s on s.id = co.stage_id join public.pipelines p on p.id = s.pipeline_id where co.id = x) is distinct from 'pedidos:pedidos' then
      raise exception 'FAIL 16: the case is in Pedidos with a stage of Garantías';
    end if;
  end;

  -- PEN-15836 (b): passed by hand from Garantías to someone of Pedidos/Ventas
  update public.conversations set intent = 'pedido.factura' where id = v_c[3];
  perform public.reassign_conversation(v_c[3], v_orders);
  select * into c from public.conversations where id = v_c[3];
  if c.assignee_user_id <> v_orders or c.queue_id <> v_p or c.vertical <> 'pedidos' then raise exception 'FAIL 7: passed by hand it stayed in % / %', c.queue_id, c.vertical; end if;
  if (select p.vertical || ':' || s.kind from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id where s.id = c.stage_id) is distinct from 'pedidos:open' then
    raise exception 'FAIL 8: the stage must belong to the new funnel';
  end if;
  if not exists (select 1 from public.assignment_events where conversation_id = v_c[3] and user_id = v_orders and queue_id = v_p and reason = 'manual') then raise exception 'FAIL 9: event without the new queue'; end if;
  -- the customer writes again: it does not go back to Garantías
  if public.assign_conversation(v_c[3], 'reassign_idle') in (v_retail, v_whole) then raise exception 'FAIL 10: it went back to Garantías'; end if;
  -- a sales matter goes to Ventas
  update public.conversations set vertical = 'garantias', queue_id = v_g, handled_by = 'human', assignee_user_id = v_retail, intent = 'ventas.asesoria' where id = v_c[5];
  perform public.reassign_conversation(v_c[5], v_orders);
  if (select vertical from public.conversations where id = v_c[5]) <> 'ventas' then raise exception 'FAIL 11: a sales chat must go to Ventas'; end if;

  -- what already worked: same queue, supervision without queues, back to the queue
  update public.conversations set vertical = 'garantias', queue_id = v_g, handled_by = 'human', assignee_user_id = v_retail where id = v_c[6];
  perform public.reassign_conversation(v_c[6], v_whole);
  if (select queue_id from public.conversations where id = v_c[6]) <> v_g then raise exception 'FAIL 12: same team, same queue'; end if;
  if v_nobody is not null then
    perform public.reassign_conversation(v_c[6], v_nobody);
    if (select queue_id::text || vertical from public.conversations where id = v_c[6]) <> v_g::text || 'garantias' then raise exception 'FAIL 13: a person without queues must not move it'; end if;
  end if;
  -- who takes it for themselves leaves it in its queue
  declare v_claims text := current_setting('request.jwt.claims', true); begin
    update public.conversations set assignee_user_id = v_orders where id = v_c[6];
    perform set_config('request.jwt.claims', json_build_object('sub', v_orders, 'role', 'authenticated')::text, true);
    perform public.reassign_conversation(v_c[6], v_orders);
    if (select queue_id from public.conversations where id = v_c[6]) <> v_g then raise exception 'FAIL 17: taking it for oneself moved it'; end if;
    perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  end;
  perform public.reassign_conversation(v_c[6], null);
  if (select queue_id::text || coalesce(assignee_user_id::text, '-') from public.conversations where id = v_c[6]) <> v_g::text || '-' then raise exception 'FAIL 14: back to the queue'; end if;
  if has_function_privilege('authenticated', 'kenex_meta.move_to_member_queue(uuid,uuid)', 'execute') then raise exception 'FAIL 15: open privileges'; end if;
end $$;
select 'TEST_0594_OK' as result;
