-- 0534 · Entregas locales (retiro en oficina / pickup desde Recepción → Almacén → registro manual en Odoo).
-- Gabriel, 10-dic-2026: cuando un cliente decide ir directo a retirar un pedido en oficina, Recepción crea la solicitud,
-- Almacén la atiende en una pestaña separada («Entregas locales»), marca cuando fue entregado físicamente y luego queda
-- pendiente marcar cuando ya se registró manualmente el despacho en Odoo.

-- ───────────────────────────── permisos y rol Recepción ─────────────────────────────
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

update public.roles set permissions = permissions || '{"entregas_locales":{"view":true,"create":true,"edit":true}}'::jsonb
 where key in ('admin', 'supervisor', 'almacen');
update public.roles set permissions = permissions || '{"entregas_locales":{"view":true,"create":true}}'::jsonb
 where key = 'agent';

insert into public.roles (key, name, description, base_role, is_system, permissions)
values ('recepcion', 'Recepción', 'Crea solicitudes de entrega local (retiro en oficina) y consulta pedidos para validar el retiro.',
        'campaigns', true, '{"entregas_locales":{"view":true,"create":true},"pedidos":{"view":true}}'::jsonb)
on conflict (key) do nothing;

-- ───────────────────────────── tabla local_pickups ─────────────────────────────
create table if not exists public.local_pickups (
  id                  uuid primary key default gen_random_uuid(),
  number              bigint generated always as identity,
  country             text not null references public.countries(code),
  brand               text,
  order_key           text,
  odoo_id             int,
  order_ref           text not null check (length(trim(order_ref)) between 1 and 80),
  odoo_name           text,
  client_ref          text,
  customer_name       text,
  customer_vat        text,
  phone               text,
  pickup_by_name      text not null check (length(trim(pickup_by_name)) between 2 and 160),
  pickup_by_vat       text,
  pickup_by_phone     text,
  notes               text check (notes is null or length(notes) <= 2000),
  status              text not null default 'pending' check (status in ('pending', 'delivered', 'cancelled')),
  created_by          uuid references public.profiles(id) on delete set null,
  created_at          timestamptz not null default now(),
  delivered_by        uuid references public.profiles(id) on delete set null,
  delivered_at        timestamptz,
  delivery_note       text check (delivery_note is null or length(delivery_note) <= 2000),
  odoo_registered     boolean not null default false,
  odoo_registered_by  uuid references public.profiles(id) on delete set null,
  odoo_registered_at  timestamptz,
  odoo_dispatch_ref   text check (odoo_dispatch_ref is null or length(odoo_dispatch_ref) <= 200),
  cancelled_by        uuid references public.profiles(id) on delete set null,
  cancelled_at        timestamptz,
  cancel_reason       text check (cancel_reason is null or length(cancel_reason) <= 1000),
  conversation_id     uuid references public.conversations(id) on delete set null,
  updated_at          timestamptz not null default now()
);

create unique index if not exists local_pickups_number_uidx on public.local_pickups (number);
create index if not exists local_pickups_country_status_idx on public.local_pickups (country, status, odoo_registered, created_at desc);
create index if not exists local_pickups_order_idx on public.local_pickups (country, upper(order_ref));
alter table public.local_pickups enable row level security;

drop policy if exists local_pickups_select on public.local_pickups;
create policy local_pickups_select on public.local_pickups for select to authenticated
  using (
    country = any (app.countries_can('entregas_locales', 'view'))
    or country = any (app.countries_can('almacen', 'view'))
    or created_by = auth.uid()
  );
grant select on public.local_pickups to authenticated;

comment on table public.local_pickups is 'Solicitudes de entrega local (retiro en oficina) creadas en Recepción para Almacén y posterior registro manual del despacho en Odoo. 0534.';

-- ───────────────────────────── RPCs ─────────────────────────────
create or replace function public.local_pickup_create(
  p_country text,
  p_order_ref text,
  p_pickup_by_name text,
  p_pickup_by_vat text default null,
  p_pickup_by_phone text default null,
  p_notes text default null,
  p_order_key text default null
)
returns public.local_pickups language plpgsql security definer set search_path = '' as $$
declare
  q public.order_queue;
  r public.local_pickups;
  v_ref text := upper(trim(coalesce(p_order_ref, '')));
  v_who text := trim(coalesce(p_pickup_by_name, ''));
  v_conv uuid;
  v_author text;
