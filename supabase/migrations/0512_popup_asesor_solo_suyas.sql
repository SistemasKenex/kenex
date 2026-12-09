-- 0512 · El popup «se está tardando» le sale al asesor solo con SUS conversaciones (Gabriel, 9-dic-2026: «les está saliendo
-- de todos los asesores»). Supervisión y administración (alertas.view) siguen viendo las de todo el equipo.
create or replace function public.team_popups(p_country text)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare v_brands text[]; v_mine uuid;
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or app.can(p_country, 'conversaciones', 'view')) then
    return '[]'::jsonb;
  end if;
  if not (app.is_platform_admin() or app.can(p_country, 'alertas', 'view')) then v_mine := auth.uid(); end if;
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
       and (v_mine is null or cv.assignee_user_id = v_mine)  -- 0512: an advisor sees only theirs
       -- 0484: only conversations inside the person's scope (brands, funnels, labels)
       and (app.is_platform_admin() or kenex_meta.user_scope_ok(auth.uid(), cv.country, cv.brand, cv.vertical, cv.labels))), '[]'::jsonb);
end $function$;
