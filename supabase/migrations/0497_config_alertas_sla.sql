-- 0497 · Gabriel, 9-dic-2026: «en Configuración una pestaña Conexiones con todo lo que está ahora y en otra la
-- configuración de los SLA: ¿en qué tiempo ya es una alerta? que se pueda editar ahí».
-- Una sola lectura y una sola escritura para los tiempos que generan alertas:
--   · SLA de primera respuesta por cola (queues.sla_first_reply_min; vacío = 15 min) → alerta «SLA vencido».
--   · Vigilante: encendido y minutos de espera (watchdog_enabled / watchdog_minutes).
--   · Asesor sin responder (advisor_idle_minutes) y devolución al reparto (advisor_inactive_release_minutes); los mismos
--     que se editan en Reparto.
begin;

create or replace function public.admin_alert_settings(p_country text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v jsonb;
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or app.can(p_country, 'configuracion', 'view')) then
    raise exception 'Sin permiso para ver la configuración' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'watchdog_enabled', coalesce((select (value #>> '{}')::boolean from public.settings where key = 'watchdog_enabled'), true),
    'watchdog_minutes', coalesce((select (value #>> '{}')::int from public.settings where key = 'watchdog_minutes'), 3),
    'advisor_idle_minutes', coalesce((select (value #>> '{}')::int from public.settings where key = 'advisor_idle_minutes'), 30),
    'advisor_inactive_release_minutes', coalesce((select (value #>> '{}')::int from public.settings where key = 'advisor_inactive_release_minutes'), 60),
    'default_sla', 15,
    'queues', coalesce((select jsonb_agg(jsonb_build_object('id', q.id, 'name', q.name, 'brand', q.brand, 'sla_first_reply_min', q.sla_first_reply_min) order by q.name)
                          from public.queues q where q.country = p_country), '[]'::jsonb)
  ) into v;
  return v;
end $$;

-- p_values: { watchdog_enabled?, watchdog_minutes?, advisor_idle_minutes?, advisor_inactive_release_minutes?,
--             queues?: [{ id, sla_first_reply_min (null = 15 por defecto) }] }
create or replace function public.admin_alert_settings_set(p_country text, p_values jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_n int;
  q jsonb;
begin
  if auth.uid() is null then raise exception 'no autenticado' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or app.can(p_country, 'configuracion', 'edit')) then
    raise exception 'Solo administración cambia estos tiempos' using errcode = '42501';
  end if;
  if p_values ? 'watchdog_enabled' then
    if jsonb_typeof(p_values -> 'watchdog_enabled') <> 'boolean' then raise exception 'Vigilante: sí o no' using errcode = '22023'; end if;
    insert into public.settings (key, value, updated_at) values ('watchdog_enabled', p_values -> 'watchdog_enabled', now())
    on conflict (key) do update set value = excluded.value, updated_at = now();
  end if;
  if p_values ? 'watchdog_minutes' then
    v_n := (p_values ->> 'watchdog_minutes')::int;
    if v_n is null or v_n < 1 or v_n > 60 then raise exception 'Vigilante: entre 1 y 60 minutos' using errcode = '22023'; end if;
    insert into public.settings (key, value, updated_at) values ('watchdog_minutes', to_jsonb(v_n), now())
    on conflict (key) do update set value = excluded.value, updated_at = now();
  end if;
  if p_values ? 'advisor_idle_minutes' then
    v_n := (p_values ->> 'advisor_idle_minutes')::int;
    if v_n is null or v_n < 5 or v_n > 480 then raise exception 'Asesor sin responder: entre 5 y 480 minutos' using errcode = '22023'; end if;
    insert into public.settings (key, value, updated_at) values ('advisor_idle_minutes', to_jsonb(v_n), now())
    on conflict (key) do update set value = excluded.value, updated_at = now();
  end if;
  if p_values ? 'advisor_inactive_release_minutes' then
    v_n := (p_values ->> 'advisor_inactive_release_minutes')::int;
    if v_n is null or v_n < 0 or v_n > 480 or (v_n > 0 and v_n < 10) then
      raise exception 'Devolver al reparto: entre 10 y 480 minutos, o 0 para apagarlo' using errcode = '22023';
    end if;
    insert into public.settings (key, value, updated_at) values ('advisor_inactive_release_minutes', to_jsonb(v_n), now())
    on conflict (key) do update set value = excluded.value, updated_at = now();
  end if;
  for q in select * from jsonb_array_elements(coalesce(p_values -> 'queues', '[]'::jsonb)) loop
    v_n := nullif(q ->> 'sla_first_reply_min', '')::int;
    if v_n is not null and (v_n < 1 or v_n > 1440) then raise exception 'SLA: entre 1 y 1440 minutos (vacío = 15)' using errcode = '22023'; end if;
    update public.queues set sla_first_reply_min = v_n where id = (q ->> 'id')::uuid and country = p_country;
  end loop;
end $$;

revoke all on function public.admin_alert_settings(text) from public, anon;
revoke all on function public.admin_alert_settings_set(text, jsonb) from public, anon;
grant execute on function public.admin_alert_settings(text) to authenticated;
grant execute on function public.admin_alert_settings_set(text, jsonb) to authenticated;
commit;
