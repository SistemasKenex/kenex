-- 0571 · «Falta en Odoo» se limpia a mano (PEN-15712, Jesmir 13-dic-2026)
-- «Colocar un botón en cada orden que permita ir limpiando dicha bandeja… un botón de "orden cancelada" u "orden
-- procesada y anexar el pedido de odoo" para que pueda hacer match. Así el panel solo muestra lo que se debe monitorear».
--
-- Por qué pasa: el cruce automático (order_queue_sync_cashea, 0473) solo reconoce la orden de Cashea cuando el pedido de
-- Odoo trae su número en el campo de Cashea o viene de Shopify. Un pedido cargado a mano con el número solo en una nota
-- (ej. Cashea 262686562 = S76823) o una orden que Ventas ya sabe cancelada se quedan para siempre en la bandeja.
--
-- Decisiones (14-dic):
--   · public.order_missing_resolutions guarda la resolución (quién, cuándo, cuál pedido de Odoo). El cruce la respeta:
--     la orden sale de order_queue igual que cuando se cruza sola, así los contadores no cambian de regla.
--   · «Ya está en Odoo» exige que el pedido exista en la cola de Odoo del país, que no sea de otra orden de Cashea y que
--     la marca no choque: el objetivo es hacer match, no esconder la orden.
--   · Se puede deshacer («Devolver a la cola»): Cashea sigue siendo la fuente y una equivocación no debe perder la orden.
--   · Permiso nuevo pedidos.resolve (configurable en Roles). Se da a todo rol que hoy ve Pedidos (decisión de Pedro:
--     «cualquiera que pueda ver Pedidos»). Además respeta las marcas del usuario.
-- Odoo y Cashea siguen siendo solo lectura.
begin;

create table if not exists public.order_missing_resolutions (
  country         text not null,
  cashea_order_id bigint not null,
  action          text not null check (action in ('cancelled', 'linked')),
  odoo_id         integer,
  odoo_name       text,
  brand           text,
  amount          numeric,
  ordered_at      timestamptz,
  resolved_by     uuid references auth.users(id) on delete set null,
  resolved_at     timestamptz not null default now(),
  primary key (country, cashea_order_id),
  constraint order_missing_resolutions_link_chk check ((action = 'linked') = (odoo_name is not null))
);
create index if not exists order_missing_resolutions_at on public.order_missing_resolutions (country, resolved_at desc);
alter table public.order_missing_resolutions enable row level security;
revoke all on public.order_missing_resolutions from public, anon, authenticated;
grant all on public.order_missing_resolutions to service_role;
comment on table public.order_missing_resolutions is
  'Órdenes de Cashea sacadas a mano de «Falta en Odoo»: canceladas o ya cargadas en Odoo con otro número. 0571.';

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
   set permissions = jsonb_set(permissions, '{pedidos,resolve}', 'true'::jsonb), updated_at = now()
 where coalesce((permissions->'pedidos'->>'view')::boolean, false);

-- ── el cruce respeta lo resuelto a mano (0473 + order_missing_resolutions) ──────────────────────────────────
create or replace function public.order_queue_sync_cashea(p_country text default 'VE') returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  insert into public.order_queue as q (key, country, brand, channel, source, cashea_order_id, amount, currency, ordered_at, synced_at)
  select 'c:' || co.order_id, co.country, co.brand,
         case co.channel when 'IN_APP' then 'cashea_app' when 'WEB_CHECKOUT' then 'cashea_web' else 'cashea_link' end,
         co.store, co.order_id, co.amount, 'USD', co.created_at, now()
    from public.cashea_orders co
   where co.country = p_country
     and co.channel in ('IN_APP','WEB_CHECKOUT','REMOTE')
     and co.status <> 'CANCELLED' and co.delivery_status is distinct from 'DELIVERED'
     and co.created_at > now() - interval '15 days'
     and not exists (select 1 from public.order_queue o where o.cashea_order_id = co.order_id and o.key like 'o:%')
     and not exists (select 1 from public.shopify_order_refs s join public.order_queue o on upper(o.client_ref) = s.name
                      where s.cashea_order_id = co.order_id)
     and not exists (select 1 from public.order_missing_resolutions r where r.country = co.country and r.cashea_order_id = co.order_id)
  on conflict (key) do update set source = excluded.source, amount = excluded.amount, synced_at = now();
  get diagnostics n = row_count;
  -- estado de Cashea en los pedidos de Odoo (la etapa usa la entrega de Cashea cuando Odoo no tiene despacho)
  update public.order_queue q set cashea_status = co.status, cashea_delivery = co.delivery_status
    from public.cashea_orders co
   where q.country = p_country and q.cashea_order_id = co.order_id
     and (q.cashea_status is distinct from co.status or q.cashea_delivery is distinct from co.delivery_status);
  delete from public.order_queue q
   where q.country = p_country and q.key like 'c:%'
     and (exists (select 1 from public.order_queue o where o.cashea_order_id = q.cashea_order_id and o.key like 'o:%')
       or exists (select 1 from public.shopify_order_refs s join public.order_queue o on upper(o.client_ref) = s.name
                   where s.cashea_order_id = q.cashea_order_id)
       or exists (select 1 from public.order_missing_resolutions r where r.country = q.country and r.cashea_order_id = q.cashea_order_id)
       or not exists (select 1 from public.cashea_orders co where co.order_id = q.cashea_order_id and co.status <> 'CANCELLED'
                        and co.delivery_status is distinct from 'DELIVERED' and co.created_at > now() - interval '15 days'));
  return n;
