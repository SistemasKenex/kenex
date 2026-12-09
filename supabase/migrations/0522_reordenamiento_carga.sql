-- 0522 · Reordenamiento automático de carga cada 30 min (Gabriel, 9-dic-2026: «cada 30 minutos verificas los que tienen
-- menos de 5 y los que tienen más de 35 y le reordenas… a los que tienen menos les das las que esos otros no han logrado
-- responder»).
-- Regla: dentro del horario de atención, quien tiene MÁS de `high` abiertas cede sus conversaciones SIN responder (la que
-- más lleva esperando primero) a quien tiene MENOS de `low`, hasta que el que recibe llegue a `fill` o el que cede baje a
-- `high`. Solo recibe quien está en la misma cola, conectado, en turno, sin ausencia ni marca de inactividad y con alcance
-- (marca, embudo, etiquetas) sobre esa conversación: kenex_meta.eligible_members + user_scope_ok, lo mismo que el reparto.
-- Queda en assignment_events con reason 'rebalance' y un evento privado en el hilo.
alter table public.assignment_events drop constraint if exists assignment_events_reason_check;
alter table public.assignment_events add constraint assignment_events_reason_check
  check (reason = any (array['ai_handoff','new','returning','reassign_idle','manual','shift_end','take','rebalance']));

insert into public.settings (key, value) values ('rebalance', '{"enabled": true, "low": 5, "high": 35, "fill": 15}'::jsonb)
on conflict (key) do nothing;

