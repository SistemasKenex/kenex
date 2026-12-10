-- 0562: completes 0561 (security review). A closed web chat session is closed for every web chat path, and the sessions
-- of cases that went through WhatsApp/Instagram at any time (not only those still there) are closed too.

-- the web chat can switch a case back to itself only through a live session
create or replace function public.motor_webchat_use_channel(p_token_hash text)
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare v_conv uuid; v_inbox uuid;
begin
  select s.conversation_id into v_conv from public.webchat_sessions s
   where s.token_hash = p_token_hash and s.revoked_at is null and s.last_seen_at >= now() - interval '30 days';
  if v_conv is null then return; end if;
  if (select channel_kind from public.conversations where id = v_conv) = 'webchat' then return; end if;
  select inbox_id into v_inbox from public.conversation_channels where conversation_id = v_conv and channel_kind = 'webchat';
  if v_inbox is null then return; end if;
  perform public.motor_conversation_use_channel(v_conv, v_inbox, 'webchat', 'inbound');
end $function$;

update public.webchat_sessions ws set revoked_at = now()
 where ws.revoked_at is null
   and exists (select 1 from public.conversation_channels x where x.conversation_id = ws.conversation_id and x.channel_kind <> 'webchat');
