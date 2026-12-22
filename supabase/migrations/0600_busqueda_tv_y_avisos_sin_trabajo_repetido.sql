-- 0600 · Search, the warehouse TV and the order notices stop hitting the API time limit (PEN-15859, 22-dic-2026).
-- The API stops a person at 8 s and the public TV at 3 s. Four causes, same results as before in all of them:
-- 1) search → messages: RLS functions are not leakproof, so the text index could not be used and the permission rule ran on
--    every message. Same way out as contacts and conversations (0495): ids from the index without RLS, RLS on what is shown.
-- 2) search → contacts: one OR over five conditions read every contact. Each condition now uses its own index, and the permissions go
--    before the cut (see below).
-- 3) order_is_yuca / office_pickup / warehouse_yuca (TV, Pedidos): as SQL functions called from one another they were planned
--    again for every order. In plpgsql the plan is kept.
-- 4) order notices: the messages of the last 24 h were counted again for each shipped order (4,692 times, 10 s of CPU every
--    2 minutes), which slowed down everything else.
-- Functions only: no table is locked.

begin;
set local lock_timeout = '5s';

-- 1) messages
create or replace function app.search_message_cands(p_country text, p_tsq tsquery, p_from timestamptz, p_to timestamptz)
returns table (id uuid, conversation_id uuid, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select m.id, m.conversation_id, m.created_at
    from public.messages m
   where app.es_tsv(m.body) @@ p_tsq
     and m.created_at >= p_from
     and (p_to is null or m.created_at < p_to)
     and (p_country is null or m.country = p_country)
$$;
revoke all on function app.search_message_cands(text, tsquery, timestamptz, timestamptz) from public, anon;
grant execute on function app.search_message_cands(text, tsquery, timestamptz, timestamptz) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.search(p_q text, p_filters jsonb DEFAULT '{}'::jsonb, p_limit integer DEFAULT 10)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  v_q        text := btrim(coalesce(p_q, ''));
  f          jsonb := coalesce(p_filters, '{}'::jsonb);
  v_lim      int := greatest(1, least(coalesce(p_limit, 10), 50));
  v_country  text := nullif(f ->> 'country', '');
  v_brand    text := nullif(f ->> 'brand', '');
  v_status   text := nullif(f ->> 'status', '');
  v_vertical text := nullif(f ->> 'vertical', '');
  v_channel  text := nullif(f ->> 'channel_kind', '');
  v_from     timestamptz := nullif(f ->> 'date_from', '')::timestamptz;
  v_to       timestamptz := nullif(f ->> 'date_to', '')::timestamptz;
  v_types    text[] := coalesce((select array_agg(x) from jsonb_array_elements_text(f -> 'types') x),
                                array['contacts','conversations','messages','products','orders']);
  v_norm     text;
  v_like     text;
  v_digits   text;
  v_phone    text;
  v_code     text;
  v_num      bigint;
  v_tsq      tsquery;
  v_prod_q   tsquery;
  v_contact_ids uuid[] := '{}';
  v_sku_products uuid[] := '{}';
  r_contacts jsonb := '[]';
  r_convs    jsonb := '[]';
  r_msgs     jsonb := '[]';
  r_products jsonb := '[]';
  r_orders   jsonb := '[]';
  v_order_refs text[] := '{}';
  v_order_convs uuid[] := '{}';
begin
  if char_length(v_q) < 2 then
    return jsonb_build_object('query', v_q, 'contacts', r_contacts, 'conversations', r_convs,
                              'messages', r_msgs, 'products', r_products, 'orders', r_orders);
  end if;

  v_norm   := app.norm_text(v_q);
  v_like   := '%' || replace(app.like_escape(v_norm), ' ', '%') || '%';
  v_digits := app.digits(v_q);
  v_code   := upper(regexp_replace(v_q, '[\s#\-\.]', '', 'g'));
  v_tsq    := websearch_to_tsquery('public.es_unaccent'::regconfig, v_q);
  if v_q ~ '^[\s\d\+\-\(\)\.]+$' and length(v_digits) >= 6 then
    v_phone := ltrim(v_digits, '0');
    if length(v_phone) > 10 then v_phone := right(v_phone, 10); end if;   -- drop country code (58…)
  end if;
  if v_q ~ '^#?\d{1,12}$' then v_num := ltrim(v_q, '#')::bigint; end if;

  -- orders (0495): Odoo S…/SCU…, Cashea, MRW guide (also the one read from the label photo), cédula, phone, name, e-mail
  if 'orders' = any (v_types) or 'conversations' = any (v_types) then
    r_orders := public.search_orders(v_q, coalesce(v_country, 'VE'), v_lim);
    select coalesce(array_agg(distinct upper(x)), '{}') into v_order_refs
      from jsonb_array_elements(r_orders) o, unnest(array[o->>'odoo_name', o->>'client_ref', o->>'cashea_order_id']) x where x is not null;
    if not ('orders' = any (v_types)) then r_orders := '[]'; end if;
  end if;
  -- conversations tied to the code typed or to the orders found (conversation_orders is small: one pass)
  if 'conversations' = any (v_types) then
    v_order_convs := app.conversations_by_refs(array_append(v_order_refs, v_code));
  end if;

  -- contacts
  if 'contacts' = any (v_types) or 'conversations' = any (v_types) then
    select coalesce(jsonb_agg(to_jsonb(x) - 'score' order by x.score desc, x.last_message_at desc nulls last), '[]'),
           coalesce(array_agg(x.id), '{}')
      into r_contacts, v_contact_ids
      from (
        select h.id, h.country, h.name, h.phone_e164, h.email,
               (select max(cv.last_message_at) from public.conversations cv where cv.contact_id = h.id) as last_message_at,
               h.score
          from (
            -- 0495/0600: matches (name, e-mail, phone, WhatsApp number of the identity, cédula) without RLS; RLS on these, best first
            select k.id, k.country, k.name, k.phone_e164, k.email, m.score
              from (select * from app.search_contact_matches(v_country, v_q, v_norm, v_phone, v_like, v_digits)
                     order by score desc, created_at desc) m
              join public.contacts k on k.id = m.id
             order by m.score desc, m.created_at desc
             limit v_lim) h) x;
    if not ('contacts' = any (v_types)) then r_contacts := '[]'; end if;
  end if;

  -- conversations: readable number, order code, contact match, summary text
  if 'conversations' = any (v_types) then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.last_message_at desc nulls last), '[]') into r_convs
      from (
        select c.id, c.number, c.country, c.brand, c.channel_kind, c.status, c.vertical, c.intent,
               c.assignee_user_id, c.last_message_at, c.order_refs, c.summary,
               k.name as contact_name, k.phone_e164 as contact_phone,
               case when c.number = v_num then 'number'
                    when c.order_refs @> array[v_code] then 'order_ref'
                    when c.id = any (v_order_convs) then 'order_ref'
                    when c.contact_id = any (v_contact_ids) then 'contact'
                    else 'summary' end as matched_by
          from public.conversations c
          join public.contacts k on k.id = c.contact_id
         where (v_country is null or c.country = v_country)
           and (v_brand is null or c.brand = v_brand)
           and (v_status is null or c.status = v_status)
           and (v_vertical is null or c.vertical = v_vertical)
           and (v_channel is null or c.channel_kind = v_channel)
           and (v_from is null or c.last_message_at >= v_from)
           and (v_to is null or c.last_message_at < v_to)
           and c.id = any (app.search_conv_cands(v_country, v_num, v_code, v_tsq, v_contact_ids, v_order_convs))
         order by c.last_message_at desc nulls last
         limit v_lim) x;
  end if;

  -- messages (full text, accent-insensitive, all words)
  if 'messages' = any (v_types) and numnode(v_tsq) > 0 and v_phone is null then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]') into r_msgs
      from (
        select m.id, m.conversation_id, h.number as conversation_number, m.country, m.created_at,
               m.direction, m.author_type, m.kind, m.is_private,
               ts_headline('public.es_unaccent'::regconfig, m.body, v_tsq,
                           'StartSel=[[, StopSel=]], MaxWords=20, MinWords=8, MaxFragments=1') as snippet
          from (
            -- 0600: matches come from the text index without RLS (ids only); RLS on their conversations and on the final rows
            select k.id, k.created_at, c.number
              -- sorted before the join: the permissions run newest first and stop at v_lim
              from (select * from app.search_message_cands(v_country, v_tsq, coalesce(v_from, now() - interval '180 days'), v_to)
                     order by created_at desc) k
              join public.conversations c on c.id = k.conversation_id
             where (v_brand is null or c.brand = v_brand)
               and (v_vertical is null or c.vertical = v_vertical)
               and (v_channel is null or c.channel_kind = v_channel)
             order by k.created_at desc
             limit v_lim) h
          join public.messages m on m.id = h.id and m.created_at = h.created_at) x;
  end if;

  -- products (catalog mirror): any word, model codes with or without separators, exact SKU
  if 'products' = any (v_types) and v_phone is null then
    v_prod_q := app.es_or_query(v_q);
    if regexp_replace(v_q, '[^A-Za-z0-9]', '', 'g') <> '' then
      v_prod_q := case when v_prod_q is null then to_tsquery('simple'::regconfig, lower(regexp_replace(v_q, '[^A-Za-z0-9]', '', 'g')))
                       else v_prod_q || to_tsquery('simple'::regconfig, lower(regexp_replace(v_q, '[^A-Za-z0-9]', '', 'g'))) end;
    end if;
    select coalesce(array_agg(distinct v.product_id), '{}') into v_sku_products
      from public.catalog_variants v where upper(v.sku) = v_code;
    select coalesce(jsonb_agg(to_jsonb(x) - 'rank' order by x.rank desc), '[]') into r_products
      from (
        select p.id, p.country, p.brand, p.title, p.handle, p.url, p.image_url, p.vendor, p.family_code, p.status,
               (case when p.id = any (v_sku_products) then 10 else 0 end
                + coalesce(ts_rank_cd(p.search_tsv, v_prod_q, 32), 0)
                + 0.3 * extensions.word_similarity(v_norm, app.norm_text(p.title)))::real as rank
          from public.catalog_products p
         where (v_country is null or p.country = v_country)
           and (v_brand is null or p.brand = v_brand)
           and (   p.id = any (v_sku_products)
                or (v_prod_q is not null and p.search_tsv @@ v_prod_q)
                or app.norm_text(p.title) like v_like)
         order by rank desc
         limit v_lim) x;
  end if;

  return jsonb_build_object('query', v_q, 'contacts', r_contacts, 'conversations', r_convs,
                            'messages', r_msgs, 'products', r_products, 'orders', r_orders);
