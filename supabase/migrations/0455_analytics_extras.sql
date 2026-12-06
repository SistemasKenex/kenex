-- 0455 · Analítica, segunda parte (Gabriel, 6-dic-2026: «sí, hazlo e incluye esas otras»):
--   1. Pedidos detectados automáticamente: conversation_orders.source = 'auto' lo escribe la función analytics-jobs
--      (cron cada 30 min) cuando un cliente que recibió link de compra o pasó a pago asistido aparece en Odoo con una
--      orden en los 7 días siguientes (cruce por teléfono, correo o cédula que dio en el chat). Nova NO usa esas órdenes.
--   2. Lo que Nova no supo responder (admin_kb_gaps): traspasos por falta de información, búsquedas de catálogo o KB sin
--      resultados y respuestas «no tengo esa información». La agrupación con IA vive en analytics-jobs (action gaps).
--   3. Alertas para supervisión (admin_alerts): esperando asesor más allá del SLA y conversaciones sin asignar.
--   4. Resumen semanal (analytics_digests): lunes 8:00 a. m. de cada país, escrito con IA; correo a los destinatarios
--      de settings.analytics_digest_recipients cuando Resend tenga el dominio verificado.
--   5. Turnos: presence_slots registra cada 5 minutos quién está conectado (desde el heartbeat de user_presence) y la
--      analítica compara la demanda por hora con los asesores conectados y los que escribieron.
-- El cuerpo de admin_analytics pasa a app.analytics_build (sin chequeo de rol) para que el resumen semanal lo use con
-- service_role; admin_analytics sigue igual por fuera (chequeo de rol y marca + build).

-- ── 5. presencia por franjas de 5 minutos ──────────────────────────────────
create table if not exists public.presence_slots (
  user_id uuid not null references public.profiles(id) on delete cascade,
  slot    timestamptz not null,
  status  text not null check (status in ('online', 'away', 'offline')),
  primary key (user_id, slot)
);
create index if not exists presence_slots_slot_idx on public.presence_slots (slot);
alter table public.presence_slots enable row level security;
revoke all on public.presence_slots from anon, authenticated;
grant all on public.presence_slots to service_role;

create or replace function kenex_meta.log_presence()
returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.presence_slots (user_id, slot, status)
  values (new.user_id, date_bin('5 minutes', now(), timestamptz '2000-01-01'), new.status)
  on conflict (user_id, slot) do update
    set status = case when public.presence_slots.status = 'online' or excluded.status = 'online' then 'online' else excluded.status end;
  return null;
end $$;
revoke all on function kenex_meta.log_presence() from public, anon, authenticated;
drop trigger if exists user_presence_log on public.user_presence;
create trigger user_presence_log after insert or update on public.user_presence
  for each row execute function kenex_meta.log_presence();

select cron.unschedule(jobid) from cron.job where jobname = 'kenex-presence-slots-retention';
select cron.schedule('kenex-presence-slots-retention', '17 7 * * *',
  $c$delete from public.presence_slots where slot < now() - interval '400 days'$c$);

