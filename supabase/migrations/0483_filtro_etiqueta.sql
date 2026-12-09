-- 0483 · Filtro por etiqueta en el Inbox (sigue a 0477): los contadores de las pestañas respetan la etiqueta elegida.
begin;
drop function if exists public.admin_inbox_counts(text, text, text, text, uuid, uuid);
create or replace function public.admin_inbox_counts(p_country text, p_brand text default null, p_channel text default null, p_vertical text default null,
                                                     p_stage_id uuid default null, p_assignee uuid default null, p_label text default null)
returns table(mine bigint, unassigned bigint, ai bigint, waiting bigint, "all" bigint)
language sql stable set search_path = '' as $$
  select
    count(*) filter (where c.assignee_user_id = auth.uid())                                  as mine,
    count(*) filter (where c.assignee_user_id is null and c.handled_by = 'human')            as unassigned,
    count(*) filter (where c.handled_by = 'ai')                                              as ai,
    count(*) filter (where c.awaiting_advisor)                                               as waiting,
    count(*)                                                                                 as "all"
  from public.conversations c
  where c.country = p_country
    and c.status in ('open', 'pending')
    and (p_brand    is null or c.brand            = p_brand)
    and (p_channel  is null or c.channel_kind     = p_channel)
    and (p_vertical is null or c.vertical         = p_vertical)
    and (p_stage_id is null or c.stage_id         = p_stage_id)
    and (p_assignee is null or c.assignee_user_id = p_assignee)
    and (p_label    is null or c.labels @> array[p_label]);
$$;
revoke all on function public.admin_inbox_counts(text, text, text, text, uuid, uuid, text) from public, anon;
grant execute on function public.admin_inbox_counts(text, text, text, text, uuid, uuid, text) to authenticated;
commit;

-- Etapas: the same label filter on the board counters
begin;
drop function if exists public.admin_stage_counts(text, text, text, text);
create or replace function public.admin_stage_counts(p_country text, p_brand text default null, p_vertical text default null, p_owner text default null, p_label text default null)
returns table(stage_id uuid, open_count bigint, ai_count bigint, oldest_entered_at timestamptz, waiting_count bigint)
language sql stable set search_path = '' as $$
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
    and (p_label    is null or c.labels @> array[p_label])
    and (
      p_owner is null
      or (p_owner = 'mine'       and c.assignee_user_id = auth.uid())
      or (p_owner = 'unassigned' and c.assignee_user_id is null and c.handled_by = 'human')
      or (p_owner = 'ai'         and c.handled_by = 'ai')
      or (p_owner not in ('mine', 'unassigned', 'ai') and c.assignee_user_id::text = p_owner)
    )
    and (
      (s.kind = 'open' and c.status <> 'resolved')
      or (s.kind <> 'open' and c.stage_entered_at >= now() - interval '30 days')
    )
  group by c.stage_id;
$$;
revoke all on function public.admin_stage_counts(text, text, text, text, text) from public, anon;
grant execute on function public.admin_stage_counts(text, text, text, text, text) to authenticated;
commit;
