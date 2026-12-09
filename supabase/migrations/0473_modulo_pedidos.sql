-- 0473 · Módulo de pedidos (Gabriel, 8-dic-2026): una sola cola con los pedidos en línea pendientes de Odoo, Cashea y
-- Shopify, en tiempo real, para todo el equipo. Decisiones: solo pedidos en línea (almacén (0114) ONLINE de Odoo); un
-- pedido está «listo» cuando sale con guía (despacho con Salida o seguimiento Enviado/En ruta); todos los roles ven toda
-- la cola; el módulo es de consulta (lista, enlace al lead y detalle de las plataformas). Odoo, Shopify y Cashea: solo lectura.
--
-- Fuente de verdad: Odoo (Shopify llega completo a Odoo; el envío real está en logistics.dispatch). Cashea aporta lo
-- que todavía no llegó a Odoo (~12 % de las compras en línea entre 2 y 72 h, medido el 8-dic) y sus datos propios.
-- La copia la llena el guardian (acción orders_sync, cada minuto, por write_date de sale.order y logistics.dispatch).
begin;

create table if not exists public.order_queue (
  key text primary key,                       -- 'o:<sale.order id>' | 'c:<Cashea order id>' (aún no está en Odoo)
  country text not null default 'VE',
  brand text,                                 -- cubitt | casio | null
  channel text not null default 'otro',       -- cashea_app | cashea_web | cashea_link | shopify | whatsapp | mercadolibre | corporativo | otro
  source text,                                -- canal tal como lo nombra Odoo (utm.source) o Cashea (store)
  odoo_id integer unique,
  odoo_name text,                             -- S76092
  client_ref text,                            -- SCU28297 / SCA8948
  cashea_order_id bigint,
  cashea_ref text,                            -- csh_order_id tal cual (con sufijo de tienda)
  customer_name text,
  customer_vat text,
  phone text,
  phone_e164 text,
  email text,
  amount numeric,
  currency text,
  ordered_at timestamptz,
  odoo_state text,                            -- draft | sent | presale | sale | done | cancel
  dispatch_id integer,
  dispatch_name text,
  tracking_status text,                       -- Pendiente | En ruta | Enviado | Entregado | Devuelto
  shipped boolean not null default false,
  paid boolean,
  agency text,
  tracking_code text,
  urgent boolean not null default false,
  delivery_address text,
  dispatch_date date,
  label_at timestamptz,
  followups integer not null default 0,
  cashea_status text,                         -- Cashea: IN_PROGRESS | CLOSED | CANCELLED …
  cashea_delivery text,                       -- Cashea: TO_DELIVER | DELIVERED
  shop_financial_status text,                 -- Shopify: PAID | PENDING | AUTHORIZED … (pedidos SCU/SCA)
  shop_gateways text[],                       -- Shopify: métodos de pago
  stage text not null default 'confirmed',
  stage_since timestamptz not null default now(),
  odoo_write_at timestamptz,
  synced_at timestamptz not null default now(),
  constraint order_queue_stage_chk check (stage in ('missing','draft','confirmed','preparing','shipped','delivered','returned','cancelled'))
);
create index if not exists order_queue_stage_idx on public.order_queue (country, stage, stage_since);
create index if not exists order_queue_cashea_idx on public.order_queue (cashea_order_id) where cashea_order_id is not null;
create index if not exists order_queue_phone_idx on public.order_queue (phone_e164) where phone_e164 is not null;
create index if not exists order_queue_ordered_idx on public.order_queue (ordered_at desc);
create index if not exists order_queue_refs_idx on public.order_queue (upper(odoo_name), upper(client_ref));
create index if not exists order_queue_client_ref_idx on public.order_queue (upper(client_ref)) where client_ref is not null;