-- ── analítica: constructor sin chequeo de rol ──────────────────────────────
create or replace function app.analytics_build(p_country text, p_brand text, p_brands text[], p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz     text;
  v_brands text[];
  v_d0     date := least(p_from, p_to);
  v_d1     date := greatest(p_from, p_to);
  v_t0     timestamptz;
  v_t1     timestamptz;
  v_len    int;
  v_out    jsonb;
begin
  v_brands := p_brands;  -- null = todas
  select c.timezone into v_tz from public.countries c where c.code = p_country;
  v_tz := coalesce(v_tz, 'UTC');
  v_t0 := v_d0::timestamp at time zone v_tz;
  v_t1 := (v_d1 + 1)::timestamp at time zone v_tz;
  v_len := v_d1 - v_d0 + 1;

  with ok_conv as (
    select cv.* from public.conversations cv
     where cv.country = p_country
       and (p_brand is null or cv.brand = p_brand) and (v_brands is null or cv.brand = any (v_brands))
       and not ('test' = any (coalesce(cv.labels, '{}')))
  ),
  c as (select * from ok_conv where created_at >= v_t0 and created_at < v_t1),
  days as (select g::date as d from generate_series(v_d0, v_d1, interval '1 day') g),
  hand as (
    select h.*, (h.created_at at time zone v_tz)::date as d,
      (select min(m.created_at) from public.messages m where m.conversation_id = h.conversation_id and m.author_type = 'user' and m.created_at >= h.created_at) as answered_at,
      (select m.author_id from public.messages m where m.conversation_id = h.conversation_id and m.author_type = 'user' and m.created_at >= h.created_at order by m.created_at limit 1) as answered_by,
      coalesce((select q.sla_first_reply_min from public.queues q join ok_conv o on o.queue_id = q.id where o.id = h.conversation_id), 15) as sla_min
    from public.handoffs h join ok_conv o on o.id = h.conversation_id
    where h.created_at >= v_t0 and h.created_at < v_t1
  ),
  firsts as (
    select c.id, c.channel_kind, c.created_at,
      (select min(m.created_at) from public.messages m where m.conversation_id = c.id and m.author_type = 'contact') as first_in,
      (select min(m.created_at) from public.messages m where m.conversation_id = c.id and m.author_type = 'ai' and m.direction = 'out') as first_ai,
      exists (select 1 from public.handoffs h where h.conversation_id = c.id) as handed,
      exists (select 1 from public.messages m where m.conversation_id = c.id and m.author_type = 'user') as human
    from c
  ),
  umsg0 as (  -- advisor messages of the period + since when the customer is waiting for a person: the later of the
              -- previous advisor message and the previous handoff (AI holding messages do not stop the clock)
    select m.id, m.conversation_id, m.author_id, m.created_at,
      greatest(
        (select max(mo.created_at) from public.messages mo
          where mo.conversation_id = m.conversation_id and mo.author_type = 'user' and mo.direction = 'out'
            and not coalesce(mo.is_private, false) and mo.created_at < m.created_at),
        (select max(h.created_at) from public.handoffs h where h.conversation_id = m.conversation_id and h.created_at < m.created_at)
      ) as since
    from public.messages m join ok_conv o on o.id = m.conversation_id
    where m.author_type = 'user' and m.direction = 'out' and not coalesce(m.is_private, false)
      and m.created_at >= v_t0 and m.created_at < v_t1
  ),
  umsg as (  -- first customer message after that point = what this advisor message answers (null = advisor spoke first)
    select u.*,
      (select min(mi.created_at) from public.messages mi
        where mi.conversation_id = u.conversation_id and mi.author_type = 'contact'
          and mi.created_at < u.created_at and mi.created_at > u.since) as waiting_since
    from umsg0 u
  ),
  inb as (
    select m.created_at from public.messages m join ok_conv o on o.id = m.conversation_id
     where m.author_type = 'contact' and m.created_at >= v_t0 and m.created_at < v_t1
  ),
  won as (
    select distinct on (se.conversation_id) se.conversation_id, se.actor, se.actor_id, se.created_at, o.brand
      from public.stage_events se join ok_conv o on o.id = se.conversation_id
     where se.to_key = 'won' and se.created_at >= v_t0 and se.created_at < v_t1
     order by se.conversation_id, se.created_at
  ),
  won_amt as (
    select w.*, coalesce((select sum(i.qty * i.price_usd) from public.conversation_cart_items i where i.conversation_id = w.conversation_id), 0) as usd
      from won w
  ),
  lost as (
    select distinct on (se.conversation_id) se.conversation_id, se.reason
      from public.stage_events se join ok_conv o on o.id = se.conversation_id
     where se.to_key = 'lost' and se.created_at >= v_t0 and se.created_at < v_t1
     order by se.conversation_id, se.created_at
  ),
  links as (
    select m.conversation_id, m.created_at, (m.created_at at time zone v_tz)::date as d, o.brand,
           nullif(m.payload->'cart_checkout'->>'subtotal_usd', '')::numeric as usd
      from public.messages m join ok_conv o on o.id = m.conversation_id
     where m.created_at >= v_t0 and m.created_at < v_t1 and m.payload ? 'cart_checkout'
  ),
  ords as (
    select co.*, o.brand, app.order_usd(p_country, co.summary, (co.linked_at at time zone v_tz)::date) as usd
      from public.conversation_orders co join ok_conv o on o.id = co.conversation_id
     where co.linked_at >= v_t0 and co.linked_at < v_t1
  ),
  ventas_stages as (
    select s.key, s.name, s.kind, s.position
      from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id
     where p.country = p_country and p.vertical = 'ventas' and p.active and s.active
  ),
  ventas_reach as (  -- furthest open stage each sales conversation of the period reached
    select c.id,
      greatest(
        coalesce((select max(vs.position) from public.stage_events se join ventas_stages vs on vs.key = se.to_key
                   where se.conversation_id = c.id and vs.kind = 'open'), -1),
        coalesce((select vs.position from public.pipeline_stages ps join ventas_stages vs on vs.key = ps.key
                   where ps.id = c.stage_id and vs.kind = 'open' and c.vertical = 'ventas'), -1)
      ) as maxpos,
      exists (select 1 from public.stage_events se where se.conversation_id = c.id and se.to_key = 'won') as is_won,
      exists (select 1 from public.stage_events se where se.conversation_id = c.id and se.to_key = 'lost') as is_lost
    from c
    where c.vertical = 'ventas'
       or exists (select 1 from public.stage_events se join ventas_stages vs on vs.key = se.to_key where se.conversation_id = c.id)
  ),
  cs as (
    select s.* from public.csat_surveys s
     where s.country = p_country and not s.is_test
       and (p_brand is null or s.brand = p_brand) and (v_brands is null or s.brand = any (v_brands))
       and coalesce(s.sent_at, s.created_at) >= v_t0 and coalesce(s.sent_at, s.created_at) < v_t1
  ),
  staff as (  -- advisors of the country (support roles or round-robin members), test accounts out
    select m.user_id from public.memberships m join public.profiles pr on pr.id = m.user_id
     where m.active and m.country = p_country and m.role in ('agent', 'supervisor') and coalesce(pr.email, '') not ilike '%@kenex.test'
    union
    select qm.user_id from public.queue_members qm join public.queues q on q.id = qm.queue_id join public.profiles pr on pr.id = qm.user_id
     where qm.active and q.country = p_country and coalesce(pr.email, '') not ilike '%@kenex.test'
  ),
  pres as (  -- distinct advisors online per local day-hour (5-minute heartbeat slots, 0455)
    select date_trunc('hour', ps.slot at time zone v_tz) as hh, count(distinct ps.user_id) as n
      from public.presence_slots ps join staff s on s.user_id = ps.user_id
     where ps.status = 'online' and ps.slot >= v_t0 and ps.slot < v_t1
     group by 1
  ),
  people as (
    select u.user_id from (
      select a.user_id from public.assignment_events a join ok_conv o on o.id = a.conversation_id
       where a.user_id is not null and a.result = 'assigned' and a.created_at >= v_t0 and a.created_at < v_t1
      union select author_id from umsg where author_id is not null
      union select actor_id from won where actor = 'user' and actor_id is not null
    ) u group by u.user_id
  )
  select jsonb_build_object(
    'tz', v_tz, 'from', v_d0, 'to', v_d1, 'days_n', v_len,
    'brands', to_jsonb(v_brands),
    'kpis', app.analytics_kpis(p_country, p_brand, v_brands, v_t0, v_t1),
    'prev', app.analytics_kpis(p_country, p_brand, v_brands, v_t0 - make_interval(days => v_len), v_t0),
    'daily', (select jsonb_agg(jsonb_build_object(
        'd', dd.d,
        'convs', (select count(*) from c where (c.created_at at time zone v_tz)::date = dd.d),
        'ai_only', (select count(*) from firsts f where (f.created_at at time zone v_tz)::date = dd.d and not f.handed and not f.human),
        'handoffs', (select count(*) from hand h where h.d = dd.d),
        'won', (select count(*) from won w where (w.created_at at time zone v_tz)::date = dd.d),
        'links', (select count(*) from links l where l.d = dd.d)
      ) order by dd.d) from days dd),
    'heat', (select coalesce(jsonb_agg(jsonb_build_object('dow', dow, 'h', h, 'n', n)), '[]') from (
        select extract(isodow from created_at at time zone v_tz)::int as dow, extract(hour from created_at at time zone v_tz)::int as h, count(*) as n
          from inb group by 1, 2) x),
    'by_channel', (select coalesce(jsonb_agg(jsonb_build_object('k', k, 'n', n, 'ai_only', a)), '[]') from (
        select f.channel_kind as k, count(*) as n, count(*) filter (where not f.handed and not f.human) as a from firsts f group by 1 order by 2 desc) x),
    'by_brand', (select coalesce(jsonb_agg(jsonb_build_object('k', k, 'n', n)), '[]') from (
        select c.brand as k, count(*) as n from c group by 1 order by 2 desc) x),
    'by_vertical', (select coalesce(jsonb_agg(jsonb_build_object('k', k, 'n', n)), '[]') from (
        select coalesce(c.vertical, 'sin_tema') as k, count(*) as n from c group by 1 order by 2 desc) x),
    'handoff_reasons', (select coalesce(jsonb_agg(jsonb_build_object('k', k, 'n', n)), '[]') from (
        select h.reason as k, count(*) as n from hand h group by 1 order by 2 desc) x),
    'ai', (select jsonb_build_object(
        'turns', count(*),
        'cost', coalesce(sum(a.cost_usd), 0),
        'latency_p50', percentile_cont(0.5) within group (order by a.latency_ms),
        'latency_p90', percentile_cont(0.9) within group (order by a.latency_ms),
        'outcomes', (select coalesce(jsonb_agg(jsonb_build_object('k', k, 'n', n)), '[]') from (
            select a2.outcome as k, count(*) as n from public.ai_runs a2 join ok_conv o on o.id = a2.conversation_id
             where a2.created_at >= v_t0 and a2.created_at < v_t1 group by 1 order by 2 desc) y),
        'first_p50', (select percentile_cont(0.5) within group (order by extract(epoch from first_ai - first_in)) from firsts where first_ai > first_in),
        'first_p90', (select percentile_cont(0.9) within group (order by extract(epoch from first_ai - first_in)) from firsts where first_ai > first_in),
        'msgs', (select count(*) from public.messages m join ok_conv o on o.id = m.conversation_id
                  where m.author_type = 'ai' and m.direction = 'out' and m.created_at >= v_t0 and m.created_at < v_t1)
      ) from public.ai_runs a join ok_conv o on o.id = a.conversation_id where a.created_at >= v_t0 and a.created_at < v_t1),
    'times', jsonb_build_object(
        'human_first_p50', (select percentile_cont(0.5) within group (order by extract(epoch from answered_at - created_at)) from hand where answered_at is not null),
        'human_first_p90', (select percentile_cont(0.9) within group (order by extract(epoch from answered_at - created_at)) from hand where answered_at is not null),
        'handoffs', (select count(*) from hand),
        'handoffs_answered', (select count(*) from hand where answered_at is not null),
        'handoffs_in_sla', (select count(*) from hand where answered_at is not null and answered_at - created_at <= make_interval(mins => sla_min)),
        'reply_p50', (select percentile_cont(0.5) within group (order by extract(epoch from created_at - waiting_since)) from umsg where waiting_since is not null),
        'reply_p90', (select percentile_cont(0.9) within group (order by extract(epoch from created_at - waiting_since)) from umsg where waiting_since is not null),
        'resolution_p50', (select percentile_cont(0.5) within group (order by extract(epoch from resolved_at - created_at)) from c where resolved_at is not null),
        'resolution_p90', (select percentile_cont(0.9) within group (order by extract(epoch from resolved_at - created_at)) from c where resolved_at is not null)
      ),
    'now', jsonb_build_object(  -- snapshot, not the period
        'open', (select count(*) from ok_conv where status <> 'resolved'),
        'open_ai', (select count(*) from ok_conv where status <> 'resolved' and handled_by = 'ai'),
        'awaiting', (select count(*) from ok_conv where awaiting_advisor),
        'oldest_wait_s', (select extract(epoch from now() - min(last_inbound_at)) from ok_conv where awaiting_advisor),
        'unassigned', (select count(*) from ok_conv where status <> 'resolved' and handled_by = 'human' and assignee_user_id is null)
      ),
    'advisors', (select coalesce(jsonb_agg(x order by (x->>'msgs')::int desc), '[]') from (
        select jsonb_build_object(
          'user_id', p.user_id,
          'name', coalesce(pr.full_name, pr.email, 'Sin nombre'),
          'assigned', (select count(distinct a.conversation_id) from public.assignment_events a join ok_conv o on o.id = a.conversation_id
                        where a.user_id = p.user_id and a.result = 'assigned' and a.created_at >= v_t0 and a.created_at < v_t1),
          'attended', (select count(distinct conversation_id) from umsg where author_id = p.user_id),
          'msgs', (select count(*) from umsg where author_id = p.user_id),
          'first_p50', (select percentile_cont(0.5) within group (order by extract(epoch from answered_at - created_at)) from hand where answered_by = p.user_id),
          'reply_p50', (select percentile_cont(0.5) within group (order by extract(epoch from created_at - waiting_since)) from umsg where author_id = p.user_id and waiting_since is not null),
          'resolved', (select count(*) from ok_conv o where o.assignee_user_id = p.user_id and o.resolved_at >= v_t0 and o.resolved_at < v_t1),
          'open_now', (select count(*) from ok_conv o where o.assignee_user_id = p.user_id and o.status <> 'resolved'),
          'won', (select count(*) from won_amt w where w.actor = 'user' and w.actor_id = p.user_id),
          'won_usd', (select coalesce(sum(usd), 0) from won_amt w where w.actor = 'user' and w.actor_id = p.user_id),
          'orders', (select count(*) from ords where linked_by = p.user_id),
          'csat_n', (select count(*) from cs where cs.assignee_user_id = p.user_id and cs.score is not null),
          'csat_avg', (select avg(cs.score) from cs where cs.assignee_user_id = p.user_id and cs.score is not null)
        ) as x
        from people p left join public.profiles pr on pr.id = p.user_id
      ) t),
    'sales', jsonb_build_object(
        'funnel', (select coalesce(jsonb_agg(jsonb_build_object('key', vs.key, 'name', vs.name, 'n',
                      (select count(*) from ventas_reach r where r.maxpos >= vs.position or r.is_won)) order by vs.position), '[]')
                    from ventas_stages vs where vs.kind = 'open'),
        'convs', (select count(*) from ventas_reach),
        'won_any', (select count(*) from ventas_reach where is_won),
        'lost_any', (select count(*) from ventas_reach where is_lost),
        'won', (select count(*) from won_amt),
        'won_usd', (select coalesce(sum(usd), 0) from won_amt),
        'won_by_ai', (select count(*) from won_amt where actor = 'ai'),
        'won_by_user', (select count(*) from won_amt where actor = 'user'),
        'lost', (select count(*) from lost),
        'lost_reasons', (select coalesce(jsonb_agg(jsonb_build_object('k', k, 'n', n)), '[]') from (
            select coalesce(nullif(btrim(reason), ''), 'Sin motivo') as k, count(*) as n from lost group by 1 order by 2 desc limit 8) x),
        'links', (select count(*) from links),
        'links_convs', (select count(distinct conversation_id) from links),
        'links_usd', (select coalesce(sum(usd), 0) from links),
        'orders', (select count(*) from ords),
        'orders_convs', (select count(distinct conversation_id) from ords),
        'orders_usd', (select coalesce(sum(usd), 0) from ords),
        'orders_auto', (select count(*) from ords where source = 'auto'),
        'orders_from_links', (select count(distinct o.conversation_id) from ords o where exists (select 1 from links l where l.conversation_id = o.conversation_id)),
        'pago_asistido', (select count(*) from hand where reason = 'pago_asistido'),
        'by_brand', (select coalesce(jsonb_agg(jsonb_build_object('k', b, 'won', w, 'won_usd', wu, 'links', l, 'orders', od, 'orders_usd', ou)), '[]') from (
            select b.b,
              (select count(*) from won_amt where brand = b.b) as w,
              (select coalesce(sum(usd), 0) from won_amt where brand = b.b) as wu,
              (select count(*) from links where brand = b.b) as l,
              (select count(*) from ords where brand = b.b) as od,
              (select coalesce(sum(usd), 0) from ords where brand = b.b) as ou
            from (select distinct brand as b from c union select brand from won_amt union select brand from ords) b where b.b is not null) x),
        'top_products', (select coalesce(jsonb_agg(jsonb_build_object('k', k, 'qty', q, 'usd', u)), '[]') from (
            select i.product_title as k, sum(i.qty) as q, sum(i.qty * i.price_usd) as u
              from won_amt w join public.conversation_cart_items i on i.conversation_id = w.conversation_id
             group by 1 order by 3 desc nulls last limit 8) x)
      ),
    'service', (select coalesce(jsonb_agg(jsonb_build_object('vertical', v, 'stages', st)), '[]') from (
        select p.vertical as v, (
          select jsonb_agg(jsonb_build_object('key', s.key, 'name', s.name, 'kind', s.kind,
                   'now', (select count(*) from ok_conv o where o.stage_id = s.id and o.status <> 'resolved'),
                   'period', (select count(distinct se.conversation_id) from public.stage_events se join ok_conv o on o.id = se.conversation_id
                               where se.to_key = s.key and o.vertical = p.vertical and se.created_at >= v_t0 and se.created_at < v_t1))
                 order by s.position)
            from public.pipeline_stages s where s.pipeline_id = p.id and s.active) as st
        from public.pipelines p where p.country = p_country and p.active and p.vertical in ('pedidos', 'garantias')) x),
    'topics', jsonb_build_object(
        'intents', (select coalesce(jsonb_agg(jsonb_build_object('k', k, 'n', n)), '[]') from (
            select coalesce(c.intent, 'otro') as k, count(*) as n from c group by 1 order by 2 desc limit 10) x),
        'offered', (select coalesce(jsonb_agg(jsonb_build_object('k', k, 'n', n, 'convs', cv, 'usd', u)), '[]') from (
            select m.payload->>'title' as k, count(*) as n, count(distinct m.conversation_id) as cv, max(nullif(m.payload->>'price_usd', '')::numeric) as u
              from public.messages m join ok_conv o on o.id = m.conversation_id
             where m.author_type = 'ai' and m.payload ? 'product_id' and m.created_at >= v_t0 and m.created_at < v_t1
             group by 1 order by 3 desc, 2 desc limit 10) x),
        'interest', (select coalesce(jsonb_agg(jsonb_build_object('k', k, 'n', n)), '[]') from (
            select p as k, count(distinct c.id) as n from c, unnest(coalesce(c.products, '{}')) p group by 1 order by 2 desc limit 10) x),
        'carts', (select coalesce(jsonb_agg(jsonb_build_object('k', k, 'n', n, 'qty', q)), '[]') from (
            select i.product_title as k, count(distinct i.conversation_id) as n, sum(i.qty) as q
              from public.conversation_cart_items i join ok_conv o on o.id = i.conversation_id
             where i.created_at >= v_t0 and i.created_at < v_t1 group by 1 order by 2 desc limit 10) x)
      ),
    'staffing', jsonb_build_object(
        'presence_since', (select min(slot) from public.presence_slots),
        'presence_days', (select count(distinct (hh)::date) from pres),
        'hours', (select jsonb_agg(jsonb_build_object(
            'h', hr,
            'inbound', (select count(*) from inb where extract(hour from created_at at time zone v_tz) = hr),
            'handoffs', (select count(*) from hand where extract(hour from created_at at time zone v_tz) = hr),
            'online', (select coalesce(sum(n), 0) from pres where extract(hour from hh) = hr),
            'writers', (select count(*) from (select distinct date_trunc('hour', u.created_at at time zone v_tz), u.author_id from umsg u
                                               where extract(hour from u.created_at at time zone v_tz) = hr) w)
          ) order by hr) from generate_series(0, 23) hr)
      ),
    'gaps_n', (select count(*) from public.handoffs h join ok_conv o on o.id = h.conversation_id
                where h.reason in ('kb_sin_respuesta', 'fuera_de_alcance_repetido') and h.created_at >= v_t0 and h.created_at < v_t1)
            + (select count(*) from public.tool_calls t join ok_conv o on o.id = t.conversation_id
                where t.tool in ('catalog_search', 'kb_search') and t.result_summary like '{"resultados":[]%' and t.created_at >= v_t0 and t.created_at < v_t1),
    'csat', jsonb_build_object(
        'sent', (select count(*) from cs where sent_at is not null),
        'answered', (select count(*) from cs where score is not null),
        'avg', (select avg(score) from cs where score is not null),
        'nps', (select case when count(*) = 0 then null else round(100.0 * (count(*) filter (where score >= 9) - count(*) filter (where score <= 6)) / count(*)) end from cs where score is not null),
        'dist', (select coalesce(jsonb_agg(jsonb_build_object('s', s, 'n', n) order by s), '[]') from (select score as s, count(*) as n from cs where score is not null group by 1) x),
        'ai', (select avg(score) from cs where score is not null and handled_by = 'ai'),
        'human', (select avg(score) from cs where score is not null and handled_by = 'human')
      )
  ) into v_out;
  return v_out;
end
$$;
revoke all on function app.analytics_build(text, text, text[], date, date) from public, anon, authenticated;
grant execute on function app.analytics_build(text, text, text[], date, date) to service_role;

create or replace function public.admin_analytics(p_country text, p_brand text, p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or app.has_role(p_country, array['admin', 'supervisor'])) then
    raise exception 'Solo admin y supervisión ven la analítica' using errcode = '42501';
  end if;
  if greatest(p_from, p_to) - least(p_from, p_to) > 400 then raise exception 'Periodo máximo: 400 días' using errcode = '22023'; end if;
  if p_brand is not null and not app.brand_ok(p_country, p_brand) then
    raise exception 'No tienes acceso a esa marca' using errcode = '42501';
  end if;
  return app.analytics_build(p_country, p_brand, app.my_brands(p_country), least(p_from, p_to), greatest(p_from, p_to));
end
$$;
revoke all on function public.admin_analytics(text, text, date, date) from public, anon;
grant execute on function public.admin_analytics(text, text, date, date) to authenticated;

-- ── 2. lo que Nova no supo responder ───────────────────────────────────────
-- Filas: kind = traspaso (kb_sin_respuesta / fuera_de_alcance_repetido, detalle = resumen del traspaso),
-- catalogo (catalog_search sin resultados, detalle = lo que buscó), kb (kb_search sin resultados),
-- sin_dato (Nova dijo que no tiene la información, detalle = su respuesta). question = último mensaje del cliente.
create or replace function public.admin_kb_gaps(p_country text, p_brand text, p_from date, p_to date, p_limit int default 300)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz text;
  v_brands text[];
  v_t0 timestamptz;
  v_t1 timestamptz;
  v_out jsonb;
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or app.has_role(p_country, array['admin', 'supervisor'])) then
    raise exception 'Solo admin y supervisión ven la analítica' using errcode = '42501';
  end if;
  if greatest(p_from, p_to) - least(p_from, p_to) > 400 then raise exception 'Periodo máximo: 400 días' using errcode = '22023'; end if;
  if p_brand is not null and not app.brand_ok(p_country, p_brand) then
    raise exception 'No tienes acceso a esa marca' using errcode = '42501';
  end if;
  v_brands := app.my_brands(p_country);
  select c.timezone into v_tz from public.countries c where c.code = p_country;
  v_tz := coalesce(v_tz, 'UTC');
  v_t0 := least(p_from, p_to)::timestamp at time zone v_tz;
  v_t1 := (greatest(p_from, p_to) + 1)::timestamp at time zone v_tz;

  with ok_conv as (
    select cv.id, cv.number, cv.brand from public.conversations cv
     where cv.country = p_country
       and (p_brand is null or cv.brand = p_brand) and (v_brands is null or cv.brand = any (v_brands))
       and not ('test' = any (coalesce(cv.labels, '{}')))
  ),
  ev as (
    select h.created_at as at, h.conversation_id, 'traspaso'::text as kind, h.reason as sub, h.summary as detail
      from public.handoffs h join ok_conv o on o.id = h.conversation_id
     where h.reason in ('kb_sin_respuesta', 'fuera_de_alcance_repetido') and h.created_at >= v_t0 and h.created_at < v_t1
    union all
    select t.created_at, t.conversation_id, case when t.tool = 'catalog_search' then 'catalogo' else 'kb' end, t.tool, t.args->>'query'
      from public.tool_calls t join ok_conv o on o.id = t.conversation_id
     where t.tool in ('catalog_search', 'kb_search') and t.result_summary like '{"resultados":[]%'
       and t.created_at >= v_t0 and t.created_at < v_t1
    union all
    select m.created_at, m.conversation_id, 'sin_dato', null, left(m.body, 400)
      from public.messages m join ok_conv o on o.id = m.conversation_id
     where m.author_type = 'ai' and m.direction = 'out' and m.created_at >= v_t0 and m.created_at < v_t1
       and m.body ~* '(no (tengo|cuento con|manejo|dispongo de) (esa |ese |la |el )?(informaci[oó]n|dato)|con la informaci[oó]n que tengo no puedo|no tengo c[oó]mo (saber|confirmar))'
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'at', e.at, 'conversation_id', e.conversation_id, 'number', o.number, 'brand', o.brand,
           'kind', e.kind, 'sub', e.sub, 'detail', e.detail,
           'question', (select left(mi.body, 400) from public.messages mi
                         where mi.conversation_id = e.conversation_id and mi.author_type = 'contact' and mi.created_at <= e.at
                           and coalesce(mi.body, '') <> '' order by mi.created_at desc limit 1)
         ) order by e.at desc), '[]')
    into v_out
    from (select * from ev order by at desc limit greatest(1, least(coalesce(p_limit, 300), 1000))) e
    join ok_conv o on o.id = e.conversation_id;
  return v_out;
