-- 0477 · Roles y permisos (Gabriel, 9-dic-2026)
-- «Que los usuarios se puedan dividir no solo por marca sino también por embudos… un módulo de roles y permisos con
-- todos los módulos, etapas y marcas… permisos con ver, editar, crear, eliminar».
-- Decisiones (9-dic): roles editables + alcance por usuario; «ver conversaciones de otros asesores» es un permiso del
-- rol; el alcance por embudo da el embudo completo (todas sus etapas) y cerrar (etapas de cierre) es un permiso aparte;
-- la postventa sigue siendo un embudo y se divide con etiquetas de colores (Cashea, Web/WhatsApp, Al mayor).
--
-- Modelo:
--   public.roles            rol con nombre y matriz módulo × acción (jsonb). Los 4 de sistema reproducen lo de antes.
--   memberships.role_id     el rol del usuario en el país; memberships.role (admin/supervisor/agent/campaigns) se
--                           deriva del rol por trigger y sigue sirviendo a las comprobaciones antiguas.
--   memberships.brands / verticals / labels   alcance: marcas, embudos y etiquetas (null = todos).
--   app.my_scope()          permisos y alcance del usuario por país en un jsonb (una consulta por sentencia).
--   app.can(país, módulo, acción) y app.conv_ok(...)   lo que usan las políticas y las funciones.
begin;

