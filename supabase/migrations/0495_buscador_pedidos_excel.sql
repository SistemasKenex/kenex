-- 0495 · Gabriel, 9-dic-2026: «verifica en la lupa del header que esté trayendo pedidos también y todo lo que se ha
-- adaptado el sistema, números de WhatsApp también»; «en pedidos permitir descargar en Excel por los distintos filtros».
--   · search(): grupo «orders» (search_orders), contactos por número de WhatsApp de la identidad y por cédula,
--     conversaciones por pedidos ligados (conversation_orders) y por los pedidos que encontró la búsqueda (guía, Cashea…).
--   · orders_queue: busca también el número MRW leído de la foto y admite hasta 20.000 filas (descarga a Excel, paginada de a 1.000 con orden estable por key).
begin;
-- Candidates without RLS, then search() reads only those rows through the caller's RLS. For advisors, RLS
-- (app.conv_ok / can_see_contact) evaluated row by row over every contact and conversation took 5-10 s.
create or replace function app.search_contact_cands(p_country text, p_q text, p_phone text, p_like text, p_digits text)
returns uuid[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(id), '{}') from (
    select k.id from public.contacts k
     where k.merged_into is null
       and (p_country is null or k.country = p_country)
       and (   (p_phone is not null and k.phone_digits like '%' || p_phone || '%')
            or (p_phone is null and app.norm_text(k.name) like p_like)
            or (p_phone is null and char_length(p_q) >= 3 and lower(k.email) like '%' || app.like_escape(lower(p_q)) || '%')
            or (p_phone is not null and k.id in (select i.contact_id from public.contact_identities i where i.external_id like '%' || p_phone))
            or (length(p_digits) between 6 and 9 and p_q ~ '^[VvEeJjGgPp]?[\s\-\.]?[\d\.]{6,11}$'
                and k.doc_number in ('V' || p_digits, 'E' || p_digits, upper(left(btrim(p_q), 1)) || p_digits)))
     limit 300) z
$$;
create or replace function app.search_conv_cands(p_country text, p_num bigint, p_code text, p_tsq tsquery, p_contacts uuid[], p_convs uuid[])
returns uuid[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(id), '{}') from (
    select c.id from public.conversations c
     where (p_country is null or c.country = p_country)
       and (   (p_num is not null and c.number = p_num)
            or c.order_refs @> array[p_code]
            or c.id = any (p_convs)
            or c.contact_id = any (p_contacts)
            or (numnode(p_tsq) > 0 and app.es_tsv(c.summary) @@ p_tsq))
     order by c.last_message_at desc nulls last
     limit 300) z
$$;
revoke all on function app.search_contact_cands(text, text, text, text, text) from public, anon;
revoke all on function app.search_conv_cands(text, bigint, text, tsquery, uuid[], uuid[]) from public, anon;
grant execute on function app.search_contact_cands(text, text, text, text, text) to authenticated;
grant execute on function app.search_conv_cands(text, bigint, text, tsquery, uuid[], uuid[]) to authenticated;

-- candidate conversation ids by order reference (the RLS of conversation_orders checks visibility row by row and made
-- the search take seconds); search() still reads the conversations through the caller's RLS
create or replace function app.conversations_by_refs(p_refs text[])
returns uuid[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct co.conversation_id), '{}') from public.conversation_orders co where upper(co.ref) = any (p_refs)
$$;
revoke all on function app.conversations_by_refs(text[]) from public, anon;
grant execute on function app.conversations_by_refs(text[]) to authenticated;

-- cédula is a hidden column for most roles (0447): the match goes through this definer helper, the row itself
-- still passes the caller's RLS in search()
create or replace function app.contacts_by_doc(p_country text, p_q text)
returns uuid[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(c.id), '{}') from public.contacts c
   where c.country = p_country and c.merged_into is null
     and c.doc_number in ('V' || regexp_replace(p_q, '\D', '', 'g'), 'E' || regexp_replace(p_q, '\D', '', 'g'),
                          upper(left(btrim(p_q), 1)) || regexp_replace(p_q, '\D', '', 'g'))