end
$$;
revoke all on function public.admin_kb_gaps(text, text, date, date, int) from public, anon;
grant execute on function public.admin_kb_gaps(text, text, date, date, int) to authenticated;

-- Cache of the AI grouping (one row per run; the screen shows the latest for the same filters).
create table if not exists public.kb_gap_insights (
  id         uuid primary key default gen_random_uuid(),
  country    text not null references public.countries(code),
  brand      text,
  date_from  date not null,
  date_to    date not null,
  n_items    int not null,
  result     jsonb not null,
  model      text,
  cost_usd   numeric,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists kb_gap_insights_lookup on public.kb_gap_insights (country, created_at desc);
alter table public.kb_gap_insights enable row level security;
drop policy if exists kb_gap_insights_select on public.kb_gap_insights;
create policy kb_gap_insights_select on public.kb_gap_insights for select to authenticated
  using ((app.is_platform_admin() or app.has_role(country, array['admin', 'supervisor'])) and (brand is null or app.brand_ok(country, brand)));
revoke insert, update, delete on public.kb_gap_insights from authenticated, anon;
grant select on public.kb_gap_insights to authenticated;
grant all on public.kb_gap_insights to service_role;

-- ── 3. alertas para supervisión ────────────────────────────────────────────
-- sla: el cliente espera respuesta de una persona (awaiting_advisor) desde hace más que el SLA de la cola (15 min si no
-- tiene); sin_asignar: en manos humanas, abierta y sin asesor.
create or replace function public.admin_alerts(p_country text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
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
  )
  select jsonb_build_object(
    'at', now(),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'id', r.id, 'number', r.number, 'brand', r.brand, 'channel', r.channel_kind, 'kind', r.kind,
        'contact', r.contact_name, 'assignee', r.assignee_name, 'wait_s', r.wait_s, 'sla_min', r.sla_min,
        'awaiting', r.awaiting_advisor
      ) order by r.wait_s desc nulls last) from rows r where r.kind is not null), '[]')
  ) into v_out;
  return v_out;
