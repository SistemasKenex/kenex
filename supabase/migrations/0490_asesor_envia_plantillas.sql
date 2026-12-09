-- 0490 · El asesor envía plantillas desde el Inbox (ventana cerrada) pero no necesita la pantalla de Plantillas.
begin;
update public.roles set permissions = jsonb_set(permissions, '{plantillas}', '{"send":true}'::jsonb) where key = 'agent';
commit;