-- Pedidos de las tiendas Shopify (nombre SCU…/SCA… = client_order_ref en Odoo). Los pedidos web pagados con Cashea no
-- llevan el número de Cashea en Odoo (0 de 2.266 SCU desde el 1-nov): solo está en la nota del pedido de Shopify. Sin
-- este cruce todos los pedidos de Cashea web parecerían «faltan en Odoo».
create table if not exists public.shopify_order_refs (
  name text primary key,                      -- SCU28297
  country text not null default 'VE',
  brand text not null,
  cashea_order_id bigint,
  financial_status text,
  gateways text[],
  shop_created_at timestamptz,
  shop_updated_at timestamptz,
  synced_at timestamptz not null default now()
);
create index if not exists shopify_order_refs_cashea_idx on public.shopify_order_refs (cashea_order_id) where cashea_order_id is not null;
alter table public.shopify_order_refs enable row level security;
revoke all on public.shopify_order_refs from anon, authenticated;

create index if not exists conversation_orders_odoo_idx on public.conversation_orders (odoo_order_id) where odoo_order_id is not null;
create index if not exists conversation_orders_ref_upper_idx on public.conversation_orders (upper(ref));

alter table public.order_queue enable row level security;
revoke all on public.order_queue from anon, authenticated;

-- Etapa a partir de los datos de Odoo. «Listo» = salió con guía.
create or replace function kenex_meta.order_stage(q public.order_queue) returns text
language sql immutable set search_path = '' as $$
  select case
    when q.key like 'c:%' then 'missing'
    when q.odoo_state = 'cancel' then 'cancelled'
    -- el despacho manda sobre el estado del pedido: hay borradores cuyo despacho ya salió (SCU27930, 8-dic)
    when q.tracking_status ilike 'entregad%' then 'delivered'
    when q.tracking_status ilike 'devuel%' then 'returned'
    when q.shipped or q.tracking_status ilike any (array['enviad%','en ruta%']) then 'shipped'
    when q.dispatch_id is not null then 'preparing'
    when q.odoo_state in ('draft','sent','presale') then 'draft'
    -- sin despacho en Odoo pero Cashea dice entregada: salió por la caja (facturado en el PdV, transferencia cancelada)
    when q.cashea_delivery = 'DELIVERED' then 'delivered'
    else 'confirmed'
  end
$$;

-- Desde cuándo está en esa etapa: la fecha del hecho en Odoo, no la de la sincronización (en la carga inicial un pedido
-- entra «sin despacho» y un minuto después recibe su despacho: no salió hoy). Salió = foto de la guía o, si no hay, la
-- última modificación del despacho; en preparación = día del despacho; por confirmar / falta = fecha de compra.
create or replace function kenex_meta.order_stage_since(q public.order_queue, s text, is_new boolean) returns timestamptz
language sql immutable set search_path = '' as $$
  select case s
    when 'shipped' then coalesce(q.label_at, q.odoo_write_at, now())
    when 'preparing' then coalesce(q.dispatch_date::timestamp at time zone 'America/Caracas', q.odoo_write_at, now())
    when 'confirmed' then case when is_new then coalesce(q.ordered_at, now()) else coalesce(q.odoo_write_at, now()) end
    when 'draft' then coalesce(q.ordered_at, now())
    when 'missing' then coalesce(q.ordered_at, now())
    else coalesce(q.odoo_write_at, now()) end
$$;

create or replace function kenex_meta.order_queue_stage() returns trigger
language plpgsql set search_path = '' as $$
declare s text := kenex_meta.order_stage(new);
begin
  if tg_op = 'INSERT' then
    new.stage := s;
    new.stage_since := least(kenex_meta.order_stage_since(new, s, true), now());
  elsif s is distinct from old.stage then
    new.stage := s;
    new.stage_since := least(kenex_meta.order_stage_since(new, s, false), now());
  else
    new.stage := old.stage;
    new.stage_since := old.stage_since;
  end if;
  return new;
end $$;
drop trigger if exists trg_order_queue_stage on public.order_queue;
create trigger trg_order_queue_stage before insert or update on public.order_queue
  for each row execute function kenex_meta.order_queue_stage();