end
$$;
revoke all on function public.admin_alerts(text) from public, anon;
grant execute on function public.admin_alerts(text) to authenticated;

-- ── 4. resumen semanal ─────────────────────────────────────────────────────
create table if not exists public.analytics_digests (
  id           uuid primary key default gen_random_uuid(),
  country      text not null references public.countries(code),
  date_from    date not null,
  date_to      date not null,
  data         jsonb not null,           -- app.analytics_build of the week (todas las marcas)
  narrative    jsonb,                    -- {titular, resumen, destacados[], alertas[], recomendaciones[]}
  model        text,
  cost_usd     numeric,
  emailed_to   text[] not null default '{}',
  email_status text,                     -- sent | not_configured | sender_unverified | error: … | no_recipients
  created_by   uuid references auth.users(id) on delete set null,  -- null = cron
  created_at   timestamptz not null default now()
);
create index if not exists analytics_digests_lookup on public.analytics_digests (country, created_at desc);
alter table public.analytics_digests enable row level security;
drop policy if exists analytics_digests_select on public.analytics_digests;
-- the digest covers both brands: only users without a brand restriction read it
create policy analytics_digests_select on public.analytics_digests for select to authenticated
  using ((app.is_platform_admin() or app.has_role(country, array['admin', 'supervisor'])) and app.my_brands(country) is null);
