-- 0108 · Conversational cart (Gabriel, 5-dic-2026). The cart lives in Kenex; Shopify stays READ ONLY and the cart is
-- materialized as a storefront permalink (/cart/{id}:{qty},…?storefront=true) that lands on the store's cart page,
-- where the customer picks "Pago en bolívares" or "Pago en divisas".
-- Writes go through service-role RPCs (webchat, agent, meta-webhook); the admin reads under RLS and listens to
-- Broadcast topic 'conversation:<id>' event 'cart.update'.

create table if not exists public.conversation_cart_items (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  country         text not null references public.countries(code),
  brand           text references public.brands(code),
  connection_id   uuid references public.commerce_connections(id),
  variant_gid     text not null,
  legacy_id       bigint not null,
  product_title   text not null,
  variant_title   text,
  image_url       text,
  qty             int not null check (qty between 1 and 10),
  price_usd       numeric(12,2),
  added_by        text not null check (added_by in ('contact','ai','user')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (conversation_id, variant_gid)
);
create index if not exists conversation_cart_items_conv_idx on public.conversation_cart_items (conversation_id, created_at);

alter table public.conversation_cart_items enable row level security;
drop policy if exists conversation_cart_items_select on public.conversation_cart_items;
create policy conversation_cart_items_select on public.conversation_cart_items for select to authenticated
  using (app.can_see_conversation(conversation_id));
grant select on public.conversation_cart_items to authenticated;
grant all on public.conversation_cart_items to service_role;

create or replace function kenex_meta.cart_broadcast()
returns trigger
language plpgsql security definer set search_path = '' as $$
declare r public.conversation_cart_items%rowtype;
begin
  r := coalesce(new, old);
  begin
    perform realtime.send(
      jsonb_build_object('op', tg_op, 'conversation_id', r.conversation_id, 'variant_gid', r.variant_gid,
        'qty', case when tg_op = 'DELETE' then 0 else new.qty end, 'added_by', r.added_by,
        'product_title', r.product_title, 'variant_title', r.variant_title, 'price_usd', r.price_usd, 'at', now()),
      'cart.update', 'conversation:' || r.conversation_id::text, true);
  exception when others then
    raise warning 'kenex cart_broadcast failed: %', sqlerrm;
  end;
  return null;
end $$;
drop trigger if exists trg_cart_broadcast on public.conversation_cart_items;
create trigger trg_cart_broadcast after insert or update or delete on public.conversation_cart_items
  for each row execute function kenex_meta.cart_broadcast();

-- Variant of the conversation's store (active product), or null.
create or replace function public.motor_cart_variant(p_conversation_id uuid, p_variant_gid text)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('connection_id', p.connection_id, 'variant_gid', v.variant_gid, 'legacy_id', v.legacy_id,
           'product_title', p.title, 'variant_title', coalesce(v.color_es, nullif(v.title, 'Default Title')),
           'color_original', nullif(v.title, 'Default Title'),
           'image_url', coalesce(v.image_url, p.image_url), 'price_usd', v.price_usd, 'available', v.available, 'handle', p.handle)
    from public.conversations c
    join public.catalog_products p on p.country = c.country and p.brand = c.brand and p.status = 'ACTIVE'
    join public.catalog_variants v on v.product_id = p.id
   where c.id = p_conversation_id and v.variant_gid = p_variant_gid
   limit 1
$$;

create or replace function public.motor_cart_items(p_conversation_id uuid)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('variant_gid', i.variant_gid, 'legacy_id', i.legacy_id, 'product_title', i.product_title,
           'variant_title', i.variant_title, 'image_url', i.image_url, 'qty', i.qty, 'price_usd', i.price_usd, 'added_by', i.added_by,
           'updated_at', i.updated_at) order by i.created_at), '[]'::jsonb)
    from public.conversation_cart_items i where i.conversation_id = p_conversation_id
$$;

-- p_mode 'add' (qty += p_qty, max 10) | 'set' (qty = p_qty; 0 = remove). Returns {ok, qty, items} or {error}.
create or replace function public.motor_cart_change(p_conversation_id uuid, p_variant_gid text, p_qty int, p_mode text, p_added_by text)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v jsonb; c public.conversations%rowtype; v_new int; v_cur int;
begin
  if p_mode not in ('add', 'set') or p_added_by not in ('contact', 'ai', 'user') then
    return jsonb_build_object('error', 'bad_request');
  end if;
  select * into c from public.conversations where id = p_conversation_id;
  if not found then return jsonb_build_object('error', 'conversation_not_found'); end if;
  select qty into v_cur from public.conversation_cart_items where conversation_id = c.id and variant_gid = p_variant_gid;
  v_new := case when p_mode = 'add' then coalesce(v_cur, 0) + greatest(coalesce(p_qty, 1), 1) else coalesce(p_qty, 0) end;
  v_new := least(v_new, 10);
  if v_new <= 0 then
    delete from public.conversation_cart_items where conversation_id = c.id and variant_gid = p_variant_gid;
    return jsonb_build_object('ok', true, 'qty', 0, 'items', public.motor_cart_items(c.id));
  end if;
  v := public.motor_cart_variant(c.id, p_variant_gid);
  if v is null then return jsonb_build_object('error', 'variant_not_found'); end if;
  insert into public.conversation_cart_items (conversation_id, country, brand, connection_id, variant_gid, legacy_id, product_title,
         variant_title, image_url, qty, price_usd, added_by)
  values (c.id, c.country, c.brand, (v->>'connection_id')::uuid, p_variant_gid, (v->>'legacy_id')::bigint, v->>'product_title',
         v->>'variant_title', v->>'image_url', v_new, (v->>'price_usd')::numeric, p_added_by)
  on conflict (conversation_id, variant_gid) do update
     set qty = excluded.qty, price_usd = excluded.price_usd, image_url = excluded.image_url, added_by = excluded.added_by, updated_at = now();
  return jsonb_build_object('ok', true, 'qty', v_new, 'item', v, 'items', public.motor_cart_items(c.id));
