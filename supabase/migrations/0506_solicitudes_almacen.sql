-- 0506 · Solicitudes de almacén (Gabriel, 9-dic-2026). Dos orígenes:
--   · manual: el asesor la crea desde la ficha del lead en la conversación, con el pedido ligado;
--   · odoo: todo lo que hacen en pedidos y despachos los usuarios de Odoo de la lista (Anllielys, Elillis y Jeyker, Jesmir)
--     genera una solicitud. La API de Odoo no deja leer el detalle del cambio sin ser admin, así que el guardian compara
--     el documento contra la última foto que guardó (warehouse_odoo_snapshots) y deja el antes → después.
-- Estados: pendiente → (verificada) → ejecutada | rechazada, con comentarios. Permiso nuevo «almacen» (ver / crear /
-- cambiar estado) y rol «Almacén» que solo ve este módulo.
begin;

-- ───────────────────────────── permisos ─────────────────────────────
create or replace function app.permission_catalog()
returns jsonb language sql immutable set search_path = '' as $$
  select '[
    {"key":"conversaciones","name":"Conversaciones (Inbox)","actions":["view","create","edit","delete"],"extra":{"see_others":"Ver conversaciones de otros asesores","assign":"Asignar y reasignar a otros asesores"}},
    {"key":"contactos","name":"Contactos","actions":["view","edit","delete"]},
    {"key":"etapas","name":"Etapas","actions":["view","edit"],"extra":{"close":"Mover a etapas de cierre (ganada, perdida, respondida, resuelta)"}},
    {"key":"etiquetas","name":"Etiquetas","actions":["view","create","edit","delete"]},
    {"key":"pedidos","name":"Pedidos","actions":["view"]},
    {"key":"almacen","name":"Solicitudes de almacén","actions":["view","create","edit"]},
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

update public.roles set permissions = permissions || '{"almacen":{"view":true,"create":true,"edit":true}}'::jsonb where key in ('admin', 'supervisor');
update public.roles set permissions = permissions || '{"almacen":{"create":true}}'::jsonb where key = 'agent';
insert into public.roles (key, name, description, base_role, is_system, permissions)
values ('almacen', 'Almacén', 'Ve las solicitudes de almacén (manuales y las que vienen de Odoo), cambia su estado y comenta. No atiende conversaciones.',
        'campaigns', true, '{"almacen":{"view":true,"edit":true},"pedidos":{"view":true}}'::jsonb)
on conflict (key) do nothing;