revoke insert, update, delete on public.analytics_digests from authenticated, anon;
grant select on public.analytics_digests to authenticated;
grant all on public.analytics_digests to service_role;

insert into public.settings (key, value) values ('analytics_digest_recipients', '{}'::jsonb) on conflict (key) do nothing;

-- weekly digest: Mondays 8:00 Caracas = 12:00 UTC (the function covers every active country, last Monday–Sunday)
select cron.unschedule(jobid) from cron.job where jobname = 'kenex-analytics-digest';
select cron.schedule('kenex-analytics-digest', '0 12 * * 1',
  $c$select public.motor_call('analytics-jobs', '{"action":"digest"}'::jsonb, 120000)$c$);

-- ── 1. pedidos detectados automáticamente ──────────────────────────────────
-- Candidatas: conversaciones (sin etiqueta test) con link de compra (mensaje con cart_checkout) o traspaso
-- pago_asistido en los últimos p_days días y sin órdenes asignadas a mano. Datos para cruzar: teléfono, correo y cédula
-- del contacto + lo que el cliente dio a cart_checkout (correo, teléfono).
create or replace function public.motor_attribution_candidates(p_days int default 8)
returns jsonb
language sql stable security definer set search_path = '' as $$
  with ev as (
    select m.conversation_id, min(m.created_at) as at from public.messages m
     where m.payload ? 'cart_checkout' and m.created_at > now() - make_interval(days => p_days) group by 1
    union all
    select h.conversation_id, min(h.created_at) from public.handoffs h
     where h.reason = 'pago_asistido' and h.created_at > now() - make_interval(days => p_days) group by 1
  ),
  c as (
    select e.conversation_id, min(e.at) as at from ev e group by 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'conversation_id', c.conversation_id, 'at', c.at, 'country', cv.country, 'brand', cv.brand,
      'phone', k.phone_e164, 'email', k.email, 'doc', k.doc_number,
      'given', (select coalesce(jsonb_agg(distinct jsonb_build_object('email', t.args->'cliente'->>'email', 'phone', t.args->'cliente'->>'telefono')), '[]')
                  from public.tool_calls t where t.conversation_id = c.conversation_id and t.tool = 'cart_checkout' and t.args ? 'cliente'),
      'auto_refs', (select coalesce(jsonb_agg(co.ref), '[]') from public.conversation_orders co where co.conversation_id = c.conversation_id and co.source = 'auto')
    )), '[]')
  from c
  join public.conversations cv on cv.id = c.conversation_id
  left join public.contacts k on k.id = cv.contact_id
  where not ('test' = any (coalesce(cv.labels, '{}')))
    and not exists (select 1 from public.conversation_orders co where co.conversation_id = c.conversation_id and co.source = 'manual')
