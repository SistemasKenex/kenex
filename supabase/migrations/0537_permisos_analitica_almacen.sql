-- 0537 · Permiso dedicado «analitica_almacen» en el catálogo de Roles y permisos y asignado al rol Almacén
-- (además de Administrador y Supervisor). Gabriel, 10-dic-2026.

create or replace function app.permission_catalog()
returns jsonb language sql immutable set search_path = '' as $$
  select '[
    {"key":"conversaciones","name":"Conversaciones (Inbox)","actions":["view","create","edit","delete"],"extra":{"see_others":"Ver conversaciones de otros asesores","assign":"Asignar y reasignar a otros asesores"}},
    {"key":"contactos","name":"Contactos","actions":["view","edit","delete"]},
    {"key":"etapas","name":"Etapas","actions":["view","edit"],"extra":{"close":"Mover a etapas de cierre (ganada, perdida, respondida, resuelta)"}},
    {"key":"etiquetas","name":"Etiquetas","actions":["view","create","edit","delete"]},
    {"key":"pedidos","name":"Pedidos","actions":["view"]},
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
    {"key":"equipo","name":"Equipo, colas y horarios","actions":["view","edit"]},
    {"key":"analitica","name":"Analítica","actions":["view"]},
    {"key":"encuestas","name":"Encuestas","actions":["view"]},
    {"key":"alertas","name":"Alertas del vigilante","actions":["view","edit"]},
    {"key":"usuarios","name":"Usuarios","actions":["view","create","edit","delete"]},
    {"key":"roles","name":"Roles y permisos","actions":["view","create","edit","delete"]},
    {"key":"configuracion","name":"Configuración y conexiones","actions":["view","edit"]}
  ]'::jsonb
$$;

update public.roles
   set permissions = permissions || '{"analitica_almacen":{"view":true}}'::jsonb
 where key in ('admin', 'supervisor', 'almacen');

-- Asegura que warehouse_analytics valide el permiso dedicado analitica_almacen (o analitica general)
do $$
declare
  v_def text;
begin
  select pg_get_functiondef('public.warehouse_analytics(text, integer, text)'::regprocedure) into v_def;
  v_def := replace(
    v_def,
    E'    or (select app.can(p_country, ''almacen'', ''view''))\n    or (select app.can(p_country, ''pedidos'', ''view''))\n    or (select app.can(p_country, ''analitica'', ''view''))',
    E'    or (select app.can(p_country, ''analitica_almacen'', ''view''))\n    or (select app.can(p_country, ''analitica'', ''view''))'
  );
  execute v_def;
end $$;

notify pgrst, 'reload schema';