$$;
revoke all on function app.contacts_by_doc(text, text) from public, anon;
grant execute on function app.contacts_by_doc(text, text) to authenticated;

create index if not exists order_queue_name_trgm on public.order_queue using gin (app.norm_text(customer_name) extensions.gin_trgm_ops);

-- Pedidos en el buscador global (⌘K). order_queue no tiene políticas RLS: esta función revisa el permiso «pedidos.view».
create or replace function public.search_orders(p_q text, p_country text default 'VE', p_limit int default 6)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_q text := btrim(coalesce(p_q, ''));
  v_code text := upper(regexp_replace(v_q, '[\s#\-\.]', '', 'g'));
  v_digits text := regexp_replace(v_q, '\D', '', 'g');
  v_norm text := app.norm_text(v_q);
  v_lim int := greatest(1, least(coalesce(p_limit, 6), 50));
  v_phone text;
  v_name_keys text[] := '{}';
  r jsonb;
begin
  if char_length(v_q) < 2 then return '[]'::jsonb; end if;
  if not ((select app.is_platform_admin()) or (select app.can(p_country, 'pedidos', 'view'))) then return '[]'::jsonb; end if;
  if v_q ~ '^[\s\d\+\-\(\)\.]+$' and length(v_digits) >= 7 then
    v_phone := right(ltrim(v_digits, '0'), 10);
  end if;
  -- names go through the trigram index first (17k orders: a per-row unaccent took most of the time)
  if char_length(v_norm) >= 3 and v_q !~ '\d' then
    select coalesce(array_agg(q.key), '{}') into v_name_keys from (
      select q.key from public.order_queue q
       where q.country = p_country and app.norm_text(q.customer_name) like '%' || replace(app.like_escape(v_norm), ' ', '%') || '%'
       order by q.ordered_at desc nulls last limit 200) q;
  end if;
  select coalesce(jsonb_agg(to_jsonb(x) - 'score' order by x.score desc, x.ordered_at desc nulls last), '[]') into r
    from (
      select q.key, q.brand, q.odoo_name, q.client_ref, q.cashea_order_id, q.customer_name, q.phone_e164, q.stage, q.agency,
             q.tracking_code, d.tracking_number as mrw_number, q.amount, q.currency, q.ordered_at, q.channel,
             case when upper(q.odoo_name) = v_code or upper(q.client_ref) = v_code then 'pedido'
                  when length(v_digits) >= 6 and (q.cashea_order_id::text = v_digits or q.cashea_ref like v_digits || '%') then 'cashea'
                  when length(v_digits) >= 8 and (d.tracking_number = v_digits or regexp_replace(coalesce(q.tracking_code, ''), '\D', '', 'g') = v_digits) then 'guia'
                  when length(v_code) >= 6 and upper(q.tracking_code) like '%' || v_code || '%' then 'guia'
                  when length(v_digits) between 6 and 9 and regexp_replace(coalesce(q.customer_vat, ''), '\D', '', 'g') = v_digits then 'cedula'
                  when v_phone is not null and regexp_replace(coalesce(q.phone_e164, q.phone, ''), '\D', '', 'g') like '%' || v_phone then 'telefono'
                  when q.email is not null and lower(q.email) = lower(v_q) then 'correo'
                  else 'nombre' end as matched_by,
             case when upper(q.odoo_name) = v_code or upper(q.client_ref) = v_code or q.cashea_order_id::text = v_digits or d.tracking_number = v_digits then 3
                  when v_phone is not null or length(v_digits) >= 6 then 2
                  else coalesce(extensions.word_similarity(v_norm, app.norm_text(q.customer_name)), 0) end as score
        from public.order_queue q
        left join public.dispatch_labels d on d.dispatch_id = q.dispatch_id
       where q.country = p_country
         and (   upper(q.odoo_name) = v_code or upper(q.client_ref) = v_code
              or (length(v_digits) >= 6 and v_digits = regexp_replace(v_q, '[\s#\-\.]', '', 'g')
                  and (q.cashea_order_id::text = v_digits or q.cashea_ref like v_digits || '%'
                       or d.tracking_number = v_digits or regexp_replace(coalesce(q.tracking_code, ''), '\D', '', 'g') = v_digits
                       or (length(v_digits) between 6 and 9 and regexp_replace(coalesce(q.customer_vat, ''), '\D', '', 'g') = v_digits)))
              or (length(v_code) >= 6 and upper(q.tracking_code) like '%' || v_code || '%')
              or (v_phone is not null and regexp_replace(coalesce(q.phone_e164, q.phone, ''), '\D', '', 'g') like '%' || v_phone)
              or (v_q ~ '^[VvEeJjGgPp]-?\d{6,9}$' and regexp_replace(coalesce(q.customer_vat, ''), '\D', '', 'g') = v_digits)
              or (char_length(v_q) >= 3 and v_q ~ '@' and lower(q.email) like '%' || app.like_escape(lower(v_q)) || '%')
              or q.key = any (v_name_keys))
       order by score desc, q.ordered_at desc nulls last
       limit v_lim) x;
  return r;
