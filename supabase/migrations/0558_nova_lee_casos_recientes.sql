-- 0558 (PEN-15685): Nova reads what advisors told the customer in recent cases.
-- motor_context gains `recent_cases`: up to 3 other conversations of the same contact and brand created within
-- setting ai_recent_cases_days (default 15) that have public advisor messages, trimmed and size-bounded.
-- Same brand only: promises of another brand's team are not Nova's to build on, and brands do not share customer talk.
-- Starts from the live definition of motor_context (built in 0458).

insert into public.settings (key, value, updated_at) values ('ai_recent_cases_days', to_jsonb(15), now())
  on conflict (key) do nothing;

create or replace function public.motor_recent_cases(p_conversation_id uuid, p_contact_id uuid, p_country text, p_brand text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $fn$
declare
  v_days int;
  v_out jsonb;
begin
  if p_contact_id is null then return '[]'::jsonb; end if;
  select case when jsonb_typeof(s.value) = 'number' then (s.value #>> '{}')::numeric::int end
    into v_days from public.settings s where s.key = 'ai_recent_cases_days';
  v_days := least(greatest(coalesce(v_days, 15), 0), 90);
  if v_days = 0 then return '[]'::jsonb; end if;

  with cases as (
    select cv.id, cv.number, cv.created_at, cv.intent, cv.vertical, cv.status,
           row_number() over (order by cv.created_at desc) as rk
      from public.conversations cv
     where cv.contact_id = p_contact_id and cv.id <> p_conversation_id
       and cv.country = p_country and cv.brand is not distinct from p_brand
       and cv.created_at > now() - make_interval(days => v_days)
       and exists (select 1 from public.messages m
                    where m.conversation_id = cv.id and m.author_type = 'user' and not m.is_private
                      and m.kind not in ('note','event') and nullif(btrim(m.body), '') is not null)
     order by cv.created_at desc limit 3
  ), msgs as (
    select c.id as conv_id, c.rk, m.created_at, left(btrim(m.body), 300) as body,
           sum(length(left(btrim(m.body), 300))) over (order by c.rk, m.created_at desc, m.id desc) as cum
      from cases c
      join lateral (select mm.id, mm.created_at, mm.body from public.messages mm
                     where mm.conversation_id = c.id and mm.author_type = 'user' and not mm.is_private
                       and mm.kind not in ('note','event') and nullif(btrim(mm.body), '') is not null
                     order by mm.created_at desc, mm.id desc limit 6) m on true
  )
  select coalesce(jsonb_agg(jsonb_build_object('number', c.number, 'created_at', c.created_at, 'intent', c.intent,
           'vertical', c.vertical, 'status', c.status,
           'advisor_messages', (select jsonb_agg(jsonb_build_object('at', x.created_at, 'text', x.body) order by x.created_at)
                                  from msgs x where x.conv_id = c.id and x.cum <= 2500))
         order by c.created_at desc), '[]'::jsonb)
    into v_out
    from cases c
   where exists (select 1 from msgs x where x.conv_id = c.id and x.cum <= 2500);
  return v_out;
end $fn$;

revoke all on function public.motor_recent_cases(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.motor_recent_cases(uuid, uuid, text, text) to service_role;

CREATE OR REPLACE FUNCTION public.motor_context(p_conversation_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $fn$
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
       'status', c.status, 'handled_by', c.handled_by, 'ai_paused', c.ai_paused, 'human_replied_at', c.human_replied_at, 'vertical', c.vertical, 'intent', c.intent,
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
end $fn$;

revoke all on function public.motor_context(uuid) from public, anon, authenticated;
grant execute on function public.motor_context(uuid) to service_role;
