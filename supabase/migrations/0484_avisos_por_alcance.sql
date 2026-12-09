-- 0484 · Avisos del equipo según el alcance (sigue a 0477): el aviso «asesor sin responder» solo lista conversaciones
-- de las marcas, embudos y etiquetas de quien lo ve (probado con un asesor de Postventa Cashea, 9-dic-2026).
begin;
CREATE OR REPLACE FUNCTION public.team_popups(p_country text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_brands text[];
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or app.can(p_country, 'conversaciones', 'view')) then
    return '[]'::jsonb;
  end if;
  v_brands := app.my_brands(p_country);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'event_id', e.id, 'conversation_id', e.conversation_id, 'number', cv.number, 'brand', cv.brand,
             'contact', coalesce(k.name, k.phone_e164, 'Cliente'), 'asesor', e.detail ->> 'asesor',
             'asesor_id', e.detail ->> 'asesor_id', 'texto', e.detail ->> 'texto', 'created_at', e.created_at,
             'assigned_at', e.anchor_at) order by e.created_at)
      from public.watchdog_events e
      join public.conversations cv on cv.id = e.conversation_id
      left join public.contacts k on k.id = cv.contact_id
     where e.country = p_country and e.kind = 'asesor_sin_responder' and e.resolved_at is null
       and cv.status <> 'resolved'  -- 0470
       and e.created_at > now() - interval '12 hours'
       and (v_brands is null or cv.brand = any (v_brands))
       -- 0484: only conversations inside the person's scope (brands, funnels, labels)
       and (app.is_platform_admin() or kenex_meta.user_scope_ok(auth.uid(), cv.country, cv.brand, cv.vertical, cv.labels))), '[]'::jsonb);
end $function$;
commit;

-- the queue sweep only tries when someone in scope can take it
begin;
CREATE OR REPLACE FUNCTION kenex_meta.assign_queued_sweep()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r record; v_queue uuid; v_n int := 0;
begin
  for r in select id, brand, country, vertical, labels from public.conversations
     where handled_by = 'human' and assignee_user_id is null and status in ('open','pending')
       and not ('test' = any (coalesce(labels, '{}')))
     order by coalesce(last_inbound_at, created_at) asc limit 200
  loop
    v_queue := kenex_meta.resolve_queue(r.id);
    continue when v_queue is null;
    -- 0484: someone eligible whose scope (brands, funnels, labels) covers it; otherwise it waits without logging every minute
    continue when not exists (select 1 from kenex_meta.eligible_members(v_queue, null, r.brand) e
                               where kenex_meta.user_scope_ok(e.user_id, r.country, r.brand, r.vertical, r.labels));
    if public.assign_conversation(r.id, 'new') is not null then v_n := v_n + 1; end if;
  end loop;
  return v_n;
end $function$;
commit;
