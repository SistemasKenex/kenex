-- 0585 · Conectar y desconectar a los asesores desde la administración (PEN-15800, Jesmir 17-dic-2026)
-- «Requiero desde el panel administrador poder conectar o desconectar a los asesores.»
--
-- Antes: «En línea» / «Ausente» lo cambia solo el propio asesor (presence_set, 0523). El reparto
-- (kenex_meta.eligible_members) ya exige status = 'online' con latido de menos de 3 minutos, así que un asesor
-- desconectado no recibe conversaciones nuevas ni por reparto ni por reordenamiento.
--
-- Decisiones (17-dic):
--   · Permiso nuevo equipo.presence (configurable en Roles), solo para el rol Administrador por defecto.
--   · «Desconectar» deja al asesor en «Ausente»: se mantiene aunque recargue o vuelva a entrar (como el ausente
--     manual) y el asesor puede volver a ponerse en línea. No toca sus conversaciones abiertas (para eso ya está
--     «Reasignar» en el popup de Reparto).
--   · «Conectar» lo pone en línea solo si tiene Kenex abierto (latido reciente). Si no, queda en «Desconectado» y
--     pasa a «En línea» solo al abrir Kenex (presence_beat). Nunca se inventa un latido: alguien sin la app abierta
--     no puede recibir conversaciones ni contar como conectado en Analítica.
--   · presence_log guarda quién lo cambió (actor_id, source = 'admin') y audit_log deja el registro.
begin;

alter table public.presence_log add column if not exists actor_id uuid references auth.users(id) on delete set null;
comment on column public.presence_log.actor_id is 'Quién cambió el estado cuando no fue el propio asesor (source = admin). 0585.';

-- ── permiso ─────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function app.permission_catalog()
returns jsonb language sql immutable set search_path = '' as $$
  select '[
    {"key":"conversaciones","name":"Conversaciones (Inbox)","actions":["view","create","edit","delete"],"extra":{"see_others":"Ver conversaciones de otros asesores","assign":"Asignar y reasignar a otros asesores"}},
    {"key":"contactos","name":"Contactos","actions":["view","edit","delete"]},
    {"key":"etapas","name":"Etapas","actions":["view","edit"],"extra":{"close":"Mover a etapas de cierre (ganada, perdida, respondida, resuelta)"}},
    {"key":"etiquetas","name":"Etiquetas","actions":["view","create","edit","delete"]},
    {"key":"pedidos","name":"Pedidos","actions":["view"],"extra":{"resolve":"Sacar de «Falta en Odoo» órdenes canceladas o ya cargadas a mano"}},
    {"key":"almacen","name":"Solicitudes de almacén","actions":["view","create","edit"]},
    {"key":"entregas_locales","name":"Entregas locales (Recepción)","actions":["view","create","edit"]},
    {"key":"analitica_almacen","name":"Analítica de almacén","actions":["view"]},
    {"key":"conocimiento","name":"Base de conocimiento","actions":["view","create","edit","delete"]},
    {"key":"novedades","name":"Novedades","actions":["view","create","edit","delete"]},
    {"key":"respuestas","name":"Respuestas rápidas","actions":["view","create","edit","delete"]},
    {"key":"plantillas","name":"Plantillas de WhatsApp","actions":["view","create","edit","delete"],"extra":{"send":"Enviar plantillas desde el Inbox (ventana de 24 h cerrada)"}},
    {"key":"campanas","name":"Campañas de WhatsApp","actions":["view","create","edit","delete"],"extra":{"approve":"Aprobar campañas de otras personas"}},
    {"key":"agente","name":"Agente IA","actions":["view","edit"]},
    {"key":"catalogo","name":"Catálogo","actions":["view"]},
    {"key":"chat_links","name":"Chat links","actions":["view","create","edit","delete"]},
    {"key":"equipo","name":"Equipo, colas y horarios","actions":["view","edit"],"extra":{"presence":"Conectar y desconectar a otros asesores"}},
    {"key":"analitica","name":"Analítica","actions":["view"]},
    {"key":"encuestas","name":"Encuestas","actions":["view"]},
    {"key":"alertas","name":"Alertas del vigilante","actions":["view","edit"]},
    {"key":"usuarios","name":"Usuarios","actions":["view","create","edit","delete"]},
    {"key":"roles","name":"Roles y permisos","actions":["view","create","edit","delete"]},
    {"key":"configuracion","name":"Configuración y conexiones","actions":["view","edit"]}
  ]'::jsonb
$$;

update public.roles
   set permissions = jsonb_set(permissions, '{equipo,presence}', 'true'::jsonb), updated_at = now()
 where key = 'admin' and permissions ? 'equipo';

-- ── conectar / desconectar a otra persona ───────────────────────────────────────────────────────────────────
create or replace function public.admin_set_presence(p_country text, p_user_id uuid, p_status text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_new text;
  v_live boolean;
begin
  if v_uid is null then
    raise exception 'no autenticado' using errcode = 'insufficient_privilege';
  end if;
  if not (app.is_platform_admin() or app.can(p_country, 'equipo', 'presence')) then
    raise exception 'not allowed' using errcode = 'insufficient_privilege';
  end if;
  if p_status not in ('online', 'away') then
    raise exception 'estado inválido' using errcode = '22023';
  end if;
  -- only people who attend conversations in this country
  if not exists (
    select 1 from public.profiles p
      join public.memberships m on m.user_id = p.id
     where p.id = p_user_id and p.active and m.active and m.role in ('agent', 'supervisor', 'admin')
       and (m.country = p_country or m.country is null)
  ) then
    raise exception 'la persona no atiende en este país' using errcode = '22023';
  end if;

  select coalesce(up.last_seen_at > now() - interval '3 minutes', false) into v_live
    from public.user_presence up where up.user_id = p_user_id;
  v_new := case when p_status = 'away' then 'away' when coalesce(v_live, false) then 'online' else 'offline' end;

  -- last_seen_at is never touched: only the person's own heartbeat says they have Kenex open
  insert into public.user_presence (user_id, status, last_seen_at)
  values (p_user_id, v_new, now() - interval '10 minutes')
  on conflict (user_id) do update set status = excluded.status;

  insert into public.presence_log (user_id, status, source, actor_id) values (p_user_id, v_new, 'admin', v_uid);
  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (v_uid, 'presence.' || p_status, 'user', p_user_id::text, jsonb_build_object('country', p_country, 'status', v_new));
  return v_new;
end $$;
revoke all on function public.admin_set_presence(text, uuid, text) from public, anon;
grant execute on function public.admin_set_presence(text, uuid, text) to authenticated, service_role;
comment on function public.admin_set_presence(text, uuid, text) is
  'Un administrador conecta (online) o desconecta (away) a un asesor. Permiso equipo.presence. 0585 (PEN-15800).';

commit;
notify pgrst, 'reload schema';