end $function$;

-- 2) contacts, best match first. The old list was cut at 300 before the permissions: with a common name («maria») an advisor
-- could lose their own customers. Now search walks this list with RLS and stops when it has enough.
create or replace function app.search_contact_matches(p_country text, p_q text, p_norm text, p_phone text, p_like text, p_digits text)
returns table (id uuid, score real, created_at timestamptz) language sql stable security definer set search_path = '' as $$
  select k.id,
         (case when p_phone is not null and k.phone_digits like '%' || p_phone then 1.0
               when k.email is not null and lower(k.email) = lower(p_q) then 1.0
               else coalesce(extensions.word_similarity(p_norm, app.norm_text(k.name)), 0) end)::real as score,
         k.created_at
    from public.contacts k
   where k.merged_into is null
     and (p_country is null or k.country = p_country)
     and k.id in (
       select a.id from public.contacts a where p_phone is not null and a.phone_digits like '%' || p_phone || '%'
       union all
       select i.contact_id from public.contact_identities i where p_phone is not null and i.external_id like '%' || p_phone
       union all
       select b.id from public.contacts b where p_phone is null and app.norm_text(b.name) like p_like
       union all
       select e.id from public.contacts e
        where p_phone is null and char_length(p_q) >= 3 and lower(e.email) like '%' || app.like_escape(lower(p_q)) || '%'
       union all
       select d.id from public.contacts d
        where length(p_digits) between 6 and 9 and p_q ~ '^[VvEeJjGgPp]?[\s\-\.]?[\d\.]{6,11}$'
          and d.doc_number in ('V' || p_digits, 'E' || p_digits, upper(left(btrim(p_q), 1)) || p_digits))
   order by score desc, k.created_at desc
   limit 1000
