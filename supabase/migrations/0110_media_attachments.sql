-- 0110 · Attachments (voice notes and images) for web chat and WhatsApp, one processing path for both channels.
--
-- Web chat: the browser asks webchat {action:'upload_url'} for a signed upload URL (bucket "media", private,
-- path webchat/<conversation_id>/<uuid>.<ext>), PUTs the file, then sends webchat {action:'send', kind, storage_path}.
-- motor_webchat_send_media checks the object really exists in Storage (size and mime come from Storage, not from the
-- browser), inserts the message and the media row in one transaction. Audio rows start as stt_status = 'pending';
-- motor_claim waits for them (up to 25 s) so the turn sees the transcript instead of "[audio]".
-- WhatsApp: meta-webhook stores the file in the same bucket (whatsapp/<conversation_id>/…) and creates the same row.
-- Retention: audio purge_after = +12 months (media_purge_idx); images are kept with the conversation.
-- Admin: media rows are readable through media_select (RLS) and Storage objects through kenex_storage_read, so the
-- inbox can create signed URLs with the advisor's own JWT (storage.from('media').createSignedUrl(path, 3600)).

alter table public.media
  add column if not exists kind text,                 -- 'audio' | 'image'
  add column if not exists source text,               -- 'webchat' | 'whatsapp' | 'instagram'
  add column if not exists stt_confidence numeric(4,3),
  add column if not exists stt_error text;

create unique index if not exists media_storage_path_uq on public.media (storage_path) where storage_path is not null;
create index if not exists media_pending_idx on public.media (conversation_id) where stt_status = 'pending';

-- Limits (also enforced in the webchat function before signing the upload).
create or replace function kenex_motor.media_limits_ok(p_kind text, p_mime text, p_bytes bigint)
returns text
language sql immutable set search_path = '' as $$
  select case
    when p_kind = 'image' and split_part(lower(coalesce(p_mime, '')), ';', 1) not in ('image/jpeg', 'image/png', 'image/webp') then 'mime'
    when p_kind = 'image' and coalesce(p_bytes, 0) > 8 * 1024 * 1024 then 'size'
    when p_kind = 'audio' and split_part(lower(coalesce(p_mime, '')), ';', 1) not in
         ('audio/webm', 'video/webm', 'audio/mp4', 'audio/x-m4a', 'audio/m4a', 'audio/aac', 'audio/ogg', 'audio/opus', 'audio/mpeg') then 'mime'
    when p_kind = 'audio' and coalesce(p_bytes, 0) > 10 * 1024 * 1024 then 'size'
    when p_kind not in ('audio', 'image') then 'kind'
    when coalesce(p_bytes, 0) <= 0 then 'empty'
    else null end
$$;

-- ── web chat: send an attachment ───────────────────────────────────────────

create or replace function public.motor_webchat_send_media(
  p_token_hash text, p_client_msg_id text, p_kind text, p_storage_path text, p_text text default null, p_duration_s numeric default null)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_s jsonb := public.motor_webchat_session(p_token_hash);
  v_conv uuid;
  v_country text;
  v_size bigint;
  v_mime text;
  v_bad text;
  v_r jsonb;
  v_media uuid;
  m record;
begin
  if v_s ? 'error' then return v_s; end if;
  v_conv := (v_s->>'conversation_id')::uuid;
  v_country := v_s->>'country';
  if p_kind not in ('audio', 'image') then return jsonb_build_object('error', 'bad_kind'); end if;
  if p_storage_path is null or p_storage_path !~ ('^webchat/' || v_conv::text || '/[0-9a-f-]{36}\.[a-z0-9]{2,5}$') then
    return jsonb_build_object('error', 'bad_path');
  end if;
  select (o.metadata->>'size')::bigint, o.metadata->>'mimetype' into v_size, v_mime
    from storage.objects o where o.bucket_id = 'media' and o.name = p_storage_path;
  if not found then return jsonb_build_object('error', 'not_uploaded'); end if;
  v_bad := kenex_motor.media_limits_ok(p_kind, v_mime, v_size);
  if v_bad is not null then return jsonb_build_object('error', 'limits_' || v_bad, 'mime', v_mime, 'bytes', v_size); end if;
  if p_kind = 'audio' and p_duration_s is not null and p_duration_s > 185 then return jsonb_build_object('error', 'limits_duration'); end if;

  v_r := public.motor_ingest(v_conv, 'webchat:' || (v_s->>'session_id'), p_client_msg_id, p_kind, nullif(btrim(coalesce(p_text, '')), ''),
           jsonb_build_object('media', jsonb_build_object('mime', v_mime, 'bytes', v_size, 'duration_s', p_duration_s)),
           p_client_msg_id, null);
  if coalesce((v_r->>'duplicate')::boolean, false) then
    select md.id into v_media from public.media md where md.storage_path = p_storage_path;
  else
    insert into public.media (message_id, conversation_id, country, kind, source, storage_path, mime, bytes, duration_s, purge_after, stt_status)
    values ((v_r->>'message_id')::uuid, v_conv, v_country, p_kind, 'webchat', p_storage_path, v_mime, v_size, p_duration_s,
            case when p_kind = 'audio' then now() + interval '12 months' end,
            case when p_kind = 'audio' then 'pending' end)
    on conflict (storage_path) where storage_path is not null do nothing
    returning id into v_media;
  end if;
  if (v_r->>'message_id') is not null then
    select id, direction, author_type, kind, body, payload, created_at, client_msg_id into m
      from public.messages where conversation_id = v_conv and id = (v_r->>'message_id')::uuid;
    v_r := v_r || jsonb_build_object('message', to_jsonb(m));
  end if;
  return v_r || jsonb_build_object('conversation_id', v_conv, 'media_id', v_media, 'mime', v_mime, 'bytes', v_size);
