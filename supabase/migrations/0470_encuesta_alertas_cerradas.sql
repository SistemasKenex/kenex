-- 0470 · Encuesta y alertas con la regla «la etapa es el estado» (Gabriel, 8-dic-2026). Requiere 0469.
--  · La encuesta sale 8 h después del cierre si la conversación no se reactivó (csat_dispatch ya la cancela si se
--    reabre y espera 8 h de silencio); un cliente que ya respondió una encuesta no recibe otra.
--  · Alertas: una conversación cerrada ya no es alerta (vigilante en la campana y avisos al asesor).
begin;
insert into public.settings (key, value) values ('csat_delay_minutes', '480'::jsonb)
  on conflict (key) do update set value = excluded.value;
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
    -- 0462: closed after a handoff and no person ever wrote (#1586, #1380): no survey about an attention that never came.
    if exists (select 1 from public.handoffs h where h.conversation_id = r.conversation_id)
       and not exists (select 1 from public.messages m
                        where m.conversation_id = r.conversation_id and m.direction = 'out' and m.author_type = 'user' and not m.is_private
                          and m.created_at > (select max(h.created_at) from public.handoffs h where h.conversation_id = r.conversation_id)) then
      update public.csat_surveys set status = 'skipped', skip_reason = 'sin_atencion_humana' where id = r.id;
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
    -- 0470 (Gabriel, 8-dic): a customer who already answered a survey does not get another one
    elsif r.contact_id is not null and exists (
        select 1 from public.csat_surveys x where x.contact_id = r.contact_id and x.id <> r.id and x.status = 'answered') then
      v_skip := 'ya_respondio';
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

CREATE OR REPLACE FUNCTION public.admin_alerts(p_country text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_brands text[];
  v_out jsonb;
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or app.has_role(p_country, array['admin', 'supervisor'])) then
    raise exception 'Solo admin y supervisión ven las alertas' using errcode = '42501';
  end if;
  v_brands := app.my_brands(p_country);
  with base as (
    select cv.id, cv.number, cv.brand, cv.channel_kind, cv.assignee_user_id, cv.awaiting_advisor, cv.handled_by, cv.status,
           cv.last_inbound_at, coalesce(q.sla_first_reply_min, 15) as sla_min,
           coalesce(k.name, k.phone_e164, 'Cliente') as contact_name, pr.full_name as assignee_name
      from public.conversations cv
      left join public.queues q on q.id = cv.queue_id
      left join public.contacts k on k.id = cv.contact_id
      left join public.profiles pr on pr.id = cv.assignee_user_id
     where cv.country = p_country and cv.status <> 'resolved'
       and (v_brands is null or cv.brand = any (v_brands))
       and not ('test' = any (coalesce(cv.labels, '{}')))
  ),
  rows as (
    select b.*, case
        when b.awaiting_advisor and b.last_inbound_at < now() - make_interval(mins => b.sla_min) then 'sla'
        when b.handled_by = 'human' and b.assignee_user_id is null then 'sin_asignar'
      end as kind,
      extract(epoch from now() - b.last_inbound_at) as wait_s
    from base b
  ),
  -- one row per conversation: its latest open event
  vig as (
    select distinct on (e.conversation_id) e.id as event_id, e.conversation_id, e.kind, e.action, e.detail, e.created_at,
           cv.number, cv.brand, cv.channel_kind, coalesce(k.name, k.phone_e164, 'Cliente') as contact_name, pr.full_name as assignee_name
      from public.watchdog_events e
      join public.conversations cv on cv.id = e.conversation_id
      left join public.contacts k on k.id = cv.contact_id
      left join public.profiles pr on pr.id = cv.assignee_user_id
     where e.country = p_country and e.resolved_at is null and e.created_at > now() - interval '72 hours'
       and cv.status <> 'resolved'  -- 0470: a closed conversation (closing stage) is not an alert
       and (e.action <> 'reintento' or e.created_at < now() - interval '2 minutes')  -- a retry in progress is not an alert yet
       and (v_brands is null or cv.brand = any (v_brands))
       and not ('test' = any (coalesce(cv.labels, '{}')))
     order by e.conversation_id, e.created_at desc
  )
  select jsonb_build_object(
    'at', now(),
    'items', coalesce((select jsonb_agg(x order by (x->>'wait_s')::numeric desc nulls last) from (
        select jsonb_build_object(
          'id', r.id, 'number', r.number, 'brand', r.brand, 'channel', r.channel_kind, 'kind', r.kind,
          'contact', r.contact_name, 'assignee', r.assignee_name, 'wait_s', r.wait_s, 'sla_min', r.sla_min,
          'awaiting', r.awaiting_advisor) as x
          from rows r where r.kind is not null
        union all
        select jsonb_build_object(
          'id', v.conversation_id, 'number', v.number, 'brand', v.brand, 'channel', v.channel_kind, 'kind', 'vigilante',
          'contact', v.contact_name, 'assignee', v.assignee_name, 'wait_s', extract(epoch from now() - v.created_at),
          'event_id', v.event_id, 'event_kind', v.kind, 'event_action', v.action, 'detail', v.detail)
          from vig v) s), '[]')
  ) into v_out;
  return v_out;
end
$function$;

CREATE OR REPLACE FUNCTION public.team_popups(p_country text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_brands text[];
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or app.has_role(p_country, array['agent', 'supervisor', 'admin'])) then
    return '[]'::jsonb;
  end if;
  v_brands := app.my_brands(p_country);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'event_id', e.id, 'conversation_id', e.conversation_id, 'number', cv.number, 'brand', cv.brand,
             'contact', coalesce(k.name, k.phone_e164, 'Cliente'), 'asesor', e.detail ->> 'asesor',
             'asesor_id', e.detail ->> 'asesor_id', 'texto', e.detail ->> 'texto', 'created_at', e.created_at,
             'assigned_at', e.anchor_at) order by e.created_at)
      from public.watchdog_events e
      join public.conversations cv on cv.id = e.conversation_id
      left join public.contacts k on k.id = cv.contact_id
     where e.country = p_country and e.kind = 'asesor_sin_responder' and e.resolved_at is null
       and cv.status <> 'resolved'  -- 0470
       and e.created_at > now() - interval '12 hours'
       and (v_brands is null or cv.brand = any (v_brands))), '[]'::jsonb);
end $function$;

commit;
