-- 0578 · Cambio de producto en Almacén: SOLO cuando el pedido YA estaba confirmado y en WMS ANTES de la modificación
-- (Gabriel, 15-dic-2026, caso S78479).
-- Evita falsos positivos cuando un pedido nuevo se arma en borrador (before.lines = ''), se confirma y entra por
-- primera vez a Preparación: eso NO es un cambio de producto en bodega.
begin;

create or replace function public.motor_warehouse_odoo_upsert(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  r public.warehouse_requests;
  v_merge int;
  v_conv uuid;
  v_new boolean := false;
  v_changes jsonb := coalesce(p->'changes', '[]'::jsonb);
  v_ids int[] := array(select jsonb_array_elements_text(coalesce(p->'message_ids', '[]'::jsonb))::int);
  v_order_id int := nullif(p->>'odoo_order_id', '')::int;
  v_kind text := coalesce(nullif(p->>'kind', ''), 'odoo_cambio');
  v_shipped boolean := false;
  v_has_real_prod boolean := true;
  v_had_lines_before boolean := true;
  v_prev_snap jsonb;
  v_was_in_wms_before boolean := false;
begin
  -- Regla 0577 + 0578 para cambio_producto automático de sale.order:
  -- 1) El pedido ya tenía que estar confirmado y en WMS activo ANTES de esta edición (no al crearse/confirmarse).
  -- 2) Tenía que tener líneas reales ANTES (nunca before vacío -> líneas iniciales).
  -- 3) No debe estar ya despachado/entregado/cancelado.
  -- 4) Debe haber cambiado al menos un producto real (ignora cambios de solo bolsa CTBAG/BOLSAGS o delivery).
  if p->>'model' = 'sale.order' and v_kind = 'cambio_producto' then
    select ws.data into v_prev_snap
      from public.warehouse_odoo_snapshots ws
     where ws.model = p->>'model'
       and ws.res_id = (p->>'res_id')::int;

    v_was_in_wms_before :=
      v_prev_snap is not null
      and coalesce(v_prev_snap->>'state', '') ~* '(confirmad|sale|bloquead|done)'
      and coalesce(v_prev_snap->>'wms_state', '') ~* '(recibido|preparaci|revisi|lista de empaque|listo para despachar)';

    if v_order_id is not null then
      select exists (
        select 1
          from public.order_queue q
         where q.odoo_id = v_order_id
           and (coalesce(q.shipped, false) or q.stage in ('shipped', 'delivered', 'returned', 'cancelled'))
      ) into v_shipped;
    end if;

    select exists (
      select 1
        from jsonb_array_elements(v_changes) ch
       where ch->>'field' = 'lines'
         and public.warehouse_lines_without_bags(ch->>'before') <> ''
    ) into v_had_lines_before;

    select exists (
      select 1
        from jsonb_array_elements(v_changes) ch
       where ch->>'field' = 'lines'
         and public.warehouse_has_real_product_diff(ch->>'before', ch->>'after')
    ) into v_has_real_prod;

    if not v_was_in_wms_before or not v_had_lines_before or v_shipped or not v_has_real_prod then
      if p ? 'snapshot' then
        insert into public.warehouse_odoo_snapshots (model, res_id, data, updated_at)
        values (p->>'model', (p->>'res_id')::int, p->'snapshot', now())
        on conflict (model, res_id) do update set data = excluded.data, updated_at = now();
      end if;
      return jsonb_build_object(
        'created', false,
        'skipped', true,
        'reason', case
          when not v_was_in_wms_before then 'not_in_wms_before'
          when not v_had_lines_before then 'initial_lines_creation'
          when v_shipped then 'already_shipped'
          else 'bag_only'
        end
      );
    end if;
  end if;

  select merge_minutes into v_merge from public.warehouse_settings where country = coalesce(p->>'country', 'VE');
  if nullif(p->>'order_ref', '') is not null then
    select co.conversation_id into v_conv from public.conversation_orders co
     where upper(co.ref) = upper(p->>'order_ref') order by co.linked_at desc nulls last limit 1;
  end if;

  select * into r from public.warehouse_requests w
   where w.source = 'odoo' and w.odoo_model = p->>'model' and w.odoo_res_id = (p->>'res_id')::int and w.status = 'pending'
     and w.created_at > now() - make_interval(mins => coalesce(v_merge, 20))
   order by w.created_at desc limit 1 for update;

  if r.id is null then
    insert into public.warehouse_requests (country, brand, source, kind, title, order_ref, odoo_order_id, odoo_model, odoo_res_id, odoo_author,
                                           odoo_message_ids, changes, notes, conversation_id)
    values (coalesce(p->>'country', 'VE'), nullif(p->>'brand', ''), 'odoo', v_kind, left(p->>'title', 200),
            nullif(p->>'order_ref', ''), v_order_id, p->>'model', (p->>'res_id')::int, p->>'author',
            v_ids, v_changes, coalesce(p->'notes', '[]'::jsonb), v_conv)
    returning * into r;
    v_new := true;
    insert into public.warehouse_request_events (request_id, kind, to_status, body)
    values (r.id, 'created', 'pending', 'Desde Odoo: ' || coalesce(p->>'author', '—'));
  else
    update public.warehouse_requests w set
      title = left(p->>'title', 200),
      odoo_author = case when w.odoo_author is null or position(p->>'author' in w.odoo_author) > 0 then coalesce(p->>'author', w.odoo_author) else w.odoo_author || ', ' || (p->>'author') end,
      odoo_message_ids = (select array_agg(distinct x) from unnest(w.odoo_message_ids || v_ids) x),
      changes = (select coalesce(jsonb_agg(jsonb_build_object('field', f, 'label', coalesce(n.c->>'label', o.c->>'label'),
                          'before', case when o.c is not null then o.c->'before' else n.c->'before' end,
                          'after', coalesce(n.c->'after', o.c->'after')) order by f), '[]'::jsonb)
                   from (select distinct x->>'field' f from jsonb_array_elements(w.changes || v_changes) x) k
                   left join lateral (select x c from jsonb_array_elements(w.changes) x where x->>'field' = k.f limit 1) o on true
                   left join lateral (select x c from jsonb_array_elements(v_changes) x where x->>'field' = k.f limit 1) n on true),
      notes = w.notes || coalesce(p->'notes', '[]'::jsonb),
      conversation_id = coalesce(w.conversation_id, v_conv),
      brand = coalesce(w.brand, nullif(p->>'brand', '')),
      updated_at = now()
     where w.id = r.id returning * into r;
  end if;

  if p ? 'snapshot' then
    insert into public.warehouse_odoo_snapshots (model, res_id, data, updated_at)
    values (p->>'model', (p->>'res_id')::int, p->'snapshot', now())
    on conflict (model, res_id) do update set data = excluded.data, updated_at = now();
  end if;
  return jsonb_build_object('id', r.id, 'number', r.number, 'created', v_new);
end $function$;

-- Limpia falsos positivos abiertos donde before estaba vacío (creación inicial, ej. S78479 y S78243)
delete from public.warehouse_requests wr
 where wr.country = 'VE'
   and wr.direction = 'to_almacen'
   and wr.source = 'odoo'
   and wr.kind = 'cambio_producto'
   and wr.status in ('pending', 'verified')
   and not exists (
     select 1 from jsonb_array_elements(coalesce(wr.changes, '[]'::jsonb)) ch
      where ch->>'field' = 'lines'
        and public.warehouse_lines_without_bags(ch->>'before') <> ''
   );

commit;

notify pgrst, 'reload schema';
