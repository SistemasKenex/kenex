-- 0560: security fixes for 0557/0558 (found by the security review right after publishing; no session used them).
--  * motor_webchat_start no longer attaches a new web chat to an existing case because someone typed a known phone number
--    (anyone could have joined another customer's case and read it).
--  * motor_returning_conversation only reopens cases of channels that prove the number (WhatsApp, Instagram, Messenger),
--    never a web chat case or one a web chat session is attached to.
--  * motor_webchat_poll returns only the messages of the web chat channel, so a session attached to a case that later
--    continued by WhatsApp (0507) does not read the WhatsApp side.
--  * motor_recent_cases returns nothing for an unverified web chat (identity level below 2).

CREATE OR REPLACE FUNCTION public.motor_webchat_start(p_slug text, p_token_hash text, p_name text DEFAULT NULL::text, p_phone text DEFAULT NULL::text, p_user_agent text DEFAULT NULL::text, p_test boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  l public.chat_links%rowtype;
  i public.inboxes%rowtype;
  v_contact uuid;
  v_conv uuid;
  v_session uuid := gen_random_uuid();
  v_phone text := case when p_phone is null or btrim(p_phone) = '' then null else app.phone_e164(p_phone) end;
  v_welcome text;
begin
  select * into l from public.chat_links where slug = lower(p_slug) and active;
  if not found then return jsonb_build_object('error', 'link_not_found'); end if;
  select * into i from public.inboxes where id = l.inbox_id and active;
  if not found then return jsonb_build_object('error', 'inbox_inactive'); end if;

  -- 0560: a typed phone number is not proof of identity: the web chat always starts its own contact and case
  insert into public.contacts (country, name, phone_e164, attrs)
  values (l.country, nullif(left(btrim(coalesce(p_name, '')), 80), ''), v_phone,
          jsonb_build_object('source', 'webchat', 'chat_link', l.slug) || case when p_test then '{"test": true}'::jsonb else '{}'::jsonb end)
  returning id into v_contact;
  insert into public.contact_identities (contact_id, channel_account_id, external_id, verified_level)
  values (v_contact, i.channel_account_id, 'wc:' || v_session::text, 0);

  insert into public.conversations (country, brand, inbox_id, contact_id, channel_kind, chat_link_id, handled_by, labels)
  values (l.country, l.brand, i.id, v_contact, 'webchat', l.id,
          case when i.ai_mode = 'off' then 'human' else 'ai' end,
          case when p_test then array['test'] else '{}'::text[] end)
  returning id into v_conv;
  insert into kenex_motor.conversation_state (conversation_id) values (v_conv);

  insert into public.webchat_sessions (id, chat_link_id, contact_id, conversation_id, token_hash, user_agent)
  values (v_session, l.id, v_contact, v_conv, p_token_hash, left(p_user_agent, 300));

  v_welcome := coalesce(nullif(l.welcome_text, ''), '¡Hola! ¿En qué te podemos ayudar?');
  insert into public.messages (conversation_id, country, direction, author_type, kind, body, delivery_status)
  values (v_conv, l.country, 'out', 'system', 'text', v_welcome, 'delivered');

  if i.ai_mode = 'off' then
    perform public.assign_conversation(v_conv, 'new');
  end if;

  return jsonb_build_object('conversation_id', v_conv, 'welcome', v_welcome, 'brand', l.brand, 'title', l.title,
                            'country', l.country, 'debounce_ms', i.debounce_ms);
end $function$;

CREATE OR REPLACE FUNCTION public.motor_returning_conversation(p_contact_id uuid, p_brand text, p_country text)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with cfg as (
    select coalesce((select (s.value #>> '{}')::numeric from public.settings s where s.key = 'reopen_same_case_hours'), 24) as hours
  ), last_case as (
    select c.* from public.conversations c
      join public.contacts ct on ct.id = c.contact_id and ct.merged_into is null
     where c.contact_id = p_contact_id and c.country = p_country and c.brand is not distinct from p_brand
     order by c.created_at desc limit 1
  )
  select l.id from last_case l, cfg
   where l.status = 'resolved'
     -- 0560: only cases of channels that prove the customer's number (never a web chat case or one a web chat joined)
     and l.channel_kind <> 'webchat'
     and not exists (select 1 from public.webchat_sessions ws where ws.conversation_id = l.id)
     and not ('test' = any (coalesce(l.labels, '{}')))
     and ((cfg.hours > 0 and coalesce(l.resolved_at, l.last_message_at, l.created_at) > now() - make_interval(secs => (cfg.hours * 3600)::double precision))
          or exists (select 1 from public.messages m where m.conversation_id = l.id and m.direction = 'out' and m.kind = 'template'
                      and m.created_at > now() - interval '15 days'))
$function$;

CREATE OR REPLACE FUNCTION public.motor_webchat_poll(p_token_hash text, p_after text DEFAULT NULL::text, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
             -- 0560: the web chat shows its own messages only, never what the case said through WhatsApp/Instagram
             and coalesce(channel_kind, 'webchat') = 'webchat'
           order by created_at, id limit greatest(1, least(p_limit, 200))) m;
  select (app.ai_active(c.handled_by, c.ai_paused, c.human_replied_at, c.status) and (c.agent_due_at is not null or c.agent_lock_until > now()))
    into v_typing from public.conversations c where c.id = v_conv;
  return jsonb_build_object('conversation_id', v_conv, 'messages', v_msgs, 'typing', coalesce(v_typing, false));
end $function$;

CREATE OR REPLACE FUNCTION public.motor_recent_cases(p_conversation_id uuid, p_contact_id uuid, p_country text, p_brand text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_days int;
  v_out jsonb;
begin
  if p_contact_id is null then return '[]'::jsonb; end if;
  -- 0560: an unverified web chat does not prove who is writing: no history of other cases
  if exists (select 1 from public.conversations c where c.id = p_conversation_id and c.channel_kind = 'webchat'
               and coalesce(c.identity_level, 0) < 2) then
    return '[]'::jsonb;
  end if;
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
end $function$;
