-- Test of 0604 (PEN-15838). Inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0604_embudos_garantias_retail_y_mayor_test.sql [supabase/migrations/0603_….sql supabase/migrations/0604_….sql]
-- Uses the real team by scope (never by name) with webchat conversations, so nothing is queued for WhatsApp.
do $$
declare
  v_g uuid := (select id from public.queues where country = 'VE' and vertical = 'garantias' and active);
  v_m uuid := (select id from public.queues where country = 'VE' and vertical = 'garantias_mayor' and active);
  v_inbox uuid := (select id from public.inboxes where country = 'VE' and brand = 'cubitt' order by (ai_mode = 'live') desc limit 1);
  v_retail uuid; v_whole uuid; v_c uuid[]; v_ct uuid; c public.conversations; r jsonb; i int; v uuid; n int;
  v_ho jsonb := '{"run":{"outcome":"handoff","vertical":"garantias"},"handoff":{"reason":"garantia_reclamo","summary":"ZZT"},"vertical":"garantias","intent":"garantia.reclamo","stage":{"vertical":"garantias","key":"collecting_data"}}';
begin
  if v_g is null or v_m is null then raise exception 'SETUP: queues % %', v_g, v_m; end if;
  -- same stages in both funnels
  if (select array_agg(s.key || s.name || s.kind order by s.position) from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id where p.country = 'VE' and p.vertical = 'garantias' and s.active)
     is distinct from (select array_agg(s.key || s.name || s.kind order by s.position) from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id where p.country = 'VE' and p.vertical = 'garantias_mayor' and s.active) then
    raise exception 'FAIL 1: stages differ'; end if;

  select qm.user_id into v_retail from public.queue_members qm join public.memberships m on m.user_id = qm.user_id and m.active
   where qm.queue_id = v_g and qm.active and m.role = 'agent' and m.brands = array['cubitt'] and m.verticals = array['garantias'] and m.labels @> array['cashea', 'servicio'] limit 1;
  select qm.user_id into v_whole from public.queue_members qm join public.memberships m on m.user_id = qm.user_id and m.active
   where qm.queue_id = v_m and qm.active and m.verticals = array['garantias_mayor'] and m.brands = array['cubitt'] limit 1;
  if v_retail is null or v_whole is null or v_inbox is null then raise exception 'SETUP: team % % %', v_retail, v_whole, v_inbox; end if;
  if exists (select 1 from public.queue_members where queue_id = v_g and user_id = v_whole and active) then raise exception 'FAIL 2: the wholesale person still receives retail'; end if;
  if exists (select 1 from public.queue_members where queue_id = v_m and user_id = v_retail and active) then raise exception 'FAIL 3: the retail person receives wholesale'; end if;
  select count(*) into n from public.queue_members where queue_id = v_m and active and user_id <> v_whole
     and kenex_meta.member_covers_queue(user_id, 'VE', 'cubitt', 'garantias_mayor') and kenex_meta.user_scope_ok(user_id, 'VE', 'cubitt', 'garantias_mayor', array['mayor']);
  if n < 2 then raise exception 'FAIL 4: % backups for Cubitt, expected 2', n; end if;

  -- everybody in both queues is online and free
  insert into public.user_presence (user_id, status, last_seen_at) select distinct user_id, 'online', now() from public.queue_members where queue_id in (v_g, v_m) and active
  on conflict (user_id) do update set status = 'online', last_seen_at = now();
  delete from public.shifts where user_id in (select user_id from public.queue_members where queue_id in (v_g, v_m) and active);
  delete from public.absences where user_id in (select user_id from public.queue_members where queue_id in (v_g, v_m) and active);
  delete from public.advisor_idle_marks where user_id in (select user_id from public.queue_members where queue_id in (v_g, v_m) and active);
  update public.memberships set max_concurrent = 500 where user_id in (select user_id from public.queue_members where queue_id in (v_g, v_m) and active);
  perform set_config('request.jwt.claims', '', true);
  for i in 1..9 loop
    insert into public.contacts (country, name) values ('VE', 'ZZT ' || i) returning id into v_ct;
    insert into public.conversations (country, brand, inbox_id, contact_id, channel_kind, handled_by) values ('VE', 'cubitt', v_inbox, v_ct, 'webchat', 'ai') returning id into v;
    v_c := v_c || v;
  end loop;

  -- wholesale → its funnel, queue, stage, label and person; every time, also when the others are next in turn
  update public.queue_members set last_assigned_at = case when user_id = v_whole then now() else '2020-01-01' end where queue_id = v_m;
  for i in 1..2 loop
    r := public.motor_save_turn(v_ho || jsonb_build_object('conversation_id', v_c[i], 'wholesale', true));
    select * into c from public.conversations where id = v_c[i];
    if (r->>'assigned_to')::uuid is distinct from v_whole then raise exception 'FAIL 5.%: went to %', i, r->>'assigned_to'; end if;
    if c.vertical <> 'garantias_mayor' or c.queue_id <> v_m or not ('mayor' = any (c.labels)) then raise exception 'FAIL 6: % % %', c.vertical, c.queue_id, c.labels; end if;
    if (select p.vertical || ':' || s.key from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id where s.id = c.stage_id) is distinct from 'garantias_mayor:collecting_data' then raise exception 'FAIL 7: stage of another funnel'; end if;
  end loop;
  -- for Nova it is the warranty topic, and her next turn does not take it out of the funnel
  if public.motor_context(v_c[1])->'conversation'->>'vertical' <> 'garantias' then raise exception 'FAIL 8: context'; end if;
  update public.conversations set handled_by = 'ai', assignee_user_id = null, labels = '{}' where id = v_c[1];
  perform public.motor_save_turn((v_ho - 'handoff') || jsonb_build_object('conversation_id', v_c[1], 'run', '{"outcome":"answered"}'::jsonb));
  if (select vertical from public.conversations where id = v_c[1]) <> 'garantias_mayor' then raise exception 'FAIL 9: Nova took it back to retail'; end if;

  -- retail → retail, without label
  r := public.motor_save_turn(v_ho || jsonb_build_object('conversation_id', v_c[3]));
  select * into c from public.conversations where id = v_c[3];
  if c.vertical <> 'garantias' or c.queue_id <> v_g or cardinality(coalesce(c.labels, '{}')) > 0 or c.assignee_user_id = v_whole or c.assignee_user_id is null then raise exception 'FAIL 10: retail % % % %', c.vertical, c.queue_id, c.labels, c.assignee_user_id; end if;

  -- without the wholesale person, a backup takes it and never the retail one
  update public.user_presence set status = 'offline' where user_id = v_whole;
  for i in 4..6 loop
    r := public.motor_save_turn(v_ho || jsonb_build_object('conversation_id', v_c[i], 'wholesale', true));
    if r->>'assigned_to' is null or (r->>'assigned_to')::uuid in (v_whole, v_retail) then raise exception 'FAIL 11: backup %', r->>'assigned_to'; end if;
  end loop;
  update public.user_presence set status = 'online' where user_id = v_whole;

  -- label put by hand on a chat still classified as retail; and what a person chose stays
  update public.conversations set vertical = 'garantias', queue_id = v_g, handled_by = 'human', labels = array['mayor'] where id = v_c[7];
  v := public.assign_conversation(v_c[7], 'new');
  if v is distinct from v_whole or (select queue_id from public.conversations where id = v_c[7]) <> v_m then raise exception 'FAIL 12: labelled chat'; end if;
  -- the same while it waits in the queue: the sweep moves it
  update public.conversations set vertical = 'garantias', queue_id = v_g, stage_actor = null, handled_by = 'human', assignee_user_id = null, labels = array['mayor'] where id = v_c[9];
  perform kenex_meta.assign_queued_sweep();
  if (select queue_id = v_m and assignee_user_id = v_whole from public.conversations where id = v_c[9]) is not true then raise exception 'FAIL 23: labelled while waiting'; end if;
  perform public.move_stage(v_c[7], 'request', 'user', null, 'garantias');
  if (select queue_id from public.conversations where id = v_c[7]) <> v_g then raise exception 'FAIL 13: moved by hand, wrong queue'; end if;
  update public.conversations set handled_by = 'ai', assignee_user_id = null where id = v_c[7];
  perform public.motor_save_turn(v_ho || jsonb_build_object('conversation_id', v_c[7]));
  if (select vertical || (queue_id = v_g)::text from public.conversations where id = v_c[7]) <> 'garantiastrue' then raise exception 'FAIL 14: Nova undid what a person chose'; end if;

  -- passed by hand between the two people: it changes funnel and queue
  perform public.reassign_conversation(v_c[3], v_whole);
  if (select vertical || (queue_id = v_m)::text from public.conversations where id = v_c[3]) <> 'garantias_mayortrue' then raise exception 'FAIL 15: passed to wholesale'; end if;
  perform public.reassign_conversation(v_c[3], v_retail);
  if (select vertical || (queue_id = v_g)::text from public.conversations where id = v_c[3]) <> 'garantiastrue' then raise exception 'FAIL 16: passed to retail'; end if;

  -- an order question of a wholesale customer still goes to Pedidos
  perform public.motor_save_turn(v_ho || jsonb_build_object('conversation_id', v_c[8], 'vertical', 'pedidos', 'intent', 'pedido.factura', 'stage', null, 'wholesale', false));
  if (select vertical from public.conversations where id = v_c[8]) <> 'pedidos' then raise exception 'FAIL 17: order question'; end if;

  -- it closes with its own closing stages, and the wholesale person sees it while waiting without assignee
  perform public.close_conversation(v_c[2], 'closed_approved', null, true);
  if (select status from public.conversations where id = v_c[2]) <> 'resolved' then raise exception 'FAIL 18: close'; end if;
  update public.conversations set vertical = 'garantias_mayor', queue_id = v_m, handled_by = 'human', assignee_user_id = null where id = v_c[9];
  perform set_config('request.jwt.claims', json_build_object('sub', v_whole, 'role', 'authenticated')::text, true);
  if not app.can_see_conversation(v_c[9]) then raise exception 'FAIL 19: the wholesale person does not see it'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_retail, 'role', 'authenticated')::text, true);
  if app.can_see_conversation(v_c[9]) then raise exception 'FAIL 20: the retail person sees it'; end if;
  perform set_config('request.jwt.claims', '', true);
  if not (app.analytics_build('VE', null, null, current_date - 1, current_date)->'service') @> '[{"vertical":"garantias_mayor"}]' then raise exception 'FAIL 21: analytics'; end if;
  if has_function_privilege('authenticated', 'kenex_meta.warranty_funnel(public.conversations,boolean)', 'execute') or has_function_privilege('anon', 'kenex_meta.only_attends_funnel(uuid,text,text)', 'execute') then raise exception 'FAIL 22: open privileges'; end if;
end $$;
select 'TEST_0604_OK' as result;