$$;
revoke all on function app.search_contact_matches(text, text, text, text, text, text) from public, anon;
grant execute on function app.search_contact_matches(text, text, text, text, text, text) to authenticated, service_role;
drop function app.search_contact_cands(text, text, text, text, text);

-- 3) rules of Pedidos and TV: same conditions, cheapest first
CREATE OR REPLACE FUNCTION public.order_is_yuca(q order_queue)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
begin
  return coalesce((
    -- 0592 (PEN-15843): only orders confirmed in Odoo; a quotation reserves nothing, so it cannot be short of stock
    (q.stage in ('preparing', 'confirmed') or (q.stage = 'draft' and q.odoo_state = 'sale'))
    and (
      coalesce(q.stock_blocked, false)
      or (
        q.stock_blocked is null
        and q.odoo_delivery in ('pending', 'partial')
        and q.odoo_id is not null
        and exists (
          select 1
            from public.order_queue_lines ql,
                 jsonb_array_elements(ql.lines) e
            join public.product_stock ps on ps.name = e->>'p'
           where ql.odoo_id = q.odoo_id
             and coalesce(e->>'p', '') !~* '(delivery|env[ií]o|flete|despacho|^impresi[oó]n$)'
             and coalesce(ps.ptype, 'product') <> 'service'
             and ps.on_hand is not null
             and ps.on_hand < coalesce((e->>'q')::numeric, 0)
        )
      )
    )
  ), false);
