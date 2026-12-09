-- 0517 · Solicitudes de almacén hacia ventas (Gabriel, 9-dic-2026: «hay veces que un producto no hay y ya no va a haber…
-- crear una solicitud desde almacén hacia los asesores de venta… desde el detalle del pedido… y en solicitudes de almacén
-- dos pestañas: las de almacén y las de los asesores de venta»).
-- direction: to_almacen (lo de siempre: asesores y Odoo → almacén) | to_ventas (almacén → asesores, desde el pedido).
-- La atienden y cierran los asesores (conversaciones.edit) o almacén; queda nota interna en la conversación del pedido.
alter table public.warehouse_requests add column if not exists direction text not null default 'to_almacen';
do $$ begin
  alter table public.warehouse_requests add constraint warehouse_requests_direction_chk check (direction in ('to_almacen', 'to_ventas'));
exception when duplicate_object then null; end $$;
create index if not exists warehouse_requests_dir_idx on public.warehouse_requests (country, direction, status, created_at desc);

create or replace function public.warehouse_request_to_sales(p_order_key text, p_kind text, p_detail text)
returns public.warehouse_requests language plpgsql security definer set search_path = '' as $$
declare q public.order_queue; r public.warehouse_requests; v_conv uuid; v_name text; v_kind text := coalesce(nullif(trim(p_kind), ''), 'otro'); v_label text;
  v_ref text;
begin
  select * into q from public.order_queue where key = p_order_key;
  if q.key is null then raise exception 'Ese pedido no está en la cola' using errcode = '22023'; end if;
  if not (app.is_platform_admin() or app.can(q.country, 'almacen', 'edit')) then
    raise exception 'Solo almacén, supervisión y administración crean solicitudes a ventas' using errcode = '42501';
  end if;
  if length(trim(coalesce(p_detail, ''))) < 3 then raise exception 'Describe qué necesitas de ventas' using errcode = '22023'; end if;
  v_label := case v_kind when 'sin_stock' then 'Producto agotado' when 'ofrecer_otro' then 'Ofrecer otro producto o color'
    when 'datos_cliente' then 'Faltan o están mal los datos del cliente' when 'pago' then 'Problema con el pago'
    when 'direccion' then 'Confirmar dirección o agencia' else 'Otra solicitud' end;
  v_ref := coalesce(q.odoo_name, q.client_ref, q.cashea_order_id::text);
  -- the conversation of the order (most recent link; else the queue's match by client)
  select co.conversation_id into v_conv from public.conversation_orders co
   where upper(co.ref) in (upper(coalesce(q.odoo_name, '')), upper(coalesce(q.client_ref, ''))) order by co.linked_at desc nulls last limit 1;
  insert into public.warehouse_requests (country, brand, source, direction, kind, title, detail, order_ref, odoo_order_id, conversation_id, created_by)
  values (q.country, q.brand, 'manual', 'to_ventas', v_kind, left(v_label || coalesce(' · ' || v_ref, ''), 200), left(trim(p_detail), 4000),
          v_ref, q.odoo_id, v_conv, auth.uid())
  returning * into r;
  insert into public.warehouse_request_events (request_id, kind, to_status, body, author_id) values (r.id, 'created', 'pending', null, auth.uid());
  select full_name into v_name from public.profiles where id = auth.uid();
  perform kenex_meta.warehouse_conv_note(r, format('Almacén pide a ventas (#%s, %s) — %s: %s', r.number, v_label, coalesce(v_name, 'almacén'), left(trim(p_detail), 300)));
  return r;
end $$;
revoke all on function public.warehouse_request_to_sales(text, text, text) from public, anon;
grant execute on function public.warehouse_request_to_sales(text, text, text) to authenticated;

-- status: a request to sales is closed by the advisors (or almacén); a request to almacén, only by almacén (as before)
create or replace function public.warehouse_request_set_status(p_id uuid, p_status text, p_comment text default null)
returns public.warehouse_requests language plpgsql security definer set search_path = '' as $$
declare r public.warehouse_requests; v_from text; v_name text; v_lbl text;
begin
  select * into r from public.warehouse_requests where id = p_id for update;
  if r.id is null or not app.can_see_warehouse_request(r) then raise exception 'Solicitud no encontrada' using errcode = '42501'; end if;
  if not (app.can(r.country, 'almacen', 'edit') or (r.direction = 'to_ventas' and app.can(r.country, 'conversaciones', 'edit'))) then
    raise exception 'Tu rol no puede cambiar el estado de esta solicitud' using errcode = '42501';
  end if;
  if p_status not in ('pending', 'verified', 'executed', 'rejected') then raise exception 'Estado no válido' using errcode = '22023'; end if;
  if p_status = 'rejected' and length(trim(coalesce(p_comment, ''))) < 3 then raise exception 'Escribe por qué se rechaza' using errcode = '22023'; end if;
  if r.status = p_status then return r; end if;
  v_from := r.status;
  update public.warehouse_requests set status = p_status, status_by = auth.uid(), status_at = now(), updated_at = now() where id = p_id returning * into r;
  insert into public.warehouse_request_events (request_id, kind, from_status, to_status, body, author_id)
  values (r.id, 'status', v_from, p_status, nullif(left(trim(coalesce(p_comment, '')), 4000), ''), auth.uid());
  select full_name into v_name from public.profiles where id = auth.uid();
  v_lbl := case p_status when 'pending' then 'Pendiente' when 'verified' then 'Verificada' when 'executed' then 'Ejecutada' else 'Rechazada' end;
  perform kenex_meta.warehouse_conv_note(r, format('%s: solicitud #%s %s por %s%s', case when r.direction = 'to_ventas' then 'Ventas' else 'Almacén' end,
    r.number, lower(v_lbl), coalesce(v_name, '—'), coalesce(' — ' || nullif(left(trim(coalesce(p_comment, '')), 300), ''), '')));
  return r;
end $$;

create or replace function public.warehouse_request_counts(p_country text, p_direction text default null)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_object_agg(status, n), '{}'::jsonb)
    from (select status, count(*) n from public.warehouse_requests where country = p_country and (p_direction is null or direction = p_direction) group by 1) t
$$;
grant execute on function public.warehouse_request_counts(text, text) to authenticated;
notify pgrst, 'reload schema';
drop function if exists public.warehouse_request_counts(text);
notify pgrst, 'reload schema';