begin
  if not (app.is_platform_admin() or app.can(p_country, 'entregas_locales', 'create') or app.can(p_country, 'almacen', 'create')) then
    raise exception 'Tu rol no puede crear solicitudes de entrega local' using errcode = '42501';
  end if;
  if length(v_ref) < 2 then
    raise exception 'Indica el número de pedido' using errcode = '22023';
  end if;
  if length(v_who) < 2 then
    raise exception 'Indica el nombre de quien retira el pedido' using errcode = '22023';
  end if;

  if nullif(trim(coalesce(p_order_key, '')), '') is not null then
    select * into q from public.order_queue where key = trim(p_order_key) and country = p_country limit 1;
  end if;
  if q.key is null then
    select * into q from public.order_queue
     where country = p_country
       and (upper(odoo_name) = v_ref or upper(client_ref) = v_ref or cashea_order_id::text = regexp_replace(v_ref, '\D', '', 'g'))
     order by ordered_at desc nulls last
     limit 1;
  end if;

  -- Evita duplicar una solicitud pendiente abierta para el mismo pedido
  if exists (
    select 1 from public.local_pickups lp
     where lp.country = p_country
       and lp.status = 'pending'
       and (
         (q.key is not null and lp.order_key = q.key)
         or upper(lp.order_ref) = coalesce(upper(q.client_ref), upper(q.odoo_name), v_ref)
       )
  ) then
    raise exception 'Ya existe una solicitud de entrega local pendiente para ese pedido' using errcode = '23505';
  end if;

  -- Busca conversación ligada si existe
  if q.key is not null then
    select co.conversation_id into v_conv
      from public.conversation_orders co
     where (q.odoo_id is not null and co.odoo_order_id = q.odoo_id)
        or upper(co.ref) in (upper(coalesce(q.odoo_name, '')), upper(coalesce(q.client_ref, '')), coalesce(q.cashea_order_id::text, ''))
     order by co.linked_at desc nulls last
     limit 1;
  end if;

  insert into public.local_pickups (
    country, brand, order_key, odoo_id, order_ref, odoo_name, client_ref,
    customer_name, customer_vat, phone,
    pickup_by_name, pickup_by_vat, pickup_by_phone, notes,
    status, created_by, conversation_id
  )
  values (
    p_country,
    q.brand,
    q.key,
    q.odoo_id,
    coalesce(q.client_ref, q.odoo_name, v_ref),
    q.odoo_name,
    q.client_ref,
    q.customer_name,
    q.customer_vat,
    q.phone,
    left(v_who, 160),
    nullif(left(trim(coalesce(p_pickup_by_vat, q.customer_vat, '')), 60), ''),
    nullif(left(trim(coalesce(p_pickup_by_phone, q.phone, '')), 60), ''),
    nullif(left(trim(coalesce(p_notes, '')), 2000), ''),
    'pending',
    auth.uid(),
    v_conv
  )
  returning * into r;

  if v_conv is not null then
    select full_name into v_author from public.profiles where id = auth.uid();
    insert into public.messages (conversation_id, country, direction, author_type, author_id, kind, is_private, body, payload, client_msg_id)
    values (
      v_conv, p_country, 'out', 'system', null, 'event', true,
      format('Entrega local #%s solicitada por %s para pedido %s (retira: %s)%s',
             r.number, coalesce(v_author, 'Recepción'), r.order_ref, r.pickup_by_name,
             coalesce(' · ' || nullif(left(r.notes, 200), ''), '')),
      jsonb_build_object('type', 'local_pickup', 'pickup_id', r.id, 'number', r.number),
      gen_random_uuid()::text
    );
  end if;

  return r;
end $$;

