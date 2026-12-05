-- 0001 · Extensions, schemas, Spanish accent-insensitive search config, generic helpers.

create extension if not exists pg_trgm  with schema extensions;
create extension if not exists unaccent with schema extensions;
create extension if not exists pg_cron  with schema pg_catalog;
create extension if not exists pg_net   with schema extensions;
create extension if not exists pgmq;          -- lives in its own schema "pgmq"
-- vector: intentionally NOT enabled yet (PLAN §3.3, v2).

create schema if not exists app;          -- RLS helper functions (contract §4) and text helpers
create schema if not exists kenex_meta;   -- internal control (migrations, partitions, shared logic)
create schema if not exists kenex_part;   -- monthly partitions (not exposed through PostgREST)

grant usage on schema app to authenticated, service_role;
grant usage on schema kenex_meta to service_role;
revoke all on schema kenex_part from public;

-- Migration ledger (scripts/migrate.py also creates it before applying anything).
create table if not exists kenex_meta.applied_migrations (
  filename   text primary key,
  checksum   text not null,
  applied_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Spanish full-text search without accents: public.es_unaccent
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_ts_config c join pg_namespace n on n.oid = c.cfgnamespace
                 where n.nspname = 'public' and c.cfgname = 'es_unaccent') then
    create text search configuration public.es_unaccent (copy = pg_catalog.spanish);
    alter text search configuration public.es_unaccent
      alter mapping for hword, hword_part, word with extensions.unaccent, spanish_stem;
  end if;
end $$;

-- Immutable unaccent wrapper (usable in index expressions).
create or replace function app.unaccent_i(p text)
returns text
language sql immutable strict parallel safe
set search_path = ''
as $$ select extensions.unaccent('extensions.unaccent'::regdictionary, p) $$;

-- lower + unaccent + collapse whitespace. Used for trigram indexes on names/titles.
create or replace function app.norm_text(p text)
returns text
language sql immutable strict parallel safe
set search_path = ''
as $$ select btrim(regexp_replace(lower(app.unaccent_i(p)), '\s+', ' ', 'g')) $$;

-- Digits only (phones, codes).
create or replace function app.digits(p text)
returns text
language sql immutable strict parallel safe
set search_path = ''
as $$ select regexp_replace(p, '\D', '', 'g') $$;

-- Normalizes a Venezuelan-or-international phone typed by a human to E.164 when possible.
--   '0424-612.39.69' -> '+584246123969' ; '4246123969' -> '+584246123969' (default country code 58)
--   '+58 424 6123969' -> '+584246123969' ; '+1 809 555 1234' -> '+18095551234'
create or replace function app.phone_e164(p text, p_default_cc text default '58')
returns text
language plpgsql immutable parallel safe
set search_path = ''
as $$
declare d text;
begin
  if p is null then return null; end if;
  d := regexp_replace(p, '\D', '', 'g');
  if d = '' then return null; end if;
  if btrim(p) like '+%' then return '+' || d; end if;
  if d like '00%' then return '+' || substr(d, 3); end if;
  if d like '0%' and length(d) = 11 then return '+' || p_default_cc || substr(d, 2); end if;
  if length(d) = 10 and p_default_cc = '58' and d like '4%' then return '+58' || d; end if;
  if d like p_default_cc || '%' and length(d) >= 11 then return '+' || d; end if;
  return '+' || d;
end $$;

-- Accent-insensitive Spanish tsvector / OR-tsquery helpers.
create or replace function app.es_tsv(p text)
returns tsvector
language sql immutable parallel safe
set search_path = ''
as $$ select to_tsvector('public.es_unaccent'::regconfig, coalesce(p, '')) $$;

-- "cuánto cuesta la garantía" -> 'cuant' | 'cuest' | 'garant' (any word matches; rank orders).
create or replace function app.es_or_query(p text)
returns tsquery
language plpgsql immutable parallel safe
set search_path = ''
as $$
declare q text;
begin
  q := plainto_tsquery('public.es_unaccent'::regconfig, coalesce(p, ''))::text;
  if q is null or q = '' then return null; end if;
  return to_tsquery('public.es_unaccent'::regconfig, replace(q, ' & ', ' | '));
end $$;

-- Generic updated_at trigger.
create or replace function kenex_meta.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end $$;

revoke all on all functions in schema app from public, anon;
grant execute on all functions in schema app to authenticated, service_role;
