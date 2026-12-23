-- 0605 · PEN-15882: «Analítica» loads any period. Seven days took 8 s or more (30 days, 38 s) and the API stops at 8 s.
--
-- Why: every load went back to the raw messages several times (no index by date) and looked up, message by message, what
-- each one was answering; and the comparison period repeated all of it. 0549 bought two weeks: the cost grows with the
-- history, about 25,000 messages a day.
--
-- Now what only depends on the messages of a conversation is stored per conversation (kenex_meta.analytics_*) and kept by
-- a job. The figures stay exact and live: a conversation that changed after its figures were stored is «stale», and the
-- report computes it on the spot with the same functions the job uses. If the job stops, the report gets slower, never wrong.
--
-- The screens and the shape and meaning of the report do not change.
begin;
set local lock_timeout = '4s';

-- ---------- Indexes by date (the partition in use was indexed beforehand without blocking writes) ----------
create index if not exists messages_author_created_idx on public.messages (author_type, created_at) include (conversation_id, direction, is_private, author_id);
create index if not exists messages_cart_checkout_idx on public.messages (created_at) where payload ? 'cart_checkout';
create index if not exists messages_product_card_idx on public.messages (created_at) where author_type = 'ai' and payload ? 'product_id';
create index if not exists ai_runs_created_idx on public.ai_runs (created_at) include (conversation_id, outcome, latency_ms, cost_usd);
create index if not exists tool_calls_no_results_idx on public.tool_calls (created_at) include (conversation_id)
  where tool in ('catalog_search', 'kb_search') and result_summary like '{"resultados":[]%';

-- ---------- Stored figures ----------
create table kenex_meta.analytics_conversations (
  conversation_id uuid primary key references public.conversations(id) on delete cascade,
  built_at   timestamptz not null,
  created_at timestamptz not null,  -- of the conversation
  first_in  timestamptz,  -- first customer message
  first_ai  timestamptz,  -- first message Nova sent
  first_out timestamptz,  -- first message sent by Nova or an advisor
  human     boolean not null,  -- an advisor wrote
  handed    boolean not null   -- Nova handed it to a person
);
create index analytics_conversations_created_idx on kenex_meta.analytics_conversations (created_at) include (conversation_id, first_in, first_ai, first_out, human, handed);
create table kenex_meta.analytics_replies (  -- one row per public advisor message
  conversation_id uuid not null references kenex_meta.analytics_conversations(conversation_id) on delete cascade,
  author_id     uuid,
  created_at    timestamptz not null,
  waiting_since timestamptz
);
create index analytics_replies_created_idx on kenex_meta.analytics_replies (created_at) include (conversation_id, author_id, waiting_since);
create index analytics_replies_conv_idx on kenex_meta.analytics_replies (conversation_id);
create table kenex_meta.analytics_hours (  -- messages per conversation and hour (every country is on a whole-hour offset)
  conversation_id uuid not null references kenex_meta.analytics_conversations(conversation_id) on delete cascade,
  hour    timestamptz not null,
  inbound int not null,
  ai_out  int not null,
  primary key (conversation_id, hour)
);
create index analytics_hours_hour_idx on kenex_meta.analytics_hours (hour) include (conversation_id, inbound, ai_out);
create table kenex_meta.analytics_handoffs (  -- first advisor message after each handoff
  handoff_id      uuid primary key,
  conversation_id uuid not null references kenex_meta.analytics_conversations(conversation_id) on delete cascade,
  created_at      timestamptz not null,
  answered_at     timestamptz,
  answered_by     uuid
);
create index analytics_handoffs_created_idx on kenex_meta.analytics_handoffs (created_at);
create index analytics_handoffs_conv_idx on kenex_meta.analytics_handoffs (conversation_id);
alter table kenex_meta.analytics_conversations enable row level security;
alter table kenex_meta.analytics_replies enable row level security;
alter table kenex_meta.analytics_hours enable row level security;
alter table kenex_meta.analytics_handoffs enable row level security;
revoke all on kenex_meta.analytics_conversations, kenex_meta.analytics_replies, kenex_meta.analytics_hours, kenex_meta.analytics_handoffs
  from public, anon, authenticated;

