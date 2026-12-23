-- One-off (PEN-15885, 23-dic-2026): puts in the inbox the stored WhatsApp messages of customers who hide their number, which
-- the webhook could not process before 0607. Needs 0607. Safe to run again: it only takes unprocessed events and
-- kenex_motor.inbound_events rejects a repeated message.
-- Nothing is sent to the customers: messages keep their real date (so the 24 h window is the real one), the conversation is
-- for a person with Nova paused, the private note doubles as the «assignment_notice» mark (notify_assignment does not write
-- «Tu caso ya lo tiene…» when one exists) and the survey is recorded as skipped.
-- customers of those messages who also wrote with the number visible (one pass, before writing anything)
create temp table _shown as
with ev as materialized (select w.processed_at, w.error, w.body from kenex_motor.webhook_events w),
hid as (select distinct m->>'from_user_id' uid from ev, jsonb_path_query(ev.body, '$.entry[*].changes[*].value.messages[*]') m
         where ev.processed_at is null and coalesce(m->>'from', '') = '')
select distinct h.uid, m->>'from' phone from ev, jsonb_path_query(ev.body, '$.entry[*].changes[*].value.messages[*]') m join hid h on h.uid = m->>'from_user_id'
 where m->>'from' ~ '^[0-9]+$';

do $$
declare
  e record; v_ident public.contact_identities; v_inbox public.inboxes; v_conv uuid; v_msg uuid; v_at timestamptz; v_name text;
  v_new uuid[] := '{}'; v_old uuid[] := '{}'; v_media jsonb; v_kind text; v_id uuid;
begin
  for e in
    select w.id event_id, ch->'value' val, m, m->>'from_user_id' uid, a.id account_id, ch->'value'->'metadata'->>'phone_number_id' pnid
      from kenex_motor.webhook_events w, jsonb_array_elements(w.body->'entry') en, jsonb_array_elements(en->'changes') ch,
           jsonb_array_elements(ch->'value'->'messages') m, public.channel_accounts a
     where w.processed_at is null and w.error like 'contact insert:%contacts_phone_e164_check%' and coalesce(m->>'from', '') = ''
       and m->>'from_user_id' ~ '^[A-Z]{2}\.' and m->>'type' in ('text', 'image')
       and a.kind = 'whatsapp' and a.external_id = ch->'value'->'metadata'->>'phone_number_id'
     order by (m->>'timestamp')::bigint, w.created_at
  loop
    v_at := to_timestamp((e.m->>'timestamp')::bigint);
    select * into strict v_inbox from public.inboxes where channel_account_id = e.account_id and active;
    select * into v_ident from public.contact_identities
     where channel_account_id = e.account_id and (wa_user_id = e.uid or external_id = e.uid)
     order by (external_id ~ '^\d+$') desc limit 1;
    if v_ident.id is null then
      -- the same person wrote later with the number visible: that contact
      select ci.* into v_ident from _shown s join public.contact_identities ci on ci.channel_account_id = e.account_id and ci.external_id = s.phone
       where s.uid = e.uid limit 1;
      if v_ident.id is not null then
        update public.contact_identities set wa_user_id = e.uid where id = v_ident.id;
      else
        select coalesce(nullif(c->'profile'->>'name', '') || coalesce(' (@' || nullif(c->'profile'->>'username', '') || ')', ''), '@' || nullif(c->'profile'->>'username', ''))
          into v_name from jsonb_array_elements(e.val->'contacts') c where c->>'user_id' = e.uid limit 1;
        insert into public.contacts (country, name, attrs) values (v_inbox.country, v_name, '{"source": "whatsapp"}') returning id into v_id;
        insert into public.contact_identities (contact_id, channel_account_id, external_id, wa_user_id, verified_level)
        values (v_id, e.account_id, e.uid, e.uid, 0) returning * into v_ident;
      end if;
    end if;

    select id into v_conv from public.conversations
     where contact_id = v_ident.contact_id and inbox_id = v_inbox.id order by (status <> 'resolved') desc, created_at desc limit 1;
    if v_conv is null then
      insert into public.conversations (country, brand, inbox_id, contact_id, channel_kind, handled_by, ai_paused, created_at)
      values (v_inbox.country, v_inbox.brand, v_inbox.id, v_ident.contact_id, 'whatsapp', 'human', true, v_at) returning id into v_conv;
      v_new := v_new || v_conv;
    elsif not v_conv = any (v_new || v_old) then
      v_old := v_old || v_conv;
    end if;

    v_kind := e.m->>'type';
    v_media := e.m->v_kind;
    v_msg := null;
    insert into kenex_motor.inbound_events (source, external_key, conversation_id) values ('wa:' || e.pnid, e.m->>'id', v_conv) on conflict do nothing;
    if found then
      insert into public.messages (conversation_id, country, direction, author_type, kind, body, payload, external_id, created_at)
      values (v_conv, v_inbox.country, 'in', 'contact', v_kind, case when v_kind = 'text' then left(e.m->'text'->>'body', 4000) else v_media->>'caption' end,
              jsonb_build_object('wa_type', v_kind, 'media_id', case when v_kind = 'image' then v_media->>'id' end,
                                 'mime', case when v_kind = 'image' then v_media->>'mime_type' end, 'recovered', true)
              || case when e.m->'context'->>'id' is not null then jsonb_build_object('reply_to', public.motor_reply_ref(v_conv, e.m->'context'->>'id')) else '{}' end,
              e.m->>'id', v_at)
      returning id into v_msg;
      update kenex_motor.inbound_events set message_id = v_msg where source = 'wa:' || e.pnid and external_key = e.m->>'id';
    end if;
    update kenex_motor.webhook_events set processed_at = now(), error = null where id = e.event_id;
  end loop;

  -- about an order already placed: Pedidos, not the brand's sales queue
  update public.conversations c set vertical = 'pedidos',
         stage_id = (select s.id from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id
                      where p.country = c.country and p.vertical = 'pedidos' and s.kind = 'open' and s.active order by s.position limit 1)
   where c.id = any (v_new) and exists (select 1 from public.messages m where m.conversation_id = c.id and m.body ~* 'cancelaron la orden');

  insert into public.messages (conversation_id, country, direction, author_type, kind, is_private, body, payload)
  select c.id, c.country, 'out', 'system', 'event', true,
         'Mensajes recuperados: el cliente escribió por WhatsApp sin mostrar su número y no habían entrado a la bandeja. No se le ha respondido nada automático.',
         '{"type": "assignment_notice", "recovered": true}'
    from public.conversations c where c.id = any (v_new);
  insert into public.csat_surveys (conversation_id, country, brand, channel_kind, contact_id, handled_by, close_kind, status, skip_reason, due_at)
  select c.id, c.country, c.brand, c.channel_kind, c.contact_id, 'human', 'resolved', 'skipped', 'mensajes_recuperados', now()
    from public.conversations c where c.id = any (v_new);
  raise notice 'new: %, existing: %', v_new, v_old;
end $$;
