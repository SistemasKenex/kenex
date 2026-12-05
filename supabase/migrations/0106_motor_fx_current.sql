-- 0106 · Bs reference from the FX team's current_fx_rate (docs/FX.md), not "latest valid_on".
-- 0100's motor_context took the row with the highest valid_on, which on weekends/afternoons is the NEXT
-- business day's rate (e.g. Sat 5-dic gave 936,3518 for Mon 7-dic instead of the current 935,4819 of 4-dic).
-- Rule: today's rate = current_fx_rate(country). Whether to switch to `next` as soon as BCV publishes it is
-- pending Gabriel's decision: public.settings key 'fx_use_next_when_published' (default false), no redeploy.

insert into public.settings (key, value) values ('fx_use_next_when_published', 'false'::jsonb)
on conflict (key) do nothing;

create or replace function public.motor_fx_rate(p_country text)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v jsonb; v_next boolean;
begin
  v := public.current_fx_rate(p_country);
  if v is null or v->>'rate' is null then return null; end if;
  v_next := coalesce((select (value)::text::boolean from public.settings where key = 'fx_use_next_when_published'), false);
  if v_next and jsonb_typeof(v->'next') = 'object' and v->'next'->>'rate' is not null then
    return jsonb_build_object('rate', (v->'next'->>'rate')::numeric, 'valid_on', v->'next'->>'valid_on',
      'source', v->'next'->>'source', 'fetched_at', v->>'fetched_at', 'days_old', 0, 'is_future', true, 'using_next', true);
  end if;
  return jsonb_build_object('rate', (v->>'rate')::numeric, 'valid_on', v->>'valid_on', 'source', v->>'source',
    'fetched_at', v->>'fetched_at', 'days_old', (v->>'days_old')::int, 'is_future', coalesce((v->>'is_future')::boolean, false),
    'using_next', false);
end $$;

revoke all on function public.motor_fx_rate(text) from public, anon, authenticated;
grant execute on function public.motor_fx_rate(text) to service_role;

create or replace function public.motor_context(p_conversation_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  c public.conversations%rowtype;
  v_last_out timestamptz;
  v_wa text;
begin
  select * into c from public.conversations where id = p_conversation_id;
  if not found then return null; end if;
  select max(created_at) into v_last_out from public.messages
   where conversation_id = c.id and direction = 'out' and author_type in ('ai','user') and not is_private and kind not in ('note','event');
  if c.channel_kind = 'whatsapp' then
    select ci.external_id into v_wa from public.contact_identities ci
      join public.inboxes i on i.channel_account_id = ci.channel_account_id
     where ci.contact_id = c.contact_id and i.id = c.inbox_id limit 1;
  end if;
  return jsonb_build_object(
    'conversation', jsonb_build_object('id', c.id, 'country', c.country, 'brand', c.brand, 'channel', c.channel_kind,
       'status', c.status, 'handled_by', c.handled_by, 'ai_paused', c.ai_paused, 'vertical', c.vertical, 'intent', c.intent,
       'labels', c.labels, 'inbox_id', c.inbox_id, 'contact_id', c.contact_id,
       'stage_key', (select s.key from public.pipeline_stages s where s.id = c.stage_id)),
    'contact', (select jsonb_build_object('name', ct.name, 'attrs', ct.attrs) from public.contacts ct where ct.id = c.contact_id),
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
    'forbidden_tokens', coalesce((select value from public.settings where key = 'ai_forbidden_tokens'), '[]'::jsonb),
    'odoo_connection_id', (select cc.id from public.commerce_connections cc where cc.country = c.country and cc.kind = 'odoo' and cc.status = 'active' limit 1),
    'messages', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'author_type', m.author_type, 'direction', m.direction,
                   'kind', m.kind, 'body', m.body, 'payload', m.payload, 'created_at', m.created_at,
                   'is_new', (m.direction = 'in' and (v_last_out is null or m.created_at > v_last_out))) order by m.created_at), '[]'::jsonb)
                  from (select * from public.messages
                         where conversation_id = c.id and not is_private and kind not in ('note','event') and author_type <> 'system'
                         order by created_at desc limit 40) m),
    'media', (select coalesce(jsonb_agg(jsonb_build_object('message_id', md.message_id, 'transcript', md.transcript, 'stt_status', md.stt_status,
                'duration_s', md.duration_s)), '[]'::jsonb)
                from public.media md where md.conversation_id = c.id and md.created_at > now() - interval '1 day')
  );
end $$;

revoke all on function public.motor_context(uuid) from public, anon, authenticated;
grant execute on function public.motor_context(uuid) to service_role;
