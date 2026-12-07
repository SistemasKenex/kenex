-- 0459: vigilante de conversaciones + copia local de las órdenes de Cashea (Gabriel, 7-dic-2026).
--
-- «Necesitamos un vigilante que pase 3 min después por la conversación y confirme que todo vaya bien… no podemos dejar
-- algo al aire.» Decisiones de Gabriel (7-dic): reintenta y alerta; la IA revisa el contenido solo en conversaciones
-- con señales de riesgo y no le escribe al cliente.
--
--  * watchdog_sweep() (cada minuto, SQL puro):
--      - sin_respuesta: el último mensaje del cliente lleva 3 min sin respuesta y la IA está a cargo (o esperando a la
--        persona tras un traspaso, 0430) → relanza el turno de Nova una vez; si 3 min después sigue sin respuesta,
--        traspaso a una persona (si aún era de la IA) y alerta.
--      - bloqueo: un turno bloqueado por el verificador (el cliente recibió el mensaje de espera) → Nova lo reprocesa
--        una vez (Gabriel, 6-dic: «si el vigilante frena, reprocesar»); si vuelve a bloquearse, solo alerta.
--      - cerrada_sin_responder: la conversación se resolvió con el último mensaje del cliente sin contestar (#1160).
--    No toca conversaciones que lleva una persona que ya escribió: para esas está la alerta de SLA (0455).
--  * Auditoría con IA (función guardian, acción audit): Haiku revisa las conversaciones con riesgo 3 min después de la
--    última actividad y deja una alerta si encuentra un problema (watchdog_audits, watchdog_events kind auditoria).
--  * cashea_orders: la API de Cashea no busca por número y lista de la más reciente a la más vieja; Cubitt tiene
--    ~1.000 órdenes al día, así que revisar las 500 últimas cubría menos de un día (#1251). La función guardian
--    (acción cashea_sync) copia las órdenes cada 5 min. Sin datos personales: ni nombre ni cédula del comprador.

-- ── Cashea ────────────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.cashea_orders (
  brand text not null check (brand in ('cubitt', 'casio')),
  order_id bigint not null,
  country text not null default 'VE',
  created_at timestamptz not null,
  status text,            -- OPEN | IN_PROGRESS | CANCELLED
  delivery_status text,   -- TO_DELIVER | DELIVERED
  channel text,           -- IN_STORE | IN_APP | WEB_CHECKOUT
  store text,
  amount numeric,
  products jsonb not null default '[]'::jsonb,  -- [{name, qty}]
  delivery_type text,
  synced_at timestamptz not null default now(),
  primary key (brand, order_id)
);
create index if not exists cashea_orders_order_id on public.cashea_orders (order_id);
create index if not exists cashea_orders_created on public.cashea_orders (brand, created_at desc);
alter table public.cashea_orders enable row level security;
revoke all on public.cashea_orders from anon, authenticated;
comment on table public.cashea_orders is 'Copia de solo lectura de las órdenes de Cashea (función guardian, cada 5 min). Sin datos del comprador. 0459.';

-- ── Vigilante ─────────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.watchdog_events (
  id uuid primary key default gen_random_uuid(),
  country text not null,
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  kind text not null check (kind in ('sin_respuesta', 'bloqueo', 'cerrada_sin_responder', 'auditoria')),
  action text not null check (action in ('reintento', 'traspaso', 'alerta')),
  anchor_at timestamptz not null,  -- the customer message, run or audit it is about (dedupe)
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid,
  resolution text
);
create unique index if not exists watchdog_events_dedupe on public.watchdog_events (conversation_id, kind, action, anchor_at);
create index if not exists watchdog_events_open on public.watchdog_events (country, created_at desc) where resolved_at is null;
alter table public.watchdog_events enable row level security;
revoke all on public.watchdog_events from anon, authenticated;

create table if not exists public.watchdog_audits (
  conversation_id uuid primary key references public.conversations (id) on delete cascade,
  audited_through timestamptz not null,  -- last message the audit read
  status text not null check (status in ('ok', 'revisar', 'error')),
  result jsonb not null default '{}'::jsonb,
  signals text[] not null default '{}',
  model text,
  cost_usd numeric not null default 0,
  audited_at timestamptz not null default now()
);
alter table public.watchdog_audits enable row level security;
revoke all on public.watchdog_audits from anon, authenticated;

insert into public.settings (key, value) values ('watchdog_enabled', 'true'::jsonb), ('watchdog_minutes', '3'::jsonb)
on conflict (key) do nothing;

/** Hands a conversation the AI was handling to a person (same steps as motor_save_turn's handoff). */
create or replace function app.watchdog_handoff(p_conversation_id uuid, p_summary text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare c public.conversations%rowtype; v_queue uuid; v_vertical text;
begin
  select * into c from public.conversations where id = p_conversation_id for update;
  if not found or c.handled_by <> 'ai' then return null; end if;
  insert into public.handoffs (conversation_id, country, reason, summary) values (c.id, c.country, 'vigilante', p_summary);
  insert into public.messages (conversation_id, country, direction, author_type, kind, body, is_private)
  values (c.id, c.country, 'out', 'ai', 'note', 'Traspaso del vigilante: ' || p_summary, true);
  v_vertical := coalesce(c.vertical, 'info');
  select q.id into v_queue from public.queues q
   where q.country = c.country and q.active and (q.brand is null or q.brand = c.brand)
     and q.vertical = v_vertical and (q.channel_kind is null or q.channel_kind = c.channel_kind)
   order by (q.brand is not null) desc, (q.channel_kind is not null) desc limit 1;
  update public.conversations set queue_id = coalesce(v_queue, queue_id), agent_due_at = null, human_replied_at = null where id = c.id;
  return public.assign_conversation(c.id, 'ai_handoff');
end $$;
revoke all on function app.watchdog_handoff(uuid, text) from public, anon, authenticated;

/** Last message that answers the customer: AI or person, visible, not a note or event; system messages count except the survey. */
create or replace function app.last_answer_at(p_conversation_id uuid)
returns timestamptz language sql stable security definer set search_path = '' as $$
  select max(m.created_at) from public.messages m
   where m.conversation_id = p_conversation_id and m.direction = 'out' and not m.is_private
     and m.kind not in ('note', 'event')
     and (m.author_type in ('ai', 'user') or (m.author_type = 'system' and coalesce(m.payload->>'type', '') <> 'csat'))
$$;

create or replace function public.watchdog_sweep()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_min int := greatest(1, coalesce((select (value #>> '{}')::int from public.settings where key = 'watchdog_minutes'), 3));
  v_wait interval := make_interval(mins => v_min);
  r record;
  v_retry int := 0; v_handoff int := 0; v_block int := 0; v_closed int := 0; v_alert int := 0;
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
               app.last_answer_at(c.id) as last_out) x
     where c.last_inbound_at > now() - interval '24 hours' and c.last_inbound_at < now() - v_wait
       and app.ai_active(c.handled_by, c.ai_paused, c.human_replied_at, c.status)
       and x.last_in > coalesce(x.last_out, '-infinity'::timestamptz) and x.last_in < now() - v_wait
       and (c.agent_lock_until is null or c.agent_lock_until < now())          -- not running right now
       and (c.agent_due_at is null or c.agent_due_at < now() - v_wait)        -- not scheduled
       -- Nova chose not to answer on purpose («ok», «gracias»): a run after the message ended silent by design
       and not exists (select 1 from public.ai_runs ar where ar.conversation_id = c.id and ar.created_at > x.last_in
                         and ar.outcome = 'silent' and ar.model is not null)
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

  -- Events that are no longer pending: someone (Nova or a person) answered after them.
  update public.watchdog_events e set resolved_at = now(), resolution = 'respondida'
   where e.resolved_at is null and e.kind in ('sin_respuesta', 'bloqueo', 'cerrada_sin_responder')
     and app.last_answer_at(e.conversation_id) > e.created_at;
  -- An audit alert closes when a person writes after it.
  update public.watchdog_events e set resolved_at = now(), resolution = 'atendida_por_persona'
   where e.resolved_at is null and e.kind = 'auditoria'
     and exists (select 1 from public.messages m where m.conversation_id = e.conversation_id and m.created_at > e.created_at
                   and m.direction = 'out' and m.author_type = 'user' and not m.is_private);

  return jsonb_build_object('reintentos', v_retry, 'traspasos', v_handoff, 'bloqueos_reprocesados', v_block,
                            'cerradas_sin_responder', v_closed, 'alertas', v_alert);
end $$;
revoke all on function public.watchdog_sweep() from public, anon, authenticated;

/**
 * Conversations for the AI audit: quiet for N minutes, not audited since their last message, with risk signals since the
 * last audit (or 6 h). Called by the guardian function (service role).
 */
create or replace function public.watchdog_audit_candidates(p_limit int default 20, p_since interval default interval '6 hours')
returns table (conversation_id uuid, last_at timestamptz, signals text[])
language sql stable security definer set search_path = '' as $$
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
                          and m.body ~* '(no me (han )?respond|nadie (me )?respond|sigo esperando|hola\?|\?\s*\?|no entiend|eso no es|est[aá] mal|equivocad|reclamo|estafa|denuncia)') then 'reclamo_o_insistencia' end,
      case when exists (select 1 from public.messages m1 join public.messages m2 on m2.conversation_id = m1.conversation_id
                          and m2.created_at > m1.created_at and m2.direction = 'in' and lower(trim(m2.body)) = lower(trim(m1.body))
                         where m1.conversation_id = v.id and m1.created_at > v.since and m1.direction = 'in' and length(trim(m1.body)) > 3) then 'cliente_repite' end
    ], null) as signals
    from conv v
  )
  select s.id, s.last_message_at, s.signals from sig s where cardinality(s.signals) > 0
  order by s.last_message_at limit greatest(1, least(p_limit, 50))
$$;
revoke all on function public.watchdog_audit_candidates(int, interval) from public, anon, authenticated;

-- ── Alerts: the vigilante's open events join the chip (0455) ─────────────────────────────────────────────────────
create or replace function public.admin_alerts(p_country text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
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
$$;

/** «Marcar revisada» on a vigilante alert (admin and supervision of the country). */
create or replace function public.watchdog_resolve(p_event_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_country text;
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  select country into v_country from public.watchdog_events where id = p_event_id;
  if v_country is null then raise exception 'Alerta no encontrada'; end if;
  if not (app.is_platform_admin() or app.has_role(v_country, array['admin', 'supervisor'])) then
    raise exception 'Solo admin y supervisión' using errcode = '42501';
  end if;
  update public.watchdog_events set resolved_at = now(), resolved_by = auth.uid(), resolution = 'revisada'
   where id = p_event_id and resolved_at is null;
end $$;
revoke all on function public.watchdog_resolve(uuid) from public, anon;
grant execute on function public.watchdog_resolve(uuid) to authenticated;

-- ── Schedules ─────────────────────────────────────────────────────────────────────────────────────────────────────
select cron.schedule('kenex-watchdog', '* * * * *', $c$select public.watchdog_sweep()$c$);
select cron.schedule('kenex-watchdog-audit', '1-59/2 * * * *', $c$select public.motor_call('guardian', '{"action":"audit"}'::jsonb, 120000)$c$);
select cron.schedule('kenex-cashea-sync', '*/5 * * * *', $c$select public.motor_call('guardian', '{"action":"cashea_sync"}'::jsonb, 120000)$c$);
select cron.schedule('kenex-cashea-sync-deep', '23 * * * *', $c$select public.motor_call('guardian', '{"action":"cashea_sync","pages":25}'::jsonb, 300000)$c$);
select cron.schedule('kenex-watchdog-retention', '29 7 * * *',
  $c$delete from public.watchdog_events where created_at < now() - interval '180 days'; delete from public.cashea_orders where created_at < now() - interval '400 days'$c$);
