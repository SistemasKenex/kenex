-- 0002 · Configuration (countries, brands, settings) and users / routing (contract §3 "Configuración", "Usuarios y reparto").

create table if not exists public.countries (
  code              text primary key check (code ~ '^[A-Z]{2}$'),
  name              text not null,
  timezone          text not null,
  currency          text not null,
  locale            text not null,
  ai_enabled        boolean not null default true,
  marketing_enabled boolean not null default true,
  active            boolean not null default false,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create table if not exists public.brands (
  code       text primary key check (code ~ '^[a-z0-9_]+$'),
  name       text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.country_brands (
  country         text not null references public.countries(code),
  brand           text not null references public.brands(code),
  store_url       text,
  store_domain    text,
  whatsapp_public text,
  active          boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  primary key (country, brand)
);

create table if not exists public.settings (
  key        text primary key,
  value      jsonb not null default 'null'::jsonb,
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Users
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id                uuid primary key references auth.users(id) on delete cascade,
  full_name         text,
  email             text,
  avatar_url        text,
  is_platform_admin boolean not null default false,
  active            boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create table if not exists public.memberships (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references public.profiles(id) on delete cascade,
  country        text references public.countries(code),          -- null = all countries
  role           text not null check (role in ('admin','supervisor','agent','campaigns')),
  max_concurrent int  not null default 8 check (max_concurrent between 0 and 500),
  active         boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create unique index if not exists memberships_user_country_role_uq
  on public.memberships (user_id, coalesce(country, '*'), role);
create index if not exists memberships_country_role_idx on public.memberships (country, role) where active;

create table if not exists public.user_presence (
  user_id      uuid primary key references public.profiles(id) on delete cascade,
  status       text not null default 'offline' check (status in ('online','away','offline')),
  last_seen_at timestamptz not null default now()
);

create table if not exists public.queues (
  id                   uuid primary key default gen_random_uuid(),
  country              text not null references public.countries(code),
  name                 text not null,
  brand                text references public.brands(code),
  channel_kind         text check (channel_kind in ('whatsapp','instagram','webchat')),
  vertical             text check (vertical in ('ventas','pedidos','garantias','info')),
  sla_first_reply_min  int check (sla_first_reply_min > 0),
  active               boolean not null default true,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (country, name)
);

create table if not exists public.queue_members (
  id               uuid primary key default gen_random_uuid(),
  queue_id         uuid not null references public.queues(id) on delete cascade,
  user_id          uuid not null references public.profiles(id) on delete cascade,
  active           boolean not null default true,
  last_assigned_at timestamptz,
  created_at       timestamptz not null default now(),
  unique (queue_id, user_id)
);
create index if not exists queue_members_user_idx on public.queue_members (user_id) where active;

create table if not exists public.shifts (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles(id) on delete cascade,
  weekday    smallint not null check (weekday between 0 and 6),   -- 0 = Sunday (extract(dow))
  start_time time not null,
  end_time   time not null,                                        -- end < start = overnight shift
  created_at timestamptz not null default now(),
  check (start_time <> end_time)
);
create index if not exists shifts_user_idx on public.shifts (user_id, weekday);

create table if not exists public.absences (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles(id) on delete cascade,
  starts_at  timestamptz not null,
  ends_at    timestamptz not null,
  reason     text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);
create index if not exists absences_user_idx on public.absences (user_id, ends_at);

-- updated_at triggers
do $$
declare t text;
begin
  foreach t in array array['countries','country_brands','settings','profiles','memberships','queues'] loop
    execute format('drop trigger if exists trg_%1$s_updated_at on public.%1$I', t);
    execute format('create trigger trg_%1$s_updated_at before update on public.%1$I
                    for each row execute function kenex_meta.set_updated_at()', t);
  end loop;
end $$;

-- New auth user -> profile row (email + full_name from metadata).
create or replace function kenex_meta.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, new.email, coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name'))
  on conflict (id) do update set email = excluded.email;
  return new;
end $$;

drop trigger if exists on_auth_user_created_kenex on auth.users;
create trigger on_auth_user_created_kenex
  after insert on auth.users
  for each row execute function kenex_meta.handle_new_auth_user();