-- ───────────────────────────── tablas ─────────────────────────────
create table if not exists public.warehouse_requests (
  id              uuid primary key default gen_random_uuid(),
  number          bigint generated always as identity,
  country         text not null references public.countries(code),
  brand           text,
  source          text not null check (source in ('manual', 'odoo')),
  kind            text not null default 'otro',
  status          text not null default 'pending' check (status in ('pending', 'verified', 'executed', 'rejected')),
  title           text not null check (length(title) between 2 and 200),
  detail          text check (detail is null or length(detail) <= 4000),
  order_ref       text,
  odoo_order_id   int,
  odoo_model      text,
  odoo_res_id     int,
  odoo_author     text,
  odoo_message_ids int[] not null default '{}',
  changes         jsonb not null default '[]'::jsonb,   -- [{field, label, before, after}]
  notes           jsonb not null default '[]'::jsonb,   -- [{at, author, text}] what they wrote in Odoo
  conversation_id uuid references public.conversations(id) on delete set null,
  created_by      uuid references public.profiles(id) on delete set null,
  status_by       uuid references public.profiles(id) on delete set null,
  status_at       timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create unique index if not exists warehouse_requests_number_uidx on public.warehouse_requests (number);
create index if not exists warehouse_requests_list_idx on public.warehouse_requests (country, status, created_at desc);
create index if not exists warehouse_requests_conv_idx on public.warehouse_requests (conversation_id) where conversation_id is not null;
create index if not exists warehouse_requests_odoo_idx on public.warehouse_requests (odoo_model, odoo_res_id, created_at desc) where source = 'odoo';
alter table public.warehouse_requests enable row level security;

create table if not exists public.warehouse_request_events (
  id          uuid primary key default gen_random_uuid(),
  request_id  uuid not null references public.warehouse_requests(id) on delete cascade,
  kind        text not null check (kind in ('created', 'status', 'comment', 'odoo')),
  from_status text,
  to_status   text,
  body        text check (body is null or length(body) <= 4000),
  author_id   uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists warehouse_request_events_req_idx on public.warehouse_request_events (request_id, created_at);
alter table public.warehouse_request_events enable row level security;

-- last state of each Odoo document we saw (to tell what changed)
create table if not exists public.warehouse_odoo_snapshots (
  model      text not null,
  res_id     int not null,
  data       jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (model, res_id)
);
alter table public.warehouse_odoo_snapshots enable row level security;

create table if not exists public.warehouse_settings (
  country          text primary key references public.countries(code),
  odoo_enabled     boolean not null default false,
  odoo_users       jsonb not null default '[]'::jsonb,   -- [{partner_id, user_id, name, login}]
  odoo_models      text[] not null default array['sale.order', 'logistics.dispatch'],
  last_message_id  bigint,
  merge_minutes    int not null default 20 check (merge_minutes between 0 and 240),
  updated_at       timestamptz not null default now()
);
alter table public.warehouse_settings enable row level security;
insert into public.warehouse_settings (country, odoo_users) values ('VE', '[
  {"partner_id":22117,"user_id":42,"name":"Anllielys Vallinote","login":"anllielys@cubittvenezuela.com"},
  {"partner_id":22120,"user_id":44,"name":"Elillis y Jeyker","login":"elillis@cubittvenezuela.com"},
  {"partner_id":21831,"user_id":39,"name":"Jesmir Flores","login":"jesmir@cubittvenezuela.com"}
]'::jsonb) on conflict (country) do nothing;

-- ───────────────────────────── visibilidad ─────────────────────────────
-- the module (almacen.view) sees everything of its country and brands; whoever created one, and advisors on the
-- conversation it belongs to (with almacen.create), see that one
create or replace function app.can_see_warehouse_request(r public.warehouse_requests)
returns boolean language sql stable security definer set search_path = '' as $$
  select (r.country = any (app.countries_can('almacen', 'view')) and app.brand_ok(r.country, r.brand))
      or r.created_by = auth.uid()
      or (r.conversation_id is not null and app.can(r.country, 'almacen', 'create') and app.can_see_conversation(r.conversation_id))
$$;
drop policy if exists warehouse_requests_select on public.warehouse_requests;
create policy warehouse_requests_select on public.warehouse_requests for select to authenticated using (app.can_see_warehouse_request(warehouse_requests));
drop policy if exists warehouse_request_events_select on public.warehouse_request_events;
create policy warehouse_request_events_select on public.warehouse_request_events for select to authenticated
  using (exists (select 1 from public.warehouse_requests r where r.id = request_id and app.can_see_warehouse_request(r)));
drop policy if exists warehouse_settings_select on public.warehouse_settings;
create policy warehouse_settings_select on public.warehouse_settings for select to authenticated using (country = any (app.countries_can('almacen', 'view')));
grant select on public.warehouse_requests, public.warehouse_request_events, public.warehouse_settings to authenticated;

-- a private line in the conversation so the advisors see what happened with the request
create or replace function kenex_meta.warehouse_conv_note(p_request public.warehouse_requests, p_text text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_request.conversation_id is null then return; end if;
  insert into public.messages (conversation_id, country, direction, author_type, author_id, kind, is_private, body, payload, client_msg_id)
  values (p_request.conversation_id, p_request.country, 'out', 'system', null, 'event', true, p_text,
          jsonb_build_object('type', 'warehouse_request', 'request_id', p_request.id, 'number', p_request.number), gen_random_uuid()::text);
end $$;

-- ───────────────────────────── RPCs ─────────────────────────────
create or replace function public.warehouse_request_create(p_conversation_id uuid, p_kind text, p_detail text, p_order_ref text default null)
returns public.warehouse_requests language plpgsql security definer set search_path = '' as $$
declare c public.conversations; r public.warehouse_requests; v_name text; v_odoo int; v_kind text := coalesce(nullif(trim(p_kind), ''), 'otro');
  v_label text;
begin
  select * into c from public.conversations where id = p_conversation_id;
  if c.id is null or not app.can_see_conversation(c.id) then raise exception 'No tienes acceso a esta conversación' using errcode = '42501'; end if;
  if not app.can(c.country, 'almacen', 'create') then raise exception 'Tu rol no puede crear solicitudes de almacén' using errcode = '42501'; end if;
  if length(trim(coalesce(p_detail, ''))) < 3 then raise exception 'Describe qué necesitas del almacén' using errcode = '22023'; end if;
  v_label := case v_kind when 'cambio_producto' then 'Cambio de producto o color' when 'cambio_direccion' then 'Cambio de dirección o agencia'
    when 'cancelacion' then 'Cancelación' when 'urgente' then 'Despacho urgente' when 'inventario' then 'Verificar inventario'
    when 'devolucion' then 'Devolución o garantía' else 'Otra solicitud' end;
  if nullif(trim(coalesce(p_order_ref, '')), '') is not null then
    select q.odoo_id into v_odoo from public.order_queue q
     where q.country = c.country and (upper(q.odoo_name) = upper(trim(p_order_ref)) or upper(q.client_ref) = upper(trim(p_order_ref))) limit 1;
  end if;
  insert into public.warehouse_requests (country, brand, source, kind, title, detail, order_ref, odoo_order_id, conversation_id, created_by)
  values (c.country, c.brand, 'manual', v_kind,
          left(v_label || coalesce(' · ' || nullif(upper(trim(coalesce(p_order_ref, ''))), ''), ''), 200),
          left(trim(p_detail), 4000), nullif(upper(trim(coalesce(p_order_ref, ''))), ''), v_odoo, c.id, auth.uid())
  returning * into r;
  insert into public.warehouse_request_events (request_id, kind, to_status, body, author_id) values (r.id, 'created', 'pending', null, auth.uid());
  select full_name into v_name from public.profiles where id = auth.uid();
  perform kenex_meta.warehouse_conv_note(r, format('Solicitud a almacén #%s creada por %s: %s', r.number, coalesce(v_name, 'un asesor'), left(trim(p_detail), 300)));
  return r;
end $$;

create or replace function public.warehouse_request_set_status(p_id uuid, p_status text, p_comment text default null)
returns public.warehouse_requests language plpgsql security definer set search_path = '' as $$
declare r public.warehouse_requests; v_from text; v_name text; v_lbl text;
begin
  select * into r from public.warehouse_requests where id = p_id for update;
  if r.id is null or not app.can_see_warehouse_request(r) then raise exception 'Solicitud no encontrada' using errcode = '42501'; end if;
  if not app.can(r.country, 'almacen', 'edit') then raise exception 'Tu rol no puede cambiar el estado de las solicitudes' using errcode = '42501'; end if;
  if p_status not in ('pending', 'verified', 'executed', 'rejected') then raise exception 'Estado no válido' using errcode = '22023'; end if;
  if p_status = 'rejected' and length(trim(coalesce(p_comment, ''))) < 3 then raise exception 'Escribe por qué se rechaza' using errcode = '22023'; end if;
  if r.status = p_status then return r; end if;
  v_from := r.status;
  update public.warehouse_requests set status = p_status, status_by = auth.uid(), status_at = now(), updated_at = now() where id = p_id returning * into r;
  insert into public.warehouse_request_events (request_id, kind, from_status, to_status, body, author_id)
  values (r.id, 'status', v_from, p_status, nullif(left(trim(coalesce(p_comment, '')), 4000), ''), auth.uid());
  select full_name into v_name from public.profiles where id = auth.uid();
  v_lbl := case p_status when 'pending' then 'Pendiente' when 'verified' then 'Verificada' when 'executed' then 'Ejecutada' else 'Rechazada' end;
  perform kenex_meta.warehouse_conv_note(r, format('Almacén: solicitud #%s %s por %s%s', r.number, lower(v_lbl), coalesce(v_name, 'almacén'),
    coalesce(' — ' || nullif(left(trim(coalesce(p_comment, '')), 300), ''), '')));
  return r;
end $$;

create or replace function public.warehouse_request_comment(p_id uuid, p_body text)
returns public.warehouse_request_events language plpgsql security definer set search_path = '' as $$
declare r public.warehouse_requests; e public.warehouse_request_events; v_name text;
begin
  select * into r from public.warehouse_requests where id = p_id;
  if r.id is null or not app.can_see_warehouse_request(r) then raise exception 'Solicitud no encontrada' using errcode = '42501'; end if;
  if length(trim(coalesce(p_body, ''))) < 1 then raise exception 'Escribe el comentario' using errcode = '22023'; end if;
  insert into public.warehouse_request_events (request_id, kind, body, author_id) values (r.id, 'comment', left(trim(p_body), 4000), auth.uid()) returning * into e;
  update public.warehouse_requests set updated_at = now() where id = r.id;
  -- the advisor sees what almacén answered (and almacén what the advisor added) in the conversation too
  select full_name into v_name from public.profiles where id = auth.uid();
  perform kenex_meta.warehouse_conv_note(r, format('Comentario en la solicitud a almacén #%s (%s): %s', r.number, coalesce(v_name, '—'), left(trim(p_body), 300)));
  return e;
end $$;

-- list with counts by status for the module
create or replace function public.warehouse_request_counts(p_country text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_object_agg(status, n), '{}'::jsonb)
    from (select status, count(*) n from public.warehouse_requests where country = p_country group by 1) t
$$;

grant execute on function public.warehouse_request_create(uuid, text, text, text), public.warehouse_request_set_status(uuid, text, text),
  public.warehouse_request_comment(uuid, text), public.warehouse_request_counts(text) to authenticated;
revoke all on function app.can_see_warehouse_request(public.warehouse_requests) from public, anon;
grant execute on function app.can_see_warehouse_request(public.warehouse_requests) to authenticated;
revoke all on function kenex_meta.warehouse_conv_note(public.warehouse_requests, text) from public, anon, authenticated;

-- ───────────────────────────── motor (guardian, service role) ─────────────────────────────
-- one call per Odoo document touched: merges into the open automatic request of the same document (within merge_minutes)
-- or creates a new one. p: {country, model, res_id, title, brand, order_ref, odoo_order_id, author, message_ids[], changes[], notes[], snapshot}
create or replace function public.motor_warehouse_odoo_upsert(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r public.warehouse_requests; v_merge int; v_conv uuid; v_new boolean := false; v_changes jsonb := coalesce(p->'changes', '[]'::jsonb);
  v_ids int[] := array(select jsonb_array_elements_text(coalesce(p->'message_ids', '[]'::jsonb))::int);
begin
  select merge_minutes into v_merge from public.warehouse_settings where country = coalesce(p->>'country', 'VE');
  -- conversation of that order, if any (most recent link)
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
    values (coalesce(p->>'country', 'VE'), nullif(p->>'brand', ''), 'odoo', coalesce(nullif(p->>'kind', ''), 'odoo_cambio'), left(p->>'title', 200),
            nullif(p->>'order_ref', ''), nullif(p->>'odoo_order_id', '')::int, p->>'model', (p->>'res_id')::int, p->>'author',
            v_ids, v_changes, coalesce(p->'notes', '[]'::jsonb), v_conv)
    returning * into r;
    v_new := true;
    insert into public.warehouse_request_events (request_id, kind, to_status, body) values (r.id, 'created', 'pending', 'Desde Odoo: ' || coalesce(p->>'author', '—'));
  else
    -- keep the first «before» of each field and the latest «after»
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
    insert into public.warehouse_odoo_snapshots (model, res_id, data, updated_at) values (p->>'model', (p->>'res_id')::int, p->'snapshot', now())
    on conflict (model, res_id) do update set data = excluded.data, updated_at = now();
  end if;
  return jsonb_build_object('id', r.id, 'number', r.number, 'created', v_new);
end $$;

create or replace function public.motor_warehouse_snapshot(p_model text, p_res_id int)
returns jsonb language sql stable security definer set search_path = '' as $$
  select data from public.warehouse_odoo_snapshots where model = p_model and res_id = p_res_id
$$;

create or replace function public.motor_warehouse_cursor(p_country text, p_last bigint)
returns void language sql security definer set search_path = '' as $$
  update public.warehouse_settings set last_message_id = greatest(coalesce(last_message_id, 0), p_last), updated_at = now() where country = p_country
$$;

revoke all on function public.motor_warehouse_odoo_upsert(jsonb), public.motor_warehouse_snapshot(text, int), public.motor_warehouse_cursor(text, bigint) from public, anon, authenticated;
grant execute on function public.motor_warehouse_odoo_upsert(jsonb), public.motor_warehouse_snapshot(text, int), public.motor_warehouse_cursor(text, bigint) to service_role;

-- every 2 minutes, only when the switch is on
select cron.unschedule('kenex-warehouse-odoo') where exists (select 1 from cron.job where jobname = 'kenex-warehouse-odoo');
select cron.schedule('kenex-warehouse-odoo', '1-59/2 * * * *', $c$
  select public.motor_call('guardian', '{"action":"warehouse_odoo"}'::jsonb, 90000)
   where exists (select 1 from public.warehouse_settings where odoo_enabled)
$c$);

commit;