$$;
revoke all on function public.motor_attribution_candidates(int) from public, anon, authenticated;
grant execute on function public.motor_attribution_candidates(int) to service_role;

create or replace function public.motor_link_order_auto(p_conversation_id uuid, p_ref text, p_odoo_order_id int, p_summary jsonb)
returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare v_ref text := upper(btrim(coalesce(p_ref, ''))); v_new boolean;
begin
  if v_ref !~ '^[A-Z0-9 .\-]{3,40}$' then return false; end if;
  insert into public.conversation_orders (conversation_id, ref, odoo_order_id, summary, linked_by, source)
  values (p_conversation_id, v_ref, p_odoo_order_id, coalesce(p_summary, '{}'::jsonb), null, 'auto')
  on conflict (conversation_id, ref) do nothing;
  get diagnostics v_new = row_count;
  if v_new then
    insert into public.audit_log (actor_id, action, entity, entity_id, detail)
    values (null, 'conversation.order_auto', 'conversation', p_conversation_id::text,
            jsonb_build_object('ref', v_ref, 'odoo_order_id', p_odoo_order_id, 'matched_by', p_summary->'matched_by'));
  end if;
  return v_new;
end $$;
revoke all on function public.motor_link_order_auto(uuid, text, int, jsonb) from public, anon, authenticated;
grant execute on function public.motor_link_order_auto(uuid, text, int, jsonb) to service_role;

-- service-role entry to the builder (weekly digest): both brands
create or replace function public.motor_analytics_build(p_country text, p_from date, p_to date)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select app.analytics_build(p_country, null, null, least(p_from, p_to), greatest(p_from, p_to))
$$;
revoke all on function public.motor_analytics_build(text, date, date) from public, anon, authenticated;
grant execute on function public.motor_analytics_build(text, date, date) to service_role;

-- every 30 minutes
select cron.unschedule(jobid) from cron.job where jobname = 'kenex-orders-attribution';
select cron.schedule('kenex-orders-attribution', '11,41 * * * *',
  $c$select public.motor_call('analytics-jobs', '{"action":"attribution"}'::jsonb, 120000)$c$);