end $function$;

CREATE OR REPLACE FUNCTION public.order_is_office_pickup(q order_queue)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
begin
  return q.stage = 'confirmed'
     and q.stage_since >= now() - interval '7 days'
     and lower(trim(coalesce(q.agency, ''))) = 'entrega en oficina'
     and not public.order_is_yuca(q);
end $function$;

CREATE OR REPLACE FUNCTION public.order_is_warehouse_yuca(q order_queue)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
begin
  return q.stage in ('preparing', 'confirmed')
     and q.stage_since >= now() - interval '7 days'
     and q.stage_since < now() - interval '24 hours'
     and not public.order_is_yuca(q)
     and not public.order_is_office_pickup(q);
end $function$;

-- 4) order notices
CREATE OR REPLACE FUNCTION public.motor_order_notify_candidates(p_limit integer DEFAULT 30, p_dry boolean DEFAULT false)
 RETURNS SETOF jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  -- 0600: the messages sent in the last 24 h are counted once per country, not once per order
  with cfg as materialized (
    select s.*, (select count(*) from public.order_notifications x where x.country = s.country and x.sent_at > now() - interval '24 hours') as sent_24h
      from public.order_notify_settings s
     where s.enabled or p_dry)
  select jsonb_build_object(
           'key', q.key, 'country', q.country, 'brand', q.brand, 'odoo_id', q.odoo_id, 'odoo_name', q.odoo_name, 'channel', q.channel,
           'cashea_order_id', q.cashea_order_id, 'client_ref', q.client_ref, 'dispatch_id', q.dispatch_id, 'label_at', q.label_at,
           'phone_e164', q.phone_e164, 'customer_name', q.customer_name, 'agency', q.agency, 'tracking_code', q.tracking_code,
           'template_id', s.templates->>q.brand, 'attempts', coalesce(n.attempts, 0), 'first_try_at', n.created_at)
    from public.order_queue q
    join cfg s on s.country = q.country
    left join public.order_notifications n on n.order_key = q.key
   where q.stage = 'shipped' and q.label_at is not null and q.dispatch_id is not null
     and q.stage_since >= case when p_dry then now() - interval '24 hours' else s.start_at end
     and upper(btrim(coalesce(q.agency, ''))) = any (select upper(x) from unnest(s.agencies) x)
     and s.templates ? coalesce(q.brand, '')
     and (n.order_key is null or (n.status = 'pending' and coalesce(n.next_attempt_at, now()) <= now()))
     and (p_dry or s.sent_24h < s.daily_cap)
   order by q.stage_since
   limit greatest(1, least(coalesce(p_limit, 30), 200))
