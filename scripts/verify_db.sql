do $$
declare
  v_agent uuid; v_admin uuid; v_q_cubitt uuid; v_q_gar uuid; v_inbox uuid;
  k1 uuid; k2 uuid; k3 uuid;
  c1 uuid; c2 uuid; c3 uuid; c4 uuid; c5 uuid; c6 uuid;
  res jsonb := '{}'; tmp jsonb; v uuid; n int; t text;
  v_doc uuid; v_sec uuid; v_conn uuid;
begin
  select id into v_agent from auth.users where email = 'asesor.ve@kenex.test';
  select id into v_admin from auth.users where email = 'admin@kenex.test';
  select id into v_q_cubitt from public.queues where country='VE' and name = 'VE · Cubitt · Ventas';
  select id into v_q_gar from public.queues where country='VE' and name = 'VE · Garantías retail';
  select i.id into v_inbox from public.inboxes i join public.channel_accounts ca on ca.id=i.channel_account_id
   where ca.country='VE' and ca.brand='cubitt' and ca.kind='webchat';

  insert into public.contacts (country, name, phone_e164, email) values ('VE','María Pérez','+584246000001','maria@example.test') returning id into k1;
  insert into public.contacts (country, name, phone_e164) values ('VE','José Gómez','+584141234567') returning id into k2;
  insert into public.contacts (country, name, phone_e164) values ('VE','Ana Ruiz','+584121112233') returning id into k3;

  insert into public.conversations (country, brand, inbox_id, contact_id, channel_kind, queue_id, assignee_user_id, handled_by, order_refs)
    values ('VE','cubitt',v_inbox,k1,'webchat',v_q_cubitt,v_agent,'human','{SCU12345}') returning id into c1;
  insert into public.conversations (country, brand, inbox_id, contact_id, channel_kind, queue_id, assignee_user_id, handled_by)
    values ('VE','cubitt',v_inbox,k2,'webchat',v_q_cubitt,v_admin,'human') returning id into c2;
  insert into public.conversations (country, brand, inbox_id, contact_id, channel_kind, queue_id)
    values ('VE','cubitt',v_inbox,k3,'webchat',v_q_cubitt) returning id into c3;
  insert into public.conversations (country, brand, inbox_id, contact_id, channel_kind, queue_id, vertical)
    values ('VE','cubitt',v_inbox,k2,'webchat',v_q_gar,'garantias') returning id into c4;

  -- 1) message insert updates conversation
  insert into public.messages (conversation_id, country, direction, author_type, kind, body)
    values (c1,'VE','in','contact','text','Hola, quiero saber el precio del reloj y cuánto dura la garantía');
  insert into public.messages (conversation_id, country, direction, author_type, kind, body)
    values (c1,'VE','out','ai','text','¡Hola María! Con gusto te ayudo.');
  insert into public.messages (conversation_id, country, direction, author_type, kind, body)
    values (c2,'VE','in','contact','text','Mensaje privado de José sobre garantía');
  select jsonb_build_object('last_message_at_set', last_message_at is not null, 'last_inbound_at_set', last_inbound_at is not null,
                            'first_reply_at_set', first_reply_at is not null)
    into tmp from public.conversations where id = c1;
  res := res || jsonb_build_object('message_trigger', tmp);

  -- 2) RLS as the agent
  perform set_config('request.jwt.claims', json_build_object('sub', v_agent, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select jsonb_build_object(
    'visible_test_conversations', (select count(*) from public.conversations where id in (c1,c2,c3,c4)),
    'sees_c1_own', exists(select 1 from public.conversations where id=c1),
    'sees_c2_other_agent', exists(select 1 from public.conversations where id=c2),
    'sees_c3_unassigned_my_queue', exists(select 1 from public.conversations where id=c3),
    'sees_c4_other_queue', exists(select 1 from public.conversations where id=c4),
    'messages_visible', (select count(*) from public.messages where conversation_id in (c1,c2)),
    'messages_of_c2_visible', (select count(*) from public.messages where conversation_id = c2),
    'contacts_visible', (select coalesce(jsonb_agg(name order by name), '[]') from public.contacts where id in (k1,k2,k3)),
    'profiles_visible', (select count(*) from public.profiles),
    'campaigns_visible', (select count(*) from public.campaigns),
    'search_phone_0424', (select jsonb_array_length(public.search('0424-600.00.01')->'contacts')),
    'search_phone_plus58', (select jsonb_array_length(public.search('+58 424 6000001')->'contacts')),
    'search_name_no_accents', (select public.search('maria perez')->'contacts'->0->>'name'),
    'search_order_code', (select public.search('scu-12345')->'conversations'->0->>'matched_by'),
    'search_msg_no_accent', (select public.search('garantia')->'messages'),
    'search_other_agent_contact', (select jsonb_array_length(public.search('jose gomez')->'contacts')),
    'escalation_is_platform_admin', (select app.is_platform_admin()),
    'role_in_VE', (select app.role_in('VE'))
  ) into tmp;
  res := res || jsonb_build_object('rls_agent', tmp);
  begin
    update public.profiles set is_platform_admin = true where id = v_agent;
    res := res || jsonb_build_object('self_escalation_blocked', false);
  exception when insufficient_privilege then
    res := res || jsonb_build_object('self_escalation_blocked', true);
  end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);

  -- 3) assignment
  insert into public.user_presence (user_id, status, last_seen_at) values (v_agent,'online',now())
    on conflict (user_id) do update set status='online', last_seen_at=now();
  insert into public.shifts (user_id, weekday, start_time, end_time)
    select v_agent, d, '00:00', '23:59:59' from generate_series(0,6) d;
  select jsonb_agg(to_jsonb(x)) into tmp from public.next_eligible(v_q_cubitt, 3) x;
  res := res || jsonb_build_object('next_eligible_cubitt', tmp);
  v := public.assign_conversation(c3);
  res := res || jsonb_build_object('assign_c3_to_agent', v = v_agent,
     'assign_c3_event', (select jsonb_build_object('reason',reason,'result',result,'eligible',eligible_count) from public.assignment_events where conversation_id=c3 order by created_at desc limit 1),
     'c3_handled_by', (select handled_by from public.conversations where id=c3));
  v := public.assign_conversation(c4);
  res := res || jsonb_build_object('assign_c4_no_members', coalesce(v::text,'null'),
     'assign_c4_event', (select jsonb_build_object('reason',reason,'result',result,'eligible',eligible_count) from public.assignment_events where conversation_id=c4 order by created_at desc limit 1));
  insert into public.conversations (country, brand, inbox_id, contact_id, channel_kind, vertical)
    values ('VE','cubitt',v_inbox,k1,'webchat','ventas') returning id into c5;
  v := public.assign_conversation(c5);
  res := res || jsonb_build_object('assign_c5_returning', (select jsonb_build_object('user_is_agent', user_id = v_agent,'reason',reason,'result',result,'queue_is_cubitt', queue_id = v_q_cubitt) from public.assignment_events where conversation_id=c5 order by created_at desc limit 1));
  insert into public.absences (user_id, starts_at, ends_at, reason) values (v_agent, now() - interval '1 hour', now() + interval '1 day', 'test');
  insert into public.conversations (country, brand, inbox_id, contact_id, channel_kind, vertical)
    values ('VE','cubitt',v_inbox,k3,'webchat','ventas') returning id into c6;
  v := public.assign_conversation(c6);
  res := res || jsonb_build_object('assign_c6_agent_absent', coalesce(v::text,'null'),
     'assign_c6_event', (select jsonb_build_object('reason',reason,'result',result,'eligible',eligible_count) from public.assignment_events where conversation_id=c6 order by created_at desc limit 1));

  -- 4) stages
  v := public.move_stage(c1, 'advising', 'ai', 'test', 'ventas');
  v := public.move_stage(c1, 'proposal_sent', 'user', 'manual');
  v := public.move_stage(c1, 'link_sent', 'ai', 'ai tries to override user');
  select jsonb_build_object('final_stage_key', (select s.key from public.conversations c join public.pipeline_stages s on s.id=c.stage_id where c.id=c1),
                            'events', (select jsonb_agg(jsonb_build_object('from',from_key,'to',to_key,'actor',actor) order by created_at) from public.stage_events where conversation_id=c1))
    into tmp;
  res := res || jsonb_build_object('move_stage', tmp);

  -- 5) KB search + versioning
  insert into public.kb_documents (country, brand, vertical, slug, title, status)
    values (null,'cubitt','garantias','zz-test-garantia','Garantía Cubitt (test)','published') returning id into v_doc;
  insert into public.kb_sections (document_id, position, heading, body_md, tags, status)
    values (v_doc, 1, 'Garantía de relojes', 'La garantía cubre 12 meses por defectos de fábrica. Se necesita la factura.', '{garantia,reloj}', 'published')
    returning id into v_sec;
  update public.kb_sections set body_md = body_md || ' Aplica en tiendas físicas y online.', change_note = 'test edit' where id = v_sec;
  select jsonb_build_object(
    'q_sin_tilde', (select count(*) from public.kb_search('VE','cubitt','cuanto dura la garantia', null, 6)),
    'q_con_tilde', (select count(*) from public.kb_search('VE','cubitt','¿Cuánto dura la garantía?', null, 6)),
    'q_casio_brand_filtered', (select count(*) from public.kb_search('VE','casio','garantia', null, 6)),
    'top_rank', (select rank from public.kb_search('VE','cubitt','garantia factura', 'garantias', 1)),
    'version_now', (select version from public.kb_sections where id = v_sec),
    'versions_archived', (select count(*) from public.kb_section_versions where section_id = v_sec))
    into tmp;
  res := res || jsonb_build_object('kb', tmp);

  -- 6) product search (as admin JWT)
  select id into v_conn from public.commerce_connections where country='VE' and kind='shopify' and brand='casio';
  insert into public.catalog_products (connection_id, country, brand, product_gid, handle, title, vendor, family_code, status)
    values (v_conn,'VE','casio','gid://test/1','ga-2100-1a1','Reloj G-Shock GA-2100-1A1 Analógico Digital','G-Shock','GA-2100','ACTIVE');
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select jsonb_build_object(
    'ga2100', (select public.search('ga2100')->'products'->0->>'title'),
    'analogico_sin_tilde', (select jsonb_array_length(public.search('analogico')->'products')),
    'admin_sees_jose', (select jsonb_array_length(public.search('José')->'contacts')),
    'admin_is_platform_admin', (select app.is_platform_admin()),
    'conv_by_number', (select public.search('#' || (select number from public.conversations where id=c2))->'conversations'->0->>'matched_by'))
    into tmp;
  execute 'reset role';
  res := res || jsonb_build_object('search_admin', tmp);


  -- 7) agent write/permission checks
  perform set_config('request.jwt.claims', json_build_object('sub', v_agent, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin
    insert into public.messages (conversation_id, country, direction, author_type, author_id, kind, body, is_private)
      values (c1,'VE','out','user',v_agent,'note','nota interna', true);
    res := res || jsonb_build_object('agent_note_on_own_conv', 'ok');
  exception when others then res := res || jsonb_build_object('agent_note_on_own_conv', sqlerrm); end;
  begin
    insert into public.messages (conversation_id, country, direction, author_type, author_id, kind, body)
      values (c2,'VE','out','user',v_agent,'text','intruso');
    res := res || jsonb_build_object('agent_msg_on_other_conv', 'ALLOWED (bad)');
  exception when others then res := res || jsonb_build_object('agent_msg_on_other_conv', 'blocked: ' || sqlstate); end;
  begin
    perform public.assign_conversation(c2);
    res := res || jsonb_build_object('agent_calls_assign', 'ALLOWED (bad)');
  exception when others then res := res || jsonb_build_object('agent_calls_assign', 'blocked: ' || sqlstate); end;
  begin
    perform public.move_stage(c2, 'won', 'ai', 'x', 'ventas');
    res := res || jsonb_build_object('agent_move_stage_other_conv', 'ALLOWED (bad)');
  exception when others then res := res || jsonb_build_object('agent_move_stage_other_conv', 'blocked: ' || sqlstate); end;
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);

  -- 8) campaign approval rules
  declare v_tpl uuid; v_camp uuid; v_ca uuid;
  begin
    select id into v_ca from public.channel_accounts where country='VE' and brand='cubitt' and kind='whatsapp';
    insert into public.wa_templates (country, brand, channel_account_id, name, category, body_text, buttons)
      values ('VE','cubitt',v_ca,'zz_test_promo','marketing','Hola {{1}}, tenemos ofertas',
              '[{"type":"quick_reply","text":"Ver ofertas"},{"type":"quick_reply","text":"No quiero promociones"},{"type":"url","text":"Tienda","url":"https://cubitt.com.ve"}]')
      returning id into v_tpl;
    begin
      insert into public.wa_templates (country, brand, channel_account_id, name, category, body_text, buttons)
        values ('VE','cubitt',v_ca,'zz_bad','marketing','x',
                '[{"type":"quick_reply","text":"a"},{"type":"url","text":"b","url":"https://x"},{"type":"quick_reply","text":"c"}]');
      res := res || jsonb_build_object('template_bad_button_grouping', 'ALLOWED (bad)');
    exception when check_violation then res := res || jsonb_build_object('template_bad_button_grouping', 'rejected'); end;
    insert into public.campaigns (country, brand, channel_account_id, template_id, name, created_by, status)
      values ('VE','cubitt',v_ca,v_tpl,'zz test',v_admin,'pending_approval') returning id into v_camp;
    begin
      update public.campaigns set approved_by = v_admin, status = 'approved' where id = v_camp;
      res := res || jsonb_build_object('creator_self_approval', 'ALLOWED (bad)');
    exception when check_violation then res := res || jsonb_build_object('creator_self_approval', 'rejected'); end;
    begin
      update public.campaigns set approved_by = v_agent, status = 'approved' where id = v_camp;
      res := res || jsonb_build_object('agent_approval', 'ALLOWED (bad)');
    exception when insufficient_privilege then res := res || jsonb_build_object('agent_approval', 'rejected'); end;
    begin
      update public.campaigns set status = 'scheduled' where id = v_camp;
      res := res || jsonb_build_object('schedule_without_approval', 'ALLOWED (bad)');
    exception when check_violation then res := res || jsonb_build_object('schedule_without_approval', 'rejected'); end;
    begin
      insert into public.audiences (country, name, mandatory_exclusions) values ('VE','zz', array['opted_out']);
      res := res || jsonb_build_object('audience_drop_mandatory_exclusions', 'ALLOWED (bad)');
    exception when check_violation then res := res || jsonb_build_object('audience_drop_mandatory_exclusions', 'rejected'); end;
  end;

  -- 9) capacity: agent max_concurrent = 1 -> next assignment queues
  delete from public.absences where user_id = v_agent;
  update public.memberships set max_concurrent = 1 where user_id = v_agent and country = 'VE';
  v := public.assign_conversation(c6);
  res := res || jsonb_build_object('assign_when_at_capacity', coalesce(v::text,'null'),
     'open_load_agent', (select count(*) from public.conversations where assignee_user_id=v_agent and status in ('open','pending')));

  raise exception 'VERIFY_RESULT %', res::text;
end $$;