create or replace function kenex_meta.rebalance_sweep(p_dry boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg jsonb := coalesce((select value from public.settings where key = 'rebalance'), '{}'::jsonb);
  v_low int := coalesce((cfg->>'low')::int, 5);
  v_high int := coalesce((cfg->>'high')::int, 35);
  v_fill int := greatest(coalesce((cfg->>'fill')::int, 15), coalesce((cfg->>'low')::int, 5));
  d record; cv record; v_to uuid; v_queue uuid; v_moved int := 0; v_dload int; v_names text;
  v_log jsonb := '[]'::jsonb;
begin
  if not coalesce((cfg->>'enabled')::boolean, false) and not p_dry then
    return jsonb_build_object('enabled', false);
  end if;
  perform pg_advisory_xact_lock(hashtextextended('kenex.rebalance', 0));
  create temp table if not exists _rb_load (user_id uuid primary key, n int, low_start boolean) on commit drop;
  truncate _rb_load;
  insert into _rb_load
  select c.assignee_user_id, count(*), count(*) < v_low from public.conversations c
   where c.status in ('open', 'pending') and c.assignee_user_id is not null group by 1;

  for d in select user_id, n from _rb_load where n > v_high order by n desc loop
    v_dload := d.n;
    for cv in
      select c.* from public.conversations c
       where c.assignee_user_id = d.user_id and c.status in ('open', 'pending') and c.awaiting_advisor
         and not ('test' = any (coalesce(c.labels, '{}')))
         and public.is_business_open(c.country, c.brand, now())
       order by coalesce(c.last_inbound_at, c.created_at)
    loop
      exit when v_dload <= v_high;
      v_queue := coalesce(cv.queue_id, kenex_meta.resolve_queue(cv.id));
      continue when v_queue is null;
      -- receivers: under `low` when the round started (or new to the load table), still under `fill`, lowest first
      select e.user_id into v_to
        from kenex_meta.eligible_members(v_queue, d.user_id, cv.brand) e
        left join _rb_load l on l.user_id = e.user_id
       where kenex_meta.user_scope_ok(e.user_id, cv.country, cv.brand, cv.vertical, cv.labels)
         and coalesce(l.low_start, true) and coalesce(l.n, 0) < v_fill
       order by coalesce(l.n, 0), e.last_assigned_at nulls first
       limit 1;
      continue when v_to is null;
      v_log := v_log || jsonb_build_object('conversation', cv.id, 'from', d.user_id, 'to', v_to);
      if not p_dry then
        update public.conversations set assignee_user_id = v_to, assigned_at = now(), handled_by = 'human', queue_id = v_queue where id = cv.id;
        update public.queue_members set last_assigned_at = now() where queue_id = v_queue and user_id = v_to;
        insert into public.assignment_events (conversation_id, country, queue_id, user_id, reason, result, eligible_count, actor_id, detail)
        values (cv.id, cv.country, v_queue, v_to, 'rebalance', 'assigned', 0, null,
                jsonb_build_object('previous_assignee', d.user_id, 'previous_load', v_dload, 'low', v_low, 'high', v_high));
        select coalesce(nullif(btrim(p.full_name), ''), split_part(p.email, '@', 1)) into v_names from public.profiles p where p.id = v_to;
        insert into public.messages (conversation_id, country, direction, author_type, author_id, kind, is_private, body, payload)
        values (cv.id, cv.country, 'out', 'system', null, 'event', true,
                'Reasignada a ' || coalesce(v_names, 'otro asesor') || ' por reordenamiento de carga (tenía ' || v_dload || ' abiertas sin poder responderla)',
                jsonb_build_object('type', 'assignment', 'from', d.user_id, 'to', v_to, 'reason', 'rebalance'));
      end if;
      insert into _rb_load (user_id, n, low_start) values (v_to, 1, true)
      on conflict (user_id) do update set n = _rb_load.n + 1;
      update _rb_load set n = n - 1 where user_id = d.user_id;
      v_dload := v_dload - 1;
      v_moved := v_moved + 1;
    end loop;
  end loop;
  return jsonb_build_object('enabled', true, 'dry', p_dry, 'moved', v_moved, 'low', v_low, 'high', v_high, 'fill', v_fill, 'moves', v_log);
end $$;
revoke all on function kenex_meta.rebalance_sweep(boolean) from public, anon, authenticated;

-- dry run for admins (what would move now) and the setter
create or replace function public.admin_rebalance_preview()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
  if not (app.is_platform_admin() or cardinality(app.countries_can('equipo', 'view')) > 0) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  v := kenex_meta.rebalance_sweep(true);
  return v - 'moves' || jsonb_build_object('pairs', (
    select coalesce(jsonb_agg(jsonb_build_object('from', f, 'to', t, 'n', n) order by n desc), '[]'::jsonb) from (
      select coalesce(pf.full_name, pf.email) f, coalesce(pt.full_name, pt.email) t, count(*) n
        from jsonb_array_elements(v->'moves') m
        join public.profiles pf on pf.id = (m->>'from')::uuid join public.profiles pt on pt.id = (m->>'to')::uuid
       group by 1, 2) x));
end $$;
grant execute on function public.admin_rebalance_preview() to authenticated;

create or replace function public.admin_rebalance_set(p_enabled boolean, p_low int, p_high int, p_fill int)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or cardinality(app.countries_can('equipo', 'edit')) > 0) then
    raise exception 'Solo administración cambia el reordenamiento' using errcode = '42501';
  end if;
  if p_low < 1 or p_high <= p_low or p_fill < p_low or p_fill >= p_high or p_high > 200 then
    raise exception 'Debe cumplirse: 1 ≤ menos de < llenar hasta < más de ≤ 200' using errcode = '22023';
  end if;
  insert into public.settings (key, value, updated_at)
  values ('rebalance', jsonb_build_object('enabled', p_enabled, 'low', p_low, 'high', p_high, 'fill', p_fill), now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
end $$;
grant execute on function public.admin_rebalance_set(boolean, int, int, int) to authenticated;

select cron.unschedule('kenex-rebalance') where exists (select 1 from cron.job where jobname = 'kenex-rebalance');
select cron.schedule('kenex-rebalance', '*/30 * * * *', $c$select kenex_meta.rebalance_sweep()$c$);
notify pgrst, 'reload schema';
