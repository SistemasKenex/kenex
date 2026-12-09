-- 0509 · Todos los asesores ven el módulo de Almacén (Gabriel, 9-dic-2026: «para que puedan verificar cómo va el almacén y
-- si las solicitudes que ellos han hecho las han ejecutado»). Ver y comentar; cambiar el estado sigue siendo de almacén,
-- supervisión y administración. La marca del asesor sigue limitando lo que ve (app.brand_ok).
update public.roles set permissions = jsonb_set(permissions, '{almacen}', coalesce(permissions->'almacen', '{}'::jsonb) || '{"view":true,"create":true}'::jsonb)
 where key = 'agent'
returning key, permissions->'almacen';