end $$;
revoke all on function public.search_orders(text, text, int) from public, anon;
grant execute on function public.search_orders(text, text, int) to authenticated;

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
        select k.id, k.country, k.name, k.phone_e164, k.email,
               (select max(cv.last_message_at) from public.conversations cv where cv.contact_id = k.id) as last_message_at,
               case when v_phone is not null and k.phone_digits like '%' || v_phone then 1.0
                    when k.email is not null and lower(k.email) = lower(v_q) then 1.0
                    else coalesce(extensions.word_similarity(v_norm, app.norm_text(k.name)), 0) end as score
          from public.contacts k
         -- 0495: candidates (name, e-mail, phone, WhatsApp number of the identity, cédula) without RLS; RLS on these only
         where k.id = any (app.search_contact_cands(v_country, v_q, v_phone, v_like, v_digits))
         order by score desc
         limit v_lim) x;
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
        select m.id, m.conversation_id, c.number as conversation_number, m.country, m.created_at,
               m.direction, m.author_type, m.kind, m.is_private,
               ts_headline('public.es_unaccent'::regconfig, m.body, v_tsq,
                           'StartSel=[[, StopSel=]], MaxWords=20, MinWords=8, MaxFragments=1') as snippet
          from public.messages m
          join public.conversations c on c.id = m.conversation_id
         where app.es_tsv(m.body) @@ v_tsq
           and m.created_at >= coalesce(v_from, now() - interval '180 days')
           and (v_to is null or m.created_at < v_to)
           and (v_country is null or m.country = v_country)
           and (v_brand is null or c.brand = v_brand)
           and (v_vertical is null or c.vertical = v_vertical)
           and (v_channel is null or c.channel_kind = v_channel)
         order by m.created_at desc
         limit v_lim) x;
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



drop function if exists public.orders_queue(text, text, text, text, text, integer);
create function public.orders_queue(p_country text default 'VE', p_stage text default null, p_brand text default null,
                                    p_channel text default null, p_q text default null, p_limit integer default 300)
returns table(key text, brand text, channel text, source text, odoo_id integer, odoo_name text, client_ref text, cashea_order_id bigint,
              customer_name text, customer_vat text, phone text, email text, amount numeric, currency text, ordered_at timestamptz,
              odoo_state text, stage text, stage_since timestamptz, dispatch_name text, tracking_status text, shipped boolean, paid boolean,
              agency text, tracking_code text, urgent boolean, delivery_address text, label_at timestamptz, followups integer,
              shop_financial_status text, shop_gateways text[], conversation_id uuid, conversation_number bigint, conversation_status text,
              assignee_name text, synced_at timestamptz,
              notice_status text, notice_at timestamptz, notice_guide text, notice_conversation_id uuid, notice_replied boolean)
language plpgsql stable security definer set search_path = '' as $function$
declare
  qq text := nullif(trim(coalesce(p_q, '')), '');
  digits text := nullif(regexp_replace(coalesce(p_q, ''), '\D', '', 'g'), '');
