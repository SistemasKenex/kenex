-- 0012 · move_stage, kb_search, global search (⌘K).

create or replace function app.like_escape(p text)
returns text
language sql immutable strict parallel safe
set search_path = ''
as $$ select replace(replace(replace(p, '\', '\\'), '%', '\%'), '_', '\_') $$;
grant execute on function app.like_escape(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- move_stage(conversation, stage key, actor, reason [, vertical])
--  * AI and rules use the stable `key`; UI shows `name`.
--  * p_vertical (optional) sets/changes the conversation vertical in the same call.
--  * A user's move wins over the AI: if the current stage was set by a user, an AI move in the same
--    vertical is ignored (returns the current stage id). Rules and users can always move.
--  * With a user JWT the actor is forced to 'user' and actor_id = auth.uid(); the caller must see the conversation.
-- Returns the stage id the conversation ends in.
-- ---------------------------------------------------------------------------
create or replace function public.move_stage(
  p_conversation_id uuid,
  p_stage_key text,
  p_actor text default 'user',
  p_reason text default null,
  p_vertical text default null)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid      uuid := auth.uid();
  c          public.conversations%rowtype;
  v_actor    text := coalesce(p_actor, 'user');
  v_vertical text;
  v_stage    public.pipeline_stages%rowtype;
  v_from_key text;
  v_last     text;
begin
  if v_actor not in ('ai','rule','user') then
    raise exception 'invalid actor %', v_actor using errcode = 'invalid_parameter_value';
  end if;
  select * into c from public.conversations where id = p_conversation_id for update;
  if not found then raise exception 'conversation % not found', p_conversation_id using errcode = 'no_data_found'; end if;
  if v_uid is not null then
    if not app.can_see_conversation(c.id) then
      raise exception 'not allowed' using errcode = 'insufficient_privilege';
    end if;
    v_actor := 'user';
  end if;

  v_vertical := coalesce(p_vertical, c.vertical);
  if v_vertical is null then
    raise exception 'conversation % has no vertical; pass p_vertical', c.id using errcode = 'invalid_parameter_value';
  end if;

  select s.* into v_stage
    from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id
   where p.country = c.country and p.vertical = v_vertical and p.active
     and s.key = p_stage_key and s.active;
  if not found then
    raise exception 'stage % not found for %/%', p_stage_key, c.country, v_vertical using errcode = 'invalid_parameter_value';
  end if;

  if v_stage.id = c.stage_id then
    return c.stage_id;
  end if;

  if v_actor = 'ai' and c.stage_id is not null and v_vertical = c.vertical then
    select e.actor into v_last from public.stage_events e
     where e.conversation_id = c.id order by e.created_at desc limit 1;
    if v_last = 'user' then
      return c.stage_id;
    end if;
  end if;

  select s.key into v_from_key from public.pipeline_stages s where s.id = c.stage_id;

  update public.conversations
     set stage_id = v_stage.id, stage_entered_at = now(), vertical = v_vertical
   where id = c.id;

  insert into public.stage_events (conversation_id, country, from_stage, to_stage, from_key, to_key, actor, actor_id, reason)
  values (c.id, c.country, c.stage_id, v_stage.id, v_from_key, v_stage.key, v_actor, v_uid, p_reason);

  return v_stage.id;
end $$;

-- ---------------------------------------------------------------------------
-- kb_search: published sections of published documents for country/brand (null-scoped docs apply to all),
-- Spanish without accents, any-word match ranked (all-words matches and heading similarity boosted).
-- security invoker: users see what RLS allows; the agent calls it with the service role.
-- ---------------------------------------------------------------------------
create or replace function public.kb_search(
  p_country text,
  p_brand text,
  p_query text,
  p_vertical text default null,
  p_limit int default 6)
returns table (id uuid, document_id uuid, document_slug text, document_title text, vertical text,
               heading text, body_md text, tags text[], audience text, rank real)
language sql
stable
security invoker
set search_path = ''
as $$
  with q as (
    select app.es_or_query(p_query) as q_or,
           websearch_to_tsquery('public.es_unaccent'::regconfig, coalesce(p_query, '')) as q_and,
           app.norm_text(coalesce(p_query, '')) as q_norm
  )
  select s.id, d.id, d.slug, d.title, d.vertical, s.heading, s.body_md, s.tags, s.audience,
         (ts_rank_cd(s.search_tsv, q.q_or, 32)
          + case when numnode(q.q_and) > 0 and s.search_tsv @@ q.q_and then 0.5 else 0 end
          + 0.2 * extensions.word_similarity(q.q_norm, app.norm_text(coalesce(s.heading, ''))))::real as rank
    from q
    join public.kb_sections s on q.q_or is not null and s.search_tsv @@ q.q_or
    join public.kb_documents d on d.id = s.document_id
   where s.status = 'published' and d.status = 'published'
     and (d.country is null or d.country = p_country)
     and (p_brand is null or d.brand is null or d.brand = p_brand)
     and (p_vertical is null or d.vertical is null or d.vertical = p_vertical)
   order by rank desc, d.slug, s.position
   limit greatest(1, least(coalesce(p_limit, 6), 50))
$$;

-- ---------------------------------------------------------------------------
-- search(q, filters, limit): global ⌘K. security invoker → results respect RLS.
-- Returns {"query", "contacts":[], "conversations":[], "messages":[], "products":[]}.
-- Filters (all optional): country, brand, status, vertical, channel_kind, date_from, date_to (ISO),
--   types (array of 'contacts'|'conversations'|'messages'|'products').
-- Phones match with or without +58 / leading 0 / separators; order codes (SCU…, SCA…, S0…) match
-- conversations.order_refs; text is accent-insensitive. Messages default to the last 180 days
-- unless date_from is given (partition pruning). Snippets mark hits with [[ ]] (escape HTML first).
-- ---------------------------------------------------------------------------
create or replace function public.search(p_q text, p_filters jsonb default '{}'::jsonb, p_limit int default 10)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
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
                                array['contacts','conversations','messages','products']);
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
begin
  if char_length(v_q) < 2 then
    return jsonb_build_object('query', v_q, 'contacts', r_contacts, 'conversations', r_convs,
                              'messages', r_msgs, 'products', r_products);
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
         where k.merged_into is null
           and (v_country is null or k.country = v_country)
           and (   (v_phone is not null and k.phone_digits like '%' || v_phone || '%')
                or (v_phone is null and app.norm_text(k.name) like v_like)
                or (v_phone is null and char_length(v_q) >= 3 and lower(k.email) like '%' || app.like_escape(lower(v_q)) || '%'))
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
           and (   (v_num is not null and c.number = v_num)
                or c.order_refs @> array[v_code]
                or c.contact_id = any (v_contact_ids)
                or (numnode(v_tsq) > 0 and app.es_tsv(c.summary) @@ v_tsq))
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
                            'messages', r_msgs, 'products', r_products);
end $$;

revoke all on function public.move_stage(uuid, text, text, text, text) from public, anon;
revoke all on function public.kb_search(text, text, text, text, int) from public, anon;
revoke all on function public.search(text, jsonb, int) from public, anon;
grant execute on function public.move_stage(uuid, text, text, text, text) to authenticated, service_role;
grant execute on function public.kb_search(text, text, text, text, int) to authenticated, service_role;
grant execute on function public.search(text, jsonb, int) to authenticated, service_role;
