-- 0619 · Pedidos loads fast for every user, tab, sort and search (PEN-15905, 30-dic-2026).
-- Root causes fixed:
--   1. warehouse_requests_select called app.can_see_conversation(conversation_id) per row on its 3rd branch,
--      recomputing app.my_scope() and app.my_queue_ids() for every row of the other brand (~2 s mean, up to 8 s timeout
--      for single-brand users with almacen.create). Now uses (select app.my_scope()), (select auth.uid()),
--      (select app.my_queue_ids()) once per query, and app.can_see_conversation_with is plpgsql (cached plan).
--   2. app.norm_text, app.unaccent_i and public.order_is_unready_quote were LANGUAGE sql with SET search_path = '',
--      which Postgres cannot inline and therefore re-planned on every single row. Converted to plpgsql (cached plan).
--   3. orders_queue_page searches combined unindexed OR clauses (email, tracking, phone digits, vat, cashea_ref,
--      dispatch_labels) forcing a full scan of order_queue + 26k re-plans of app.norm_text (~1.8-2.0 s idle, 4-8 s peak),
--      plus product_search_codes called app.norm_text per catalog variant (~330 ms). Now uses 6 search indexes
--      (already created CONCURRENTLY in prod) via indexed UNION branches + GIN lookup on order_queue_lines for <= 40 SKUs.
--   4. orders_queue_summary evaluated service_only_orders() 3x, order_is_unready_quote() per row, and order_is_yuca()
--      up to 4x per active row (#3 DB CPU, 828 ms mean, 7.9 s max). Now materializes service_only_orders() once,
--      inlines unready_quote, and computes order_is_yuca() once per active row.
--   5. orders_queue_page now splits bounded active/stale tabs (index scan on order_queue_stage_idx) from search
--      (PK lookup on matched keys) and uses a set-based conversation hash join when sorting large tabs by Lead.

begin;
set local lock_timeout = '5s';

-- 1. Search indexes (created CONCURRENTLY beforehand in prod; IF NOT EXISTS keeps the migration idempotent)
create index if not exists order_queue_email_trgm
  on public.order_queue using gin (lower(email) extensions.gin_trgm_ops)
  where email is not null;

create index if not exists order_queue_cashea_ref_idx
  on public.order_queue (cashea_ref text_pattern_ops)
  where cashea_ref is not null;

create index if not exists order_queue_tracking_trgm
  on public.order_queue using gin (lower(tracking_code) extensions.gin_trgm_ops)
  where tracking_code is not null;

create index if not exists order_queue_phone_digits_trgm
  on public.order_queue using gin (regexp_replace(coalesce(phone, ''), '\D', '', 'g') extensions.gin_trgm_ops)
  where phone is not null;

create index if not exists order_queue_vat_digits_idx
  on public.order_queue (regexp_replace(coalesce(customer_vat, ''), '\D', '', 'g'))
  where customer_vat is not null;

create index if not exists dispatch_labels_tracking_idx
  on public.dispatch_labels (tracking_number)
  where tracking_number is not null;

-- 2. Convert hot per-row SQL functions with SET search_path = '' to plpgsql so Postgres caches their plan
create or replace function app.unaccent_i(p text)
returns text
language plpgsql
immutable parallel safe strict
set search_path = ''
as $$
begin
  return extensions.unaccent('extensions.unaccent'::regdictionary, p);
end $$;

create or replace function app.norm_text(p text)
returns text
language plpgsql
immutable parallel safe strict
set search_path = ''
as $$
begin
  return btrim(regexp_replace(lower(extensions.unaccent('extensions.unaccent'::regdictionary, p)), '\s+', ' ', 'g'));
end $$;

create or replace function public.order_is_unready_quote(q public.order_queue)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
begin
  return q.stage = 'draft'
     and q.odoo_state is distinct from 'sale'
     and nullif(trim(coalesce(q.wms_state, '')), '') is null;
end $$;

create or replace function app.can_see_conversation_with(
  p_scope jsonb,
  p_uid uuid,
  p_queues uuid[],
  p_conversation_id uuid
)
returns boolean
language plpgsql
stable security definer
set search_path = ''
as $$
declare
  v_ok boolean;
begin
  select app.conv_ok(p_scope, p_uid, p_queues, c.country, c.brand, c.vertical, c.labels, c.assignee_user_id, c.queue_id)
    into v_ok
    from public.conversations c
   where c.id = p_conversation_id;
  return coalesce(v_ok, false);
end $$;

revoke all on function app.can_see_conversation_with(jsonb, uuid, uuid[], uuid) from public, anon;
grant execute on function app.can_see_conversation_with(jsonb, uuid, uuid[], uuid) to authenticated, service_role;

-- 3. Fix warehouse_requests_select so my_scope() / auth.uid() / my_queue_ids() run once per query (InitPlan)
alter policy warehouse_requests_select on public.warehouse_requests using (
  (country = any ((select app.countries_can('almacen', 'view'))::text[])
    and (brand is null or array[country || ':*', country || ':' || brand] && (select app.brand_scope())::text[]))
  or created_by = (select auth.uid())
  or (conversation_id is not null
      and country = any ((select app.countries_can('almacen', 'create'))::text[])
      and app.can_see_conversation_with((select app.my_scope()), (select auth.uid()), (select app.my_queue_ids()), conversation_id)));

-- 4. Fast product search helpers (no per-row norm_text re-plan, GIN lookup for <= 40 SKUs)
create or replace function app.product_search_codes(p_q text)
returns text[]
language plpgsql
stable
set search_path = ''
as $$
declare
  v_q text := btrim(coalesce(p_q, ''));
  v_n text;
  v_pats text[];
  v_sku_pat text;
  v_res text[];
begin
  if length(v_q) < 3 then
    return null;
  end if;
  v_n := app.norm_text(v_q);
  if v_n !~ '[a-z0-9]' then
    return null;
  end if;
  v_sku_pat := app.like_escape(upper(v_q)) || '%';
  select array_agg('%' || w || '%')
    into v_pats
    from unnest(string_to_array(v_n, ' ')) w
   where w <> '';
  select array_agg(distinct v.sku)
    into v_res
    from public.catalog_variants v
    join public.catalog_products p on p.id = v.product_id
   where upper(v.sku) like v_sku_pat
      or lower(extensions.unaccent('extensions.unaccent'::regdictionary,
           p.title || ' ' || coalesce(nullif(v.title, 'Default Title'), ''))) like all (v_pats);
  return v_res;
end $$;

create or replace function app.product_search_orders(p_q text, p_codes text[])
returns integer[]
language plpgsql
stable
set search_path = ''
as $$
declare
  v_n int := coalesce(cardinality(p_codes), 0);
  v_res int[];
begin
  if v_n = 0 then
    return null;
  end if;
  if v_n <= 40 then
    select array_agg(distinct l.odoo_id)
      into v_res
      from unnest(p_codes) u(code)
      join public.order_queue_lines l
        on u.code is not null
       and l.lines @> jsonb_build_array(jsonb_build_object('p', u.code));
  else
    with items as materialized (
      select l.odoo_id, e->>'p' as code
        from public.order_queue_lines l, jsonb_array_elements(l.lines) e
    )
    select array_agg(distinct items.odoo_id)
      into v_res
      from items
      join unnest(p_codes) c(code) on c.code = items.code;
  end if;
  return v_res;
end $$;

create or replace function app.product_search_hit(p_q text, p_codes text[], p_code text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
begin
  return p_code = any (coalesce(p_codes, '{}'));
end $$;

-- Private helper: indexed UNION of all search branches for orders_queue_page
create or replace function app.orders_queue_match_keys(p_country text, p_q text, p_ids integer[])
returns text[]
language plpgsql
stable
set search_path = ''
as $$
declare
  qq text := nullif(trim(coalesce(p_q, '')), '');
  v_norm_q text;
  v_lower_q text;
  v_odoo_ref text;
  v_client_ref text;
  v_digits text;
  v_cashea_id bigint;
  v_keys text[];
begin
  if qq is null then
    return null;
  end if;
  v_norm_q := app.norm_text(qq);
  v_lower_q := lower(qq);
  v_odoo_ref := upper(replace(qq, ' ', ''));
  v_client_ref := upper(regexp_replace(qq, '[\s#-]', '', 'g'));
  v_digits := nullif(regexp_replace(qq, '\D', '', 'g'), '');
  if v_digits is not null and length(v_digits) >= 6 and left(v_digits, 1) <> '0'
     and (length(v_digits) < 19 or (length(v_digits) = 19 and v_digits <= '9223372036854775807')) then
    v_cashea_id := v_digits::bigint;
  end if;

  if v_digits is not null and length(v_digits) >= 6 then
    select array_agg(m.k)
      into v_keys
      from (
        select q.key as k from public.order_queue q
         where q.country = p_country and upper(q.odoo_name) = v_odoo_ref
        union
        select q.key from public.order_queue q
         where q.country = p_country and upper(q.client_ref) = v_client_ref
        union
        select q.key from public.order_queue q
         where q.country = p_country and app.norm_text(q.customer_name) like '%' || v_norm_q || '%'
        union
        select q.key from public.order_queue q
         where q.country = p_country and q.email is not null and lower(q.email) like '%' || v_lower_q || '%'
        union
        select q.key from public.order_queue q
         where q.country = p_country and p_ids is not null and q.odoo_id = any (p_ids)
        union
        select q.key from public.order_queue q
         where q.country = p_country and v_cashea_id is not null and q.cashea_order_id = v_cashea_id
        union
        select q.key from public.order_queue q
         where q.country = p_country and q.cashea_ref is not null and q.cashea_ref like v_digits || '%'
        union
        select q.key from public.order_queue q
         where q.country = p_country and q.phone is not null
           and regexp_replace(coalesce(q.phone, ''), '\D', '', 'g') like '%' || right(v_digits, 10)
        union
        select q.key from public.order_queue q
         where q.country = p_country and q.customer_vat is not null
           and regexp_replace(coalesce(q.customer_vat, ''), '\D', '', 'g') = v_digits
        union
        select q.key from public.order_queue q
         where q.country = p_country and q.tracking_code is not null
           and lower(q.tracking_code) like '%' || v_digits || '%'
        union
        select q.key
          from public.dispatch_labels dl
          join public.order_queue q on q.dispatch_id = dl.dispatch_id
         where q.country = p_country and dl.tracking_number is not null and dl.tracking_number = v_digits
      ) m;
  else
    select array_agg(m.k)
      into v_keys
      from (
        select q.key as k from public.order_queue q
         where q.country = p_country and upper(q.odoo_name) = v_odoo_ref
        union
        select q.key from public.order_queue q
         where q.country = p_country and upper(q.client_ref) = v_client_ref
        union
        select q.key from public.order_queue q
         where q.country = p_country and app.norm_text(q.customer_name) like '%' || v_norm_q || '%'
        union
        select q.key from public.order_queue q
         where q.country = p_country and q.email is not null and lower(q.email) like '%' || v_lower_q || '%'
        union
        select q.key from public.order_queue q
         where q.country = p_country and p_ids is not null and q.odoo_id = any (p_ids)
      ) m;
  end if;

  return v_keys;
end $$;

revoke all on function app.orders_queue_match_keys(text, text, integer[]) from public, anon, authenticated;

-- 5. Optimized orders_queue_summary: single materialized service_only_orders, inline unready_quote, single order_is_yuca per active row
create or replace function public.orders_queue_summary(
  p_country text default 'VE'::text,
  p_brand text default null::text,
  p_channel text default null::text
)
returns table(
  stage text,
  n bigint,
  oldest timestamp with time zone,
  over_48h bigint,
  last_24h bigint,
  cashea_delivered bigint
)
language plpgsql
stable security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_7d timestamptz := v_now - interval '7 days';
  v_72h timestamptz := v_now - interval '72 hours';
  v_48h timestamptz := v_now - interval '48 hours';
  v_24h timestamptz := v_now - interval '24 hours';
  v_today timestamptz := date_trunc('day', v_now at time zone 'America/Caracas') at time zone 'America/Caracas';
begin
  if not ((select app.is_platform_admin()) or (select app.can(p_country, 'pedidos', 'view'))) then
    raise exception 'sin permiso' using errcode = '42501';
  end if;

  return query
  with so as materialized (
    select odoo_id from app.service_only_orders()
  ),
  active as (
    select o.stage,
           o.stage_since,
           o.cashea_delivery,
           o.agency,
           public.order_is_yuca(o) as is_yuca,
           (o.stage = 'draft'
            and o.odoo_state is distinct from 'sale'
            and o.odoo_id is not null
            and app.order_draft_shortage(o) is not null) as is_draft_yuca
      from public.order_queue o
     where o.country = p_country
       and o.stage in ('missing','draft','confirmed','preparing')
       and o.stage_since >= v_7d
       and not (o.stage = 'draft' and o.odoo_state is distinct from 'sale' and nullif(trim(coalesce(o.wms_state, '')), '') is null)
       and (p_brand is null or o.brand = p_brand)
       and (p_channel is null or o.channel = p_channel)
       and not exists (select 1 from so where so.odoo_id = o.odoo_id)
  )
  select case
           when a.is_yuca then 'yucas'
           when a.is_draft_yuca then 'yucas_draft'
           when a.stage = 'confirmed' and lower(trim(coalesce(a.agency, ''))) = 'entrega en oficina' then 'office_pickup'
           when a.stage in ('preparing', 'confirmed') and a.stage_since < v_72h then 'yucas_almacen'
           else a.stage
         end as stage,
         count(*)::bigint as n,
         min(a.stage_since) as oldest,
         count(*) filter (where a.stage_since < v_48h)::bigint as over_48h,
         count(*) filter (where a.stage_since >= v_24h)::bigint as last_24h,
         count(*) filter (where a.cashea_delivery = 'DELIVERED')::bigint as cashea_delivered
    from active a
   group by 1
  union all
  select 'stale'::text,
         count(*)::bigint,
         min(o.stage_since),
         count(*)::bigint,
         0::bigint,
         count(*) filter (where o.cashea_delivery = 'DELIVERED')::bigint
    from public.order_queue o
   where o.country = p_country
     and o.stage in ('missing','draft','confirmed','preparing')
     and o.stage_since < v_7d
     and not (o.stage = 'draft' and o.odoo_state is distinct from 'sale' and nullif(trim(coalesce(o.wms_state, '')), '') is null)
     and (p_brand is null or o.brand = p_brand)
     and (p_channel is null or o.channel = p_channel)
     and not exists (select 1 from so where so.odoo_id = o.odoo_id)
  union all
  select 'shipped_today'::text,
         count(*)::bigint,
         min(o.stage_since),
         0::bigint,
         count(*)::bigint,
         0::bigint
    from public.order_queue o
   where o.country = p_country
     and o.stage = 'shipped'
     and o.stage_since >= v_today
     and (p_brand is null or o.brand = p_brand)
     and (p_channel is null or o.channel = p_channel)
     and not exists (select 1 from so where so.odoo_id = o.odoo_id);
end $$;

-- 6. Optimized orders_queue_page: indexed search keys, index-backed stage tabs, set-based sort=lead for large tabs
create or replace function public.orders_queue_page(
  p_country text default 'VE'::text,
  p_stage text default null::text,
  p_brand text default null::text,
  p_channel text default null::text,
  p_q text default null::text,
  p_sort text default null::text,
  p_dir text default 'asc'::text,
  p_offset integer default 0,
  p_limit integer default 100
)
returns table(
  key text,
  brand text,
  channel text,
  source text,
  odoo_id integer,
  odoo_name text,
  client_ref text,
  cashea_order_id bigint,
  customer_name text,
  customer_vat text,
  phone text,
  email text,
  amount numeric,
  currency text,
  ordered_at timestamp with time zone,
  odoo_state text,
  stage text,
  stage_since timestamp with time zone,
  dispatch_name text,
  tracking_status text,
  shipped boolean,
  paid boolean,
  agency text,
  tracking_code text,
  urgent boolean,
  delivery_address text,
  label_at timestamp with time zone,
  followups integer,
  shop_financial_status text,
  shop_gateways text[],
  conversation_id uuid,
  conversation_number bigint,
  conversation_status text,
  assignee_name text,
  synced_at timestamp with time zone,
  notice_status text,
  notice_at timestamp with time zone,
  notice_guide text,
  notice_conversation_id uuid,
  notice_replied boolean,
  stock_blocked boolean,
  stock_avail text,
  match_products text,
  total_count bigint,
  cashea_delivery text
)
language plpgsql
stable security definer
set search_path = ''
as $$
declare
  qq text := nullif(trim(coalesce(p_q, '')), '');
  v_codes text[];
  v_ids int[];
  v_match_keys text[];
  v_sort text := case when p_sort in ('order','customer','channel','stage','dispatch','amount','lead') then p_sort end;
  v_asc boolean := lower(coalesce(p_dir, 'asc')) <> 'desc';
  v_offset int := greatest(coalesce(p_offset, 0), 0);
  v_limit int := least(greatest(coalesce(p_limit, 100), 1), 20000);
  v_now timestamptz := now();
  v_7d timestamptz := v_now - interval '7 days';
  v_72h timestamptz := v_now - interval '72 hours';
  v_today timestamptz := date_trunc('day', v_now at time zone 'America/Caracas') at time zone 'America/Caracas';
  v_stages text[];
  v_since_min timestamptz;
  v_since_max timestamptz;
  v_page_keys text[];
  v_total bigint := 0;
begin
  if not ((select app.is_platform_admin()) or (select app.can(p_country, 'pedidos', 'view'))) then
    raise exception 'sin permiso' using errcode = '42501';
  end if;

  if qq is not null then
    v_codes := app.product_search_codes(qq);
    v_ids := app.product_search_orders(qq, v_codes);
    v_match_keys := app.orders_queue_match_keys(p_country, qq, v_ids);
    if v_match_keys is null or cardinality(v_match_keys) = 0 then
      return;
    end if;

    -- Branch 1: Search (PK lookup on v_match_keys)
    with so as materialized (
      select so0.odoo_id from app.service_only_orders() so0
    ),
    f as materialized (
      select q.*
        from public.order_queue q
       where q.key = any (v_match_keys)
         and q.country = p_country
         and (p_brand is null or q.brand = p_brand)
         and (p_channel is null or q.channel = p_channel)
         and not exists (select 1 from so where so.odoo_id = q.odoo_id)
         and (case
                when p_stage is null then
                  q.stage in ('missing','draft','confirmed','preparing')
                  and not (q.stage = 'draft' and q.odoo_state is distinct from 'sale' and nullif(trim(coalesce(q.wms_state, '')), '') is null)
                  and q.stage_since >= v_7d
                when p_stage = 'stale' then
                  q.stage in ('missing','draft','confirmed','preparing')
                  and not (q.stage = 'draft' and q.odoo_state is distinct from 'sale' and nullif(trim(coalesce(q.wms_state, '')), '') is null)
                  and q.stage_since < v_7d
                when p_stage = 'missing' then
                  q.stage = 'missing' and q.stage_since >= v_7d
                when p_stage = 'draft' then
                  q.stage = 'draft'
                  and not (q.odoo_state is distinct from 'sale' and nullif(trim(coalesce(q.wms_state, '')), '') is null)
                  and q.stage_since >= v_7d
                  and not public.order_is_yuca(q)
                  and (q.odoo_state = 'sale' or q.odoo_id is null or app.order_draft_shortage(q) is null)
                when p_stage = 'yucas_draft' then
                  q.stage = 'draft'
                  and q.odoo_state is distinct from 'sale'
                  and nullif(trim(coalesce(q.wms_state, '')), '') is not null
                  and q.odoo_id is not null
                  and q.stage_since >= v_7d
                  and app.order_draft_shortage(q) is not null
                when p_stage in ('confirmed','preparing') then
                  q.stage = p_stage
                  and q.stage_since >= v_72h
                  and not (q.stage = 'confirmed' and lower(trim(coalesce(q.agency, ''))) = 'entrega en oficina')
                  and not public.order_is_yuca(q)
                when p_stage = 'office_pickup' then
                  q.stage = 'confirmed'
                  and q.stage_since >= v_7d
                  and lower(trim(coalesce(q.agency, ''))) = 'entrega en oficina'
                  and not public.order_is_yuca(q)
                when p_stage = 'yucas' then
                  q.stage in ('draft','confirmed','preparing')
                  and not (q.stage = 'draft' and q.odoo_state is distinct from 'sale' and nullif(trim(coalesce(q.wms_state, '')), '') is null)
                  and q.stage_since >= v_7d
                  and public.order_is_yuca(q)
                when p_stage = 'yucas_almacen' then
                  q.stage in ('preparing','confirmed')
                  and q.stage_since >= v_7d
                  and q.stage_since < v_72h
                  and not (q.stage = 'confirmed' and lower(trim(coalesce(q.agency, ''))) = 'entrega en oficina')
                  and not public.order_is_yuca(q)
                when p_stage = 'all' then true
                when p_stage = 'shipped_today' then q.stage = 'shipped' and q.stage_since >= v_today
                when p_stage = 'notified' then exists (select 1 from public.order_notifications n where n.order_key = q.key and n.sent_at is not null)
                else q.stage = p_stage end)
    ),
    s as (
      select f.key, f.urgent, f.stage_since,
             nullif(trim(case v_sort
               when 'order' then coalesce(f.client_ref, f.odoo_name, 'Cashea ' || f.cashea_order_id)
               when 'customer' then f.customer_name
               when 'channel' then concat_ws(' ', case f.channel when 'cashea_app' then 'Cashea app' when 'cashea_web' then 'Cashea web'
                                                    when 'cashea_link' then 'Link de Cashea' when 'shopify' then 'Tienda web'
                                                    when 'whatsapp' then 'WhatsApp' when 'mercadolibre' then 'MercadoLibre'
                                                    when 'corporativo' then 'Corporativo' when 'otro' then 'Otro' else f.channel end, f.brand)
               when 'dispatch' then concat_ws(' ', f.agency, f.tracking_status, f.dispatch_name)
             end), '') as sk_text,
             (case v_sort
               when 'stage' then -extract(epoch from f.stage_since)
               when 'amount' then f.amount
               when 'lead' then (select cv.number from app.order_queue_conversation(f.country, f.odoo_id, f.odoo_name, f.client_ref, f.cashea_order_id, f.phone_e164) cv)
             end)::numeric as sk_num
        from f
    ),
    o as (
      select s.key, row_number() over () as rn
        from (
          select s0.key
            from s s0
           order by (v_sort is null and s0.urgent) desc,
                    case when v_asc then s0.sk_text end asc nulls last,
                    case when not v_asc then s0.sk_text end desc nulls last,
                    case when v_asc then s0.sk_num end asc nulls last,
                    case when not v_asc then s0.sk_num end desc nulls last,
                    s0.stage_since asc, s0.key
           offset v_offset
           limit v_limit
        ) s
    )
    select (select array_agg(o.key order by o.rn) from o),
           (select count(*) from f)
      into v_page_keys, v_total;

  elsif v_sort = 'lead' and p_stage in ('all', 'shipped', 'notified') then
    -- Branch 2: Large tabs sorted by Lead (set-based hash join instead of 20k+ per-row lookups)
    with so as materialized (
      select so0.odoo_id from app.service_only_orders() so0
    ),
    c_co as materialized (
      select co.odoo_order_id, upper(co.ref) as uref, c.number,
             coalesce(c.last_message_at, '-infinity'::timestamptz) as lm
        from public.conversation_orders co
        join public.conversations c on c.id = co.conversation_id
    ),
    c_odoo as (
      select distinct on (odoo_order_id) odoo_order_id, number, lm
        from c_co
       where odoo_order_id is not null
       order by odoo_order_id, lm desc
    ),
    c_ref as (
      select distinct on (uref) uref, number, lm
        from c_co
       order by uref, lm desc
    ),
    c_phone as (
      select distinct on (ct.phone_e164) ct.phone_e164, c.number,
             coalesce(c.last_message_at, '-infinity'::timestamptz) as lm
        from public.contacts ct
        join public.conversations c on c.contact_id = ct.id
       where ct.country = p_country and ct.phone_e164 is not null
       order by ct.phone_e164, c.last_message_at desc nulls last
    ),
    f as materialized (
      select q.key, q.odoo_id, q.odoo_name, q.client_ref, q.cashea_order_id, q.phone_e164, q.stage_since
        from public.order_queue q
       where q.country = p_country
         and (p_brand is null or q.brand = p_brand)
         and (p_channel is null or q.channel = p_channel)
         and not exists (select 1 from so where so.odoo_id = q.odoo_id)
         and (case
                when p_stage = 'all' then true
                when p_stage = 'shipped' then q.stage = 'shipped'
                when p_stage = 'notified' then exists (select 1 from public.order_notifications n where n.order_key = q.key and n.sent_at is not null)
              end)
    ),
    s as (
      select f.key, f.stage_since,
             case greatest(co1.lm, cr1.lm, cr2.lm, cr3.lm, cp.lm)
               when co1.lm then co1.number
               when cr1.lm then cr1.number
               when cr2.lm then cr2.number
               when cr3.lm then cr3.number
               when cp.lm  then cp.number
             end::numeric as sk_num
        from f
        left join c_odoo co1 on co1.odoo_order_id = f.odoo_id
        left join c_ref  cr1 on cr1.uref = upper(f.odoo_name)
        left join c_ref  cr2 on cr2.uref = upper(f.client_ref)
        left join c_ref  cr3 on cr3.uref = f.cashea_order_id::text
        left join c_phone cp on cp.phone_e164 = f.phone_e164
    ),
    o as (
      select s.key, row_number() over () as rn
        from (
          select s0.key
            from s s0
           order by case when v_asc then s0.sk_num end asc nulls last,
                    case when not v_asc then s0.sk_num end desc nulls last,
                    s0.stage_since asc, s0.key
           offset v_offset
           limit v_limit
        ) s
    )
    select (select array_agg(o.key order by o.rn) from o),
           (select count(*) from f)
      into v_page_keys, v_total;

  elsif p_stage is null or p_stage in ('stale','missing','draft','yucas_draft','confirmed','preparing','office_pickup','yucas','yucas_almacen','shipped_today') then
    -- Branch 3: Bounded active/stale/today tabs (uses order_queue_stage_idx on country, stage, stage_since)
    v_stages := case
      when p_stage is null or p_stage = 'stale' then array['missing','draft','confirmed','preparing']
      when p_stage in ('missing','draft','confirmed','preparing') then array[p_stage]
      when p_stage = 'yucas_draft' then array['draft']
      when p_stage = 'office_pickup' then array['confirmed']
      when p_stage = 'yucas' then array['draft','confirmed','preparing']
      when p_stage = 'yucas_almacen' then array['preparing','confirmed']
      when p_stage = 'shipped_today' then array['shipped']
    end;
    v_since_min := case
      when p_stage = 'stale' then '-infinity'::timestamptz
      when p_stage in ('confirmed','preparing') then v_72h
      when p_stage = 'shipped_today' then v_today
      else v_7d
    end;
    v_since_max := case
      when p_stage = 'stale' then v_7d
      when p_stage = 'yucas_almacen' then v_72h
      else 'infinity'::timestamptz
    end;

    with so as materialized (
      select so0.odoo_id from app.service_only_orders() so0
    ),
    f as materialized (
      select q.*
        from public.order_queue q
       where q.country = p_country
         and q.stage = any (v_stages)
         and q.stage_since >= v_since_min
         and q.stage_since < v_since_max
         and (p_brand is null or q.brand = p_brand)
         and (p_channel is null or q.channel = p_channel)
         and not exists (select 1 from so where so.odoo_id = q.odoo_id)
         and (case
                when p_stage is null or p_stage = 'stale' then
                  not (q.stage = 'draft' and q.odoo_state is distinct from 'sale' and nullif(trim(coalesce(q.wms_state, '')), '') is null)
                when p_stage in ('missing','shipped_today') then true
                when p_stage = 'draft' then
                  not (q.odoo_state is distinct from 'sale' and nullif(trim(coalesce(q.wms_state, '')), '') is null)
                  and not public.order_is_yuca(q)
                  and (q.odoo_state = 'sale' or q.odoo_id is null or app.order_draft_shortage(q) is null)
                when p_stage = 'yucas_draft' then
                  q.odoo_state is distinct from 'sale'
                  and nullif(trim(coalesce(q.wms_state, '')), '') is not null
                  and q.odoo_id is not null
                  and app.order_draft_shortage(q) is not null
                when p_stage in ('confirmed','preparing') then
                  not (q.stage = 'confirmed' and lower(trim(coalesce(q.agency, ''))) = 'entrega en oficina')
                  and not public.order_is_yuca(q)
                when p_stage = 'office_pickup' then
                  lower(trim(coalesce(q.agency, ''))) = 'entrega en oficina'
                  and not public.order_is_yuca(q)
                when p_stage = 'yucas' then
                  not (q.stage = 'draft' and q.odoo_state is distinct from 'sale' and nullif(trim(coalesce(q.wms_state, '')), '') is null)
                  and public.order_is_yuca(q)
                when p_stage = 'yucas_almacen' then
                  not (q.stage = 'confirmed' and lower(trim(coalesce(q.agency, ''))) = 'entrega en oficina')
                  and not public.order_is_yuca(q)
              end)
    ),
    s as (
      select f.key, f.urgent, f.stage_since,
             nullif(trim(case v_sort
               when 'order' then coalesce(f.client_ref, f.odoo_name, 'Cashea ' || f.cashea_order_id)
               when 'customer' then f.customer_name
               when 'channel' then concat_ws(' ', case f.channel when 'cashea_app' then 'Cashea app' when 'cashea_web' then 'Cashea web'
                                                    when 'cashea_link' then 'Link de Cashea' when 'shopify' then 'Tienda web'
                                                    when 'whatsapp' then 'WhatsApp' when 'mercadolibre' then 'MercadoLibre'
                                                    when 'corporativo' then 'Corporativo' when 'otro' then 'Otro' else f.channel end, f.brand)
               when 'dispatch' then concat_ws(' ', f.agency, f.tracking_status, f.dispatch_name)
             end), '') as sk_text,
             (case v_sort
               when 'stage' then -extract(epoch from f.stage_since)
               when 'amount' then f.amount
               when 'lead' then (select cv.number from app.order_queue_conversation(f.country, f.odoo_id, f.odoo_name, f.client_ref, f.cashea_order_id, f.phone_e164) cv)
             end)::numeric as sk_num
        from f
    ),
    o as (
      select s.key, row_number() over () as rn
        from (
          select s0.key
            from s s0
           order by (v_sort is null and s0.urgent) desc,
                    case when v_asc then s0.sk_text end asc nulls last,
                    case when not v_asc then s0.sk_text end desc nulls last,
                    case when v_asc then s0.sk_num end asc nulls last,
                    case when not v_asc then s0.sk_num end desc nulls last,
                    s0.stage_since asc, s0.key
           offset v_offset
           limit v_limit
        ) s
    )
    select (select array_agg(o.key order by o.rn) from o),
           (select count(*) from f)
      into v_page_keys, v_total;

  else
    -- Branch 4: Unbounded tabs (all, notified, shipped, cancelled, etc.)
    with so as materialized (
      select so0.odoo_id from app.service_only_orders() so0
    ),
    f as materialized (
      select q.*
        from public.order_queue q
       where q.country = p_country
         and (p_brand is null or q.brand = p_brand)
         and (p_channel is null or q.channel = p_channel)
         and not exists (select 1 from so where so.odoo_id = q.odoo_id)
         and (case
                when p_stage = 'all' then true
                when p_stage = 'notified' then exists (select 1 from public.order_notifications n where n.order_key = q.key and n.sent_at is not null)
                else q.stage = p_stage
              end)
    ),
    s as (
      select f.key, f.urgent, f.stage_since,
             nullif(trim(case v_sort
               when 'order' then coalesce(f.client_ref, f.odoo_name, 'Cashea ' || f.cashea_order_id)
               when 'customer' then f.customer_name
               when 'channel' then concat_ws(' ', case f.channel when 'cashea_app' then 'Cashea app' when 'cashea_web' then 'Cashea web'
                                                    when 'cashea_link' then 'Link de Cashea' when 'shopify' then 'Tienda web'
                                                    when 'whatsapp' then 'WhatsApp' when 'mercadolibre' then 'MercadoLibre'
                                                    when 'corporativo' then 'Corporativo' when 'otro' then 'Otro' else f.channel end, f.brand)
               when 'dispatch' then concat_ws(' ', f.agency, f.tracking_status, f.dispatch_name)
             end), '') as sk_text,
             (case v_sort
               when 'stage' then -extract(epoch from f.stage_since)
               when 'amount' then f.amount
               when 'lead' then (select cv.number from app.order_queue_conversation(f.country, f.odoo_id, f.odoo_name, f.client_ref, f.cashea_order_id, f.phone_e164) cv)
             end)::numeric as sk_num
        from f
    ),
    o as (
      select s.key, row_number() over () as rn
        from (
          select s0.key
            from s s0
           order by (v_sort is null and s0.urgent) desc,
                    case when v_asc then s0.sk_text end asc nulls last,
                    case when not v_asc then s0.sk_text end desc nulls last,
                    case when v_asc then s0.sk_num end asc nulls last,
                    case when not v_asc then s0.sk_num end desc nulls last,
                    s0.stage_since asc, s0.key
           offset v_offset
           limit v_limit
        ) s
    )
    select (select array_agg(o.key order by o.rn) from o),
           (select count(*) from f)
      into v_page_keys, v_total;
  end if;

  if v_page_keys is null or cardinality(v_page_keys) = 0 then
    return;
  end if;

  return query
  select o.key, o.brand, o.channel, o.source, o.odoo_id, o.odoo_name, o.client_ref, o.cashea_order_id,
         o.customer_name, o.customer_vat, o.phone, o.email, o.amount, o.currency, o.ordered_at,
         o.odoo_state, o.stage, o.stage_since, o.dispatch_name, o.tracking_status, o.shipped, o.paid,
         o.agency, o.tracking_code, o.urgent, o.delivery_address, o.label_at, o.followups,
         o.shop_financial_status, o.shop_gateways,
         cv.id, cv.number, cv.status, pr.full_name, o.synced_at,
         nt.status, coalesce(nt.sent_at, nt.created_at), nt.variables->>'3', nt.conversation_id, nt.replied_at is not null,
         y.is_yuca,
         case when y.is_yuca and o.stage = 'draft' and o.stock_avail is null then 'Stock insuficiente' else coalesce(y.shortage, o.stock_avail) end,
         case when o.odoo_id = any (v_ids) then (
           select string_agg(kenex_meta.product_label(e->>'p') || ' ×' || coalesce(e->>'q', '1'), ', ')
             from public.order_queue_lines l, jsonb_array_elements(l.lines) e
            where l.odoo_id = o.odoo_id and app.product_search_hit(p_q, v_codes, e->>'p')) end,
         v_total,
         o.cashea_delivery
    from unnest(v_page_keys) with ordinality as p(k, ord)
    join public.order_queue o on o.key = p.k
   cross join lateral (select public.order_is_yuca(o) as is_yuca, app.order_draft_shortage(o) as shortage) y
    left join lateral app.order_queue_conversation(o.country, o.odoo_id, o.odoo_name, o.client_ref, o.cashea_order_id, o.phone_e164) cv on true
    left join public.profiles pr on pr.id = cv.assignee_user_id
    left join public.order_notifications nt on nt.order_key = o.key
   order by p.ord;
end $$;

commit;