$function$;

CREATE OR REPLACE FUNCTION public.motor_order_received_candidates(p_limit integer DEFAULT 30, p_dry boolean DEFAULT false)
 RETURNS SETOF jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  -- 0600: the messages sent in the last 24 h are counted once per country, not once per order
  with cfg as materialized (
    select s.*, (select count(*) from public.order_notifications x
                  where x.country = s.country and x.kind = 'order_received' and x.sent_at > now() - interval '24 hours') as sent_24h
      from public.order_notify_settings s
     where s.received_enabled or p_dry),
  base as (
    select q.*, co.delivery_type,
           case when q.channel in ('shopify', 'cashea_web') then 'web'
                when co.delivery_type = 'SHIPMENT' then 'envio'
                else 'retiro' end as variant,
           coalesce(q.cashea_order_id::text, q.client_ref, q.odoo_name, q.key) as order_no
      from public.order_queue q
      join cfg s on s.country = q.country
      left join public.cashea_orders co on co.order_id = q.cashea_order_id and co.brand = q.brand
     where q.ordered_at >= s.received_start_at
       and q.channel in ('cashea_app', 'cashea_link', 'cashea_web', 'shopify')
       and q.stage not in ('cancelled', 'shipped')
       and q.brand in ('cubitt', 'casio')
       -- 0564: Odoo trae el teléfono unos minutos después del pedido: se espera hasta 6 h antes de omitirlo
       and (q.phone_e164 is not null or q.ordered_at < now() - interval '6 hours')),
  one as (
    -- 0564: el espejo de Cashea (c:) y Odoo (o:) son el mismo pedido: uno solo, el que tiene teléfono y, si no, el de Odoo
    select distinct on (b.country, b.order_no) b.*
      from base b
     order by b.country, b.order_no, (b.phone_e164 is null), (b.key like 'o:%') desc, b.ordered_at)
  select jsonb_build_object(
           'key', 'rcv:' || b.key, 'order_key', b.key, 'country', b.country, 'brand', b.brand, 'odoo_id', b.odoo_id, 'odoo_name', b.odoo_name,
           'channel', b.channel, 'cashea_order_id', b.cashea_order_id, 'client_ref', b.client_ref, 'phone_e164', b.phone_e164,
           'customer_name', b.customer_name, 'variant', b.variant, 'delivery_type', b.delivery_type, 'ordered_at', b.ordered_at,
           'template_id', s.received_templates->b.brand->>b.variant, 'attempts', coalesce(n.attempts, 0))
    from one b
    join cfg s on s.country = b.country
    left join public.order_notifications n on n.order_key = 'rcv:' || b.key
   where s.received_templates->b.brand ? b.variant
     and (n.order_key is null or (n.status = 'pending' and coalesce(n.next_attempt_at, now()) <= now()))
     -- 0564: la otra copia del mismo pedido ya tiene su aviso (enviado, en curso o fallido)
     and not exists (select 1 from public.order_notifications x
                      where x.kind = 'order_received' and x.country = b.country and x.order_number = b.order_no
                        and x.order_key <> 'rcv:' || b.key and x.status <> 'skipped')
     -- already has a conversation: linked to the order, or the same phone wrote/was written in that brand since the day before
     and not exists (select 1 from public.conversation_orders o
                      where upper(o.ref) in (upper(coalesce(b.odoo_name, '-')), upper(coalesce(b.client_ref, '-')), coalesce(b.cashea_order_id::text, '-')))
     and not exists (select 1 from public.contacts ct join public.conversations c on c.contact_id = ct.id
                      where b.phone_e164 is not null and ct.phone_e164 = b.phone_e164 and ct.country = b.country and c.brand = b.brand
                        and coalesce(c.last_message_at, c.created_at) >= b.ordered_at - interval '1 day')
     and (p_dry or s.sent_24h < s.daily_cap)
   order by b.ordered_at
   limit greatest(1, least(coalesce(p_limit, 30), 200))
$function$;

commit;