-- ---------- The figures of some conversations, from their messages: the only definition of each one ----------
create or replace function kenex_meta.analytics_conversations_of(p_ids uuid[])
returns table (conversation_id uuid, created_at timestamptz, first_in timestamptz, first_ai timestamptz, first_out timestamptz, human boolean, handed boolean)
language sql stable set search_path = '' as $$
  select c.id, c.created_at,
         min(m.created_at) filter (where m.author_type = 'contact'),
         min(m.created_at) filter (where m.author_type = 'ai' and m.direction = 'out'),
         min(m.created_at) filter (where m.author_type in ('ai', 'user') and m.direction = 'out'),
         coalesce(bool_or(m.author_type = 'user'), false),
         exists (select 1 from public.handoffs h where h.conversation_id = c.id)
    from unnest(p_ids) i(id) join public.conversations c on c.id = i.id left join public.messages m on m.conversation_id = c.id
   group by c.id
$$;

-- What each advisor message answers. The customer waits for a person since the later of the previous advisor message and
-- the previous handoff (Nova's holding messages do not stop the clock); the first customer message after that is the one
-- being answered (null = the advisor spoke first).
create or replace function kenex_meta.analytics_replies_of(p_ids uuid[])
returns table (conversation_id uuid, author_id uuid, created_at timestamptz, waiting_since timestamptz)
language sql stable set search_path = '' as $$
  with turns as (
    select m.conversation_id, m.created_at, m.author_type, m.author_id
      from unnest(p_ids) i(id) join public.messages m on m.conversation_id = i.id
     where m.author_type = 'contact' or (m.author_type = 'user' and m.direction = 'out' and not coalesce(m.is_private, false))
    union all
    select h.conversation_id, h.created_at, 'handoff', null
      from unnest(p_ids) i(id) join public.handoffs h on h.conversation_id = i.id
  ),
  waits as materialized (
    select t.*, max(t.created_at) filter (where t.author_type <> 'contact') over (
             partition by t.conversation_id order by t.created_at
             range between unbounded preceding and interval '1 microsecond' preceding) as since
      from turns t
  )
  select w.conversation_id, w.author_id, w.created_at, case when f.first_at < w.created_at then f.first_at end
    from waits w
    left join (select x.conversation_id, x.since, min(x.created_at) as first_at from waits x
                where x.author_type = 'contact' and x.since is not null group by 1, 2) f
      on f.conversation_id = w.conversation_id and f.since = w.since
   where w.author_type = 'user'
$$;

create or replace function kenex_meta.analytics_hours_of(p_ids uuid[])
returns table (conversation_id uuid, hour timestamptz, inbound int, ai_out int)
language sql stable set search_path = '' as $$
  select m.conversation_id, date_trunc('hour', m.created_at, 'UTC'),
         count(*) filter (where m.author_type = 'contact')::int, count(*) filter (where m.author_type = 'ai')::int
    from unnest(p_ids) i(id) join public.messages m on m.conversation_id = i.id
   where m.author_type = 'contact' or (m.author_type = 'ai' and m.direction = 'out')
   group by 1, 2
$$;

create or replace function kenex_meta.analytics_handoffs_of(p_ids uuid[])
returns table (handoff_id uuid, conversation_id uuid, created_at timestamptz, answered_at timestamptz, answered_by uuid)
language sql stable set search_path = '' as $$
  select h.id, h.conversation_id, h.created_at, fa.created_at, fa.author_id
    from unnest(p_ids) i(id) join public.handoffs h on h.conversation_id = i.id
    left join lateral (
      select m.created_at, m.author_id from public.messages m
       where m.conversation_id = h.conversation_id and m.author_type = 'user' and m.created_at >= h.created_at
       order by m.created_at limit 1) fa on true
$$;

-- ---------- Which conversations changed since their figures were stored ----------
-- Messages, handoffs, merges and moves touch conversations.updated_at. An advisor's private note may not, so recent
-- advisor messages are also checked.
create or replace function app.analytics_stale(p_country text default null)
returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(s.id), '{}') from (
    select c.id
      from public.conversations c left join kenex_meta.analytics_conversations a on a.conversation_id = c.id
     where (p_country is null or c.country = p_country) and (a.conversation_id is null or c.updated_at > a.built_at)
    union
    select m.conversation_id
      from public.messages m
      join kenex_meta.analytics_conversations a on a.conversation_id = m.conversation_id
      join public.conversations c on c.id = m.conversation_id
     where m.author_type = 'user' and m.created_at > now() - interval '1 day' and m.created_at > a.built_at
       and (p_country is null or c.country = p_country)
  ) s
$$;

