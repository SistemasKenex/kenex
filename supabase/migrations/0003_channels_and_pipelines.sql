-- 0003 · Channels (accounts, inboxes, chat links) and pipelines / stages (contract §3 "Canales", "Etapas").

create table if not exists public.channel_accounts (
  id                uuid primary key default gen_random_uuid(),
  country           text not null references public.countries(code),
  brand             text references public.brands(code),
  kind              text not null check (kind in ('whatsapp','instagram','webchat')),
  name              text not null,
  external_id       text,                 -- phone_number_id | ig_user_id | null (webchat)
  waba_id           text,
  config            jsonb not null default '{}'::jsonb,
  token_secret_name text,                 -- NAME of the Edge Function secret / Vault entry, never the token
  status            text not null default 'pending_setup'
                    check (status in ('active','pending_setup','disabled','error')),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create unique index if not exists channel_accounts_kind_external_uq
  on public.channel_accounts (kind, external_id) where external_id is not null;
create index if not exists channel_accounts_country_idx on public.channel_accounts (country, brand, kind);

create table if not exists public.pipelines (
  id         uuid primary key default gen_random_uuid(),
  country    text not null references public.countries(code),
  vertical   text not null check (vertical in ('ventas','pedidos','garantias','info')),
  name       text not null,
  version    int not null default 1,
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (country, vertical)
);

create table if not exists public.pipeline_stages (
  id          uuid primary key default gen_random_uuid(),
  pipeline_id uuid not null references public.pipelines(id) on delete cascade,
  position    int not null,
  key         text not null check (key ~ '^[a-z][a-z0-9_]*$'),  -- stable, used by AI and rules
  name        text not null,                                    -- editable label (admin/supervisor)
  kind        text not null default 'open' check (kind in ('open','won','lost','closed')),
  color       text,
  sla_minutes int check (sla_minutes > 0),
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (pipeline_id, key)
);
create index if not exists pipeline_stages_pipeline_pos_idx on public.pipeline_stages (pipeline_id, position);

create table if not exists public.inboxes (
  id                 uuid primary key default gen_random_uuid(),
  country            text not null references public.countries(code),
  brand              text references public.brands(code),
  channel_account_id uuid not null references public.channel_accounts(id),
  name               text not null,
  ai_mode            text not null default 'auto' check (ai_mode in ('off','shadow','auto')),
  debounce_ms        int not null default 8000 check (debounce_ms between 0 and 120000),
  queue_id           uuid references public.queues(id),   -- default queue when no better match
  active             boolean not null default true,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists inboxes_channel_account_idx on public.inboxes (channel_account_id);
create index if not exists inboxes_country_idx on public.inboxes (country, brand);

create table if not exists public.chat_links (
  id           uuid primary key default gen_random_uuid(),
  inbox_id     uuid not null references public.inboxes(id),
  country      text not null references public.countries(code),
  brand        text references public.brands(code),
  slug         text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  title        text,
  welcome_text text,
  source       text,
  utm          jsonb not null default '{}'::jsonb,
  prechat      jsonb not null default '{}'::jsonb,
  active       boolean not null default true,
  created_by   uuid references public.profiles(id),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists chat_links_inbox_idx on public.chat_links (inbox_id);

do $$
declare t text;
begin
  foreach t in array array['channel_accounts','pipelines','pipeline_stages','inboxes','chat_links'] loop
    execute format('drop trigger if exists trg_%1$s_updated_at on public.%1$I', t);
    execute format('create trigger trg_%1$s_updated_at before update on public.%1$I
                    for each row execute function kenex_meta.set_updated_at()', t);
  end loop;
end $$;