-- ── roles ──────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.roles (
  id uuid primary key default gen_random_uuid(),
  key text unique check (key ~ '^[a-z][a-z0-9_]*$'),        -- system roles: admin, supervisor, agent, campaigns
  name text not null check (length(trim(name)) between 2 and 60),
  description text check (description is null or length(description) <= 300),
  permissions jsonb not null default '{}'::jsonb check (jsonb_typeof(permissions) = 'object'),
  base_role text not null default 'agent' check (base_role in ('admin','supervisor','agent','campaigns')),
  is_system boolean not null default false,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists roles_name_uidx on public.roles (lower(trim(name)));
alter table public.roles enable row level security;

alter table public.memberships add column if not exists role_id uuid references public.roles(id) on delete restrict;
alter table public.memberships add column if not exists verticals text[];
alter table public.memberships add column if not exists labels text[];
create index if not exists memberships_role_id_idx on public.memberships (role_id);

-- ── etiquetas de conversación con color ─────────────────────────────────────────────────────────────────────
create table if not exists public.conversation_label_defs (
  id uuid primary key default gen_random_uuid(),
  country text not null references public.countries(code),
  key text not null check (key ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  name text not null check (length(trim(name)) between 1 and 40),
  color text not null default 'gray' check (color in ('gray','red','orange','amber','green','teal','blue','indigo','purple','pink')),
  description text check (description is null or length(description) <= 200),
  auto_rule text check (auto_rule in ('cashea','web','mayor')),
  position int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (country, key)
);
alter table public.conversation_label_defs enable row level security;
create index if not exists conversations_labels_gin on public.conversations using gin (labels);

insert into public.conversation_label_defs (country, key, name, color, description, auto_rule, position) values
  ('VE', 'cashea', 'Cashea', 'purple', 'Pedido pagado con Cashea (app o checkout web). Postventa Cashea.', 'cashea', 1),
  ('VE', 'web', 'Web / WhatsApp', 'blue', 'Pedido de la tienda web (SCU/SCA) o de WhatsApp (S). Postventa Web/WhatsApp.', 'web', 2),
  ('VE', 'mayor', 'Al mayor', 'amber', 'Más de 20 unidades por SKU. Ventas al mayor.', 'mayor', 3)
on conflict (country, key) do nothing;

-- ── módulos y acciones (la UI lee este catálogo; la base valida contra él) ───────────────────────────────────
create or replace function app.permission_catalog()
returns jsonb language sql immutable set search_path = '' as $$
  select '[
    {"key":"conversaciones","name":"Conversaciones (Inbox)","actions":["view","create","edit","delete"],"extra":{"see_others":"Ver conversaciones de otros asesores","assign":"Asignar y reasignar a otros asesores"}},
    {"key":"contactos","name":"Contactos","actions":["view","edit","delete"]},
    {"key":"etapas","name":"Etapas","actions":["view","edit"],"extra":{"close":"Mover a etapas de cierre (ganada, perdida, respondida, resuelta)"}},
    {"key":"etiquetas","name":"Etiquetas","actions":["view","create","edit","delete"]},
    {"key":"pedidos","name":"Pedidos","actions":["view"]},
    {"key":"conocimiento","name":"Base de conocimiento","actions":["view","create","edit","delete"]},
    {"key":"novedades","name":"Novedades","actions":["view","create","edit","delete"]},
    {"key":"respuestas","name":"Respuestas rápidas","actions":["view","create","edit","delete"]},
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

-- full permission object from a list "module.action"
create or replace function kenex_meta.perms_from(p_list text[])
returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(jsonb_object_agg(m, acts), '{}'::jsonb)
    from (select split_part(x, '.', 1) m, jsonb_object_agg(split_part(x, '.', 2), true) acts
            from unnest(p_list) x group by 1) t
$$;

-- base level kept in memberships.role for the older checks: derived from what the role can do
create or replace function kenex_meta.base_role_of(p jsonb)
returns text language sql immutable set search_path = '' as $$
  select case
    when coalesce((p->'roles'->>'edit')::boolean, false) or coalesce((p->'configuracion'->>'edit')::boolean, false) then 'admin'
    when coalesce((p->'conversaciones'->>'see_others')::boolean, false) or coalesce((p->'usuarios'->>'view')::boolean, false)
      or coalesce((p->'equipo'->>'edit')::boolean, false) or coalesce((p->'analitica'->>'view')::boolean, false) then 'supervisor'
    when coalesce((p->'conversaciones'->>'view')::boolean, false) then 'agent'
    else 'campaigns'
  end
$$;

-- system roles = today's behaviour
insert into public.roles (key, name, description, base_role, is_system, permissions) values
('admin', 'Administrador', 'Acceso completo al país: configuración, usuarios, roles y todas las conversaciones.', 'admin', true,
  kenex_meta.perms_from(array[
    'conversaciones.view','conversaciones.create','conversaciones.edit','conversaciones.delete','conversaciones.see_others','conversaciones.assign',
    'contactos.view','contactos.edit','contactos.delete','etapas.view','etapas.edit','etapas.close',
    'etiquetas.view','etiquetas.create','etiquetas.edit','etiquetas.delete','pedidos.view',
    'conocimiento.view','conocimiento.create','conocimiento.edit','conocimiento.delete',
    'novedades.view','novedades.create','novedades.edit','novedades.delete',
    'respuestas.view','respuestas.create','respuestas.edit','respuestas.delete',
    'agente.view','agente.edit','catalogo.view','chat_links.view','chat_links.create','chat_links.edit','chat_links.delete',
    'equipo.view','equipo.edit','analitica.view','encuestas.view','alertas.view','alertas.edit',
    'usuarios.view','usuarios.create','usuarios.edit','usuarios.delete','roles.view','roles.create','roles.edit','roles.delete',
    'configuracion.view','configuracion.edit'])),
('supervisor', 'Supervisor', 'Supervisa el equipo: ve todas las conversaciones de su alcance, reparte, analiza y gestiona asesores.', 'supervisor', true,
  kenex_meta.perms_from(array[
    'conversaciones.view','conversaciones.create','conversaciones.edit','conversaciones.delete','conversaciones.see_others','conversaciones.assign',
    'contactos.view','contactos.edit','contactos.delete','etapas.view','etapas.edit','etapas.close',
    'etiquetas.view','etiquetas.create','etiquetas.edit','pedidos.view',
    'conocimiento.view','conocimiento.create','conocimiento.edit','conocimiento.delete',
    'novedades.view','novedades.create','novedades.edit','novedades.delete',
    'respuestas.view','respuestas.create','respuestas.edit','respuestas.delete',
    'agente.view','catalogo.view','chat_links.view','chat_links.create','chat_links.edit','chat_links.delete',
    'equipo.view','equipo.edit','analitica.view','encuestas.view','alertas.view','alertas.edit',
    'usuarios.view','usuarios.create','usuarios.edit','roles.view'])),
('agent', 'Asesor', 'Atiende sus conversaciones y las que esperan en la cola de sus embudos.', 'agent', true,
  kenex_meta.perms_from(array[
    'conversaciones.view','conversaciones.create','conversaciones.edit','contactos.view','contactos.edit',
    'etapas.view','etapas.close','etiquetas.view','pedidos.view','conocimiento.view','novedades.view','respuestas.view'])),
('campaigns', 'Campañas', 'Mercadeo: catálogo, novedades y chat links. No atiende conversaciones.', 'campaigns', true,
  kenex_meta.perms_from(array[
    'catalogo.view','novedades.view','novedades.create','novedades.edit','novedades.delete',
    'chat_links.view','chat_links.create','chat_links.edit','chat_links.delete']))
on conflict (key) do nothing;

update public.memberships m set role_id = r.id from public.roles r where r.key = m.role and m.role_id is null;

-- role → memberships.role, and memberships.role_id ↔ role kept in step
create or replace function kenex_meta.roles_sync() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.base_role := kenex_meta.base_role_of(new.permissions);
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists trg_roles_sync on public.roles;
create trigger trg_roles_sync before insert or update of permissions on public.roles for each row execute function kenex_meta.roles_sync();

create or replace function kenex_meta.roles_propagate() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.base_role is distinct from old.base_role then
    update public.memberships set role = new.base_role, updated_at = now() where role_id = new.id;
  end if;
  return null;
end $$;
drop trigger if exists trg_roles_propagate on public.roles;
create trigger trg_roles_propagate after update of base_role on public.roles for each row execute function kenex_meta.roles_propagate();

create or replace function kenex_meta.membership_role_sync() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.role_id is not null and (tg_op = 'INSERT' or new.role_id is distinct from old.role_id) then
    select r.base_role into new.role from public.roles r where r.id = new.role_id;
  elsif new.role_id is null or (tg_op = 'UPDATE' and new.role is distinct from old.role and new.role_id is not distinct from old.role_id) then
    -- older paths (admin-users) still write role: keep role_id on the matching system role
    select r.id into new.role_id from public.roles r where r.key = new.role;
  end if;
  if new.verticals is not null and cardinality(new.verticals) = 0 then new.verticals := null; end if;
  if new.labels is not null and cardinality(new.labels) = 0 then new.labels := null; end if;
  return new;
end $$;
drop trigger if exists trg_membership_role_sync on public.memberships;
create trigger trg_membership_role_sync before insert or update of role, role_id, verticals, labels on public.memberships
  for each row execute function kenex_meta.membership_role_sync();

-- ── permisos y alcance del usuario ───────────────────────────────────────────────────────────────────────────
-- {"*": {"all": true}} for platform admins; else {"VE": {"perms": {...}, "brands": [..]|null, "verticals": ..., "labels": ...}}
-- A membership with country null applies to every country (key "*").
create or replace function app.my_scope()
returns jsonb language sql stable security definer set search_path = '' as $$
  select case
    when (select app.is_platform_admin()) then jsonb_build_object('*', jsonb_build_object('all', true))
    else coalesce((
      select jsonb_object_agg(coalesce(t.country, '*'), jsonb_build_object(
               'perms', t.perms,
               'brands', case when t.brands_all then null else to_jsonb(t.brands) end,
               'verticals', case when t.verticals_all then null else to_jsonb(t.verticals) end,
               'labels', case when t.labels_all then null else to_jsonb(t.labels) end))
        from (
          select m.country,
                 (select coalesce(jsonb_object_agg(k, v), '{}'::jsonb)
                    from (select e.key k, jsonb_object_agg(a.key, true) v
                            from public.memberships m2 join public.roles r2 on r2.id = m2.role_id,
                                 jsonb_each(r2.permissions) e, jsonb_each(e.value) a
                           where m2.user_id = auth.uid() and m2.active and m2.country is not distinct from m.country
                             and a.value = 'true'::jsonb
                           group by e.key) p) perms,
                 bool_or(m.brands is null or r.key = 'admin') brands_all,
                 array(select distinct x from public.memberships m3, unnest(m3.brands) x
                        where m3.user_id = auth.uid() and m3.active and m3.country is not distinct from m.country) brands,
                 bool_or(m.verticals is null) verticals_all,
                 array(select distinct x from public.memberships m3, unnest(m3.verticals) x
                        where m3.user_id = auth.uid() and m3.active and m3.country is not distinct from m.country) verticals,
                 bool_or(m.labels is null) labels_all,
                 array(select distinct x from public.memberships m3, unnest(m3.labels) x
                        where m3.user_id = auth.uid() and m3.active and m3.country is not distinct from m.country) labels
            from public.memberships m
            join public.profiles p on p.id = m.user_id and p.active
            left join public.roles r on r.id = m.role_id
           where m.user_id = auth.uid() and m.active
           group by m.country) t), '{}'::jsonb)
  end
$$;

-- the scope entry of a country inside my_scope ("*" applies everywhere)
create or replace function app.scope_of(p_scope jsonb, p_country text)
returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(p_scope->p_country, p_scope->'*')
$$;

create or replace function app.scope_can(p_scope jsonb, p_country text, p_module text, p_action text)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce((app.scope_of(p_scope, p_country)->>'all')::boolean, false)
      or coalesce((app.scope_of(p_scope, p_country)->'perms'->p_module->>p_action)::boolean, false)
$$;

create or replace function app.can(p_country text, p_module text, p_action text)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_country is not null and app.scope_can(app.my_scope(), p_country, p_module, p_action)
$$;

-- countries where I can do module.action (for "country = any(...)" policies, evaluated once per statement)
create or replace function app.countries_can(p_module text, p_action text)
returns text[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(c.code), '{}') from public.countries c
   where app.scope_can(app.my_scope(), c.code, p_module, p_action)
$$;

-- does a conversation fall inside my scope? Pure function of my_scope (pass it as an initplan: (select app.my_scope())).
-- Assigned to me: always visible (if I can see conversations and the brand is mine). Otherwise inside my funnels and
-- labels, and either «ver conversaciones de otros» or unassigned in one of my queues.
create or replace function app.conv_ok(p_scope jsonb, p_uid uuid, p_queues uuid[], p_country text, p_brand text, p_vertical text,
                                        p_labels text[], p_assignee uuid, p_queue uuid)
returns boolean language plpgsql immutable set search_path = '' as $$
declare s jsonb := app.scope_of(p_scope, p_country);
begin
  if s is null then return false; end if;
  if coalesce((s->>'all')::boolean, false) then return true; end if;
  if not coalesce((s->'perms'->'conversaciones'->>'view')::boolean, false) then return false; end if;
  if p_brand is not null and jsonb_typeof(s->'brands') = 'array' and not (s->'brands') ? p_brand then return false; end if;
  if p_assignee is not null and p_assignee = p_uid then return true; end if;
  if jsonb_typeof(s->'verticals') = 'array' and (p_vertical is null or not (s->'verticals') ? p_vertical) then return false; end if;
  if jsonb_typeof(s->'labels') = 'array' and not ((s->'labels') ?| coalesce(p_labels, '{}')) then return false; end if;
  return coalesce((s->'perms'->'conversaciones'->>'see_others')::boolean, false)
      or (p_assignee is null and p_queue = any (p_queues));
end $$;

-- my scope for the UI: role, permissions and scope of one country
create or replace function public.my_permissions(p_country text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'country', p_country,
    'all', coalesce((app.scope_of(app.my_scope(), p_country)->>'all')::boolean, false),
    'perms', coalesce(app.scope_of(app.my_scope(), p_country)->'perms', '{}'::jsonb),
    'brands', app.scope_of(app.my_scope(), p_country)->'brands',
    'verticals', app.scope_of(app.my_scope(), p_country)->'verticals',
    'labels', app.scope_of(app.my_scope(), p_country)->'labels',
    'roles', (select coalesce(jsonb_agg(distinct r.name), '[]'::jsonb) from public.memberships m join public.roles r on r.id = m.role_id
               where m.user_id = auth.uid() and m.active and (m.country is null or m.country = p_country)),
    'catalog', app.permission_catalog())
$$;
revoke all on function public.my_permissions(text) from public, anon;
grant execute on function public.my_permissions(text) to authenticated;

-- ── conversaciones: visibilidad con embudos, etiquetas y «ver de otros» ──────────────────────────────────────
alter policy conversations_select on public.conversations using (
  app.conv_ok((select app.my_scope()), (select auth.uid()), (select app.my_queue_ids()), country, brand, vertical, labels, assignee_user_id, queue_id));
alter policy conversations_update on public.conversations using (
  app.conv_ok((select app.my_scope()), (select auth.uid()), (select app.my_queue_ids()), country, brand, vertical, labels, assignee_user_id, queue_id)
  and (select app.can(country, 'conversaciones', 'edit')));

create or replace function app.can_see_conversation(p_conversation_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((
    select app.conv_ok(app.my_scope(), auth.uid(), app.my_queue_ids(), c.country, c.brand, c.vertical, c.labels, c.assignee_user_id, c.queue_id)
      from public.conversations c where c.id = p_conversation_id), false)
$$;
create or replace function app.can_update_conversation(p_conversation_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((
    select app.conv_ok(app.my_scope(), auth.uid(), app.my_queue_ids(), c.country, c.brand, c.vertical, c.labels, c.assignee_user_id, c.queue_id)
       and app.can(c.country, 'conversaciones', 'edit')
      from public.conversations c where c.id = p_conversation_id), false)
$$;
-- edit = write into it (reply, notes, stage): supervisors (see_others) any visible one; others only their own open ones
create or replace function app.can_edit_conversation(p_conversation_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((
    select app.conv_ok(app.my_scope(), auth.uid(), app.my_queue_ids(), c.country, c.brand, c.vertical, c.labels, c.assignee_user_id, c.queue_id)
       and app.can(c.country, 'conversaciones', 'edit')
       and (app.can(c.country, 'conversaciones', 'see_others') or (c.assignee_user_id = auth.uid() and c.status <> 'resolved'))
      from public.conversations c where c.id = p_conversation_id), false)
$$;
create or replace function app.can_see_contact(p_contact_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((
    select app.is_platform_admin()
        or (app.can(k.country, 'contactos', 'view') and exists (
              select 1 from public.conversations c where c.contact_id = k.id
                 and app.conv_ok(app.my_scope(), auth.uid(), app.my_queue_ids(), c.country, c.brand, c.vertical, c.labels, c.assignee_user_id, c.queue_id)))
      from public.contacts k where k.id = p_contact_id), false)
$$;
create or replace function app.can_edit_contact(p_contact_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((
    select app.is_platform_admin()
        or (app.can(k.country, 'contactos', 'edit') and exists (
              select 1 from public.conversations c where c.contact_id = k.id
                 and app.conv_ok(app.my_scope(), auth.uid(), app.my_queue_ids(), c.country, c.brand, c.vertical, c.labels, c.assignee_user_id, c.queue_id)
                 and (app.can(c.country, 'conversaciones', 'see_others') or (c.assignee_user_id = auth.uid() and c.status <> 'resolved'))))
      from public.contacts k where k.id = p_contact_id), false)
$$;
-- users: view = usuarios.view or equipo.view on the person's country; manage = usuarios.edit or equipo.edit
create or replace function app.can_view_user(p_user_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select app.is_platform_admin()
      or exists (select 1 from public.memberships m where m.user_id = p_user_id and m.active and m.country is not null
                  and (app.can(m.country, 'usuarios', 'view') or app.can(m.country, 'equipo', 'view')))
$$;
create or replace function app.can_manage_user(p_user_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select app.is_platform_admin()
      or exists (select 1 from public.memberships m where m.user_id = p_user_id and m.active and m.country is not null
                  and (app.can(m.country, 'usuarios', 'edit') or app.can(m.country, 'equipo', 'edit')))
$$;

-- ── RLS de las tablas nuevas ─────────────────────────────────────────────────────────────────────────────────
drop policy if exists roles_select on public.roles;
create policy roles_select on public.roles for select to authenticated using ((select app.has_any_membership()));
-- writes go through public.role_save / role_delete (checks + catalog validation)

drop policy if exists label_defs_select on public.conversation_label_defs;
create policy label_defs_select on public.conversation_label_defs for select to authenticated
  using (country = any ((select app.my_countries())::text[]));
drop policy if exists label_defs_insert on public.conversation_label_defs;
create policy label_defs_insert on public.conversation_label_defs for insert to authenticated
  with check (country = any ((select app.countries_can('etiquetas', 'create'))::text[]));
drop policy if exists label_defs_update on public.conversation_label_defs;
create policy label_defs_update on public.conversation_label_defs for update to authenticated
  using (country = any ((select app.countries_can('etiquetas', 'edit'))::text[]))
  with check (country = any ((select app.countries_can('etiquetas', 'edit'))::text[]));
drop policy if exists label_defs_delete on public.conversation_label_defs;
create policy label_defs_delete on public.conversation_label_defs for delete to authenticated
  using (country = any ((select app.countries_can('etiquetas', 'delete'))::text[]));
grant select, insert, update, delete on public.conversation_label_defs to authenticated;
grant select on public.roles to authenticated;

-- ── RPCs de roles ────────────────────────────────────────────────────────────────────────────────────────────
-- the matrix keeps only modules/actions of the catalog
create or replace function kenex_meta.clean_perms(p jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(jsonb_object_agg(t.module, t.acts), '{}'::jsonb)
    from (select d->>'key' module,
                 (select jsonb_object_agg(x.a, true)
                    from (select jsonb_array_elements_text(d->'actions') a
                          union select jsonb_object_keys(coalesce(d->'extra', '{}'::jsonb))) x
                   where coalesce((p->(d->>'key')->>x.a)::boolean, false)) acts
            from jsonb_array_elements(app.permission_catalog()) d) t
   where t.acts is not null
$$;

-- every permission of a is in b
create or replace function kenex_meta.perms_subset(a jsonb, b jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select not exists (
    select 1 from jsonb_each(coalesce(a, '{}'::jsonb)) m, jsonb_each(m.value) x
     where x.value = 'true'::jsonb and not coalesce((b->m.key->>x.key)::boolean, false))
$$;

-- what I can do, all my countries together (to cap what I can grant)
create or replace function kenex_meta.my_union_perms()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(k, v), '{}'::jsonb)
    from (select e.key k, jsonb_object_agg(a.key, true) v
            from jsonb_each(app.my_scope()) c, jsonb_each(coalesce(c.value->'perms', '{}'::jsonb)) e, jsonb_each(e.value) a
           where a.value = 'true'::jsonb group by e.key) t
$$;

create or replace function public.roles_list()
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when cardinality(app.countries_can('roles', 'view')) = 0 and not app.is_platform_admin() then null else
    (select coalesce(jsonb_agg(jsonb_build_object(
        'id', r.id, 'key', r.key, 'name', r.name, 'description', r.description, 'permissions', r.permissions,
        'base_role', r.base_role, 'is_system', r.is_system, 'updated_at', r.updated_at,
        'users', (select count(distinct m.user_id) from public.memberships m where m.role_id = r.id and m.active))
        order by r.is_system desc, array_position(array['admin','supervisor','agent','campaigns'], r.key), r.name), '[]'::jsonb)
       from public.roles r) end
$$;

create or replace function public.role_save(p_id uuid, p_name text, p_description text, p_permissions jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_perms jsonb := kenex_meta.clean_perms(coalesce(p_permissions, '{}'::jsonb)); v_r public.roles;
begin
  if p_id is null and cardinality(app.countries_can('roles', 'create')) = 0 then raise exception 'No puedes crear roles' using errcode = '42501'; end if;
  if p_id is not null and cardinality(app.countries_can('roles', 'edit')) = 0 then raise exception 'No puedes editar roles' using errcode = '42501'; end if;
  if not app.is_platform_admin() and not kenex_meta.perms_subset(v_perms, kenex_meta.my_union_perms()) then
    raise exception 'No puedes dar permisos que tú no tienes' using errcode = '42501';
  end if;
  if trim(coalesce(p_name, '')) = '' then raise exception 'El rol necesita un nombre'; end if;
  if p_id is null then
    insert into public.roles (name, description, permissions, created_by)
    values (trim(p_name), nullif(trim(coalesce(p_description, '')), ''), v_perms, auth.uid()) returning id into v_id;
  else
    select * into v_r from public.roles where id = p_id for update;
    if v_r.id is null then raise exception 'Ese rol ya no existe'; end if;
    if v_r.key = 'admin' then raise exception 'El rol Administrador no se modifica: siempre tiene todos los permisos'; end if;
    if not app.is_platform_admin() and not kenex_meta.perms_subset(v_r.permissions, kenex_meta.my_union_perms()) then
      raise exception 'Ese rol tiene permisos que tú no tienes' using errcode = '42501';
    end if;
    update public.roles set name = trim(p_name), description = nullif(trim(coalesce(p_description, '')), ''), permissions = v_perms
     where id = p_id;
    v_id := p_id;
  end if;
  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (auth.uid(), case when p_id is null then 'role.create' else 'role.update' end, 'roles', v_id::text,
          jsonb_build_object('name', p_name, 'permissions', v_perms));
  return v_id;
exception when unique_violation then raise exception 'Ya hay un rol con ese nombre';
end $$;

create or replace function public.role_delete(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_r public.roles; n int;
begin
  if cardinality(app.countries_can('roles', 'delete')) = 0 then raise exception 'No puedes eliminar roles' using errcode = '42501'; end if;
  select * into v_r from public.roles where id = p_id;
  if v_r.id is null then return; end if;
  if v_r.is_system then raise exception 'Los roles de sistema no se eliminan'; end if;
  select count(*) into n from public.memberships where role_id = p_id;
  if n > 0 then raise exception 'Hay % usuario(s) con este rol: cámbiales el rol primero', n; end if;
  delete from public.roles where id = p_id;
  insert into public.audit_log (actor_id, action, entity, entity_id, detail) values (auth.uid(), 'role.delete', 'roles', p_id::text, jsonb_build_object('name', v_r.name));
end $$;
revoke all on function public.roles_list() from public, anon;
revoke all on function public.role_save(uuid, text, text, jsonb) from public, anon;
revoke all on function public.role_delete(uuid) from public, anon;
grant execute on function public.roles_list() to authenticated;
grant execute on function public.role_save(uuid, text, text, jsonb) to authenticated;
grant execute on function public.role_delete(uuid) to authenticated;

-- ── guardia de memberships (escrituras desde el navegador; la Edge Function admin-users usa service role) ──────
create or replace function kenex_meta.membership_guard() returns trigger language plpgsql security definer set search_path = '' as $$
declare v_perms jsonb;
begin
  if auth.uid() is null or app.is_platform_admin() then return coalesce(new, old); end if;
  if tg_op = 'DELETE' then
    if not app.can(old.country, 'usuarios', 'delete') then raise exception 'No puedes quitar accesos' using errcode = '42501'; end if;
    return old;
  end if;
  if new.user_id = auth.uid() and (tg_op = 'INSERT' or new.role_id is distinct from old.role_id or new.verticals is distinct from old.verticals
      or new.labels is distinct from old.labels or new.brands is distinct from old.brands or new.country is distinct from old.country) then
    raise exception 'No puedes cambiar tu propio acceso: pídeselo a otro administrador' using errcode = '42501';
  end if;
  if not app.can(new.country, 'usuarios', case when tg_op = 'INSERT' then 'create' else 'edit' end) then
    raise exception 'No puedes modificar usuarios de este país' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' or new.role_id is distinct from old.role_id then
    select r.permissions into v_perms from public.roles r where r.id = new.role_id;
    if not kenex_meta.perms_subset(v_perms, app.scope_of(app.my_scope(), new.country)->'perms') then
      raise exception 'No puedes dar un rol con permisos que tú no tienes' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists trg_membership_guard on public.memberships;
create trigger trg_membership_guard before insert or update or delete on public.memberships
  for each row execute function kenex_meta.membership_guard();

-- memberships write policies: usuarios.* (the guard caps the role)
alter policy memberships_write_ins on public.memberships with check (
  (select app.is_platform_admin()) or (country is not null and country = any ((select app.countries_can('usuarios', 'create'))::text[])));
alter policy memberships_write_upd on public.memberships using (
  (select app.is_platform_admin()) or (country is not null and country = any ((select app.countries_can('usuarios', 'edit'))::text[])))
  with check ((select app.is_platform_admin()) or (country is not null and country = any ((select app.countries_can('usuarios', 'edit'))::text[])));
alter policy memberships_write_del on public.memberships using (
  (select app.is_platform_admin()) or (country is not null and country = any ((select app.countries_can('usuarios', 'delete'))::text[])));

commit;