-- Una fila por país que cambia en cada sincronización con cambios: la pantalla se suscribe a ella (un evento por minuto
-- como máximo) en vez de a cada pedido.
create table if not exists public.order_queue_meta (
  country text primary key,
  synced_at timestamptz,
  changed integer not null default 0,
  cursor jsonb not null default '{}'::jsonb,
  backfill_until timestamptz,                 -- ventana de la carga inicial (date_order >= esto)
  running_until timestamptz,                  -- candado de la corrida en curso (no se pisan dos corridas)
  last_error text
);
-- La cola empieza el 3-nov-2026 (medianoche de Caracas): ese día se creó el primer despacho en Odoo (logistics.dispatch);
-- 935 de 938 pedidos en línea anteriores no tienen despacho y quedarían «sin despacho» para siempre.
insert into public.order_queue_meta (country, backfill_until) values ('VE', '2026-11-03 04:00:00+00') on conflict do nothing;
alter table public.order_queue_meta enable row level security;
revoke all on public.order_queue_meta from anon, authenticated;
grant select on public.order_queue_meta to authenticated; -- el aviso de tiempo real necesita leer la fila completa
drop policy if exists order_queue_meta_read on public.order_queue_meta;
create policy order_queue_meta_read on public.order_queue_meta for select to authenticated
  using ((select app.is_platform_admin()) or (select app.has_role(country, array['admin','supervisor','agent'])));
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'order_queue_meta') then
    alter publication supabase_realtime add table public.order_queue_meta;
  end if;
end $$;