end $$;

revoke all on function public.motor_webchat_send_media(text, text, text, text, text, numeric) from public, anon, authenticated;
grant execute on function public.motor_webchat_send_media(text, text, text, text, text, numeric) to service_role;

-- ── web chat: poll returns the media of each message (the function signs the URL and drops storage_path) ──

create or replace function public.motor_webchat_poll(p_token_hash text, p_after text default null, p_limit int default 50)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_s jsonb := public.motor_webchat_session(p_token_hash);
  v_conv uuid;
  v_after timestamptz;
  v_msgs jsonb;
  v_typing boolean;
begin
  if v_s ? 'error' then return v_s; end if;
  v_conv := (v_s->>'conversation_id')::uuid;
  if p_after is null or p_after = '' then
    v_after := '-infinity';
  elsif p_after ~ '^[0-9a-f-]{36}$' then
    select created_at into v_after from public.messages where conversation_id = v_conv and id = p_after::uuid;
    v_after := coalesce(v_after, '-infinity');
  else
    v_after := p_after::timestamptz;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'direction', m.direction, 'author_type', m.author_type, 'kind', m.kind,
           'body', m.body, 'payload', m.payload, 'created_at', m.created_at, 'client_msg_id', m.client_msg_id,
           'media', (select jsonb_build_object('storage_path', md.storage_path, 'mime', md.mime, 'bytes', md.bytes,
                              'duration_s', md.duration_s, 'transcript', md.transcript, 'stt_status', md.stt_status)
                       from public.media md where md.message_id = m.id and md.conversation_id = v_conv
                       order by md.created_at limit 1)) order by m.created_at, m.id), '[]'::jsonb)
    into v_msgs
    from (select * from public.messages
           where conversation_id = v_conv and created_at > v_after and not is_private and kind not in ('note','event')
           order by created_at, id limit greatest(1, least(p_limit, 200))) m;
  select (c.handled_by = 'ai' and not c.ai_paused and (c.agent_due_at is not null or c.agent_lock_until > now()))
    into v_typing from public.conversations c where c.id = v_conv;
  return jsonb_build_object('conversation_id', v_conv, 'messages', v_msgs, 'typing', coalesce(v_typing, false));
end $$;

revoke all on function public.motor_webchat_poll(text, text, int) from public, anon, authenticated;
grant execute on function public.motor_webchat_poll(text, text, int) to service_role;

-- ── claim: wait for voice notes still being transcribed (max 25 s after the upload) ──

create or replace function public.motor_claim(p_conversation_id uuid default null, p_limit int default 5, p_lock_seconds int default 120)
returns table (conversation_id uuid, due_at timestamptz)
language plpgsql volatile security definer set search_path = '' as $$
begin
  return query
  with due as (
    select c.id from public.conversations c
     where (p_conversation_id is null or c.id = p_conversation_id)
       and c.agent_due_at is not null and c.agent_due_at <= now()
       and (c.agent_lock_until is null or c.agent_lock_until < now())
       and c.handled_by = 'ai' and not c.ai_paused
       and not exists (select 1 from public.media md
                        where md.conversation_id = c.id and md.stt_status = 'pending'
                          and md.created_at > now() - interval '25 seconds')
     order by c.agent_due_at
     limit greatest(1, least(p_limit, 20))
     for update skip locked)
  update public.conversations x set agent_lock_until = now() + make_interval(secs => p_lock_seconds)
    from due where x.id = due.id
  returning x.id, x.agent_due_at;
end $$;

revoke all on function public.motor_claim(uuid, int, int) from public, anon, authenticated;
grant execute on function public.motor_claim(uuid, int, int) to service_role;

-- ── context: media rows carry kind, storage path and mime (images go to the model as image blocks) ──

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
end $$;

revoke all on function public.motor_context(uuid) from public, anon, authenticated;
grant execute on function public.motor_context(uuid) to service_role;