end $$;
revoke all on function public.order_queue_sync_cashea(text) from public, anon, authenticated;

-- ── guard común: puede resolver en el país y la orden es de una de sus marcas ───────────────────────────────
create or replace function app.orders_can_resolve(p_country text, p_brand text)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare s jsonb;
begin
  if (select app.is_platform_admin()) then return true; end if;
  if not (select app.can(p_country, 'pedidos', 'resolve')) then return false; end if;
  s := app.scope_of(app.my_scope(), p_country);
  return coalesce((s->>'all')::boolean, false) or p_brand is null or jsonb_typeof(s->'brands') is distinct from 'array'
      or (s->'brands') ? p_brand;
end $$;
revoke all on function app.orders_can_resolve(text, text) from public, anon;
grant execute on function app.orders_can_resolve(text, text) to authenticated;

-- «Orden cancelada» (p_action = 'cancelled') o «Ya está en Odoo» (p_action = 'linked', p_odoo_ref = S…/SCU…).
create or replace function public.orders_missing_resolve(p_country text, p_cashea_order_id bigint, p_action text, p_odoo_ref text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  m public.order_queue;
  o public.order_queue;
  ref text := nullif(upper(regexp_replace(coalesce(p_odoo_ref, ''), '[\s#]', '', 'g')), '');
begin
  if p_action is null or p_action not in ('cancelled', 'linked') then
    raise exception 'Acción no válida' using errcode = '22023';
  end if;
  select * into m from public.order_queue q where q.key = 'c:' || p_cashea_order_id and q.country = p_country;
  if not found then
    if not ((select app.is_platform_admin()) or (select app.can(p_country, 'pedidos', 'resolve'))) then
      raise exception 'Tu rol no puede resolver pedidos de Falta en Odoo' using errcode = 'insufficient_privilege';
    end if;
    raise exception 'Esa orden de Cashea ya no está en Falta en Odoo' using errcode = 'P0002';
  end if;
  if not app.orders_can_resolve(p_country, m.brand) then
    raise exception 'Tu rol no puede resolver pedidos de Falta en Odoo' using errcode = 'insufficient_privilege';
  end if;
  if p_action = 'linked' then
    if ref is null then raise exception 'Escribe el número del pedido de Odoo' using errcode = '22023'; end if;
    select * into o from public.order_queue q
     where q.country = p_country and q.key like 'o:%' and (upper(q.odoo_name) = ref or upper(q.client_ref) = ref)
     order by q.ordered_at desc nulls last limit 1;
    if not found then
      raise exception 'No encontramos el pedido % en Odoo. Revisa el número.', ref using errcode = 'P0002';
    end if;
    if o.cashea_order_id is not null and o.cashea_order_id <> p_cashea_order_id then
      raise exception 'El pedido % ya es de la orden de Cashea %', o.odoo_name, o.cashea_order_id using errcode = '23505';
    end if;
    if o.brand is not null and m.brand is not null and o.brand <> m.brand then
      raise exception 'El pedido % es de otra marca', o.odoo_name using errcode = '22023';
    end if;
    if exists (select 1 from public.order_missing_resolutions r
                where r.country = p_country and r.action = 'linked' and r.odoo_id = o.odoo_id and r.cashea_order_id <> p_cashea_order_id) then
      raise exception 'El pedido % ya se anexó a otra orden de Cashea', o.odoo_name using errcode = '23505';
    end if;
  end if;
  insert into public.order_missing_resolutions as r (country, cashea_order_id, action, odoo_id, odoo_name, brand, amount, ordered_at, resolved_by)
  values (p_country, p_cashea_order_id, p_action, case when p_action = 'linked' then o.odoo_id end,
          case when p_action = 'linked' then o.odoo_name end, m.brand, m.amount, m.ordered_at, auth.uid())
  on conflict (country, cashea_order_id) do update
    set action = excluded.action, odoo_id = excluded.odoo_id, odoo_name = excluded.odoo_name, resolved_by = excluded.resolved_by, resolved_at = now();
  delete from public.order_queue q where q.key = m.key;
  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (auth.uid(), 'order.missing_' || p_action, 'cashea_order', p_cashea_order_id::text,
          jsonb_build_object('country', p_country, 'odoo', case when p_action = 'linked' then o.odoo_name end));
  return jsonb_build_object('action', p_action, 'odoo_name', case when p_action = 'linked' then o.odoo_name end);
end $$;
revoke all on function public.orders_missing_resolve(text, bigint, text, text) from public, anon;
grant execute on function public.orders_missing_resolve(text, bigint, text, text) to authenticated;

-- «Devolver a la cola»: borra la resolución y vuelve a cruzar (si Cashea la sigue teniendo abierta, reaparece).
create or replace function public.orders_missing_reopen(p_country text, p_cashea_order_id bigint)
returns boolean language plpgsql security definer set search_path = '' as $$
declare r public.order_missing_resolutions;
begin
  select * into r from public.order_missing_resolutions x where x.country = p_country and x.cashea_order_id = p_cashea_order_id;
  if not found then
    if not ((select app.is_platform_admin()) or (select app.can(p_country, 'pedidos', 'resolve'))) then
      raise exception 'Tu rol no puede resolver pedidos de Falta en Odoo' using errcode = 'insufficient_privilege';
    end if;
    return false;
  end if;
  if not app.orders_can_resolve(p_country, r.brand) then
    raise exception 'Tu rol no puede resolver pedidos de Falta en Odoo' using errcode = 'insufficient_privilege';
  end if;
  delete from public.order_missing_resolutions x where x.country = p_country and x.cashea_order_id = p_cashea_order_id;
  perform public.order_queue_sync_cashea(p_country);
  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (auth.uid(), 'order.missing_reopen', 'cashea_order', p_cashea_order_id::text,
          jsonb_build_object('country', p_country, 'was', r.action, 'odoo', r.odoo_name));
  return exists (select 1 from public.order_queue q where q.key = 'c:' || p_cashea_order_id);
end $$;
revoke all on function public.orders_missing_reopen(text, bigint) from public, anon;
grant execute on function public.orders_missing_reopen(text, bigint) to authenticated;

-- Lo resuelto a mano en los últimos 15 días (la ventana del espejo de Cashea), lo más reciente primero.
create or replace function public.orders_missing_resolved(p_country text, p_brand text default null)
returns table (cashea_order_id bigint, action text, odoo_id integer, odoo_name text, brand text, amount numeric,
               ordered_at timestamptz, resolved_at timestamptz, resolved_by_name text, can_reopen boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not ((select app.is_platform_admin()) or (select app.can(p_country, 'pedidos', 'view'))) then
    raise exception 'sin permiso' using errcode = 'insufficient_privilege';
  end if;
  return query
  select r.cashea_order_id, r.action, r.odoo_id, r.odoo_name, r.brand, r.amount, r.ordered_at, r.resolved_at, pr.full_name,
         app.orders_can_resolve(p_country, r.brand)
    from public.order_missing_resolutions r
    left join public.profiles pr on pr.id = r.resolved_by
   where r.country = p_country and r.resolved_at > now() - interval '15 days'
     and (p_brand is null or r.brand = p_brand)
   order by r.resolved_at desc
   limit 200;
end $$;
revoke all on function public.orders_missing_resolved(text, text) from public, anon;
grant execute on function public.orders_missing_resolved(text, text) to authenticated;

commit;
