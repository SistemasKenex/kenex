-- 0400 · Official BCV USD→Bs rate: storage helpers, "today's rate" RPC, incidents and daily cron.
--
-- Source and rules: docs/FX.md. Summary:
--   * Edge Function `fx-rates` (deployed with --no-verify-jwt, protected by header x-kenex-cron = FX_CRON_SECRET)
--     reads the BCV home page (fallback: DolarApi) and stores (country, source, rate, valid_on) where
--     valid_on = the "Fecha Valor" the BCV publishes (often a future business day).
--   * "Today's rate" = the row with the greatest valid_on <= today in the country's timezone
--     (America/Caracas for VE); on the same valid_on 'bcv' wins over 'fallback:*'.
--   * The cron secret lives in Vault (name kenex_fx_cron_secret), never in versioned SQL.
-- Idempotent: safe to re-run.

-- ── table additions ────────────────────────────────────────────────────────

-- The unique key already exists since 0005 (unique (country, source, valid_on)); create it only if missing.
do $$
begin
  if not exists (
    select 1
      from pg_index i
      join pg_class t on t.oid = i.indrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'public' and t.relname = 'fx_rates' and i.indisunique
       and (select array_agg(a.attname::text order by a.attname)
              from unnest(i.indkey) k join pg_attribute a on a.attrelid = t.oid and a.attnum = k)
           = array['country','source','valid_on']
  ) then
    create unique index fx_rates_country_source_valid_on_uidx on public.fx_rates (country, source, valid_on);
  end if;
end $$;

-- Last time a source confirmed this value (created_at = first time it was seen).
alter table public.fx_rates add column if not exists fetched_at timestamptz not null default now();

create index if not exists fx_rates_country_valid_on_idx on public.fx_rates (country, valid_on desc);

-- Read access for authenticated users with a membership in the country already exists (0010, fx_rates_select).

-- ── store (service role only) ──────────────────────────────────────────────

create or replace function public.fx_store_rate(p_country text, p_source text, p_rate numeric, p_valid_on date)
returns text
language plpgsql volatile security definer set search_path = '' as $$
declare v_old numeric;
begin
  if p_rate is null or p_rate <= 0 then
    raise exception 'fx_store_rate: invalid rate %', p_rate;
  end if;
  if p_source is null or p_source !~ '^(bcv|fallback:[a-z0-9_.-]+)$' then
    raise exception 'fx_store_rate: invalid source %', p_source;
  end if;
  if p_valid_on is null then
    raise exception 'fx_store_rate: valid_on is required';
  end if;

  insert into public.fx_rates (country, source, rate, valid_on, fetched_at)
  values (p_country, p_source, p_rate, p_valid_on, now())
  on conflict (country, source, valid_on) do nothing;
  if found then
    return 'inserted';
  end if;

  select rate into v_old from public.fx_rates
   where country = p_country and source = p_source and valid_on = p_valid_on
   for update;
  if v_old = p_rate then
    update public.fx_rates set fetched_at = now()
     where country = p_country and source = p_source and valid_on = p_valid_on;
    return 'unchanged';
  end if;
  update public.fx_rates set rate = p_rate, fetched_at = now()
   where country = p_country and source = p_source and valid_on = p_valid_on;
  return 'updated';
end $$;

-- ── incidents (service role only) ──────────────────────────────────────────
-- kinds: fx_source_fallback, fx_fetch_failed, fx_out_of_range, fx_source_mismatch.
-- One open incident per (country, kind) per 12 h: repeated cron runs bump detail.attempts instead of piling up.

create or replace function public.fx_incident(p_country text, p_kind text, p_severity text, p_detail jsonb)
returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare v_id uuid;
begin
  select id into v_id from public.incidents
   where country is not distinct from p_country and kind = p_kind and resolved_at is null
     and created_at > now() - interval '12 hours'
   order by created_at desc limit 1
   for update;
  if v_id is not null then
    update public.incidents
       set detail = detail || coalesce(p_detail, '{}'::jsonb)
                   || jsonb_build_object('attempts', coalesce((detail->>'attempts')::int, 1) + 1, 'last_seen', now()),
           severity = p_severity
     where id = v_id;
    return v_id;
  end if;
  insert into public.incidents (country, kind, severity, detail)
  values (p_country, p_kind, p_severity,
          coalesce(p_detail, '{}'::jsonb) || jsonb_build_object('attempts', 1, 'last_seen', now()))
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.fx_resolve_incidents(p_country text, p_kinds text[])
returns int
language plpgsql volatile security definer set search_path = '' as $$
declare n int;
begin
  update public.incidents set resolved_at = now()
   where country is not distinct from p_country and kind = any (p_kinds) and resolved_at is null;
  get diagnostics n = row_count;
  return n;