create or replace function public.local_pickup_deliver(p_id uuid, p_note text default null)
returns public.local_pickups language plpgsql security definer set search_path = '' as $$
declare r public.local_pickups; v_author text;
begin
  select * into r from public.local_pickups where id = p_id for update;
  if r.id is null then raise exception 'Solicitud no encontrada' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or app.can(r.country, 'almacen', 'edit') or app.can(r.country, 'entregas_locales', 'edit')) then
    raise exception 'Tu rol no puede marcar entregas locales' using errcode = '42501';
  end if;
  if r.status = 'cancelled' then raise exception 'Esta solicitud fue cancelada' using errcode = '22023'; end if;
  if r.status = 'delivered' then return r; end if;

  update public.local_pickups
     set status = 'delivered',
         delivered_by = auth.uid(),
         delivered_at = now(),
         delivery_note = nullif(left(trim(coalesce(p_note, '')), 2000), ''),
         updated_at = now()
   where id = p_id
   returning * into r;

  if r.conversation_id is not null then
    select full_name into v_author from public.profiles where id = auth.uid();
    insert into public.messages (conversation_id, country, direction, author_type, author_id, kind, is_private, body, payload, client_msg_id)
    values (
      r.conversation_id, r.country, 'out', 'system', null, 'event', true,
      format('Entrega local #%s entregada en oficina por %s (pedido %s, retiró: %s)%s',
             r.number, coalesce(v_author, 'Almacén'), r.order_ref, r.pickup_by_name,
             coalesce(' — ' || nullif(left(r.delivery_note, 200), ''), '')),
      jsonb_build_object('type', 'local_pickup', 'pickup_id', r.id, 'number', r.number),
      gen_random_uuid()::text
    );
  end if;

  return r;
end $$;

create or replace function public.local_pickup_mark_odoo(p_id uuid, p_registered boolean default true, p_dispatch_ref text default null)
returns public.local_pickups language plpgsql security definer set search_path = '' as $$
declare r public.local_pickups;
begin
  select * into r from public.local_pickups where id = p_id for update;
  if r.id is null then raise exception 'Solicitud no encontrada' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or app.can(r.country, 'almacen', 'edit') or app.can(r.country, 'entregas_locales', 'edit')) then
    raise exception 'Tu rol no puede actualizar el registro en Odoo' using errcode = '42501';
  end if;
  if r.status <> 'delivered' then
    raise exception 'Primero debe marcarse como entregado en oficina' using errcode = '22023';
  end if;

  update public.local_pickups
     set odoo_registered = coalesce(p_registered, true),
         odoo_registered_by = case when coalesce(p_registered, true) then auth.uid() else null end,
         odoo_registered_at = case when coalesce(p_registered, true) then now() else null end,
         odoo_dispatch_ref = case when coalesce(p_registered, true) then nullif(left(trim(coalesce(p_dispatch_ref, '')), 200), '') else null end,
         updated_at = now()
   where id = p_id
   returning * into r;

  return r;
end $$;

create or replace function public.local_pickup_cancel(p_id uuid, p_reason text)
returns public.local_pickups language plpgsql security definer set search_path = '' as $$
declare r public.local_pickups;
begin
  select * into r from public.local_pickups where id = p_id for update;
  if r.id is null then raise exception 'Solicitud no encontrada' using errcode = '42501'; end if;
  if not (app.is_platform_admin() or app.can(r.country, 'almacen', 'edit') or app.can(r.country, 'entregas_locales', 'edit') or r.created_by = auth.uid()) then
    raise exception 'Tu rol no puede cancelar esta solicitud' using errcode = '42501';
  end if;
  if r.status = 'delivered' then
    raise exception 'Ya fue entregado; no se puede cancelar' using errcode = '22023';
  end if;
  if length(trim(coalesce(p_reason, ''))) < 3 then
    raise exception 'Escribe el motivo de cancelación' using errcode = '22023';
  end if;

  update public.local_pickups
     set status = 'cancelled',
         cancelled_by = auth.uid(),
         cancelled_at = now(),
         cancel_reason = left(trim(p_reason), 1000),
         updated_at = now()
   where id = p_id
   returning * into r;

  return r;
end $$;

create or replace function public.local_pickup_counts(p_country text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'pending', count(*) filter (where status = 'pending'),
    'pending_odoo', count(*) filter (where status = 'delivered' and not odoo_registered),
    'done', count(*) filter (where status = 'delivered' and odoo_registered),
    'cancelled', count(*) filter (where status = 'cancelled'),
    'total', count(*)
  )
  from public.local_pickups
  where country = p_country;
$$;

revoke all on function public.local_pickup_create(text, text, text, text, text, text, text),
  public.local_pickup_deliver(uuid, text),
  public.local_pickup_mark_odoo(uuid, boolean, text),
  public.local_pickup_cancel(uuid, text),
  public.local_pickup_counts(text) from public, anon;

grant execute on function public.local_pickup_create(text, text, text, text, text, text, text),
  public.local_pickup_deliver(uuid, text),
  public.local_pickup_mark_odoo(uuid, boolean, text),
  public.local_pickup_cancel(uuid, text),
  public.local_pickup_counts(text) to authenticated;

notify pgrst, 'reload schema';
