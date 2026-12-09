-- 0518 · Asistente también para Almacén y con la vista de pedidos (Gabriel, 9-dic-2026: «que a los usuarios de almacén les
-- salga el widget… que tenga toda la visión de pedidos y de los módulos nuevos»).
--  * asistente_puede(): admin, o rol «Almacén» activo.
--  * order_queue / order_queue_lines legibles con RLS para quien tiene pedidos.view (lo mismo que ve en /pedidos), así el
--    asistente puede consultarlos con los permisos de quien pregunta. Las funciones de la pantalla no cambian.
create or replace function public.asistente_puede()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(app.is_platform_admin() or exists (
    select 1 from public.memberships m join public.profiles p on p.id = m.user_id
      left join public.roles r on r.id = m.role_id
     where m.user_id = auth.uid() and m.active and p.active and (m.role = 'admin' or r.key = 'almacen')), false)
$$;

grant select on public.order_queue, public.order_queue_lines to authenticated;
drop policy if exists order_queue_select on public.order_queue;
create policy order_queue_select on public.order_queue for select to authenticated
  using (country = any (app.countries_can('pedidos', 'view')) and (brand is null or app.brand_ok(country, brand)));
drop policy if exists order_queue_lines_select on public.order_queue_lines;
create policy order_queue_lines_select on public.order_queue_lines for select to authenticated
  using (exists (select 1 from public.order_queue q where q.odoo_id = order_queue_lines.odoo_id
                  and q.country = any (app.countries_can('pedidos', 'view')) and (q.brand is null or app.brand_ok(q.country, q.brand))));
comment on table public.order_queue is 'Cola de pedidos en línea (Odoo + Shopify + Cashea): una fila por pedido con stage (missing|draft|preparing|confirmed|shipped|delivered|returned|cancelled), wms_state (Estado en WMS de Odoo), odoo_delivery, despacho, guía y etapa desde. 0473/0515/0516.';
comment on table public.order_queue_lines is 'Productos de cada pedido de Odoo (lines = [{p: producto, q: cantidad}]). 0514.';