-- ---------- Reading: stored figures of the period, and the stale conversations computed now ----------
create or replace function app.analytics_conversations(p_t0 timestamptz, p_t1 timestamptz, p_stale uuid[])
returns table (conversation_id uuid, created_at timestamptz, first_in timestamptz, first_ai timestamptz, first_out timestamptz, human boolean, handed boolean)
language sql stable security definer set search_path = '' as $$
  -- conversations created in the period
  select a.conversation_id, a.created_at, a.first_in, a.first_ai, a.first_out, a.human, a.handed
    from kenex_meta.analytics_conversations a
   where a.created_at >= p_t0 and a.created_at < p_t1 and a.conversation_id <> all (p_stale)
  union all
  select f.* from kenex_meta.analytics_conversations_of(p_stale) f where f.created_at >= p_t0 and f.created_at < p_t1
$$;
create or replace function app.analytics_replies(p_t0 timestamptz, p_t1 timestamptz, p_stale uuid[])
returns table (conversation_id uuid, author_id uuid, created_at timestamptz, waiting_since timestamptz)
language sql stable security definer set search_path = '' as $$
  select r.conversation_id, r.author_id, r.created_at, r.waiting_since from kenex_meta.analytics_replies r
   where r.created_at >= p_t0 and r.created_at < p_t1 and r.conversation_id <> all (p_stale)
  union all
  select f.* from kenex_meta.analytics_replies_of(p_stale) f where f.created_at >= p_t0 and f.created_at < p_t1
$$;
create or replace function app.analytics_hours(p_t0 timestamptz, p_t1 timestamptz, p_stale uuid[])
returns table (conversation_id uuid, hour timestamptz, inbound int, ai_out int)
language sql stable security definer set search_path = '' as $$
  select r.conversation_id, r.hour, r.inbound, r.ai_out from kenex_meta.analytics_hours r
   where r.hour >= p_t0 and r.hour < p_t1 and r.conversation_id <> all (p_stale)
  union all
  select f.* from kenex_meta.analytics_hours_of(p_stale) f where f.hour >= p_t0 and f.hour < p_t1
$$;
create or replace function app.analytics_handoffs(p_t0 timestamptz, p_t1 timestamptz, p_stale uuid[])
returns table (handoff_id uuid, answered_at timestamptz, answered_by uuid)
language sql stable security definer set search_path = '' as $$
  select r.handoff_id, r.answered_at, r.answered_by from kenex_meta.analytics_handoffs r
   where r.created_at >= p_t0 and r.created_at < p_t1 and r.conversation_id <> all (p_stale)
  union all
  select f.handoff_id, f.answered_at, f.answered_by from kenex_meta.analytics_handoffs_of(p_stale) f where f.created_at >= p_t0 and f.created_at < p_t1
$$;

-- ---------- Keeping them ----------
create or replace function kenex_meta.analytics_refresh(p_limit int default 3000)
returns int
language plpgsql set search_path = '' as $$
declare v_ids uuid[];
begin
  if not pg_try_advisory_xact_lock(hashtext('kenex_meta.analytics_refresh')) then return 0; end if;
  v_ids := (app.analytics_stale())[1:p_limit];
  if cardinality(v_ids) = 0 then return 0; end if;
  delete from kenex_meta.analytics_conversations where conversation_id = any (v_ids);  -- the other three cascade
  -- two minutes of margin: what a transaction still open wrote is not visible here, so it must stay stale
  insert into kenex_meta.analytics_conversations (conversation_id, built_at, created_at, first_in, first_ai, first_out, human, handed)
    select f.conversation_id, now() - interval '2 minutes', f.created_at, f.first_in, f.first_ai, f.first_out, f.human, f.handed
      from kenex_meta.analytics_conversations_of(v_ids) f;
  insert into kenex_meta.analytics_replies (conversation_id, author_id, created_at, waiting_since) select * from kenex_meta.analytics_replies_of(v_ids);
  insert into kenex_meta.analytics_hours (conversation_id, hour, inbound, ai_out) select * from kenex_meta.analytics_hours_of(v_ids);
  insert into kenex_meta.analytics_handoffs (handoff_id, conversation_id, created_at, answered_at, answered_by) select * from kenex_meta.analytics_handoffs_of(v_ids);
  return cardinality(v_ids);
end $$;

