-- 0007 · Monthly partitions for messages, ai_runs, tool_calls, stage_events.
-- Partitions live in schema kenex_part (not exposed via PostgREST); RLS is enforced on the parent.

create or replace function kenex_meta.ensure_partitions(months_ahead int default 3, months_back int default 0)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  t       text;
  m       date;
  m_start date;
  m_end   date;
  pname   text;
  created int := 0;
begin
  foreach t in array array['messages','ai_runs','tool_calls','stage_events'] loop
    -- safety net: DEFAULT partition (should stay empty; check kenex_meta.partition_health)
    pname := t || '_default';
    if to_regclass('kenex_part.' || pname) is null then
      execute format('create table kenex_part.%I partition of public.%I default', pname, t);
      execute format('alter table kenex_part.%I enable row level security', pname);
      created := created + 1;
    end if;

    for i in -greatest(months_back, 0) .. greatest(months_ahead, 0) loop
      m_start := (date_trunc('month', now() at time zone 'UTC') + make_interval(months => i))::date;
      m_end   := (m_start + interval '1 month')::date;
      pname   := format('%s_y%sm%s', t, to_char(m_start, 'YYYY'), to_char(m_start, 'MM'));
      if to_regclass('kenex_part.' || pname) is null then
        execute format('create table kenex_part.%I partition of public.%I for values from (%L) to (%L)',
                       pname, t, m_start::timestamptz, m_end::timestamptz);
        execute format('alter table kenex_part.%I enable row level security', pname);
        created := created + 1;
      end if;
    end loop;
  end loop;
  return created;
end $$;

revoke all on function kenex_meta.ensure_partitions(int, int) from public;

select kenex_meta.ensure_partitions(3, 0);

-- Rows that fell into a DEFAULT partition (should be 0).
create or replace view kenex_meta.partition_health as
  select 'messages' as tbl, count(*) as rows_in_default from kenex_part.messages_default
  union all select 'ai_runs', count(*) from kenex_part.ai_runs_default
  union all select 'tool_calls', count(*) from kenex_part.tool_calls_default
  union all select 'stage_events', count(*) from kenex_part.stage_events_default;


-- Daily at 03:15 UTC keep current month + 3 ahead.
select cron.schedule('kenex-ensure-partitions', '15 3 * * *', $$select kenex_meta.ensure_partitions(3, 0)$$);