end $$;

-- ── today's rate (authenticated + service role) ────────────────────────────
-- Returns null when the country has no rate at all. When there is no row with valid_on <= today
-- (e.g. a brand-new country whose only row is a future fecha valor) it returns that future row with
-- is_future = true so prices never go blank; callers may show a warning.

create or replace function public.current_fx_rate(p_country text default 'VE')
returns jsonb
language sql stable security invoker set search_path = '' as $$
  with t as (
    select (now() at time zone coalesce(
              (select c.timezone from public.countries c where c.code = p_country), 'America/Caracas'))::date as today
  ),
  cur as (
    select f.* from public.fx_rates f, t
     where f.country = p_country and f.valid_on <= t.today
     order by f.valid_on desc, (f.source = 'bcv') desc, f.fetched_at desc
     limit 1
  ),
  nxt as (
    select f.* from public.fx_rates f, t
     where f.country = p_country and f.valid_on > t.today
     order by f.valid_on asc, (f.source = 'bcv') desc, f.fetched_at desc
     limit 1
  ),
  pick as (
    select cur.*, false as is_future from cur
    union all
    select nxt.*, true from nxt where not exists (select 1 from cur)
  )
  select jsonb_build_object(
           'country', p.country,
           'rate', p.rate,
           'valid_on', p.valid_on,
           'source', p.source,
           'fetched_at', p.fetched_at,
           'today', t.today,
           'days_old', t.today - p.valid_on,
           'is_future', p.is_future,
           'next', (select jsonb_build_object('rate', n.rate, 'valid_on', n.valid_on, 'source', n.source)
                      from nxt n where not p.is_future))
    from pick p, t
$$;

-- ── manual / cron trigger (service role and postgres only) ─────────────────

create or replace function public.fx_refresh(p_body jsonb default '{}'::jsonb, p_timeout_ms int default 60000)
returns bigint
language plpgsql volatile security definer set search_path = '' as $$
declare v_secret text;
begin
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'kenex_fx_cron_secret' limit 1;
  if v_secret is null then
    raise warning 'fx_refresh: vault secret kenex_fx_cron_secret missing';
    return null;
  end if;
  return net.http_post(
    url := 'https://pfmorgdfdalskqetysax.supabase.co/functions/v1/fx-rates',
    body := coalesce(p_body, '{}'::jsonb),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-kenex-cron', v_secret),
    timeout_milliseconds := p_timeout_ms);
end $$;

-- ── permissions ────────────────────────────────────────────────────────────

do $$
declare f text;
begin
  foreach f in array array[
    'fx_store_rate(text,text,numeric,date)',
    'fx_incident(text,text,text,jsonb)',
    'fx_resolve_incidents(text,text[])',
    'fx_refresh(jsonb,int)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

revoke all on function public.current_fx_rate(text) from public, anon;
grant execute on function public.current_fx_rate(text) to authenticated, service_role;

-- ── cron (UTC; Caracas = UTC-4 all year) ───────────────────────────────────
-- BCV publishes in the afternoon (4:20–5:30 p.m. Caracas seen in Nov–Dec 2026), usually with the next
-- business day as fecha valor (Friday → Monday).
-- Weekdays 08:00, 12:00, 17:00, 18:00, 19:00 Caracas = 12, 16, 21, 22, 23 UTC. Weekends 10:00 Caracas = 14 UTC.

select cron.unschedule(jobid) from cron.job where jobname in ('kenex-fx-weekdays', 'kenex-fx-weekend');
select cron.schedule('kenex-fx-weekdays', '0 12,16,21,22,23 * * 1-5', $$select public.fx_refresh()$$);
select cron.schedule('kenex-fx-weekend', '0 14 * * 0,6', $$select public.fx_refresh()$$);
