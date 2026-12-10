-- 0543 · Why WhatsApp did not deliver a message (Kenex, 10-dic-2026, PEN-15652: «No me deja contactarla, ni idea»).
-- Advisors sent marketing templates to reopen a case and saw only «No entregado». Meta's reason (e.g. 131049 marketing
-- limit per customer, 130472 number in a Meta experiment) came in the status webhook but was only kept for campaigns.
--   · motor_message_delivery_error: meta-webhook stores {code, title, details} in messages.payload.delivery_error
--     (service_role only; the inbox explains it in plain words, web/lib/whatsappErrors.ts).
--   · Backfill: failed messages of the last 7 days take their reason from the raw webhook (only when missing).
begin;

create or replace function public.motor_message_delivery_error(p_wamid text, p_since timestamptz, p_error jsonb)
returns void
language sql
security invoker
set search_path to ''
as $$
  update public.messages
     set payload = coalesce(payload, '{}'::jsonb) || jsonb_build_object('delivery_error', p_error)
   where external_id = p_wamid
     and created_at >= p_since;
$$;

revoke all on function public.motor_message_delivery_error(text, timestamptz, jsonb) from public, anon, authenticated;
grant execute on function public.motor_message_delivery_error(text, timestamptz, jsonb) to service_role;

with failed as (
  select distinct on (s->>'id')
         s->>'id' as wamid,
         jsonb_build_object(
           'code', (s->'errors'->0->>'code')::int,
           'title', coalesce(s->'errors'->0->>'title', s->'errors'->0->>'message'),
           'details', s->'errors'->0->'error_data'->>'details') as err
    from kenex_motor.webhook_events e,
         lateral jsonb_array_elements(e.body->'entry') en,
         lateral jsonb_array_elements(en->'changes') ch,
         lateral jsonb_array_elements(ch->'value'->'statuses') s
   where e.created_at > now() - interval '7 days'
     and s->>'status' = 'failed'
     and s->'errors'->0 is not null
   order by s->>'id', e.created_at desc
)
update public.messages m
   set payload = coalesce(m.payload, '{}'::jsonb) || jsonb_build_object('delivery_error', f.err)
  from failed f
 where m.external_id = f.wamid
   and m.delivery_status = 'failed'
   and m.created_at > now() - interval '8 days'
   and not (coalesce(m.payload, '{}'::jsonb) ? 'delivery_error');

commit;
