-- 0005 · Knowledge base (versioned), commerce mirrors/connections, agent tables.

-- ---------------------------------------------------------------------------
-- Knowledge base
-- ---------------------------------------------------------------------------
create table if not exists public.kb_documents (
  id          uuid primary key default gen_random_uuid(),
  country     text references public.countries(code),      -- null = all countries
  brand       text references public.brands(code),         -- null = both brands
  vertical    text check (vertical in ('ventas','pedidos','garantias','info')),  -- null = general
  slug        text not null unique,
  title       text not null,
  description text,
  source_file text,
  source_kind text,
  status      text not null default 'draft' check (status in ('draft','published','archived')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  uuid references public.profiles(id)
);
create index if not exists kb_documents_scope_idx on public.kb_documents (country, brand, vertical) where status = 'published';

create table if not exists public.kb_sections (
  id          uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.kb_documents(id) on delete cascade,
  position    int not null default 0,
  heading     text,
  body_md     text not null default '',
  tags        text[] not null default '{}',
  audience    text not null default 'cliente' check (audience in ('cliente','interno')),
  status      text not null default 'draft' check (status in ('draft','published')),
  version     int not null default 1,
  verified_by uuid references public.profiles(id),
  verified_at timestamptz,
  search_tsv  tsvector,
  change_note text,                         -- added: note for the current version (archived with it)
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  uuid references public.profiles(id)
);
create index if not exists kb_sections_doc_idx on public.kb_sections (document_id, position);
create index if not exists kb_sections_tsv_gin on public.kb_sections using gin (search_tsv);
create index if not exists kb_sections_heading_trgm on public.kb_sections using gin (app.norm_text(heading) extensions.gin_trgm_ops);

create table if not exists public.kb_section_versions (
  id          uuid primary key default gen_random_uuid(),
  section_id  uuid not null references public.kb_sections(id) on delete cascade,
  version     int not null,
  heading     text,
  body_md     text,
  tags        text[],
  audience    text,
  status      text,
  edited_by   uuid references public.profiles(id),
  edited_at   timestamptz,
  change_note text,
  archived_at timestamptz not null default now(),
  unique (section_id, version)
);

create table if not exists public.kb_assets (
  id           uuid primary key default gen_random_uuid(),
  document_id  uuid not null references public.kb_documents(id) on delete cascade,
  section_id   uuid references public.kb_sections(id) on delete set null,
  kind         text not null check (kind in ('video','image','pdf')),
  title        text,
  storage_path text not null,               -- bucket "kb-assets"
  mime         text,
  bytes        bigint,
  send_caption text,
  created_at   timestamptz not null default now()
);
create index if not exists kb_assets_doc_idx on public.kb_assets (document_id);
create index if not exists kb_assets_section_idx on public.kb_assets (section_id);

-- ---------------------------------------------------------------------------
-- Commerce
-- ---------------------------------------------------------------------------
create table if not exists public.commerce_connections (
  id            uuid primary key default gen_random_uuid(),
  country       text not null references public.countries(code),
  brand         text references public.brands(code),
  kind          text not null check (kind in ('shopify','odoo')),
  name          text not null,
  base_url      text not null,
  config        jsonb not null default '{}'::jsonb,
  secret_prefix text not null,
  read_only     boolean not null default true check (read_only),
  status        text not null default 'active' check (status in ('active','pending_setup','disabled','error')),
  last_sync_at  timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (country, kind, base_url)
);

create table if not exists public.catalog_products (
  id               uuid primary key default gen_random_uuid(),
  connection_id    uuid not null references public.commerce_connections(id),
  country          text not null references public.countries(code),
  brand            text references public.brands(code),
  product_gid      text not null unique,
  handle           text,
  title            text not null,
  product_type     text,
  vendor           text,
  tags             text[] not null default '{}',
  status           text,
  url              text,
  description_text text,
  specs            jsonb not null default '{}'::jsonb,
  family_code      text,
  image_url        text,
  search_text      text,
  search_tsv       tsvector,
  updated_at       timestamptz not null default now()
);
create index if not exists catalog_products_scope_idx on public.catalog_products (country, brand, status);
create index if not exists catalog_products_tsv_gin on public.catalog_products using gin (search_tsv);
create index if not exists catalog_products_title_trgm on public.catalog_products using gin (app.norm_text(title) extensions.gin_trgm_ops);
create index if not exists catalog_products_family_idx on public.catalog_products (country, brand, family_code);
create index if not exists catalog_products_handle_idx on public.catalog_products (connection_id, handle);

create table if not exists public.catalog_variants (
  id             uuid primary key default gen_random_uuid(),
  product_id     uuid not null references public.catalog_products(id) on delete cascade,
  variant_gid    text not null unique,
  legacy_id      bigint,
  sku            text,
  title          text,
  options        jsonb not null default '{}'::jsonb,
  color_es       text,
  price_usd      numeric(12,2),
  compare_at_usd numeric(12,2),
  available      boolean not null default false,
  low_stock      boolean not null default false,
  image_url      text,
  updated_at     timestamptz not null default now()
);
create index if not exists catalog_variants_product_idx on public.catalog_variants (product_id);
create index if not exists catalog_variants_sku_idx on public.catalog_variants (upper(sku)) where sku is not null;
create index if not exists catalog_variants_legacy_idx on public.catalog_variants (legacy_id) where legacy_id is not null;

create table if not exists public.fx_rates (
  id         uuid primary key default gen_random_uuid(),
  country    text not null references public.countries(code),
  source     text not null,
  rate       numeric not null check (rate > 0),
  valid_on   date not null,
  created_at timestamptz not null default now(),
  unique (country, source, valid_on)
);

create table if not exists public.order_lookups (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid references public.conversations(id),
  country         text not null references public.countries(code),
  connection_id   uuid references public.commerce_connections(id),
  query           jsonb not null default '{}'::jsonb,
  identity_level  smallint not null default 0,
  found           boolean,
  created_at      timestamptz not null default now()
);
create index if not exists order_lookups_conv_idx on public.order_lookups (conversation_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Agent
-- ---------------------------------------------------------------------------
create table if not exists public.ai_profiles (
  id            uuid primary key default gen_random_uuid(),
  country       text not null references public.countries(code),
  brand         text references public.brands(code),
  version       int not null default 1,
  model         text not null default 'claude-haiku-5-5',
  system_prompt text,
  settings      jsonb not null default '{}'::jsonb,
  active        boolean not null default true,
  created_by    uuid references public.profiles(id),
  created_at    timestamptz not null default now(),
  unique (country, brand, version)
);
create index if not exists ai_profiles_active_idx on public.ai_profiles (country, brand, version desc) where active;

create table if not exists public.ai_runs (
  id                 uuid not null default gen_random_uuid(),
  conversation_id    uuid references public.conversations(id),
  country            text not null references public.countries(code),
  brand              text references public.brands(code),
  model              text,
  profile_version    int,
  vertical           text,
  intent             text,
  stage_key          text,
  tokens_in          int not null default 0,
  tokens_cache_read  int not null default 0,
  tokens_cache_write int not null default 0,
  tokens_out         int not null default 0,
  cost_usd           numeric(12,6) not null default 0,
  latency_ms         int,
  tools              jsonb,
  outcome            text check (outcome in ('answered','handoff','silent','blocked','error','shadow')),
  guard_flags        text[] not null default '{}',
  error              text,
  created_at         timestamptz not null default now(),
  primary key (id, created_at)
) partition by range (created_at);
create index if not exists ai_runs_conv_idx on public.ai_runs (conversation_id, created_at desc);
create index if not exists ai_runs_country_created_idx on public.ai_runs (country, created_at desc);
create index if not exists ai_runs_id_idx on public.ai_runs (id);

create table if not exists public.tool_calls (
  id              uuid not null default gen_random_uuid(),
  ai_run_id       uuid,
  conversation_id uuid references public.conversations(id),
  country         text not null references public.countries(code),
  tool            text not null,
  args            jsonb,
  ok              boolean,
  latency_ms      int,
  result_summary  text,
  created_at      timestamptz not null default now(),
  primary key (id, created_at)
) partition by range (created_at);
create index if not exists tool_calls_run_idx on public.tool_calls (ai_run_id);
create index if not exists tool_calls_conv_idx on public.tool_calls (conversation_id, created_at desc);
create index if not exists tool_calls_tool_idx on public.tool_calls (country, tool, created_at desc);

create table if not exists public.contact_memory (
  id         uuid primary key default gen_random_uuid(),
  contact_id uuid not null unique references public.contacts(id) on delete cascade,
  country    text not null references public.countries(code),
  facts      jsonb not null default '[]'::jsonb,
  summary    text,
  updated_at timestamptz not null default now()
);

create table if not exists public.learned_rules (
  id          uuid primary key default gen_random_uuid(),
  country     text not null references public.countries(code),
  brand       text references public.brands(code),
  vertical    text check (vertical in ('ventas','pedidos','garantias','info')),
  rule        text not null,
  evidence    jsonb not null default '[]'::jsonb,
  status      text not null default 'proposed' check (status in ('proposed','approved','rejected')),
  proposed_at timestamptz not null default now(),
  decided_by  uuid references public.profiles(id),
  decided_at  timestamptz,
  expires_at  timestamptz                   -- added: auditor expires rules not reconfirmed (PLAN §7.2)
);
create index if not exists learned_rules_scope_idx on public.learned_rules (country, brand, status);

create table if not exists public.incidents (
  id          uuid primary key default gen_random_uuid(),
  country     text references public.countries(code),
  kind        text not null,
  severity    text not null default 'warning' check (severity in ('info','warning','error','critical')),
  detail      jsonb not null default '{}'::jsonb,
  resolved_at timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists incidents_open_idx on public.incidents (country, created_at desc) where resolved_at is null;

create table if not exists public.audit_log (
  id         uuid primary key default gen_random_uuid(),
  actor_id   uuid,
  action     text not null,
  entity     text,
  entity_id  text,
  detail     jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists audit_log_entity_idx on public.audit_log (entity, entity_id, created_at desc);
create index if not exists audit_log_actor_idx on public.audit_log (actor_id, created_at desc);

do $$
declare t text;
begin
  foreach t in array array['kb_documents','kb_sections','commerce_connections','catalog_products','catalog_variants','contact_memory'] loop
    execute format('drop trigger if exists trg_%1$s_updated_at on public.%1$I', t);
    execute format('create trigger trg_%1$s_updated_at before update on public.%1$I
                    for each row execute function kenex_meta.set_updated_at()', t);
  end loop;
end $$;
