-- Test of 0612. Inside a transaction that is always rolled back:
--   scripts/sql_test.sh supabase/tests/0612_cierre_sin_responder_y_motivo_test.sql [supabase/migrations/0612_cierre_sin_responder_y_motivo.sql]
do $$
declare
  v_admin uuid := (select p.id from public.profiles p where p.active and p.is_platform_admin order by p.created_at limit 1);
  v_id uuid;
  v_other uuid;
  v_hint text;
  v_t text;
  v_n int;
  v_at timestamptz := clock_timestamp() - interval '1 hour';
  r record;
begin
  -- 1. what needs a reply and what does not
  foreach v_t in array array['gracias', 'Muchas gracias!!!', 'Ok gracias', 'okkk muchas gracias', '👍🏼', '[sticker]', 'Igualmente, feliz día', 'vale perfecto! muchas gracias', 'No gracias', 'Muchas gracias por la información. Feliz navidad', 'okissss', 'está bien'] loop
    if not kenex_meta.is_courtesy(v_t) then raise exception 'FAIL 1: «%» is a courtesy', v_t; end if;
  end loop;
  foreach v_t in array array['hola', 'buenas tardes', 'sí', 'gracias, quedo pendiente', 'gracias, ¿y el precio?', 'para cuando llega', 'malísima la atención por aquí', '10', '', 'necesito hacer mi devolución', 'ok me pueden avisar cuando estén disponibles'] loop
    if kenex_meta.is_courtesy(v_t) then raise exception 'FAIL 1: «%» needs a reply', v_t; end if;
  end loop;

  select c.id into v_id from public.conversations c
   where c.country = 'VE' and c.vertical = 'ventas' and c.status = 'resolved' and c.channel_kind = 'webchat' and c.created_at < now() - interval '2 days' and c.last_message_at < now() - interval '2 hours'
   order by c.created_at desc limit 1;
  select c.id into v_other from public.conversations c where c.country = 'VE' and c.status = 'resolved' and c.id <> v_id order by c.created_at desc limit 1;
  if v_admin is null or v_id is null then raise exception 'FAIL 0: nothing to test with'; end if;
  update public.conversations set status = 'open', resolved_at = null, handled_by = 'human',
         stage_id = (select s.id from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id where p.country = 'VE' and p.vertical = 'ventas' and s.key = 'advising')
   where id = v_id;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- 2. the advisor answered and the customer says thanks: nothing to ask
  insert into public.messages (conversation_id, country, direction, author_type, kind, body, payload, is_private, created_at) values
    (v_id, 'VE', 'out', 'user', 'text', 'Tu pedido sale hoy.', '{}', false, v_at + interval '1 s'),
    (v_id, 'VE', 'in', 'contact', 'text', 'Muchas gracias', '{}', false, v_at + interval '2 s');
  if exists (select 1 from public.close_check(array[v_id])) then raise exception 'FAIL 2: asked about a thank you'; end if;
  -- 3. a question before the thank you is still unanswered; an automatic notice is not a reply
  insert into public.messages (conversation_id, country, direction, author_type, kind, body, payload, is_private, created_at) values
    (v_id, 'VE', 'in', 'contact', 'text', '¿Y a qué hora llega?', '{}', false, v_at + interval '3 s'),
    (v_id, 'VE', 'out', 'ai', 'text', 'Tu caso ya lo tiene Ana; te escribirá por aquí.', '{"type": "assignment_notice"}', false, v_at + interval '4 s'),
    (v_id, 'VE', 'in', 'contact', 'text', 'gracias', '{}', false, v_at + interval '5 s');
  select * into r from public.close_check(array[v_id, v_id]);
  if r.n is distinct from 1 or r.body <> '¿Y a qué hora llega?' then raise exception 'FAIL 3: %', r; end if;
  -- 4. the advisor says no reply is needed: noted in private and not asked again, until the customer writes something else
  perform public.confirm_no_reply(v_id);
  if exists (select 1 from public.close_check(array[v_id])) then raise exception 'FAIL 4: asked again'; end if;
  if not exists (select 1 from public.messages m where m.conversation_id = v_id and m.is_private and m.payload ->> 'type' = 'no_reply_needed') then raise exception 'FAIL 4: not noted'; end if;
  insert into public.messages (conversation_id, country, direction, author_type, kind, body, payload, is_private, created_at) values
    (v_id, 'VE', 'in', 'contact', 'audio', null, '{}', false, clock_timestamp() + interval '6 s');
  select count(*) into v_n from public.close_check(array[v_id]);
  if v_n <> 1 then raise exception 'FAIL 4: a voice note after it was not asked'; end if;
  -- 5. «ok» to our question is an answer; the score of the survey is not a question
  insert into public.messages (conversation_id, country, direction, author_type, kind, body, payload, is_private, created_at) values
    (v_id, 'VE', 'out', 'user', 'text', '¿Te lo envío por MRW?', '{}', false, v_at + interval '2 hours 20 s'),
    (v_id, 'VE', 'in', 'contact', 'text', 'ok', '{}', false, v_at + interval '2 hours 21 s');
  if not exists (select 1 from public.close_check(array[v_id])) then raise exception 'FAIL 5: «ok» to a question'; end if;
  insert into public.messages (conversation_id, country, direction, author_type, kind, body, payload, is_private, created_at) values
    (v_id, 'VE', 'out', 'user', 'text', 'Listo, enviado.', '{}', false, v_at + interval '2 hours 30 s'),
    (v_id, 'VE', 'out', 'system', 'text', 'Del 1 al 10…', '{"type": "csat"}', false, v_at + interval '2 hours 31 s'),
    (v_id, 'VE', 'in', 'contact', 'text', '10', '{}', false, v_at + interval '2 hours 32 s');
  if exists (select 1 from public.close_check(array[v_id])) then raise exception 'FAIL 5: the survey score'; end if;
  -- 6. a closed conversation is not checked
  if exists (select 1 from public.close_check(array[v_other])) then raise exception 'FAIL 6'; end if;

  -- 7. «Perdida» needs a reason, moving and closing; «Otro: …» counts as «Otro»
  foreach v_t in array array['move', 'close'] loop
    v_hint := null;
    begin
      if v_t = 'move' then perform public.move_stage(v_id, 'lost'); else perform public.close_conversation(v_id, 'lost', null, true); end if;
    exception when others then get stacked diagnostics v_hint = pg_exception_hint;
    end;
    if v_hint is distinct from 'reason_required' then raise exception 'FAIL 7 (%): hint %', v_t, v_hint; end if;
  end loop;
  perform public.close_conversation(v_id, 'lost', 'Otro: ZZT se mudó', true);
  if exists (select 1 from public.admin_lost_reasons('VE', null, 'ventas', now() - interval '60 days', now() + interval '1 day') a where a.reason like 'Otro:%') then raise exception 'FAIL 7: «Otro: …» on its own'; end if;
  -- 8. the system is not asked for a reason; nobody without a session confirms
  perform set_config('request.jwt.claims', '', true);
  update public.conversations set status = 'open', resolved_at = null, stage_actor = 'rule',
         stage_id = (select s.id from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id where p.country = 'VE' and p.vertical = 'ventas' and s.key = 'advising') where id = v_id;
  perform public.move_stage(v_id, 'lost', 'rule');
  begin
    perform public.confirm_no_reply(v_id);
    raise exception 'FAIL 8';
  exception when insufficient_privilege then null;
  end;
end $$;
select 'TEST_0612_OK' as result;
