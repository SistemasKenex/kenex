-- «Tu caso ya lo tiene …» was sent even when the customer's last message was over 24 h old, and WhatsApp rejects free text
-- then (131047): on 26-dic, after the holiday, 65 customers never got it and nobody knew. Outside the window the notice is
-- not sent; the advisor gets an internal note saying that the customer has to be written with a template.
-- The note carries the same payload type, so it counts as the one notice of the handoff. Safe to run twice.
create or replace function kenex_meta.notify_assignment()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_name text;
  v_ai_mode text;
  v_body text;
  v_mid uuid;
  v_mat timestamptz;
  v_payload jsonb;
begin
  if new.handled_by is distinct from 'human' or new.human_replied_at is not null
     or new.status not in ('open', 'pending') or new.channel_kind not in ('whatsapp', 'instagram', 'webchat') then
    return null;
  end if;
  select i.ai_mode into v_ai_mode from public.inboxes i where i.id = new.inbox_id;
  if v_ai_mode in ('shadow', 'off') then return null; end if;
  select nullif(split_part(btrim(p.full_name), ' ', 1), '') into v_name from public.profiles p where p.id = new.assignee_user_id;
  if v_name is null then return null; end if;
  -- ONE notice per handoff: later reassignments (SLA, idle release, rebalance, manual) do not announce again
  if exists (select 1 from public.messages m
              where m.conversation_id = new.id and m.payload->>'type' = 'assignment_notice'
                and m.created_at >= coalesce((select max(h.created_at) from public.handoffs h where h.conversation_id = new.id),
                                             '-infinity'::timestamptz)) then
    return null;
  end if;
  v_payload := jsonb_build_object('type', 'assignment_notice', 'user_id', new.assignee_user_id);
  -- 0610: outside the 24 h window (or if the customer never wrote) Meta rejects the text. One minute of margin for the outbox.
  if new.channel_kind in ('whatsapp', 'instagram')
     and coalesce(new.window_expires_at, '-infinity'::timestamptz) <= now() + interval '1 minute' then
    insert into public.messages (conversation_id, country, direction, author_type, kind, body, payload, is_private, created_at)
    values (new.id, new.country, 'out', 'system', 'event',
            case when new.channel_kind = 'whatsapp'
              then 'Pasaron más de 24 horas desde el último mensaje del cliente: no se le avisó que ya tiene asesor. Para escribirle usa «Enviar plantilla».'
              else 'Pasaron más de 24 horas desde el último mensaje del cliente: no se le avisó que ya tiene asesor. En Instagram solo se le puede escribir cuando vuelva a escribir.' end,
            v_payload || '{"skipped": "window_closed"}'::jsonb, true, clock_timestamp());
    return null;
  end if;
  v_body := 'Tu caso ya lo tiene ' || v_name || '; te escribirá por aquí.';
  insert into public.messages (conversation_id, country, direction, author_type, kind, body, payload, is_private, delivery_status, created_at)
  values (new.id, new.country, 'out', 'ai', 'text', v_body, v_payload, false,
          case when new.channel_kind = 'webchat' then 'delivered' else 'pending' end, clock_timestamp())
  returning id, created_at into v_mid, v_mat;
  if new.channel_kind in ('whatsapp', 'instagram') then
    insert into kenex_motor.outbox (conversation_id, message_id, message_created_at, channel_kind, payload)
    values (new.id, v_mid, v_mat, new.channel_kind, jsonb_build_object('kind', 'text', 'body', v_body, 'payload', v_payload));
  end if;
  return null;
exception when others then
  raise warning 'notify_assignment failed for %: %', new.id, sqlerrm;
  return null;
end $function$;
