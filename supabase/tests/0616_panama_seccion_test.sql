-- Test 0616: Panamá abierta, completa y separada de Venezuela. Corre en una transacción que se revierte.
do $$
declare
  v_ve uuid; v_ct uuid; v_conv uuid; v_inbox uuid; v_queue uuid; r jsonb;
begin
  if not (select active from public.countries where code = 'PA') then raise exception 'FAIL 1: PA not active'; end if;
  if (select count(*) from public.pipelines where country = 'PA') <> 5
     or (select count(*) from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id where p.country = 'PA' and s.active)
     <> (select count(*) from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id where p.country = 'VE' and s.active and p.active) then
    raise exception 'FAIL 2: funnels';
  end if;
  if (select count(*) from public.inboxes i join public.channel_accounts a on a.id = i.channel_account_id join public.queues q on q.id = i.queue_id
       where i.country = 'PA' and a.country = 'PA' and q.country = 'PA' and i.brand = a.brand and q.brand = i.brand and a.kind = 'whatsapp') <> 2 then
    raise exception 'FAIL 3: inboxes';
  end if;
  if exists (select 1 from public.conversation_label_defs where country = 'PA' and key = 'cashea') then raise exception 'FAIL 4: cashea label in PA'; end if;

  if app.phone_e164('6860-5110', '507') <> '+50768605110' or app.phone_e164('+507 6860-5110', '507') <> '+50768605110'
     or app.phone_e164('50768605110', '507') <> '+50768605110' or app.phone_e164('0414-1234567') <> '+584141234567'
     or app.phone_e164('4141234567') <> '+584141234567' then
    raise exception 'FAIL 5: phones';
  end if;

  -- A Venezuela advisor sees nothing of Panama; a platform admin sees it
  select m.user_id into v_ve from public.memberships m join public.profiles p on p.id = m.user_id
   where m.country = 'VE' and m.active and p.active and m.role = 'admin' and not p.is_platform_admin
     and not exists (select 1 from public.memberships x where x.user_id = m.user_id and (x.country is null or x.country = 'PA')) limit 1;
  select id, queue_id into v_inbox, v_queue from public.inboxes where country = 'PA' and brand = 'cubitt';
  insert into public.contacts (country, name, phone_e164) values ('PA', 'TEST 616', '+50760000616') returning id into v_ct;
  insert into public.conversations (country, brand, contact_id, inbox_id, channel_kind, status)
  values ('PA', 'cubitt', v_ct, v_inbox, 'whatsapp', 'open') returning id into v_conv;
  if kenex_meta.resolve_queue(v_conv) is distinct from v_queue then raise exception 'FAIL 6: queue of another country'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_ve, 'role', 'authenticated')::text, true);
  if 'PA' = any (app.my_countries()) or app.can_see_conversation(v_conv) then raise exception 'FAIL 7: a VE admin sees PA'; end if;
  set local role authenticated;
  if exists (select 1 from public.conversations where country = 'PA') or exists (select 1 from public.contacts where country = 'PA') then
    raise exception 'FAIL 8: RLS lets a VE admin read PA';
  end if;
  reset role;

  perform set_config('request.jwt.claims', json_build_object('sub', (select id from public.profiles where is_platform_admin limit 1), 'role', 'authenticated')::text, true);
  if not app.can_see_conversation(v_conv) then raise exception 'FAIL 9: platform admin must see PA'; end if;
  r := public.update_contact(v_ct, '{"phone": "6999-0616", "doc_number": "8-123-4567"}');
  if (select phone_e164 || ' ' || doc_number || ' ' || doc_last4 from public.contacts where id = v_ct) is distinct from '+50769990616 8-123-4567 4567' then
    raise exception 'FAIL 10: PA card: %', r;
  end if;
end $$;
select 'TEST_0616_OK' as result;
