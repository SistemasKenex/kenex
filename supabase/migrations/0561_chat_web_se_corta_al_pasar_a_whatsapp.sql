-- 0561: a web chat session never follows a case into WhatsApp/Instagram (security review, 10-dic).
-- The web chat phone is typed by the visitor, not proven. Since 0507 an open web chat case continues by WhatsApp when a
-- WhatsApp sender has that phone; the web session stayed attached, so whoever typed someone else's number could keep
-- reading that case from the browser. Now the moment a case moves to a channel that proves the number, every web chat
-- session of that case is closed (the browser is told the chat ended and starts a new one).

alter table public.webchat_sessions add column if not exists revoked_at timestamptz;

create or replace function public.motor_webchat_session(p_token_hash text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  s public.webchat_sessions%rowtype;
  c public.conversations%rowtype;
  v_debounce int;
begin
  select * into s from public.webchat_sessions where token_hash = p_token_hash;
  if not found then return jsonb_build_object('error', 'session_not_found'); end if;
  if s.last_seen_at < now() - interval '30 days' then return jsonb_build_object('error', 'session_expired'); end if;
  -- 0561: the case continued through a channel that proves the number: this browser no longer has access to it
  if s.revoked_at is not null then return jsonb_build_object('error', 'session_expired'); end if;
  update public.webchat_sessions set last_seen_at = now() where id = s.id and last_seen_at < now() - interval '30 seconds';
  select * into c from public.conversations where id = s.conversation_id;
  select debounce_ms into v_debounce from public.inboxes where id = c.inbox_id;
  return jsonb_build_object('session_id', s.id, 'conversation_id', c.id, 'country', c.country, 'status', c.status,
                            'debounce_ms', v_debounce, 'handled_by', c.handled_by,
                            'ai_active', app.ai_active(c.handled_by, c.ai_paused, c.human_replied_at, c.status));
end $function$;

create or replace function public.motor_conversation_use_channel(p_conversation_id uuid, p_inbox_id uuid, p_channel_kind text, p_reason text default 'inbound'::text)
 returns boolean
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare c public.conversations; v_lbl text;
begin
  select * into c from public.conversations where id = p_conversation_id for update;
  if c.id is null then return false; end if;
  -- 0561: a case that goes on through WhatsApp/Instagram closes every web chat session attached to it
  if p_channel_kind <> 'webchat' then
    update public.webchat_sessions set revoked_at = now() where conversation_id = c.id and revoked_at is null;
  end if;
  insert into public.conversation_channels (conversation_id, channel_kind, inbox_id) values (c.id, c.channel_kind, c.inbox_id)
  on conflict (conversation_id, channel_kind) do nothing;
  insert into public.conversation_channels (conversation_id, channel_kind, inbox_id) values (c.id, p_channel_kind, p_inbox_id)
  on conflict (conversation_id, channel_kind) do update set inbox_id = excluded.inbox_id, last_at = now();
  if c.inbox_id = p_inbox_id and c.channel_kind = p_channel_kind then return false; end if;
  -- messages written before the trigger existed keep the channel they came through
  update public.messages set channel_kind = c.channel_kind where conversation_id = c.id and channel_kind is null;
  update public.conversations set inbox_id = p_inbox_id, channel_kind = p_channel_kind where id = c.id;
  v_lbl := case p_channel_kind when 'whatsapp' then 'WhatsApp' when 'instagram' then 'Instagram' else 'el chat web' end;
  insert into public.messages (conversation_id, country, direction, author_type, kind, is_private, body, payload, channel_kind)
  values (c.id, c.country, 'out', 'system', 'event', true,
          case when p_reason = 'inbound' then 'El cliente ahora escribe por ' || v_lbl || ': las respuestas salen por ahí'
               else 'Las respuestas salen ahora por ' || v_lbl end,
          jsonb_build_object('type', 'channel_switch', 'from', c.channel_kind, 'to', p_channel_kind, 'reason', p_reason), p_channel_kind);
  return true;
end $function$;

-- sessions already attached to cases that continued by another channel
update public.webchat_sessions ws set revoked_at = now()
 where ws.revoked_at is null
   and exists (select 1 from public.conversations c where c.id = ws.conversation_id and c.channel_kind <> 'webchat');
