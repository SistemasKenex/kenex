-- 0496 · Gabriel, 9-dic-2026: «en la vista del asesor que le salgan las alertas también, pero solo las que él tiene
-- asignadas». admin_alerts: quien no tiene alertas.view pero atiende conversaciones (conversaciones.edit) recibe solo
-- las alertas de sus conversaciones asignadas (scope = 'mine'). Marcar revisada sigue siendo de admin/supervisión.
begin;
CREATE OR REPLACE FUNCTION public.admin_alerts(p_country text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_brands text[];
  v_mine uuid;  -- 0496: an advisor (no alertas.view) sees only the conversations assigned to them
  v_out jsonb;
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or app.can(p_country, 'alertas', 'view')) then
    if not app.can(p_country, 'conversaciones', 'edit') then
      raise exception 'Solo admin, supervisión y asesores ven las alertas' using errcode = '42501';
    end if;
    v_mine := auth.uid();
  end if;
  v_brands := app.my_brands(p_country);
  with base as (
    select cv.id, cv.number, cv.brand, cv.channel_kind, cv.assignee_user_id, cv.awaiting_advisor, cv.handled_by, cv.status,
           cv.last_inbound_at, coalesce(q.sla_first_reply_min, 15) as sla_min,
           coalesce(k.name, k.phone_e164, 'Cliente') as contact_name, pr.full_name as assignee_name
      from public.conversations cv
      left join public.queues q on q.id = cv.queue_id
      left join public.contacts k on k.id = cv.contact_id
      left join public.profiles pr on pr.id = cv.assignee_user_id
     where cv.country = p_country and cv.status <> 'resolved'
       and (v_brands is null or cv.brand = any (v_brands))
       and (v_mine is null or cv.assignee_user_id = v_mine)
       and not ('test' = any (coalesce(cv.labels, '{}')))
  ),
  rows as (
    select b.*, case
        when b.awaiting_advisor and b.last_inbound_at < now() - make_interval(mins => b.sla_min) then 'sla'
        when b.handled_by = 'human' and b.assignee_user_id is null then 'sin_asignar'
      end as kind,
      extract(epoch from now() - b.last_inbound_at) as wait_s
    from base b
  ),
  -- one row per conversation: its latest open event
  vig as (
    select distinct on (e.conversation_id) e.id as event_id, e.conversation_id, e.kind, e.action, e.detail, e.created_at,
           cv.number, cv.brand, cv.channel_kind, coalesce(k.name, k.phone_e164, 'Cliente') as contact_name, pr.full_name as assignee_name
      from public.watchdog_events e
      join public.conversations cv on cv.id = e.conversation_id
      left join public.contacts k on k.id = cv.contact_id
      left join public.profiles pr on pr.id = cv.assignee_user_id
     where e.country = p_country and e.resolved_at is null and e.created_at > now() - interval '72 hours'
       and cv.status <> 'resolved'  -- 0470: a closed conversation (closing stage) is not an alert
       and (e.action <> 'reintento' or e.created_at < now() - interval '2 minutes')  -- a retry in progress is not an alert yet
       and (v_brands is null or cv.brand = any (v_brands))
       and (v_mine is null or cv.assignee_user_id = v_mine)
       and not ('test' = any (coalesce(cv.labels, '{}')))
     order by e.conversation_id, e.created_at desc
  )
  select jsonb_build_object(
    'at', now(),
    'scope', case when v_mine is null then 'all' else 'mine' end,
    'items', coalesce((select jsonb_agg(x order by (x->>'wait_s')::numeric desc nulls last) from (
        select jsonb_build_object(
          'id', r.id, 'number', r.number, 'brand', r.brand, 'channel', r.channel_kind, 'kind', r.kind,
          'contact', r.contact_name, 'assignee', r.assignee_name, 'wait_s', r.wait_s, 'sla_min', r.sla_min,
          'awaiting', r.awaiting_advisor) as x
          from rows r where r.kind is not null
        union all
        select jsonb_build_object(
          'id', v.conversation_id, 'number', v.number, 'brand', v.brand, 'channel', v.channel_kind, 'kind', 'vigilante',
          'contact', v.contact_name, 'assignee', v.assignee_name, 'wait_s', extract(epoch from now() - v.created_at),
          'event_id', v.event_id, 'event_kind', v.kind, 'event_action', v.action, 'detail', v.detail)
          from vig v) s), '[]')
  ) into v_out;
  return v_out;
end
$function$;
commit;