begin
  if not ((select app.is_platform_admin()) or (select app.can(p_country, 'pedidos', 'view'))) then
    raise exception 'sin permiso' using errcode = '42501';
  end if;
  return query
  with o as (
    select q.* from public.order_queue q
     where q.country = p_country
       and (case
              when p_stage is null then q.stage in ('missing','draft','confirmed','preparing') and q.stage_since >= now() - interval '7 days'
              when p_stage = 'stale' then q.stage in ('missing','draft','confirmed','preparing') and q.stage_since < now() - interval '7 days'
              when p_stage in ('missing','draft','confirmed','preparing') then q.stage = p_stage and q.stage_since >= now() - interval '7 days'
              when p_stage = 'all' then true
              when p_stage = 'shipped_today' then q.stage = 'shipped' and q.stage_since >= date_trunc('day', now() at time zone 'America/Caracas') at time zone 'America/Caracas'
              when p_stage = 'notified' then exists (select 1 from public.order_notifications n where n.order_key = q.key and n.sent_at is not null)
              else q.stage = p_stage end)
       and (p_brand is null or q.brand = p_brand)
       and (p_channel is null or q.channel = p_channel)
       and (qq is null
            or upper(q.odoo_name) = upper(replace(qq, ' ', '')) or upper(q.client_ref) = upper(regexp_replace(qq, '[\s#-]', '', 'g'))
            or (digits is not null and length(digits) >= 6 and (q.cashea_order_id::text = digits or q.cashea_ref like digits || '%'
                 or regexp_replace(coalesce(q.phone, ''), '\D', '', 'g') like '%' || right(digits, 10)
                 or regexp_replace(coalesce(q.customer_vat, ''), '\D', '', 'g') = digits
                 or q.tracking_code ilike '%' || digits || '%'
                 or exists (select 1 from public.dispatch_labels dl where dl.dispatch_id = q.dispatch_id and dl.tracking_number = digits)))
            or app.norm_text(q.customer_name) like '%' || app.norm_text(qq) || '%'
            or q.email ilike '%' || qq || '%')
     order by q.urgent desc, q.stage_since asc, q.key
     limit least(greatest(coalesce(p_limit, 300), 1), 20000)
  )
  select o.key, o.brand, o.channel, o.source, o.odoo_id, o.odoo_name, o.client_ref, o.cashea_order_id,
         o.customer_name, o.customer_vat, o.phone, o.email, o.amount, o.currency, o.ordered_at,
         o.odoo_state, o.stage, o.stage_since, o.dispatch_name, o.tracking_status, o.shipped, o.paid,
         o.agency, o.tracking_code, o.urgent, o.delivery_address, o.label_at, o.followups,
         o.shop_financial_status, o.shop_gateways,
         cv.id, cv.number::bigint, cv.status, pr.full_name, o.synced_at,
         nt.status, coalesce(nt.sent_at, nt.created_at), nt.variables->>'3', nt.conversation_id, nt.replied_at is not null
    from o
    left join lateral (
      select c.id, c.number, c.status, c.assignee_user_id
        from public.conversations c
       where c.id in (
               select co.conversation_id from public.conversation_orders co where co.odoo_order_id = o.odoo_id
               union
               select co.conversation_id from public.conversation_orders co
                where upper(co.ref) in (upper(o.odoo_name), upper(o.client_ref), o.cashea_order_id::text)
               union
               select c2.id from public.contacts ct join public.conversations c2 on c2.contact_id = ct.id
                where o.phone_e164 is not null and ct.country = o.country and ct.phone_e164 = o.phone_e164)
       order by c.last_message_at desc nulls last
       limit 1
    ) cv on true
    left join public.profiles pr on pr.id = cv.assignee_user_id
    left join public.order_notifications nt on nt.order_key = o.key
   order by o.urgent desc, o.stage_since asc, o.key;
end $function$;
revoke all on function public.orders_queue(text, text, text, text, text, integer) from public, anon;
grant execute on function public.orders_queue(text, text, text, text, text, integer) to authenticated;

commit;