revoke all on function kenex_meta.analytics_conversations_of(uuid[]), kenex_meta.analytics_replies_of(uuid[]), kenex_meta.analytics_hours_of(uuid[]),
  kenex_meta.analytics_handoffs_of(uuid[]), kenex_meta.analytics_refresh(int), app.analytics_stale(text),
  app.analytics_conversations(timestamptz, timestamptz, uuid[]), app.analytics_replies(timestamptz, timestamptz, uuid[]),
  app.analytics_hours(timestamptz, timestamptz, uuid[]), app.analytics_handoffs(timestamptz, timestamptz, uuid[]) from public, anon, authenticated;

-- ---------- The report ----------
-- app.order_usd receives the rate: it is read once per day, not once per order
CREATE OR REPLACE FUNCTION app.order_usd(p_summary jsonb, p_rate numeric)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select case
    when p_summary->>'total' is null then null
    when coalesce(p_summary->>'currency', 'USD') in ('USD', '$', 'US$') then (p_summary->>'total')::numeric
    else (p_summary->>'total')::numeric / nullif(p_rate, 0)
  end
$function$;

CREATE OR REPLACE FUNCTION app.analytics_kpis(p_country text, p_brand text, p_brands text[], p_t0 timestamp with time zone, p_t1 timestamp with time zone, p_stale uuid[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
  with c as (
    select cv.id, cv.contact_id, cv.status, cv.created_at, cv.resolved_at from public.conversations cv
     where cv.country = p_country and cv.created_at >= p_t0 and cv.created_at < p_t1
       and (p_brand is null or cv.brand = p_brand) and (p_brands is null or cv.brand = any (p_brands))
       and not ('test' = any (coalesce(cv.labels, '{}')))
  ),
  ok_conv as materialized (  -- conversations of the scope (any creation date) for event-based counts
    select cv.id, cv.brand from public.conversations cv
     where cv.country = p_country
       and (p_brand is null or cv.brand = p_brand) and (p_brands is null or cv.brand = any (p_brands))
       and not ('test' = any (coalesce(cv.labels, '{}')))
  ),
  firsts as materialized (
    select c.id, cf.first_in, cf.first_out, coalesce(cf.handed, false) as handed,
      coalesce(cf.human, false) as human
    from c left join app.analytics_conversations(p_t0, p_t1, p_stale) cf on cf.conversation_id = c.id
  ),
  hf as (  -- handoffs of the period → first human message after each
    select h.created_at, fa.answered_at
      from public.handoffs h join ok_conv o on o.id = h.conversation_id
      left join app.analytics_handoffs(p_t0, p_t1, p_stale) fa on fa.handoff_id = h.id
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
    select app.order_usd(co.summary, fx.rate) as usd
      from (select x.summary, (x.linked_at at time zone 'UTC')::date as d
              from public.conversation_orders x join ok_conv o on o.id = x.conversation_id
             where x.linked_at >= p_t0 and x.linked_at < p_t1 and x.source in ('manual', 'auto')) co
      join (select g::date as d, app.fx_on(p_country, g::date) as rate
              from generate_series((p_t0 at time zone 'UTC')::date, (p_t1 at time zone 'UTC')::date, interval '1 day') g) fx on fx.d = co.d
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
    'inbound', (select coalesce(sum(m.inbound), 0) from app.analytics_hours(p_t0, p_t1, p_stale) m join ok_conv o on o.id = m.conversation_id),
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
$function$;

CREATE OR REPLACE FUNCTION app.analytics_build(p_country text, p_brand text, p_brands text[], p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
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
  v_stale  uuid[] := app.analytics_stale(p_country);  -- changed since their figures were stored: computed now
begin
  v_brands := p_brands;  -- null = todas
  select c.timezone into v_tz from public.countries c where c.code = p_country;
  v_tz := coalesce(v_tz, 'UTC');
  v_t0 := v_d0::timestamp at time zone v_tz;
  v_t1 := (v_d1 + 1)::timestamp at time zone v_tz;
  v_len := v_d1 - v_d0 + 1;

  with ok_conv as materialized (
    select cv.id, cv.brand, cv.channel_kind, cv.created_at, cv.vertical, cv.intent, cv.products, cv.stage_id, cv.queue_id, cv.status,
           cv.handled_by, cv.awaiting_advisor, cv.last_inbound_at, cv.assignee_user_id, cv.resolved_at
      from public.conversations cv
     where cv.country = p_country
       and (p_brand is null or cv.brand = p_brand) and (v_brands is null or cv.brand = any (v_brands))
       and not ('test' = any (coalesce(cv.labels, '{}')))
  ),
  c as (select * from ok_conv where created_at >= v_t0 and created_at < v_t1),
  days as (select g::date as d from generate_series(v_d0, v_d1, interval '1 day') g),
  hand as materialized (
    select h.reason, h.created_at, (h.created_at at time zone v_tz)::date as d, fa.answered_at, fa.answered_by,
      coalesce((select q.sla_first_reply_min from public.queues q where q.id = o.queue_id), 15) as sla_min
    from public.handoffs h join ok_conv o on o.id = h.conversation_id
    left join app.analytics_handoffs(v_t0, v_t1, v_stale) fa on fa.handoff_id = h.id
    where h.created_at >= v_t0 and h.created_at < v_t1
  ),
  firsts as materialized (
    select c.id, c.channel_kind, (c.created_at at time zone v_tz)::date as d, cf.first_in, cf.first_ai, coalesce(cf.handed, false) as handed,
      coalesce(cf.human, false) as human
    from c left join app.analytics_conversations(v_t0, v_t1, v_stale) cf on cf.conversation_id = c.id
  ),
  umsg as materialized (  -- advisor messages of the period and since when the customer was waiting for each one
    select r.conversation_id, r.author_id, r.created_at, r.waiting_since
      from app.analytics_replies(v_t0, v_t1, v_stale) r join ok_conv o on o.id = r.conversation_id
  ),
  inb as materialized (  -- customer messages by local weekday and hour
    select extract(isodow from x.hour at time zone v_tz)::int as dow, extract(hour from x.hour at time zone v_tz)::int as h,
           sum(x.n)::bigint as n, sum(x.ai_out)::bigint as ai_out
      from (select m.hour, sum(m.inbound) as n, sum(m.ai_out) as ai_out
              from app.analytics_hours(v_t0, v_t1, v_stale) m join ok_conv o on o.id = m.conversation_id group by 1) x
     group by 1, 2
  ),
  runs as materialized (
    select a.outcome, a.latency_ms, a.cost_usd from public.ai_runs a join ok_conv o on o.id = a.conversation_id
     where a.created_at >= v_t0 and a.created_at < v_t1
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
    select co.conversation_id, co.source, co.linked_by, co.brand, app.order_usd(co.summary, fx.rate) as usd
      from (select x.conversation_id, x.source, x.linked_by, x.summary, o.brand, (x.linked_at at time zone v_tz)::date as d
              from public.conversation_orders x join ok_conv o on o.id = x.conversation_id
             where x.linked_at >= v_t0 and x.linked_at < v_t1 and x.source in ('manual', 'auto')) co
      join (select g.d, app.fx_on(p_country, g.d) as rate from days g) fx on fx.d = co.d
  ),
  ventas_stages as (
    select s.key, s.name, s.kind, s.position
      from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id
     where p.country = p_country and p.vertical = 'ventas' and p.active and s.active
  ),
  stage_reach as (  -- 0605: one pass over the stage history of the new conversations
    select se.conversation_id, bool_or(vs.key is not null) as in_ventas, max(vs.position) filter (where vs.kind = 'open') as maxpos,
           bool_or(se.to_key = 'won') as is_won, bool_or(se.to_key = 'lost') as is_lost
      from public.stage_events se join c on c.id = se.conversation_id left join ventas_stages vs on vs.key = se.to_key
     group by 1
  ),
  ventas_reach as materialized (  -- furthest open stage each sales conversation of the period reached
    select c.id,
      greatest(
        coalesce(sr.maxpos, -1),
        coalesce((select vs.position from public.pipeline_stages ps join ventas_stages vs on vs.key = ps.key
                   where ps.id = c.stage_id and vs.kind = 'open' and c.vertical = 'ventas'), -1)
      ) as maxpos,
      coalesce(sr.is_won, false) as is_won, coalesce(sr.is_lost, false) as is_lost
    from c left join stage_reach sr on sr.conversation_id = c.id
    where c.vertical = 'ventas' or sr.in_ventas
  ),
  stage_now as materialized (select o.stage_id, count(*) as n from ok_conv o where o.status <> 'resolved' and o.stage_id is not null group by 1),
  stage_period as materialized (
    select o.vertical, se.to_key, count(*) as n
      from (select distinct e.conversation_id, e.to_key from public.stage_events e where e.created_at >= v_t0 and e.created_at < v_t1) se
      join ok_conv o on o.id = se.conversation_id
     group by 1, 2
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
    select x.hour at time zone v_tz as hh, count(*) as n
      from (select distinct date_bin('1 hour', ps.slot, timestamptz '2000-01-01 00:00+00') as hour, ps.user_id
              from public.presence_slots ps join staff s on s.user_id = ps.user_id
             where ps.status = 'online' and ps.slot >= v_t0 and ps.slot < v_t1) x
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
    'kpis', app.analytics_kpis(p_country, p_brand, v_brands, v_t0, v_t1, v_stale),
    'prev', app.analytics_kpis(p_country, p_brand, v_brands, v_t0 - make_interval(days => v_len), v_t0, v_stale),
    'daily', (select jsonb_agg(jsonb_build_object(
        'd', dd.d, 'convs', coalesce(f.n, 0), 'ai_only', coalesce(f.ai_only, 0), 'handoffs', coalesce(h.n, 0),
        'won', coalesce(w.n, 0), 'links', coalesce(l.n, 0)
      ) order by dd.d)
      from days dd
      left join (select d, count(*) as n, count(*) filter (where not handed and not human) as ai_only from firsts group by 1) f on f.d = dd.d
      left join (select d, count(*) as n from hand group by 1) h on h.d = dd.d
      left join (select (created_at at time zone v_tz)::date as d, count(*) as n from won group by 1) w on w.d = dd.d
      left join (select d, count(*) as n from links group by 1) l on l.d = dd.d),
    'heat', (select coalesce(jsonb_agg(jsonb_build_object('dow', dow, 'h', h, 'n', n) order by dow, h), '[]') from inb where n > 0),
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
            select a2.outcome as k, count(*) as n from runs a2 group by 1 order by 2 desc) y),
        'first_p50', (select percentile_cont(0.5) within group (order by extract(epoch from first_ai - first_in)) from firsts where first_ai > first_in),
        'first_p90', (select percentile_cont(0.9) within group (order by extract(epoch from first_ai - first_in)) from firsts where first_ai > first_in),
        'msgs', (select coalesce(sum(ai_out), 0) from inb)
      ) from runs a),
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
    'service', (select coalesce(jsonb_agg(jsonb_build_object('vertical', v, 'stages', st) order by array_position(array['pedidos', 'garantias', 'garantias_mayor'], v)), '[]') from (
        select p.vertical as v, (
          select jsonb_agg(jsonb_build_object('key', s.key, 'name', s.name, 'kind', s.kind,
                   'now', coalesce((select sn.n from stage_now sn where sn.stage_id = s.id), 0),
                   'period', coalesce((select sp.n from stage_period sp where sp.to_key = s.key and sp.vertical = p.vertical), 0))
                 order by s.position)
            from public.pipeline_stages s where s.pipeline_id = p.id and s.active) as st
        from public.pipelines p where p.country = p_country and p.active and p.vertical in ('pedidos', 'garantias', 'garantias_mayor')) x),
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
          left join (select h, sum(n) as n from inb group by 1) ib on ib.h = hr
          left join (select extract(hour from created_at at time zone v_tz)::int as h, count(*) as n from hand group by 1) hd on hd.h = hr
          left join (select extract(hour from hh)::int as h, sum(n) as n from pres group by 1) pn on pn.h = hr
          left join (select extract(hour from w.hour at time zone v_tz)::int as h, count(*) as n
                       from (select distinct date_bin('1 hour', u.created_at, timestamptz '2000-01-01 00:00+00') as hour, u.author_id from umsg u) w group by 1) wr on wr.h = hr)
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
$function$;

drop function app.order_usd(text, jsonb, date);
drop function app.analytics_kpis(text, text, text[], timestamptz, timestamptz);
revoke all on function app.analytics_kpis(text, text, text[], timestamptz, timestamptz, uuid[]) from public, anon, authenticated;
revoke all on function app.order_usd(jsonb, numeric) from public, anon, authenticated;

-- A report over months may take longer than a list: 30 s instead of the 8 s of the role (PostgREST applies the setting of
-- the function it calls). With the stored figures a month takes 2 to 5 s.
alter function public.admin_analytics(text, text, date, date) set statement_timeout = '30s';

select cron.schedule('kenex-analytics-refresh', '*/2 * * * *', 'select kenex_meta.analytics_refresh()');
commit;

-- First load of the stored figures, in batches (until it returns 0):  select kenex_meta.analytics_refresh();
