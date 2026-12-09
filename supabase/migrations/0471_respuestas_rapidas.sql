-- 0471 · Respuestas rápidas para asesores (Gabriel, 7-dic-2026, ESTADO §2 punto 10).
-- Textos guardados que el asesor inserta en el compositor del Inbox escribiendo «/atajo» o desde el botón.
-- Por país y marca (brand null = ambas marcas). Variables entre llaves: {nombre}, {nombre_completo}, {pedido},
-- {guia}, {asesor}, {marca}; las resuelve la pantalla al insertar (web/lib/quickReplies.ts).
-- Leen todos los miembros del país; crean, editan y borran admin y supervisor del país.

create table if not exists public.quick_replies (
  id          uuid primary key default gen_random_uuid(),
  country     text not null references public.countries(code),
  brand       text references public.brands(code),
  title       text not null check (char_length(btrim(title)) between 2 and 80),
  shortcut    text not null check (shortcut ~ '^[a-z0-9][a-z0-9_-]{1,29}$'),
  body        text not null check (char_length(btrim(body)) between 1 and 4000),
  active      boolean not null default true,
  uses        integer not null default 0,
  last_used_at timestamptz,
  created_by  uuid references public.profiles(id) on delete set null,
  updated_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
comment on table public.quick_replies is 'Respuestas rápidas del compositor del Inbox (0471). brand null = ambas marcas.';

-- one shortcut per country and brand scope
create unique index if not exists quick_replies_shortcut_uq on public.quick_replies (country, coalesce(brand, '*'), shortcut);
create index if not exists quick_replies_country_idx on public.quick_replies (country, active, uses desc);

drop trigger if exists trg_quick_replies_updated_at on public.quick_replies;
create trigger trg_quick_replies_updated_at before update on public.quick_replies
  for each row execute function kenex_meta.set_updated_at();

alter table public.quick_replies enable row level security;

drop policy if exists quick_replies_select on public.quick_replies;
create policy quick_replies_select on public.quick_replies for select to authenticated
  using (country = any ((select app.my_countries())::text[]));

drop policy if exists quick_replies_insert on public.quick_replies;
create policy quick_replies_insert on public.quick_replies for insert to authenticated
  with check ((select app.has_role(country, array['admin','supervisor'])));

drop policy if exists quick_replies_update on public.quick_replies;
create policy quick_replies_update on public.quick_replies for update to authenticated
  using ((select app.has_role(country, array['admin','supervisor'])))
  with check ((select app.has_role(country, array['admin','supervisor'])));

drop policy if exists quick_replies_delete on public.quick_replies;
create policy quick_replies_delete on public.quick_replies for delete to authenticated
  using ((select app.has_role(country, array['admin','supervisor'])));

revoke all on public.quick_replies from anon;
grant select, insert, update, delete on public.quick_replies to authenticated;

-- Any member who can see the reply marks it as used (ordering by most used); not a general update right.
create or replace function public.quick_reply_used(p_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.quick_replies set uses = uses + 1, last_used_at = now()
   where id = p_id and country = any (app.my_countries());
$$;
revoke all on function public.quick_reply_used(uuid) from public, anon;
grant execute on function public.quick_reply_used(uuid) to authenticated;

-- Starter set for Venezuela (both brands); the team edits them from «Respuestas rápidas».
insert into public.quick_replies (country, brand, title, shortcut, body) values
  ('VE', null, 'Saludo', 'hola', 'Hola {nombre}, te saluda {asesor} del equipo de {marca}. ¿En qué te puedo ayudar?'),
  ('VE', null, 'Revisando el pedido', 'reviso', 'Gracias por tu paciencia, {nombre}. Ya estoy revisando tu pedido {pedido} y en breve te confirmo.'),
  ('VE', null, 'Guía de envío', 'guia', '{nombre}, tu pedido {pedido} salió por MRW. Tu número de guía es {guia}.'),
  ('VE', null, 'Cierre', 'gracias', 'Fue un gusto atenderte, {nombre}. Si necesitas algo más, escríbenos por aquí.')
on conflict do nothing;
