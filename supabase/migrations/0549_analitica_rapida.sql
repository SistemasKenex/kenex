-- 0549 · Analítica loads again (Kenex, PEN-15672, 10-dic-2026). admin_analytics took 10 s for a week (8 s limit for
-- signed-in users), so the page only showed «statement timeout» and the team asked for an advisor panel that already
-- exists (Analítica → Asesores). Same results, computed in one pass:
--   · handoffs: first advisor reply in one lookup and the SLA from the joined conversation (it rescanned every
--     conversation per handoff);
--   · advisors: grouped per source and joined by person (every per-person subquery ran twice through the ORDER BY);
--   · staffing by hour: grouped once instead of 24 scans.
-- Measured: 7 days 10 s → 2.5 s; 90 days 2.8 s.
begin;

CREATE OR REPLACE FUNCTION app.analytics_build(p_country text, p_brand text, p_brands text[], p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    -- 0549: one lookup of the first advisor message per handoff, and the queue SLA from the joined conversation
    -- (it used to scan every conversation once per handoff: 10 s for a week, over the 8 s limit)
    select h.*, (h.created_at at time zone v_tz)::date as d, fa.created_at as answered_at, fa.author_id as answered_by,
      coalesce((select q.sla_first_reply_min from public.queues q where q.id = o.queue_id), 15) as sla_min
    from public.handoffs h join ok_conv o on o.id = h.conversation_id
    left join lateral (
      select m.created_at, m.author_id from public.messages m
       where m.conversation_id = h.conversation_id and m.author_type = 'user' and m.created_at >= h.created_at
       order by m.created_at limit 1) fa on true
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
     where co.linked_at >= v_t0 and co.linked_at < v_t1 and co.source in ('manual', 'auto')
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
    -- 0549: one grouped pass per source joined by person (it ran every per-person subquery twice and rescanned
    -- every conversation for each advisor)
    'advisors', (select coalesce(jsonb_agg(t.x order by t.msgs desc), '[]') from (
        select coalesce(um.msgs, 0) as msgs, jsonb_build_object(
          'user_id', p.user_id,
          'name', coalesce(pr.full_name, pr.email, 'Sin nombre'),
          'assigned', coalesce(ae.n, 0),
          'attended', coalesce(um.attended, 0),
          'msgs', coalesce(um.msgs, 0),
          'first_p50', hf.first_p50,
          'reply_p50', um.reply_p50,
          'resolved', coalesce(oc.resolved, 0),
          'open_now', coalesce(oc.open_now, 0),
          'won', coalesce(wa.n, 0),
          'won_usd', coalesce(wa.usd, 0),
          'orders', coalesce(od.n, 0),
          'csat_n', coalesce(cq.n, 0),
          'csat_avg', cq.avg
        ) as x
        from people p
        left join public.profiles pr on pr.id = p.user_id
        left join (select a.user_id, count(distinct a.conversation_id) as n from public.assignment_events a join ok_conv o on o.id = a.conversation_id
                    where a.result = 'assigned' and a.created_at >= v_t0 and a.created_at < v_t1 group by 1) ae on ae.user_id = p.user_id
        left join (select u.author_id, count(distinct u.conversation_id) as attended, count(*) as msgs,
                          percentile_cont(0.5) within group (order by extract(epoch from u.created_at - u.waiting_since)) filter (where u.waiting_since is not null) as reply_p50
                     from umsg u group by 1) um on um.author_id = p.user_id
        left join (select h.answered_by, percentile_cont(0.5) within group (order by extract(epoch from h.answered_at - h.created_at)) as first_p50
                     from hand h where h.answered_by is not null group by 1) hf on hf.answered_by = p.user_id
        left join (select o.assignee_user_id, count(*) filter (where o.resolved_at >= v_t0 and o.resolved_at < v_t1) as resolved,
                          count(*) filter (where o.status <> 'resolved') as open_now
                     from ok_conv o where o.assignee_user_id is not null group by 1) oc on oc.assignee_user_id = p.user_id
        left join (select w.actor_id, count(*) as n, sum(w.usd) as usd from won_amt w where w.actor = 'user' group by 1) wa on wa.actor_id = p.user_id
        left join (select linked_by, count(*) as n from ords group by 1) od on od.linked_by = p.user_id
        left join (select assignee_user_id, count(*) as n, avg(score) as avg from cs where score is not null group by 1) cq on cq.assignee_user_id = p.user_id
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
        -- 0549: grouped by hour once instead of 24 scans of each set
        'hours', (select jsonb_agg(jsonb_build_object(
            'h', hr,
            'inbound', coalesce(ib.n, 0),
            'handoffs', coalesce(hd.n, 0),
            'online', coalesce(pn.n, 0),
            'writers', coalesce(wr.n, 0)
          ) order by hr)
          from generate_series(0, 23) hr
          left join (select extract(hour from created_at at time zone v_tz)::int as h, count(*) as n from inb group by 1) ib on ib.h = hr
          left join (select extract(hour from created_at at time zone v_tz)::int as h, count(*) as n from hand group by 1) hd on hd.h = hr
          left join (select extract(hour from hh)::int as h, sum(n) as n from pres group by 1) pn on pn.h = hr
          left join (select extract(hour from w.hh)::int as h, count(*) as n
                       from (select distinct date_trunc('hour', u.created_at at time zone v_tz) as hh, u.author_id from umsg u) w group by 1) wr on wr.h = hr)
      ),
    'service_orders', jsonb_build_object(  -- orders customers asked about (postventa), by when Nova found them
        'n', (select count(*) from public.conversation_orders co join ok_conv o on o.id = co.conversation_id
               where co.source = 'consulta' and co.linked_at >= v_t0 and co.linked_at < v_t1),
        'convs', (select count(distinct co.conversation_id) from public.conversation_orders co join ok_conv o on o.id = co.conversation_id
               where co.source = 'consulta' and co.linked_at >= v_t0 and co.linked_at < v_t1)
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
$function$
;

revoke all on function app.analytics_build(text, text, text[], date, date) from public, anon, authenticated;
grant execute on function app.analytics_build(text, text, text[], date, date) to service_role;

commit;
