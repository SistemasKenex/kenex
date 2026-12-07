-- 0462 · Repaso del 7-dic (Gabriel: «Sí, haz todos»). Lo que vio el repaso de las 367 conversaciones del día:
--
--  1. Cerradas sin atender: una conversación que pasó a una persona y se cerró sin que nadie del equipo escribiera
--     (#1586, #1380) → alerta del vigilante «cerrada_sin_atender» y la encuesta no sale (skip «sin_atencion_humana»).
--     Medido en 3 días: 7 casos.
--  2. Encuesta con pregunta abierta (0461) sin «?»: «me indica por favor el código de la agencia» (#1311), «indícame si
--     tienes otro número» (#1278) y preguntas de Nova seguidas de más texto. Medido sobre las 58 encuestas de 3 días:
--     4 más esperarían, las 4 correctas; «el equipo me indica que…» y «si me compartes…» no cuentan.
--  3. Asesor sin responder (Gabriel: «después de 30 minutos… una alerta a todos, que el asesor tal no ha dado respuesta
--     para reasignar»): conversación asignada, esperando al asesor, sin mensaje suyo en advisor_idle_minutes (30) dentro
--     del horario → evento «asesor_sin_responder»; team_popups() lo entrega a TODO el equipo del país (aviso emergente
--     en el panel). Se cierra solo al reasignar, cerrar o cuando ese asesor escribe.
--  9. Reclamos que no se veían: «no me han atendido» (#1514), «aún no se han comunicado» (#1449). kenex_meta.is_complaint
--     alimenta la auditoría y hace que el vigilante no tome como «silencio a propósito» la falta de respuesta a un reclamo.

alter table public.watchdog_events drop constraint if exists watchdog_events_kind_check;
alter table public.watchdog_events add constraint watchdog_events_kind_check
  check (kind in ('sin_respuesta', 'bloqueo', 'cerrada_sin_responder', 'auditoria', 'cerrada_sin_atender', 'asesor_sin_responder'));

insert into public.settings (key, value) values ('advisor_idle_minutes', '30'::jsonb) on conflict (key) do nothing;

create or replace function kenex_meta.is_complaint(p_body text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_body is not null and p_body ~* (
    '(no me (han |ha )?(respond|contest|atendi|escrit|llamad|contactad)|nadie (me )?(respond|contest|atiende|escribe|contacta)'
    || '|a[uú]n no (se )?(han|ha) (comunicad|contactad|respondid|escrit)|todav[ií]a no (me )?(han|ha) (respondid|contestad|escrit|atendid)'
    || '|sigo esperando|llevo (horas|d[ií]as|rato|mucho tiempo) esperando|sin respuesta|no me atienden|p[eé]simo servicio|mal servicio'
    || '|reclamo|estafa|denuncia|responder lo mismo|me dicen lo mismo)')
$$;
revoke all on function kenex_meta.is_complaint(text) from public, anon, authenticated;

create or replace function kenex_meta.asks_customer(p_body text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_body is not null and (
    -- 0461: ends with a question that is not a courtesy closing
    (p_body ~ '\?[^[:alnum:]]{0,8}$'
     and coalesce(substring(lower(p_body) from '¿([^¿]*)$'), lower(p_body))
         !~ '(algo m[aá]s|otra (cosa|consulta|pregunta|duda)|alguna (otra|duda|consulta)|en qu[eé] m[aá]s|ayudarte en algo|te (puedo )?ayudo con algo|puedo ayudarte|pueda ayudarte|ayudarte con algo)')
    -- 0462: a request for data without «?» near the end («me indica por favor el código…», «indícame si…»),
    -- not a report («el equipo me indica que…») nor a condition («si me compartes…»)
    or (right(lower(p_body), 220) ~ '(^|[^a-záéíóúñ])(?<!si )(me (lo |la |los |las )?(indica|indicas|confirma|confirmas|env[ií]a|env[ií]as|comparte|compartes|facilita|facilitas|suministra|suministras|regala|regalas|escribe|escribes|manda|mandas)(?!n? que)|ind[ií]ca(me|nos)|conf[ií]rma(me|nos)|env[ií]a(me|nos)|comp[aá]rte(me|nos)|fac[ií]lita(me|nos)|av[ií]sa(me|nos)|quedo atent[ao] a (tu|su)|a la espera de (tu|su)|quedamos atent[ao]s a (tu|su))'
        and right(lower(p_body), 220) !~ '(algo m[aá]s|otra (cosa|consulta|pregunta|duda)|alguna (otra|duda|consulta)|en qu[eé] m[aá]s|cualquier (otra )?(duda|consulta|cosa))')
    -- 0462: a real question in the last lines even if more text follows («¿De qué color los quieres…? Puedes combinar»)
    or (right(p_body, 200) ~ '¿[^¿?]{3,}\?'
        and substring(lower(right(p_body, 200)) from '¿([^¿?]{3,})\?[^¿]*$')
            !~ '(algo m[aá]s|otra (cosa|consulta|pregunta|duda)|alguna (otra|duda|consulta)|en qu[eé] m[aá]s|ayudarte en algo|te (puedo )?ayudo con algo|puedo ayudarte|pueda ayudarte|ayudarte con algo|verdad$)')
  )
$$;
revoke all on function kenex_meta.asks_customer(text) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.watchdog_sweep()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_min int := greatest(1, coalesce((select (value #>> '{}')::int from public.settings where key = 'watchdog_minutes'), 3));
  v_wait interval := make_interval(mins => v_min);
  r record;
  v_retry int := 0; v_handoff int := 0; v_block int := 0; v_closed int := 0; v_alert int := 0; v_unattended int := 0; v_idle int := 0;
  v_idle_min int := greatest(5, coalesce((select (value #>> '{}')::int from public.settings where key = 'advisor_idle_minutes'), 30));
  v_prev_out timestamptz;
begin
  if coalesce((select value #>> '{}' from public.settings where key = 'watchdog_enabled'), 'true') = 'false' then
    return jsonb_build_object('enabled', false);
  end if;

  -- 1. Customer message without an answer, AI in charge.
  for r in
    select c.id, c.country, c.number, c.handled_by, c.agent_due_at, c.agent_lock_until, c.ai_seen_until, x.last_in, x.last_out
      from public.conversations c
      cross join lateral (
        select (select max(m.created_at) from public.messages m
                 where m.conversation_id = c.id and m.direction = 'in' and m.author_type = 'contact') as last_in,
               app.last_answer_at(c.id) as last_out,
               (select m.body from public.messages m
                 where m.conversation_id = c.id and m.direction = 'in' and m.author_type = 'contact'
                 order by m.created_at desc limit 1) as last_in_body) x
     where c.last_inbound_at > now() - interval '24 hours' and c.last_inbound_at < now() - v_wait
       and app.ai_active(c.handled_by, c.ai_paused, c.human_replied_at, c.status)
       and x.last_in > coalesce(x.last_out, '-infinity'::timestamptz) and x.last_in < now() - v_wait
       and (c.agent_lock_until is null or c.agent_lock_until < now())          -- not running right now
       and (c.agent_due_at is null or c.agent_due_at < now() - v_wait)        -- not scheduled
       -- Nova chose not to answer on purpose («ok», «gracias»): a run after the message ended silent by design
       -- 0462: a complaint is never «ok, gracias»: «Aún no se han comunicado» got no answer on purpose (#1449).
       and (kenex_meta.is_complaint(x.last_in_body)
            or not exists (select 1 from public.ai_runs ar where ar.conversation_id = c.id and ar.created_at > x.last_in
                             and ar.outcome = 'silent' and ar.model is not null))
  loop
    -- The AI was stopped on purpose (turn cap, daily budget, kill switch: silent run without a model): a retry would
    -- stop again, so a person is told straight away (#1126, 6-dic: 178 messages, cap of 60 turns).
    if exists (select 1 from public.ai_runs ar where ar.conversation_id = r.id and ar.created_at > r.last_in
                 and ar.outcome = 'silent' and ar.model is null) then
      insert into public.watchdog_events (country, conversation_id, kind, action, anchor_at, detail)
      values (r.country, r.id, 'sin_respuesta', 'alerta', r.last_in,
              jsonb_build_object('texto', 'El cliente espera respuesta y Nova está detenida en esta conversación (límite de turnos, presupuesto o IA apagada): necesita una persona.'))
      on conflict do nothing;
      if found then v_alert := v_alert + 1; end if;
      continue;
    end if;
    if not exists (select 1 from public.watchdog_events e where e.conversation_id = r.id and e.kind = 'sin_respuesta' and e.anchor_at = r.last_in) then
      insert into public.watchdog_events (country, conversation_id, kind, action, anchor_at, detail)
      values (r.country, r.id, 'sin_respuesta', 'reintento', r.last_in,
              jsonb_build_object('texto', 'El cliente escribió y no recibió respuesta en ' || v_min || ' min: se relanzó a Nova.',
                                 'ai_seen_until', r.ai_seen_until));
      -- the message must count as new for the motor even if a run had read it
      update public.conversations
         set agent_due_at = now(),
             ai_seen_until = case when ai_seen_until >= r.last_in then r.last_in - interval '1 millisecond' else ai_seen_until end
       where id = r.id;
      v_retry := v_retry + 1;
    elsif exists (select 1 from public.watchdog_events e where e.conversation_id = r.id and e.kind = 'sin_respuesta' and e.anchor_at = r.last_in
                    and e.action = 'reintento' and e.created_at < now() - v_wait)
      and not exists (select 1 from public.watchdog_events e where e.conversation_id = r.id and e.kind = 'sin_respuesta' and e.anchor_at = r.last_in
                        and e.action <> 'reintento') then
      insert into public.watchdog_events (country, conversation_id, kind, action, anchor_at, detail)
      values (r.country, r.id, 'sin_respuesta', case when r.handled_by = 'ai' then 'traspaso' else 'alerta' end, r.last_in,
              jsonb_build_object('texto', 'Sigue sin respuesta después del reintento de Nova: necesita una persona.'));
      if r.handled_by = 'ai' then
        perform app.watchdog_handoff(r.id, 'El cliente lleva más de ' || (2 * v_min) || ' min sin respuesta y el reintento de Nova no respondió.');
        v_handoff := v_handoff + 1;
      else
        v_alert := v_alert + 1;
      end if;
    end if;
  end loop;

  -- 2. Turn blocked by the verifier: reprocess once (the customer got the holding message).
  for r in
    select distinct on (ar.conversation_id) ar.conversation_id as id, ar.created_at as run_at, ar.latency_ms, ar.guard_flags,
           c.country, c.handled_by, c.ai_paused, c.human_replied_at, c.status
      from public.ai_runs ar join public.conversations c on c.id = ar.conversation_id
     where ar.outcome = 'blocked' and ar.created_at > now() - interval '6 hours' and ar.created_at < now() - v_wait
     order by ar.conversation_id, ar.created_at desc
  loop
    continue when exists (select 1 from public.watchdog_events e where e.conversation_id = r.id and e.kind = 'bloqueo' and e.anchor_at = r.run_at);
    -- something happened after it: the customer wrote again (a new turn ran) or a person answered
    continue when exists (select 1 from public.ai_runs ar where ar.conversation_id = r.id and ar.created_at > r.run_at);
    continue when exists (select 1 from public.messages m where m.conversation_id = r.id and m.created_at > r.run_at + interval '2 seconds'
                            and m.direction = 'out' and m.author_type = 'user' and not m.is_private);
    if not app.ai_active(r.handled_by, r.ai_paused, r.human_replied_at, r.status)
       or exists (select 1 from public.watchdog_events e where e.conversation_id = r.id and e.kind = 'bloqueo' and e.action = 'reintento'
                    and e.created_at > now() - interval '1 hour') then
      insert into public.watchdog_events (country, conversation_id, kind, action, anchor_at, detail)
      values (r.country, r.id, 'bloqueo', 'alerta', r.run_at,
              jsonb_build_object('texto', 'Nova se bloqueó de nuevo; el cliente recibió el mensaje de espera.', 'flags', r.guard_flags))
      on conflict do nothing;
      v_alert := v_alert + 1;
      continue;
    end if;
    -- the answer the customer got before the blocked turn: messages after it are read again
    select max(m.created_at) into v_prev_out from public.messages m
     where m.conversation_id = r.id and m.direction = 'out' and m.author_type in ('ai', 'user') and not m.is_private
       and m.kind not in ('note', 'event') and m.created_at < r.run_at - make_interval(secs => coalesce(r.latency_ms, 0) / 1000.0);
    insert into public.watchdog_events (country, conversation_id, kind, action, anchor_at, detail)
    values (r.country, r.id, 'bloqueo', 'reintento', r.run_at,
            jsonb_build_object('texto', 'Nova se bloqueó y el cliente recibió el mensaje de espera: se reprocesó.', 'flags', r.guard_flags));
    update public.conversations
       set ai_seen_until = coalesce(v_prev_out, created_at), agent_due_at = now()
     where id = r.id;
    v_block := v_block + 1;
  end loop;

  -- 3. Resolved with the customer's last message unanswered (#1160).
  for r in
    select c.id, c.country, x.last_in
      from public.conversations c
      cross join lateral (
        select (select max(m.created_at) from public.messages m
                 where m.conversation_id = c.id and m.direction = 'in' and m.author_type = 'contact') as last_in,
               app.last_answer_at(c.id) as last_out) x
     where c.status = 'resolved' and c.resolved_at > now() - interval '24 hours'
       and x.last_in > coalesce(x.last_out, '-infinity'::timestamptz) and c.resolved_at > x.last_in
       and not ('test' = any (coalesce(c.labels, '{}')))
  loop
    insert into public.watchdog_events (country, conversation_id, kind, action, anchor_at, detail)
    values (r.country, r.id, 'cerrada_sin_responder', 'alerta', r.last_in,
            jsonb_build_object('texto', 'Se cerró con el último mensaje del cliente sin contestar.'))
    on conflict do nothing;
    if found then v_closed := v_closed + 1; end if;
  end loop;

  -- 4. (0462) Closed after a handoff without a person ever writing (#1586, #1380: Nova promised «una persona te
  --    escribirá» and the advisor closed it). Nova's answers do not count here.
  for r in
    select c.id, c.country, c.resolved_at
      from public.conversations c
      cross join lateral (select max(h.created_at) as at from public.handoffs h
                           where h.conversation_id = c.id and h.created_at < c.resolved_at) h
     where c.status = 'resolved' and c.resolved_at > now() - interval '24 hours' and h.at is not null
       and not ('test' = any (coalesce(c.labels, '{}')))
       and not exists (select 1 from public.messages m where m.conversation_id = c.id and m.direction = 'out' and m.author_type = 'user'
                         and not m.is_private and m.created_at > h.at and m.created_at <= c.resolved_at)
  loop
    insert into public.watchdog_events (country, conversation_id, kind, action, anchor_at, detail)
    values (r.country, r.id, 'cerrada_sin_atender', 'alerta', r.resolved_at,
            jsonb_build_object('texto', 'Se cerró después de pasarla a una persona, sin que nadie del equipo le escribiera al cliente.',
                               'cerrada_por', (select p.full_name from public.assignment_events ae join public.profiles p on p.id = ae.actor_id
                                                where ae.conversation_id = r.id order by ae.created_at desc limit 1)))
    on conflict do nothing;
    if found then v_unattended := v_unattended + 1; end if;
  end loop;

  -- 5. (0462, Gabriel 7-dic) An advisor with an assigned conversation who has not written in advisor_idle_minutes
  --    (30) of service hours: alert everyone so it gets reassigned (Jesmir: 8 conversations from 10:00 with no reply).
  for r in
    select c.id, c.country, c.assigned_at, c.assignee_user_id, p.full_name
      from public.conversations c join public.profiles p on p.id = c.assignee_user_id
     where c.status in ('open', 'pending') and c.awaiting_advisor
       and c.assigned_at < now() - make_interval(mins => v_idle_min)
       and public.is_business_open(c.country, c.brand, now())
       and public.is_business_open(c.country, c.brand, now() - make_interval(mins => v_idle_min))
       and not ('test' = any (coalesce(c.labels, '{}')))
       and not exists (select 1 from public.messages m where m.conversation_id = c.id and m.direction = 'out' and m.author_type = 'user'
                         and m.author_id = c.assignee_user_id and not m.is_private and m.created_at > c.assigned_at)
  loop
    insert into public.watchdog_events (country, conversation_id, kind, action, anchor_at, detail)
    values (r.country, r.id, 'asesor_sin_responder', 'alerta', r.assigned_at,
            jsonb_build_object('texto', coalesce(r.full_name, 'El asesor') || ' tiene esta conversación hace más de ' || v_idle_min
                                        || ' min y no ha respondido: hay que reasignarla.',
                               'asesor', r.full_name, 'asesor_id', r.assignee_user_id, 'minutos', v_idle_min))
    on conflict do nothing;
    if found then v_idle := v_idle + 1; end if;
  end loop;

  -- Events that are no longer pending: someone (Nova or a person) answered after them.
  update public.watchdog_events e set resolved_at = now(), resolution = 'respondida'
   where e.resolved_at is null and e.kind in ('sin_respuesta', 'bloqueo', 'cerrada_sin_responder')
     and app.last_answer_at(e.conversation_id) > e.created_at;
  -- 0462: closed without attention ends when a person writes; an idle advisor's alert ends when the conversation is
  -- reassigned, closed or that advisor writes.
  update public.watchdog_events e set resolved_at = now(), resolution = 'atendida_por_persona'
   where e.resolved_at is null and e.kind = 'cerrada_sin_atender'
     and exists (select 1 from public.messages m where m.conversation_id = e.conversation_id and m.created_at > e.anchor_at
                   and m.direction = 'out' and m.author_type = 'user' and not m.is_private);
  update public.watchdog_events e set resolved_at = now(),
         resolution = case when c.status not in ('open', 'pending') then 'cerrada'
                           when c.assignee_user_id is distinct from (e.detail ->> 'asesor_id')::uuid then 'reasignada'
                           else 'respondida' end
    from public.conversations c
   where c.id = e.conversation_id and e.resolved_at is null and e.kind = 'asesor_sin_responder'
     and (c.status not in ('open', 'pending')
          or c.assignee_user_id is distinct from (e.detail ->> 'asesor_id')::uuid
          or exists (select 1 from public.messages m where m.conversation_id = c.id and m.direction = 'out' and m.author_type = 'user'
                       and m.author_id = (e.detail ->> 'asesor_id')::uuid and not m.is_private and m.created_at > e.anchor_at));
  -- An audit alert closes when a person writes after it.
  update public.watchdog_events e set resolved_at = now(), resolution = 'atendida_por_persona'
   where e.resolved_at is null and e.kind = 'auditoria'
     and exists (select 1 from public.messages m where m.conversation_id = e.conversation_id and m.created_at > e.created_at
                   and m.direction = 'out' and m.author_type = 'user' and not m.is_private);

  return jsonb_build_object('reintentos', v_retry, 'traspasos', v_handoff, 'bloqueos_reprocesados', v_block,
                            'cerradas_sin_responder', v_closed, 'alertas', v_alert,
                            'cerradas_sin_atender', v_unattended, 'asesor_sin_responder', v_idle);
end $function$;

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

CREATE OR REPLACE FUNCTION public.watchdog_audit_candidates(p_limit integer DEFAULT 20, p_since interval DEFAULT '06:00:00'::interval)
 RETURNS TABLE(conversation_id uuid, last_at timestamp with time zone, signals text[])
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with cfg as (
    select make_interval(mins => greatest(1, coalesce((select (value #>> '{}')::int from public.settings where key = 'watchdog_minutes'), 3))) as wait
  ),
  conv as (
    select c.id, c.last_message_at, coalesce(a.audited_through, now() - p_since) as since
      from public.conversations c
      left join public.watchdog_audits a on a.conversation_id = c.id
     where c.last_message_at > now() - p_since and c.last_message_at < now() - (select wait from cfg)
       and (a.audited_through is null or a.audited_through < c.last_message_at)
       and not ('test' = any (coalesce(c.labels, '{}')))
       and exists (select 1 from public.ai_runs r where r.conversation_id = c.id and r.created_at > now() - p_since)
  ),
  sig as (
    select v.id, v.last_message_at, array_remove(array[
      case when exists (select 1 from public.ai_runs r where r.conversation_id = v.id and r.created_at > v.since and r.outcome in ('blocked', 'error')) then 'bloqueo_o_error' end,
      case when exists (select 1 from public.ai_runs r where r.conversation_id = v.id and r.created_at > v.since
                          and exists (select 1 from unnest(r.guard_flags) f where f like 'retry2:%' or f like 'rewrite2:%')) then 'reintentos' end,
      case when exists (select 1 from public.order_lookups o where o.conversation_id = v.id and o.created_at > v.since and not o.found) then 'pedido_no_encontrado' end,
      case when exists (select 1 from public.tool_calls t where t.conversation_id = v.id and t.created_at > v.since
                          and (t.tool in ('odoo_order_by_ref', 'odoo_dispatch', 'request_identity', 'cashea_order_status'))) then 'consulta_de_pedido' end,
      case when exists (select 1 from public.handoffs h where h.conversation_id = v.id and h.created_at > v.since) then 'traspaso' end,
      case when exists (select 1 from public.watchdog_events e where e.conversation_id = v.id and e.created_at > v.since and e.kind <> 'auditoria') then 'vigilante' end,
      case when exists (select 1 from public.messages m where m.conversation_id = v.id and m.created_at > v.since and m.direction = 'in'
                          and (kenex_meta.is_complaint(m.body) or m.body ~* '(hola\?|\?\s*\?|no entiend|eso no es|est[aá] mal|equivocad)')) then 'reclamo_o_insistencia' end,
      case when exists (select 1 from public.messages m1 join public.messages m2 on m2.conversation_id = m1.conversation_id
                          and m2.created_at > m1.created_at and m2.direction = 'in' and lower(trim(m2.body)) = lower(trim(m1.body))
                         where m1.conversation_id = v.id and m1.created_at > v.since and m1.direction = 'in' and length(trim(m1.body)) > 3) then 'cliente_repite' end
    ], null) as signals
    from conv v
  )
  select s.id, s.last_message_at, s.signals from sig s where cardinality(s.signals) > 0
  order by s.last_message_at limit greatest(1, least(p_limit, 50))
$function$;


-- Aviso emergente para TODO el equipo del país (Gabriel: «una alerta a todos»): asesores que no han respondido.
create or replace function public.team_popups(p_country text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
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
       and e.created_at > now() - interval '12 hours'
       and (v_brands is null or cv.brand = any (v_brands))), '[]'::jsonb);
end $$;
revoke all on function public.team_popups(text) from public, anon;
grant execute on function public.team_popups(text) to authenticated;