-- Lo que trae el guardian de Odoo, aplicado de una vez. Pedidos: crea o actualiza solo sus columnas (no toca el despacho).
-- Despachos: solo el más nuevo de cada pedido manda (un reenvío reemplaza al original; los retiros no cuentan); devuelve
-- los ids de pedido que no están en la copia para que el guardian los traiga.
create or replace function public.order_queue_apply(p_orders jsonb, p_dispatches jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare n_o integer := 0; n_d integer := 0; missing integer[];
begin
  if jsonb_typeof(p_orders) = 'array' and jsonb_array_length(p_orders) > 0 then
    insert into public.order_queue as q (key, country, brand, channel, source, odoo_id, odoo_name, client_ref, cashea_order_id, cashea_ref,
           customer_name, customer_vat, phone, phone_e164, email, amount, currency, ordered_at, odoo_state, odoo_write_at, synced_at)
    select 'o:' || (r->>'odoo_id'), coalesce(r->>'country', 'VE'), r->>'brand', coalesce(r->>'channel', 'otro'), r->>'source',
           (r->>'odoo_id')::int, r->>'odoo_name', r->>'client_ref', nullif(r->>'cashea_order_id', '')::bigint, r->>'cashea_ref',
           r->>'customer_name', r->>'customer_vat', r->>'phone', r->>'phone_e164', r->>'email', (r->>'amount')::numeric, r->>'currency',
           (r->>'ordered_at')::timestamptz, r->>'odoo_state', (r->>'odoo_write_at')::timestamptz, now()
      from jsonb_array_elements(p_orders) r
    on conflict (key) do update set
      brand = coalesce(excluded.brand, q.brand), channel = excluded.channel, source = excluded.source, odoo_name = excluded.odoo_name,
      client_ref = excluded.client_ref, cashea_order_id = excluded.cashea_order_id, cashea_ref = excluded.cashea_ref,
      customer_name = excluded.customer_name, customer_vat = excluded.customer_vat, phone = excluded.phone, phone_e164 = excluded.phone_e164,
      email = excluded.email, amount = excluded.amount, currency = excluded.currency, ordered_at = excluded.ordered_at,
      odoo_state = excluded.odoo_state, odoo_write_at = excluded.odoo_write_at, synced_at = now();
    get diagnostics n_o = row_count;
    -- lo que ya se sabe de Shopify (número de Cashea de la nota, estado del pago)
    update public.order_queue q set
      cashea_order_id = coalesce(q.cashea_order_id, s.cashea_order_id),
      channel = case when s.cashea_order_id is not null then 'cashea_web' else q.channel end,
      shop_financial_status = s.financial_status, shop_gateways = s.gateways
      from public.shopify_order_refs s, jsonb_array_elements(p_orders) r
     where q.key = 'o:' || (r->>'odoo_id') and q.client_ref is not null and upper(s.name) = upper(q.client_ref);
  end if;
  if jsonb_typeof(p_dispatches) = 'array' and jsonb_array_length(p_dispatches) > 0 then
    with d as (
      select distinct on ((r->>'odoo_id')::int) r from jsonb_array_elements(p_dispatches) r
       where coalesce(r->>'trip_type', 'delivery') <> 'pickup'
       order by (r->>'odoo_id')::int, (r->>'dispatch_id')::int desc
    )
    update public.order_queue q set
      dispatch_id = (d.r->>'dispatch_id')::int, dispatch_name = d.r->>'dispatch_name', tracking_status = d.r->>'tracking_status',
      shipped = coalesce((d.r->>'shipped')::boolean, false), paid = (d.r->>'paid')::boolean, agency = d.r->>'agency',
      tracking_code = d.r->>'tracking_code', urgent = coalesce((d.r->>'urgent')::boolean, false), delivery_address = d.r->>'delivery_address',
      dispatch_date = (d.r->>'dispatch_date')::date, label_at = (d.r->>'label_at')::timestamptz,
      followups = coalesce((d.r->>'followups')::int, 0), brand = coalesce(q.brand, nullif(d.r->>'brand', 'garantia')),
      odoo_write_at = greatest(q.odoo_write_at, (d.r->>'write_at')::timestamptz), synced_at = now()
      from d
     where q.key = 'o:' || (d.r->>'odoo_id') and (q.dispatch_id is null or q.dispatch_id <= (d.r->>'dispatch_id')::int);
    get diagnostics n_d = row_count;
    select array_agg(distinct (r->>'odoo_id')::int) into missing
      from jsonb_array_elements(p_dispatches) r
     where not exists (select 1 from public.order_queue q where q.key = 'o:' || (r->>'odoo_id'));
  end if;
  return jsonb_build_object('orders', n_o, 'dispatches', n_d, 'missing', coalesce(to_jsonb(missing), '[]'::jsonb));
end $$;
revoke all on function public.order_queue_apply(jsonb, jsonb) from public, anon, authenticated;

-- Pedidos de Shopify que trae el guardian (nota con el número de Cashea, pago). Actualiza la copia y la cola.
create or replace function public.order_queue_apply_shopify(p_rows jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  insert into public.shopify_order_refs as s (name, country, brand, cashea_order_id, financial_status, gateways, shop_created_at, shop_updated_at, synced_at)
  select upper(r->>'name'), coalesce(r->>'country', 'VE'), r->>'brand', nullif(r->>'cashea_order_id', '')::bigint, r->>'financial_status',
         (select array_agg(g) from jsonb_array_elements_text(coalesce(r->'gateways', '[]'::jsonb)) g),
         (r->>'created_at')::timestamptz, (r->>'updated_at')::timestamptz, now()
    from jsonb_array_elements(p_rows) r
  on conflict (name) do update set cashea_order_id = coalesce(excluded.cashea_order_id, s.cashea_order_id),
    financial_status = excluded.financial_status, gateways = excluded.gateways, shop_updated_at = excluded.shop_updated_at, synced_at = now();
  get diagnostics n = row_count;
  update public.order_queue q set
    cashea_order_id = coalesce(q.cashea_order_id, s.cashea_order_id),
    channel = case when s.cashea_order_id is not null then 'cashea_web' else q.channel end,
    shop_financial_status = s.financial_status, shop_gateways = s.gateways
    from public.shopify_order_refs s, jsonb_array_elements(p_rows) r
   where s.name = upper(r->>'name') and q.client_ref is not null and upper(q.client_ref) = s.name
     and (q.cashea_order_id is distinct from coalesce(q.cashea_order_id, s.cashea_order_id)
          or q.shop_financial_status is distinct from s.financial_status or q.shop_gateways is distinct from s.gateways);
  return n;
end $$;
revoke all on function public.order_queue_apply_shopify(jsonb) from public, anon, authenticated;

-- Pedidos de Cashea en línea que todavía no están en Odoo (ventana del espejo de Cashea: 15 días). Se llama al final de
-- cada sincronización. Los que ya llegaron a Odoo, se cancelaron o Cashea dio por entregados salen de la cola.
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
       or not exists (select 1 from public.cashea_orders co where co.order_id = q.cashea_order_id and co.status <> 'CANCELLED'
                        and co.delivery_status is distinct from 'DELIVERED' and co.created_at > now() - interval '15 days'));
  return n;
end $$;
revoke all on function public.order_queue_sync_cashea(text) from public, anon, authenticated;

-- La cola para la pantalla. Todos los roles ven toda la cola (decisión de Gabriel); el enlace al lead es la conversación
-- más reciente del cliente: pedido asignado a la conversación, o el mismo teléfono.
create or replace function public.orders_queue(
  p_country text default 'VE',
  p_stage text default null,          -- null = pendientes de los últimos 7 días; 'stale' = pendientes más viejos; 'all'; 'shipped_today'; o una etapa
  p_brand text default null,
  p_channel text default null,
  p_q text default null,
  p_limit integer default 300
) returns table (
  key text, brand text, channel text, source text, odoo_id integer, odoo_name text, client_ref text, cashea_order_id bigint,
  customer_name text, customer_vat text, phone text, email text, amount numeric, currency text, ordered_at timestamptz,
  odoo_state text, stage text, stage_since timestamptz, dispatch_name text, tracking_status text, shipped boolean, paid boolean,
  agency text, tracking_code text, urgent boolean, delivery_address text, label_at timestamptz, followups integer,
  shop_financial_status text, shop_gateways text[],
  conversation_id uuid, conversation_number bigint, conversation_status text, assignee_name text, synced_at timestamptz
)
language plpgsql stable security definer set search_path = '' as $$
declare
  qq text := nullif(trim(coalesce(p_q, '')), '');
  digits text := nullif(regexp_replace(coalesce(p_q, ''), '\D', '', 'g'), '');
begin
  if not ((select app.is_platform_admin()) or (select app.has_role(p_country, array['admin','supervisor','agent']))) then
    raise exception 'sin permiso' using errcode = '42501';
  end if;
  return query
  with o as (
    select q.* from public.order_queue q
     where q.country = p_country
       and (case
              -- la cola: pendientes de los últimos 7 días; los más viejos van aparte («Más de 7 días», decisión de Gabriel
              -- 8-dic: la mayoría salió por la caja sin despacho y tapaban lo del día)
              when p_stage is null then q.stage in ('missing','draft','confirmed','preparing') and q.stage_since >= now() - interval '7 days'
              when p_stage = 'stale' then q.stage in ('missing','draft','confirmed','preparing') and q.stage_since < now() - interval '7 days'
              when p_stage in ('missing','draft','confirmed','preparing') then q.stage = p_stage and q.stage_since >= now() - interval '7 days'
              when p_stage = 'all' then true
              when p_stage = 'shipped_today' then q.stage = 'shipped' and q.stage_since >= date_trunc('day', now() at time zone 'America/Caracas') at time zone 'America/Caracas'
              else q.stage = p_stage end)
       and (p_brand is null or q.brand = p_brand)
       and (p_channel is null or q.channel = p_channel)
       and (qq is null
            or upper(q.odoo_name) = upper(replace(qq, ' ', '')) or upper(q.client_ref) = upper(regexp_replace(qq, '[\s#-]', '', 'g'))
            or (digits is not null and length(digits) >= 6 and (q.cashea_order_id::text = digits or q.cashea_ref like digits || '%'
                 or regexp_replace(coalesce(q.phone, ''), '\D', '', 'g') like '%' || right(digits, 10)
                 or regexp_replace(coalesce(q.customer_vat, ''), '\D', '', 'g') = digits
                 or q.tracking_code ilike '%' || digits || '%'))
            or app.norm_text(q.customer_name) like '%' || app.norm_text(qq) || '%'
            or q.email ilike '%' || qq || '%')
     order by q.urgent desc, q.stage_since asc
     limit least(greatest(coalesce(p_limit, 300), 1), 1000)
  )
  select o.key, o.brand, o.channel, o.source, o.odoo_id, o.odoo_name, o.client_ref, o.cashea_order_id,
         o.customer_name, o.customer_vat, o.phone, o.email, o.amount, o.currency, o.ordered_at,
         o.odoo_state, o.stage, o.stage_since, o.dispatch_name, o.tracking_status, o.shipped, o.paid,
         o.agency, o.tracking_code, o.urgent, o.delivery_address, o.label_at, o.followups,
         o.shop_financial_status, o.shop_gateways,
         cv.id, cv.number::bigint, cv.status, pr.full_name, o.synced_at
    from o
    left join lateral (
      select c.id, c.number, c.status, c.assignee_user_id
        from public.conversations c
       where c.id in (
               select co.conversation_id from public.conversation_orders co where co.odoo_order_id = o.odoo_id
               union
               select co.conversation_id from public.conversation_orders co
                where upper(co.ref) in (upper(o.odoo_name), upper(o.client_ref), o.cashea_order_id::text)
               union
               select c2.id from public.contacts ct join public.conversations c2 on c2.contact_id = ct.id
                where o.phone_e164 is not null and ct.country = o.country and ct.phone_e164 = o.phone_e164)
       order by c.last_message_at desc nulls last
       limit 1
    ) cv on true
    left join public.profiles pr on pr.id = cv.assignee_user_id
   order by o.urgent desc, o.stage_since asc;
end $$;
revoke all on function public.orders_queue(text, text, text, text, text, integer) from public, anon;
grant execute on function public.orders_queue(text, text, text, text, text, integer) to authenticated;

-- Un pedido de la cola (la ficha de detalle la arma commerce-lookup con este permiso y las consultas en vivo).
create or replace function public.order_queue_get(p_key text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r public.order_queue;
begin
  select * into r from public.order_queue where key = p_key;
  if r.key is null then return null; end if;
  if not ((select app.is_platform_admin()) or (select app.has_role(r.country, array['admin','supervisor','agent']))) then
    raise exception 'sin permiso' using errcode = '42501';
  end if;
  return to_jsonb(r);
end $$;
revoke all on function public.order_queue_get(text) from public, anon;
grant execute on function public.order_queue_get(text) to authenticated;

-- Conteos para los indicadores de la cabecera.
create or replace function public.orders_queue_summary(p_country text default 'VE', p_brand text default null, p_channel text default null)
returns table (stage text, n bigint, oldest timestamptz, over_48h bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not ((select app.is_platform_admin()) or (select app.has_role(p_country, array['admin','supervisor','agent']))) then
    raise exception 'sin permiso' using errcode = '42501';
  end if;
  return query
  select o.stage, count(*), min(o.stage_since), count(*) filter (where o.stage_since < now() - interval '48 hours')
    from public.order_queue o
   where o.country = p_country and o.stage in ('missing','draft','confirmed','preparing') and o.stage_since >= now() - interval '7 days'
     and (p_brand is null or o.brand = p_brand) and (p_channel is null or o.channel = p_channel)
   group by o.stage
  union all
  select 'stale', count(*), min(o.stage_since), count(*)
    from public.order_queue o
   where o.country = p_country and o.stage in ('missing','draft','confirmed','preparing') and o.stage_since < now() - interval '7 days'
     and (p_brand is null or o.brand = p_brand) and (p_channel is null or o.channel = p_channel)
  union all
  select 'shipped_today', count(*), min(o.stage_since), 0
    from public.order_queue o
   where o.country = p_country and o.stage = 'shipped'
     and o.stage_since >= date_trunc('day', now() at time zone 'America/Caracas') at time zone 'America/Caracas'
     and (p_brand is null or o.brand = p_brand) and (p_channel is null or o.channel = p_channel);
end $$;
revoke all on function public.orders_queue_summary(text, text, text) from public, anon;
grant execute on function public.orders_queue_summary(text, text, text) to authenticated;

-- Retención: pedidos ya resueltos de hace más de 90 días.
create or replace function kenex_meta.order_queue_retention() returns void
language sql security definer set search_path = '' as $$
  delete from public.order_queue where ordered_at < now() - interval '90 days' and stage in ('shipped','delivered','returned','cancelled');
$$;

select cron.schedule('kenex-orders-sync', '* * * * *', $c$select public.motor_call('guardian', '{"action":"orders_sync"}'::jsonb, 120000)$c$);
select cron.schedule('kenex-orders-retention', '41 7 * * *', $c$select kenex_meta.order_queue_retention()$c$);
commit;
