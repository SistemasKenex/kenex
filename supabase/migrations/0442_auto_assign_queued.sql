-- 0442 · Reparto automático de la cola (Gabriel, 6-dic-2026: "Si automático").
--
-- A conversation handed to a person while nobody was eligible (night, no one online) stayed unassigned until someone
-- pressed «Repartir pendientes». Every minute this sweep hands each queued conversation to the next eligible advisor
-- of its queue (same round robin as assign_conversation). It only calls assign_conversation when the queue has
-- someone eligible right now, so an empty queue does not write an assignment_event per conversation per minute.
-- Test conversations (label `test`) are left alone, as in admin_assign_queued.

create or replace function kenex_meta.assign_queued_sweep()
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare r record; v_queue uuid; v_n int := 0;
begin
  for r in
    select id from public.conversations
     where handled_by = 'human' and assignee_user_id is null and status in ('open','pending')
       and not ('test' = any (coalesce(labels, '{}')))
     order by coalesce(last_inbound_at, created_at) asc
     limit 200
  loop
    v_queue := kenex_meta.resolve_queue(r.id);
    continue when v_queue is null;
    continue when not exists (select 1 from kenex_meta.eligible_members(v_queue, null));
    if public.assign_conversation(r.id, 'new') is not null then v_n := v_n + 1; end if;
  end loop;
  return v_n;
end $$;
revoke all on function kenex_meta.assign_queued_sweep() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'kenex-assign-queued';
select cron.schedule('kenex-assign-queued', '* * * * *', $$select kenex_meta.assign_queued_sweep()$$);
