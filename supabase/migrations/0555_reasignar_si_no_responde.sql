-- 0555 · Reasignar si el asesor no responde (PEN-15683, S2): «Si el asesor no responde dentro del tiempo de la cola, el
-- vigilante alerta al supervisor o reasigna el caso a una cola de chats que este disponible dentro del maximo
-- establecido de 50 chats. Nova no vuelve a tomarlo.»
--
-- Rule: a conversation assigned to a person who has NOT sent their first public reply (human_replied_at is null,
-- handled_by = 'human', status open/pending, customer waiting) after `factor` x the queue SLA (queues.sla_first_reply_min,
-- 15 when null) counted from when the CURRENT assignee got it (latest 'assigned' assignment_events row) moves to another
-- eligible advisor of the same queue. Only inside business hours of that brand.
--  * Reuses public.assign_conversation(id, 'reassign_idle'), which excludes the current assignee and uses
--    kenex_meta.eligible_members (online, in shift, no absence, cap memberships.max_concurrent) + user_scope_ok.
--    It never sets handled_by = 'ai'. The sweep only calls it when an eligible candidate exists, because
--    assign_conversation would otherwise un-assign the case into the queue; with nobody eligible it does nothing
--    (the supervisor alert, kind 'sla' in admin_alerts / 0470, already covers it).
--  * Each automatic move is tagged detail.sla_reassign = true in assignment_events; max_per_case counts those rows.
--  * A private event is written in the thread, same shape as the rebalance / idle paths.
-- Aplicar fuera del registro de migrate.py, como 0440–0554.

insert into public.settings (key, value) values ('sla_reassign', '{"enabled": true, "factor": 2, "max_per_case": 2}'::jsonb)
on conflict (key) do nothing;

create or replace function kenex_meta.sla_reassign_sweep(p_dry boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg jsonb := coalesce((select value from public.settings where key = 'sla_reassign'), '{}'::jsonb);
  v_factor numeric := greatest(coalesce((cfg->>'factor')::numeric, 2), 1);
  v_max int := coalesce((cfg->>'max_per_case')::int, 2);
  cv record; v_queue uuid; v_to uuid; v_win int; v_moved int := 0; v_checked int := 0;
  v_from_name text; v_to_name text; v_log jsonb := '[]'::jsonb;
begin
  if not coalesce((cfg->>'enabled')::boolean, false) and not p_dry then
    return jsonb_build_object('enabled', false);
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('kenex.sla_reassign', 0)) then
    return jsonb_build_object('enabled', true, 'skipped', 'locked');
  end if;

  for cv in
    select c.id, c.country, c.brand, c.queue_id, c.assignee_user_id, c.labels, c.vertical,
           coalesce(q.sla_first_reply_min, 15) as sla_min, ev.at as got_at
      from public.conversations c
      left join public.queues q on q.id = c.queue_id
      cross join lateral (
        select coalesce(max(e.created_at), c.assigned_at) as at
          from public.assignment_events e
         where e.conversation_id = c.id and e.result = 'assigned' and e.user_id = c.assignee_user_id) ev
     where c.status = 'open' and c.handled_by = 'human' and c.assignee_user_id is not null
       and c.human_replied_at is null
       and not ('test' = any (coalesce(c.labels, '{}')))
       and ev.at is not null
       and ev.at < now() - make_interval(mins => ceil(coalesce(q.sla_first_reply_min, 15) * v_factor)::int)
       and public.is_business_open(c.country, c.brand, now())
       and public.is_business_open(c.country, c.brand, now() - make_interval(mins => ceil(coalesce(q.sla_first_reply_min, 15) * v_factor)::int))
       and (select count(*) from public.assignment_events x
             where x.conversation_id = c.id and x.detail->>'sla_reassign' = 'true') < v_max
     order by ev.at
     limit 50
  loop
    v_checked := v_checked + 1;
    v_win := ceil(cv.sla_min * v_factor)::int;
    v_queue := coalesce(cv.queue_id, kenex_meta.resolve_queue(cv.id));
    continue when v_queue is null;
    -- someone else must be eligible right now (same filters assign_conversation applies), otherwise do nothing
    select e.user_id into v_to
      from kenex_meta.eligible_members(v_queue, cv.assignee_user_id, cv.brand) e
     where kenex_meta.user_scope_ok(e.user_id, cv.country, cv.brand, cv.vertical, cv.labels)
     limit 1;
    continue when v_to is null;
    if p_dry then
      v_log := v_log || jsonb_build_object('conversation', cv.id, 'from', cv.assignee_user_id, 'candidate', v_to);
      v_moved := v_moved + 1;
      continue;
    end if;

    select coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)) into v_from_name
      from public.profiles p where p.id = cv.assignee_user_id;
    v_to := public.assign_conversation(cv.id, 'reassign_idle');
    -- assign_conversation may pick another eligible person, or none if the pool changed in between: nothing else to do
    continue when v_to is null or v_to = cv.assignee_user_id;

    update public.assignment_events
       set detail = detail || jsonb_build_object('sla_reassign', true, 'sla_minutes', v_win, 'previous_assignee', cv.assignee_user_id)
     where id = (select e.id from public.assignment_events e
                  where e.conversation_id = cv.id and e.result = 'assigned' and e.user_id = v_to
                  order by e.created_at desc, e.id limit 1);
    select coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)) into v_to_name
      from public.profiles p where p.id = v_to;
    insert into public.messages (conversation_id, country, direction, author_type, author_id, kind, is_private, body, payload)
    values (cv.id, cv.country, 'out', 'system', null, 'event', true,
            'Reasignada a ' || coalesce(v_to_name, 'otro asesor') || ': ' || coalesce(v_from_name, 'el asesor anterior')
              || ' no respondió en ' || v_win || ' min',
            jsonb_build_object('type', 'assignment', 'from', cv.assignee_user_id, 'to', v_to, 'reason', 'sla_no_reply'));
    v_log := v_log || jsonb_build_object('conversation', cv.id, 'from', cv.assignee_user_id, 'to', v_to);
    v_moved := v_moved + 1;
  end loop;
  return jsonb_build_object('enabled', true, 'dry', p_dry, 'checked', v_checked, 'moved', v_moved, 'moves', v_log);
end $$;
revoke all on function kenex_meta.sla_reassign_sweep(boolean) from public, anon, authenticated;

select cron.unschedule('kenex-sla-reassign') where exists (select 1 from cron.job where jobname = 'kenex-sla-reassign');
select cron.schedule('kenex-sla-reassign', '* * * * *', $c$select kenex_meta.sla_reassign_sweep()$c$);
