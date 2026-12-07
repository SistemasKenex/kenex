-- 0461 · CSAT survey waits for the answer to the team's open question (7-dic-2026, Gabriel: «Si hazlo»).
--
-- Conv 1204: the advisor asked «¿Me indicas si quieres cambiar el color o cancelar la orden?», the conversation was
-- closed 1 h 17 min later without an answer and the survey went out 10 minutes after that. Now a due survey waits
-- while the last public text of the conversation is a team question (advisor or Nova) that is not a courtesy closing,
-- until the customer writes or 24 hours pass (then it goes out as before; WhatsApp/Instagram still skip it outside
-- the 24 h window).

create or replace function kenex_meta.asks_customer(p_body text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_body is not null
     and p_body ~ '\?[^[:alnum:]]{0,8}$'
     and coalesce(substring(lower(p_body) from '¿([^¿]*)$'), lower(p_body))
         !~ '(algo m[aá]s|otra (cosa|consulta|pregunta|duda)|alguna (otra|duda|consulta)|en qu[eé] m[aá]s|ayudarte en algo|te (puedo )?ayudo con algo|puedo ayudarte|pueda ayudarte|ayudarte con algo)'
$$;
revoke all on function kenex_meta.asks_customer(text) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.csat_dispatch(p_limit integer DEFAULT 50)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  r record;
  v_kind text;
  v_key text;
  v_name text;
  v_enabled boolean;
  v_cooldown int;
  v_base text;
  v_url text;
  v_brand text;
  v_body text;
  v_msg uuid;
  v_at timestamptz;
  v_skip text;
  v_delay int;
  v_last timestamptz;
  v_q record;
  n int := 0;
begin
  select coalesce((select (value #>> '{}')::boolean from public.settings where key = 'csat_enabled'), true) into v_enabled;
  select greatest(coalesce((select (value #>> '{}')::int from public.settings where key = 'csat_delay_minutes'), 10), 0) into v_delay;
  select coalesce((select (value #>> '{}')::int from public.settings where key = 'csat_cooldown_days'), 7) into v_cooldown;
  select coalesce((select value #>> '{}' from public.settings where key = 'public_app_url'), 'https://kenex.vercel.app') into v_base;
  for r in
    select s.id, s.token, s.conversation_id, s.close_kind, s.contact_id, c.country, c.status, c.stage_id, c.channel_kind,
           c.window_expires_at, c.last_inbound_at, c.brand, c.assignee_user_id, c.handled_by, c.labels, c.awaiting_advisor
      from public.csat_surveys s join public.conversations c on c.id = s.conversation_id
     where s.status = 'pending' and s.due_at <= now()
     order by s.due_at
     limit greatest(1, least(p_limit, 200))
     for update of s skip locked
  loop
    v_kind := null; v_key := null; v_name := null; v_skip := null;
    if r.stage_id is not null then
      select st.kind, st.key, st.name into v_kind, v_key, v_name from public.pipeline_stages st where st.id = r.stage_id;
    end if;
    if not (r.status = 'resolved' or v_kind in ('won', 'lost', 'closed')) then
      update public.csat_surveys set status = 'cancelled', skip_reason = 'reabierta' where id = r.id;
      continue;
    end if;
    -- 0460: a person still owes the customer a reply: ask later, not now (conv 1248).
    if r.awaiting_advisor then
      update public.csat_surveys set due_at = now() + interval '30 minutes' where id = r.id;
      continue;
    end if;
    -- 0461: the team's last message asks the customer something and the customer has not answered yet (conv 1204:
    -- «¿cambiar el color o cancelar la orden?», closed 1 h later, survey 10 min after that). Wait for the answer, up
    -- to 24 hours. Courtesy closings («¿algo más en lo que pueda ayudarte?») do not count.
    select m.created_at, m.body into v_q from public.messages m
     where m.conversation_id = r.conversation_id and not m.is_private and m.kind = 'text'
       and m.author_type in ('contact', 'user', 'ai')
     order by m.created_at desc limit 1;
    if v_q.created_at is not null and v_q.created_at > now() - interval '24 hours'
       and exists (select 1 from public.messages m2 where m2.conversation_id = r.conversation_id and m2.created_at = v_q.created_at
                     and m2.author_type in ('user', 'ai') and not m2.is_private and m2.kind = 'text')
       and kenex_meta.asks_customer(v_q.body) then
      update public.csat_surveys set due_at = v_q.created_at + interval '24 hours' where id = r.id;
      continue;
    end if;
    -- still talking? (Nova marks «Respondida» after every answer) -> wait for csat_delay_minutes of silence
    select max(m.created_at) into v_last from public.messages m
     where m.conversation_id = r.conversation_id and not m.is_private and m.kind not in ('note', 'event');
    if v_last is not null and v_last > now() - make_interval(mins => v_delay) then
      update public.csat_surveys set due_at = v_last + make_interval(mins => v_delay) where id = r.id;
      continue;
    end if;
    if not v_enabled then
      v_skip := 'desactivada';
    elsif r.contact_id is not null and exists (
        select 1 from public.csat_surveys x
         where x.contact_id = r.contact_id and x.id <> r.id and x.status in ('sent', 'answered')
           and x.sent_at > now() - make_interval(days => v_cooldown)) then
      v_skip := 'enviada_hace_poco';
    elsif r.channel_kind = 'whatsapp' and (r.window_expires_at is null or r.window_expires_at <= now()) then
      v_skip := 'fuera_ventana_24h';
    elsif r.channel_kind = 'instagram' and (r.last_inbound_at is null or r.last_inbound_at <= now() - interval '24 hours') then
      v_skip := 'fuera_ventana_24h';
    end if;
    if v_skip is not null then
      update public.csat_surveys set status = 'skipped', skip_reason = v_skip where id = r.id;
      continue;
    end if;

    v_brand := case r.brand when 'casio' then 'Casio Store' else 'Cubitt' end;
    v_url := rtrim(v_base, '/') || '/s/' || r.token;
    v_body := '¡Gracias por escribirnos! ¿Qué tan probable es que recomiendes ' || v_brand || ' a un amigo o familiar? '
           || case when r.channel_kind = 'webchat' then 'Califícanos del 0 al 10 aquí abajo.'
                   else 'Califícanos del 0 al 10 en este enlace: ' || v_url end
           || ' Si quieres, déjanos también un comentario: tu opinión se toma en cuenta para mejorar cada vez más el servicio'
           || ' y es muy importante para nosotros.';
    insert into public.messages (conversation_id, country, direction, author_type, kind, is_private, body, payload)
    values (r.conversation_id, r.country, 'out', 'system', 'text', false, v_body,
            jsonb_build_object('type', 'csat', 'token', r.token, 'url', v_url))
    returning id, created_at into v_msg, v_at;
    if r.channel_kind in ('whatsapp', 'instagram') then
      perform public.motor_outbox_enqueue(r.conversation_id, v_msg, v_at, r.channel_kind,
                                          jsonb_build_object('kind', 'text', 'body', v_body, 'payload', jsonb_build_object('type', 'csat')));
    end if;
    update public.csat_surveys
       set status = 'sent', sent_at = now(), message_id = v_msg,
           close_kind = case when v_kind in ('won', 'lost', 'closed') then v_kind else close_kind end,
           stage_key = coalesce(v_key, stage_key), stage_name = coalesce(v_name, stage_name),
           assignee_user_id = coalesce(r.assignee_user_id, assignee_user_id), handled_by = coalesce(r.handled_by, handled_by),
           is_test = is_test or coalesce('test' = any(r.labels), false)  -- labelled test after the survey was created
     where id = r.id;
    n := n + 1;
  end loop;
  return n;
end $function$;
