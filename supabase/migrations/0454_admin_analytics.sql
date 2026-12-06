-- 0454 · Analítica (Gabriel, 6-dic-2026): módulo completo de supervisión en una sola lectura agregada.
-- admin_analytics(país, marca, desde, hasta) → jsonb con: KPIs del periodo y del periodo anterior (para la variación),
-- serie diaria, mapa de calor día×hora, canal/marca/tema, agente IA, traspasos por motivo, asesores, tiempos y SLA,
-- cola ahora, embudo de ventas, links de compra, ganadas/perdidas, pedidos asignados, postventa y garantías, encuestas.
-- Reglas: días cortados en la zona horaria del país; las conversaciones con etiqueta `test` no cuentan; respeta las
-- marcas permitidas del usuario (0446). Solo admin y supervisión del país (security definer con chequeo explícito:
-- se lee messages/profiles completos y el RLS por fila haría lenta la consulta con 3.000–4.000 conversaciones al día).
-- Montos en USD: carrito (price_usd), links (subtotal_usd), pedidos en Bs. convertidos a la tasa BCV vigente ese día.

alter table public.conversation_orders add column if not exists source text not null default 'manual' check (source in ('manual', 'auto'));

-- Bs. por USD vigente en una fecha (la última publicada con valid_on <= fecha).
create or replace function app.fx_on(p_country text, p_day date)
returns numeric
language sql stable security definer set search_path = '' as $$
  select f.rate from public.fx_rates f
   where f.country = p_country and f.valid_on <= p_day
   order by f.valid_on desc, f.fetched_at desc limit 1
$$;
revoke all on function app.fx_on(text, date) from public, anon;
grant execute on function app.fx_on(text, date) to authenticated, service_role;

-- Monto en USD del resumen de una orden asignada (summary.total + summary.currency).
create or replace function app.order_usd(p_country text, p_summary jsonb, p_day date)
returns numeric
language sql stable security definer set search_path = '' as $$
  select case
    when p_summary->>'total' is null then null
    when coalesce(p_summary->>'currency', 'USD') in ('USD', '$', 'US$') then (p_summary->>'total')::numeric
    else (p_summary->>'total')::numeric / nullif(app.fx_on(p_country, p_day), 0)
  end
$$;
revoke all on function app.order_usd(text, jsonb, date) from public, anon;
grant execute on function app.order_usd(text, jsonb, date) to authenticated, service_role;