end $$;

revoke all on function public.motor_cart_variant(uuid, text) from public, anon, authenticated;
revoke all on function public.motor_cart_items(uuid) from public, anon, authenticated;
revoke all on function public.motor_cart_change(uuid, text, int, text, text) from public, anon, authenticated;
grant execute on function public.motor_cart_variant(uuid, text) to service_role;
grant execute on function public.motor_cart_items(uuid) to service_role;
grant execute on function public.motor_cart_change(uuid, text, int, text, text) to service_role;

-- motor_context: cart events (kind 'event' with payload.cart) are visible to the agent, plus the current 'cart'.
create or replace function public.motor_context(p_conversation_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  c public.conversations%rowtype;
  v_last_out timestamptz;
  v_wa text;
begin
  select * into c from public.conversations where id = p_conversation_id;
  if not found then return null; end if;
  select max(created_at) into v_last_out from public.messages
   where conversation_id = c.id and direction = 'out' and author_type in ('ai','user') and not is_private and kind not in ('note','event');
  if c.channel_kind = 'whatsapp' then
    select ci.external_id into v_wa from public.contact_identities ci
      join public.inboxes i on i.channel_account_id = ci.channel_account_id
     where ci.contact_id = c.contact_id and i.id = c.inbox_id limit 1;
  end if;
  return jsonb_build_object(
    'conversation', jsonb_build_object('id', c.id, 'country', c.country, 'brand', c.brand, 'channel', c.channel_kind,
       'status', c.status, 'handled_by', c.handled_by, 'ai_paused', c.ai_paused, 'vertical', c.vertical, 'intent', c.intent,
       'labels', c.labels, 'inbox_id', c.inbox_id, 'contact_id', c.contact_id,
       'stage_key', (select s.key from public.pipeline_stages s where s.id = c.stage_id)),
    'contact', (select jsonb_build_object('name', ct.name, 'attrs', ct.attrs) from public.contacts ct where ct.id = c.contact_id),
    'wa_id', v_wa,
    'memory', (select cm.summary from public.contact_memory cm where cm.contact_id = c.contact_id),
    'state', (select to_jsonb(s) from kenex_motor.conversation_state s where s.conversation_id = c.id),
    'inbox', (select jsonb_build_object('ai_mode', i.ai_mode, 'debounce_ms', i.debounce_ms, 'channel_account_id', i.channel_account_id)
                from public.inboxes i where i.id = c.inbox_id),
    'switches', jsonb_build_object(
       'global', coalesce((select (value)::text::boolean from public.settings where key = 'ai_global_enabled'), true),
       'country', (select co.ai_enabled from public.countries co where co.code = c.country),
       'timezone', (select co.timezone from public.countries co where co.code = c.country)),
    'profile', (select to_jsonb(p) from public.ai_profiles p
                 where p.country = c.country and p.brand is not distinct from c.brand and p.active
                 order by p.version desc limit 1),
    'fx', public.motor_fx_rate(c.country),
    'hours', public.business_hours_info(c.country, c.brand, now()),
    'cart', public.motor_cart_items(c.id),
    'forbidden_tokens', coalesce((select value from public.settings where key = 'ai_forbidden_tokens'), '[]'::jsonb),
    'odoo_connection_id', (select cc.id from public.commerce_connections cc where cc.country = c.country and cc.kind = 'odoo' and cc.status = 'active' limit 1),
    'messages', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'author_type', m.author_type, 'direction', m.direction,
                   'kind', m.kind, 'body', m.body, 'payload', m.payload, 'created_at', m.created_at,
                   'is_new', (m.direction = 'in' and (v_last_out is null or m.created_at > v_last_out))) order by m.created_at), '[]'::jsonb)
                  from (select * from public.messages
                         where conversation_id = c.id and not is_private and author_type <> 'system'
                           and (kind not in ('note','event') or (kind = 'event' and payload ? 'cart'))
                         order by created_at desc limit 40) m),
    'media', (select coalesce(jsonb_agg(jsonb_build_object('message_id', md.message_id, 'transcript', md.transcript, 'stt_status', md.stt_status,
                'duration_s', md.duration_s)), '[]'::jsonb)
                from public.media md where md.conversation_id = c.id and md.created_at > now() - interval '1 day')
  );
end $$;

revoke all on function public.motor_context(uuid) from public, anon, authenticated;
grant execute on function public.motor_context(uuid) to service_role;
