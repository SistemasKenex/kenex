-- 0200 · Admin web · read-only aggregate RPCs for screens (inbox counters, stage board, funnel, team load).
-- Owner: equipo admin web. NOT applied in phase A. All functions are SECURITY INVOKER: RLS on
-- conversations / stage_events decides what each user counts (an agent only counts what they can see).
-- Depends on: public.conversations, public.pipelines, public.pipeline_stages, public.stage_events (0001–0099).

-- ---------------------------------------------------------------------------
-- Inbox tab counters over active conversations (open + pending). Bounded set: only active rows,
-- served by a partial index on (country, status) where status in ('open','pending') — see CAMBIOS-CONTRATO.
-- ---------------------------------------------------------------------------
create or replace function public.admin_inbox_counts(
  p_country  text,
  p_brand    text default null,
  p_channel  text default null,
  p_vertical text default null,
  p_stage_id uuid default null
)
returns table (mine bigint, unassigned bigint, ai bigint, waiting bigint, "all" bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    count(*) filter (where c.assignee_user_id = auth.uid())                                  as mine,
    count(*) filter (where c.assignee_user_id is null and c.handled_by = 'human')            as unassigned,
    count(*) filter (where c.handled_by = 'ai')                                              as ai,
    count(*) filter (where c.handled_by = 'human' and c.status = 'pending')                  as waiting,
    count(*)                                                                                 as "all"
  from public.conversations c
  where c.country = p_country
    and c.status in ('open', 'pending')
    and (p_brand    is null or c.brand        = p_brand)
    and (p_channel  is null or c.channel_kind = p_channel)
    and (p_vertical is null or c.vertical     = p_vertical)
    and (p_stage_id is null or c.stage_id     = p_stage_id);
$$;

-- ---------------------------------------------------------------------------
-- Board column counters. Open stages: conversations not resolved. Terminal stages (won/lost/closed):
-- conversations that entered the stage in the last 30 days.
-- ---------------------------------------------------------------------------
create or replace function public.admin_stage_counts(
  p_country  text,
  p_brand    text default null,
  p_vertical text default null
)
returns table (stage_id uuid, open_count bigint, ai_count bigint, oldest_entered_at timestamptz)
language sql
stable
security invoker
set search_path = ''
as $$
  select c.stage_id,
         count(*)                                       as open_count,
         count(*) filter (where c.handled_by = 'ai')    as ai_count,
         min(c.stage_entered_at)                        as oldest_entered_at
  from public.conversations c
  join public.pipeline_stages s on s.id = c.stage_id
  join public.pipelines p       on p.id = s.pipeline_id
  where c.country = p_country
    and p.country = p_country
    and (p_brand    is null or c.brand   = p_brand)
    and (p_vertical is null or p.vertical = p_vertical)
    and (
      (s.kind = 'open' and c.status <> 'resolved')
      or (s.kind <> 'open' and c.stage_entered_at >= now() - interval '30 days')
    )
  group by c.stage_id;
$$;

-- ---------------------------------------------------------------------------
-- Funnel for one vertical. Cohort = conversations of the vertical created in [p_from, p_to).
-- reached(stage) = conversations whose most advanced non-lost stage (from stage_events or the
-- current stage) has position >= the stage position; for the lost stage, conversations that hit it.
-- reached_by_* = transitions INTO that exact stage by actor (AI vs rule vs person).
-- ---------------------------------------------------------------------------
create or replace function public.admin_stage_funnel(
  p_country  text,
  p_brand    text,
  p_vertical text,
  p_from     timestamptz,
  p_to       timestamptz
)
returns table (
  stage_id uuid, stage_key text, stage_name text, "position" int, kind text,
  reached bigint, reached_by_ai bigint, reached_by_user bigint, reached_by_rule bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  with st as (
    select s.id, s.key, s.name, s.position, s.kind
    from public.pipeline_stages s
    join public.pipelines p on p.id = s.pipeline_id
    where p.country = p_country and p.vertical = p_vertical and p.active and s.active
  ),
  cohort as (
    select c.id, c.stage_id
    from public.conversations c
    where c.country = p_country
      and c.vertical = p_vertical
      and c.created_at >= p_from and c.created_at < p_to
      and (p_brand is null or c.brand = p_brand)
  ),
  ev as (
    select e.conversation_id, e.to_stage, e.actor
    from public.stage_events e
    join cohort k on k.id = e.conversation_id
    where e.created_at >= p_from
  ),
  touched as (
    select conversation_id, to_stage from ev
    union all
    select id, stage_id from cohort where stage_id is not null
  ),
  reach as (
    select k.id,
           max(st.position) filter (where st.kind <> 'lost') as maxp,
           coalesce(bool_or(st.kind = 'lost'), false)        as lost
    from cohort k
    left join touched t on t.conversation_id = k.id
    left join st on st.id = t.to_stage
    group by k.id
  )
  select st.id, st.key, st.name, st.position, st.kind,
         case when st.kind = 'lost'
              then (select count(*) from reach where lost)
              else (select count(*) from reach where maxp >= st.position) end,
         (select count(distinct ev.conversation_id) from ev where ev.to_stage = st.id and ev.actor = 'ai'),
         (select count(distinct ev.conversation_id) from ev where ev.to_stage = st.id and ev.actor = 'user'),
         (select count(distinct ev.conversation_id) from ev where ev.to_stage = st.id and ev.actor = 'rule')
  from st
  order by st.position;
$$;

-- Lost reasons for the same cohort (reason written by move_stage / rules on transitions into a lost stage).
create or replace function public.admin_lost_reasons(
  p_country  text,
  p_brand    text,
  p_vertical text,
  p_from     timestamptz,
  p_to       timestamptz
)
returns table (reason text, n bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(nullif(btrim(e.reason), ''), 'Sin motivo') as reason,
         count(distinct e.conversation_id)                    as n
  from public.stage_events e
  join public.conversations c   on c.id = e.conversation_id
  join public.pipeline_stages s on s.id = e.to_stage and s.kind = 'lost'
  join public.pipelines p       on p.id = s.pipeline_id and p.vertical = p_vertical
  where c.country = p_country
    and c.vertical = p_vertical
    and c.created_at >= p_from and c.created_at < p_to
    and e.created_at >= p_from
    and (p_brand is null or c.brand = p_brand)
  group by 1
  order by 2 desc;
$$;

-- Current load per user (active assigned conversations) for the team widget.
create or replace function public.admin_team_load(p_country text)
returns table (user_id uuid, open_count bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select c.assignee_user_id, count(*)
  from public.conversations c
  where c.country = p_country
    and c.status in ('open', 'pending')
    and c.assignee_user_id is not null
  group by c.assignee_user_id;
$$;

revoke all on function public.admin_inbox_counts(text, text, text, text, uuid) from public, anon;
revoke all on function public.admin_stage_counts(text, text, text) from public, anon;
revoke all on function public.admin_stage_funnel(text, text, text, timestamptz, timestamptz) from public, anon;
revoke all on function public.admin_lost_reasons(text, text, text, timestamptz, timestamptz) from public, anon;
revoke all on function public.admin_team_load(text) from public, anon;
grant execute on function public.admin_inbox_counts(text, text, text, text, uuid) to authenticated;
grant execute on function public.admin_stage_counts(text, text, text) to authenticated;
grant execute on function public.admin_stage_funnel(text, text, text, timestamptz, timestamptz) to authenticated;
grant execute on function public.admin_lost_reasons(text, text, text, timestamptz, timestamptz) to authenticated;
grant execute on function public.admin_team_load(text) to authenticated;