-- KPIs de un intervalo [t0, t1). Se llama para el periodo y para el anterior.
create or replace function app.analytics_kpis(p_country text, p_brand text, p_brands text[], p_t0 timestamptz, p_t1 timestamptz)
returns jsonb
language sql stable security definer set search_path = '' as $$
  with c as (
    select cv.* from public.conversations cv
     where cv.country = p_country and cv.created_at >= p_t0 and cv.created_at < p_t1
       and (p_brand is null or cv.brand = p_brand) and (p_brands is null or cv.brand = any (p_brands))
       and not ('test' = any (coalesce(cv.labels, '{}')))
  ),
  ok_conv as (  -- conversations of the scope (any creation date) for event-based counts
    select cv.id, cv.brand from public.conversations cv
     where cv.country = p_country
       and (p_brand is null or cv.brand = p_brand) and (p_brands is null or cv.brand = any (p_brands))
       and not ('test' = any (coalesce(cv.labels, '{}')))
  ),
  firsts as (
    select c.id,
      (select min(m.created_at) from public.messages m where m.conversation_id = c.id and m.author_type = 'contact') as first_in,
      (select min(m.created_at) from public.messages m where m.conversation_id = c.id and m.author_type in ('ai', 'user') and m.direction = 'out') as first_out,
      exists (select 1 from public.handoffs h where h.conversation_id = c.id) as handed,
      exists (select 1 from public.messages m where m.conversation_id = c.id and m.author_type = 'user') as human
    from c
  ),
  hf as (  -- handoffs of the period → first human message after each
    select h.id, h.created_at,
      (select min(m.created_at) from public.messages m where m.conversation_id = h.conversation_id and m.author_type = 'user' and m.created_at >= h.created_at) as answered_at
    from public.handoffs h join ok_conv o on o.id = h.conversation_id
    where h.created_at >= p_t0 and h.created_at < p_t1
  ),
  won as (
    select distinct on (se.conversation_id) se.conversation_id
      from public.stage_events se join ok_conv o on o.id = se.conversation_id
     where se.to_key = 'won' and se.created_at >= p_t0 and se.created_at < p_t1
  ),
  links as (
    select m.conversation_id, nullif(m.payload->'cart_checkout'->>'subtotal_usd', '')::numeric as usd
      from public.messages m join ok_conv o on o.id = m.conversation_id
     where m.created_at >= p_t0 and m.created_at < p_t1 and m.payload ? 'cart_checkout'
  ),
  ords as (
    select co.*, app.order_usd(p_country, co.summary, (co.linked_at at time zone 'UTC')::date) as usd
      from public.conversation_orders co join ok_conv o on o.id = co.conversation_id
     where co.linked_at >= p_t0 and co.linked_at < p_t1
  ),
  cs as (
    select s.score from public.csat_surveys s
     where s.country = p_country and not s.is_test and s.answered_at >= p_t0 and s.answered_at < p_t1 and s.score is not null
       and (p_brand is null or s.brand = p_brand) and (p_brands is null or s.brand = any (p_brands))
  )
  select jsonb_build_object(
    'convs', (select count(*) from c),
    'contacts', (select count(distinct contact_id) from c),
    'contacts_new', (select count(distinct c.contact_id) from c join public.contacts k on k.id = c.contact_id where k.created_at >= p_t0),
    'inbound', (select count(*) from public.messages m join ok_conv o on o.id = m.conversation_id
                 where m.author_type = 'contact' and m.created_at >= p_t0 and m.created_at < p_t1),
    'ai_only', (select count(*) from firsts where not handed and not human),
    'handed', (select count(*) from firsts where handed),
    'human', (select count(*) from firsts where human),
    'resolved', (select count(*) from c where c.status = 'resolved'),
    'first_resp_p50', (select percentile_cont(0.5) within group (order by extract(epoch from first_out - first_in)) from firsts where first_out > first_in),
    'human_first_p50', (select percentile_cont(0.5) within group (order by extract(epoch from answered_at - created_at)) from hf where answered_at is not null),
    'handoffs', (select count(*) from hf),
    'handoffs_answered', (select count(*) from hf where answered_at is not null),
    'resolution_p50', (select percentile_cont(0.5) within group (order by extract(epoch from c.resolved_at - c.created_at)) from c where c.resolved_at is not null),
    'won', (select count(*) from won),
    'won_usd', (select coalesce(sum(i.qty * i.price_usd), 0) from won w join public.conversation_cart_items i on i.conversation_id = w.conversation_id),
    'links', (select count(*) from links),
    'links_convs', (select count(distinct conversation_id) from links),
    'links_usd', (select coalesce(sum(usd), 0) from links),
    'orders', (select count(*) from ords),
    'orders_usd', (select coalesce(sum(usd), 0) from ords),
    'ai_cost', (select coalesce(sum(a.cost_usd), 0) from public.ai_runs a join ok_conv o on o.id = a.conversation_id where a.created_at >= p_t0 and a.created_at < p_t1),
    'csat_n', (select count(*) from cs),
    'csat_avg', (select avg(score) from cs),
    'nps', (select case when count(*) = 0 then null else round(100.0 * (count(*) filter (where score >= 9) - count(*) filter (where score <= 6)) / count(*)) end from cs)
  )
$$;
revoke all on function app.analytics_kpis(text, text, text[], timestamptz, timestamptz) from public, anon;
grant execute on function app.analytics_kpis(text, text, text[], timestamptz, timestamptz) to authenticated, service_role;

create or replace function public.admin_analytics(p_country text, p_brand text, p_from date, p_to date)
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
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or app.has_role(p_country, array['admin', 'supervisor'])) then
    raise exception 'Solo admin y supervisión ven la analítica' using errcode = '42501';
  end if;
  if v_d1 - v_d0 > 400 then raise exception 'Periodo máximo: 400 días' using errcode = '22023'; end if;
  if p_brand is not null and not app.brand_ok(p_country, p_brand) then
    raise exception 'No tienes acceso a esa marca' using errcode = '42501';
  end if;
  v_brands := app.my_brands(p_country);  -- null = todas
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
revoke all on function public.admin_analytics(text, text, date, date) from public, anon;
grant execute on function public.admin_analytics(text, text, date, date) to authenticated;
