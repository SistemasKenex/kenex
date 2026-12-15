-- 0577 · Solicitudes de Almacén (Cambio de producto):
-- 1) Ignorar cambios donde lo único agregado/quitado/cambiado sea una bolsa (CTBAG*, BOLSAGS) o línea de envío/delivery.
-- 2) No crear solicitudes automáticas de cambio de producto cuando el pedido ya salió despachado/entregado/cancelado.
-- 3) Cerrar automáticamente solicitudes automáticas abiertas de cambio de producto cuando el pedido sale despachado.
-- 4) Limpiar las solicitudes abiertas actuales de hoy que eran solo bolsa o de pedidos ya despachados.
begin;

create or replace function public.warehouse_lines_without_bags(p_raw text)
returns text language sql immutable set search_path = '' as $$
  select coalesce(
    string_agg(line, E'\n' order by line),
    ''
  )
  from (
    select trim(x) as line
      from unnest(regexp_split_to_array(coalesce(p_raw, ''), E'\r?\n')) as x
     where trim(x) <> ''
       and trim(x) !~* '(^|[\s\[\]])(ctbag|bolsags)'
       and trim(x) !~* '(\[?delivery|env[ií]o|flete)'
  ) t;
$$;

create or replace function public.warehouse_has_real_product_diff(p_before text, p_after text)
returns boolean language sql immutable set search_path = '' as $$
  select public.warehouse_lines_without_bags(p_before) <> public.warehouse_lines_without_bags(p_after);
$$;

-- Refuerza motor_warehouse_odoo_upsert en DB para bloquear cambio_producto de pedidos ya enviados o cambios de solo bolsa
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
begin
  -- Regla 0577 para cambio_producto automático de sale.order:
  -- si el pedido ya salió/entregó/canceló o solo cambió bolsa (CTBAG/BOLSAGS), solo actualiza snapshot y omite aviso.
  if p->>'model' = 'sale.order' and v_kind = 'cambio_producto' then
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
         and public.warehouse_has_real_product_diff(ch->>'before', ch->>'after')
    ) into v_has_real_prod;

    if v_shipped or not v_has_real_prod then
      if p ? 'snapshot' then
        insert into public.warehouse_odoo_snapshots (model, res_id, data, updated_at)
        values (p->>'model', (p->>'res_id')::int, p->'snapshot', now())
        on conflict (model, res_id) do update set data = excluded.data, updated_at = now();
      end if;
      return jsonb_build_object(
        'created', false,
        'skipped', true,
        'reason', case when v_shipped then 'already_shipped' else 'bag_only' end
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

-- Trigger: cuando un pedido pasa a despachado/entregado, cierra automáticamente sus avisos abiertos de cambio_producto de Odoo
create or replace function kenex_meta.close_shipped_warehouse_product_reqs()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.odoo_id is not null
     and (coalesce(new.shipped, false) or new.stage in ('shipped', 'delivered'))
     and not (coalesce(old.shipped, false) or old.stage in ('shipped', 'delivered')) then
    with closed as (
      update public.warehouse_requests wr
         set status = 'executed',
             status_at = now(),
             updated_at = now()
       where wr.country = new.country
         and wr.direction = 'to_almacen'
         and wr.source = 'odoo'
         and wr.kind = 'cambio_producto'
         and wr.odoo_order_id = new.odoo_id
         and wr.status in ('pending', 'verified')
      returning wr.id, wr.status
    )
    insert into public.warehouse_request_events (request_id, kind, from_status, to_status, body)
    select id, 'status', 'pending', 'executed', 'Cerrada automáticamente: el pedido ya salió despachado'
      from closed;
  end if;
  return new;
end $$;

drop trigger if exists trg_order_queue_close_shipped_wh on public.order_queue;
create trigger trg_order_queue_close_shipped_wh
  after update of shipped, stage on public.order_queue
  for each row execute function kenex_meta.close_shipped_warehouse_product_reqs();

-- Limpieza inmediata de solicitudes abiertas de cambio_producto de Odoo que son solo bolsa o de pedidos ya despachados/cancelados
with to_delete as (
  select wr.id
    from public.warehouse_requests wr
    left join public.order_queue q on q.odoo_id = wr.odoo_order_id and q.country = wr.country
   where wr.country = 'VE'
     and wr.direction = 'to_almacen'
     and wr.source = 'odoo'
     and wr.status in ('pending', 'verified')
     and (
       wr.kind = 'cambio_producto'
       or exists (
         select 1 from jsonb_array_elements(coalesce(wr.changes, '[]'::jsonb)) ch
          where ch->>'field' = 'lines'
            and ch->>'before' is not null
            and coalesce(ch->>'before', '') <> coalesce(ch->>'after', '')
       )
     )
     and (
       coalesce(q.shipped, false)
       or coalesce(q.stage, '') in ('shipped', 'delivered', 'returned', 'cancelled')
       or not exists (
         select 1 from jsonb_array_elements(coalesce(wr.changes, '[]'::jsonb)) ch
          where ch->>'field' = 'lines'
            and public.warehouse_has_real_product_diff(ch->>'before', ch->>'after')
       )
     )
)
delete from public.warehouse_requests wr
 using to_delete td
 where wr.id = td.id;

commit;

notify pgrst, 'reload schema';
