-- 0435 · Conversations waiting for the advisor's reply, marked in the inbox and on the board (Gabriel, 6-dic-2026).
--
-- awaiting_advisor = a person owes the customer a reply:
--   handled by a person, open/pending, and either nobody has replied since the handoff (the AI may be covering
--   meanwhile, 0430) or the customer wrote last.
-- Before: the "Esperando humano" tab counted only status = 'pending', so the open handoffs showed 0.
-- Realtime (logical replication) does not send generated columns: the admin computes the same rule client-side
-- from handled_by/status/human_replied_at/last_message_direction (web/lib/labels.ts awaitingAdvisor).

alter table public.conversations add column if not exists awaiting_advisor boolean
  generated always as (
    handled_by = 'human' and status in ('open', 'pending')
    and (human_replied_at is null or last_message_direction = 'in')
  ) stored;
comment on column public.conversations.awaiting_advisor is
  'A person owes the customer a reply: handled_by human, open/pending, no human reply since the handoff or the customer wrote last.';
create index if not exists conversations_awaiting_advisor_idx on public.conversations (country, last_message_at desc) where awaiting_advisor;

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
    count(*) filter (where c.awaiting_advisor)                                               as waiting,
    count(*)                                                                                 as "all"
  from public.conversations c
  where c.country = p_country
    and c.status in ('open', 'pending')
    and (p_brand    is null or c.brand        = p_brand)
    and (p_channel  is null or c.channel_kind = p_channel)
    and (p_vertical is null or c.vertical     = p_vertical)
    and (p_stage_id is null or c.stage_id     = p_stage_id);
$$;

drop function if exists public.admin_stage_counts(text, text, text);
create function public.admin_stage_counts(
  p_country  text,
  p_brand    text default null,
  p_vertical text default null
)
returns table (stage_id uuid, open_count bigint, ai_count bigint, oldest_entered_at timestamptz, waiting_count bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select c.stage_id,
         count(*)                                       as open_count,
         count(*) filter (where c.handled_by = 'ai')    as ai_count,
         min(c.stage_entered_at)                        as oldest_entered_at,
         count(*) filter (where c.awaiting_advisor)     as waiting_count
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
revoke all on function public.admin_stage_counts(text, text, text) from public, anon;
grant execute on function public.admin_stage_counts(text, text, text) to authenticated;
