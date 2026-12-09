-- 0508 · Reparto: qué tiene abierto cada asesor (Gabriel, 9-dic-2026: «de todos los que están repartidos, las conversaciones
-- que tienen, cuántas en alerta, cuántas no, y de qué canal y de qué embudo, para saber en cuál se está quedando»).
-- Alerta = misma regla que Alertas (0496): el cliente espera respuesta del asesor más allá del SLA de su cola.
create or replace function public.admin_team_breakdown(p_country text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_brands text[]; v_out jsonb;
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or app.can(p_country, 'equipo', 'view')) then
    raise exception 'Sin permiso para ver el reparto' using errcode = '42501';
  end if;
  v_brands := app.my_brands(p_country);
  with base as (
    select cv.assignee_user_id uid, cv.vertical,
           case when 'cashea' = any (coalesce(cv.labels, '{}')) then 'cashea' when 'web' = any (coalesce(cv.labels, '{}')) then 'web'
                when 'odoo' = any (coalesce(cv.labels, '{}')) then 'odoo' else 'sin' end canal,
           case when cv.awaiting_advisor and cv.last_inbound_at < now() - make_interval(mins => coalesce(q.sla_first_reply_min, 15)) then 'alerta'
                when cv.awaiting_advisor then 'espera' else 'al_dia' end estado
      from public.conversations cv
      left join public.queues q on q.id = cv.queue_id
     where cv.country = p_country and cv.status in ('open', 'pending') and cv.assignee_user_id is not null
       and (v_brands is null or cv.brand = any (v_brands))
       and not ('test' = any (coalesce(cv.labels, '{}')))
  ), per_user as (
    select uid,
           count(*) total,
           count(*) filter (where estado = 'alerta') alerta,
           count(*) filter (where estado = 'espera') espera,
           count(*) filter (where estado = 'al_dia') al_dia
      from base group by uid
  ), by_canal as (
    select uid, jsonb_object_agg(canal, jsonb_build_object('n', n, 'alerta', a)) j
      from (select uid, canal, count(*) n, count(*) filter (where estado = 'alerta') a from base group by 1, 2) t group by uid
  ), by_vertical as (
    select uid, jsonb_object_agg(coalesce(vertical, 'sin'), jsonb_build_object('n', n, 'alerta', a)) j
      from (select uid, vertical, count(*) n, count(*) filter (where estado = 'alerta') a from base group by 1, 2) t group by uid
  )
  select coalesce(jsonb_object_agg(p.uid, jsonb_build_object('total', p.total, 'alerta', p.alerta, 'espera', p.espera, 'al_dia', p.al_dia,
                                                            'canal', coalesce(c.j, '{}'::jsonb), 'embudo', coalesce(v.j, '{}'::jsonb))), '{}'::jsonb)
    into v_out
    from per_user p left join by_canal c on c.uid = p.uid left join by_vertical v on v.uid = p.uid;
  return v_out;
end $$;
revoke all on function public.admin_team_breakdown(text) from public, anon;
grant execute on function public.admin_team_breakdown(text) to authenticated;
