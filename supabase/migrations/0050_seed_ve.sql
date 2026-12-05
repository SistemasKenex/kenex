-- 0050 · Seed: real configuration for Venezuela (no customer data). Idempotent; never overwrites admin edits.

-- Countries / brands
insert into public.countries (code, name, timezone, currency, locale, ai_enabled, marketing_enabled, active) values
  ('VE', 'Venezuela', 'America/Caracas', 'USD', 'es-VE', true, true, true),
  ('PA', 'Panamá',    'America/Panama',  'USD', 'es-PA', true, true, false),
  ('CO', 'Colombia',  'America/Bogota',  'COP', 'es-CO', true, true, false)
on conflict (code) do nothing;

insert into public.brands (code, name) values ('cubitt', 'Cubitt'), ('casio', 'Casio')
on conflict (code) do nothing;

insert into public.country_brands (country, brand, store_url, store_domain, whatsapp_public, active) values
  ('VE', 'cubitt', 'https://cubitt.com.ve',              'cubitt.com.ve',              '+584246123969', true),
  ('VE', 'casio',  'https://casiostore.rower.com.ve',    'casiostore.rower.com.ve',    '+584246360154', true)
on conflict (country, brand) do nothing;

insert into public.settings (key, value) values ('ai_global_enabled', 'true'::jsonb)
on conflict (key) do nothing;

-- Queues
insert into public.queues (country, name, brand, channel_kind, vertical) values
  ('VE', 'VE · Cubitt · Ventas',       'cubitt', null, 'ventas'),
  ('VE', 'VE · Casio · Ventas',        'casio',  null, 'ventas'),
  ('VE', 'VE · Pedidos y postventa',   null,     null, 'pedidos'),
  ('VE', 'VE · Garantías',             null,     null, 'garantias'),
  ('VE', 'VE · Información general',   null,     null, 'info')
on conflict (country, name) do nothing;

-- Channel accounts (one per country/brand/kind)
insert into public.channel_accounts (country, brand, kind, name, external_id, waba_id, config, status)
select v.country, v.brand, v.kind, v.name, null, null, v.config::jsonb, v.status
  from (values
    ('VE', 'cubitt', 'webchat',   'Cubitt VE · Chat web',  '{}',                                                              'active'),
    ('VE', 'casio',  'webchat',   'Casio VE · Chat web',   '{}',                                                              'active'),
    ('VE', 'cubitt', 'whatsapp',  'Cubitt VE · WhatsApp',  '{"display_phone_number":"+58 424-6123969","phone_e164":"+584246123969"}', 'pending_setup'),
    ('VE', 'casio',  'whatsapp',  'Casio VE · WhatsApp',   '{"display_phone_number":"+58 424-6360154","phone_e164":"+584246360154"}', 'pending_setup'),
    ('VE', 'cubitt', 'instagram', 'Cubitt VE · Instagram', '{}',                                                              'pending_setup'),
    ('VE', 'casio',  'instagram', 'Casio VE · Instagram',  '{}',                                                              'pending_setup')
  ) as v(country, brand, kind, name, config, status)
 where not exists (select 1 from public.channel_accounts ca
                    where ca.country = v.country and ca.brand = v.brand and ca.kind = v.kind);

-- Inboxes (default queue = brand sales queue; assign_conversation picks a better one by vertical)
insert into public.inboxes (country, brand, channel_account_id, name, ai_mode, debounce_ms, queue_id, active)
select ca.country, ca.brand, ca.id,
       case ca.kind when 'webchat' then initcap(ca.brand) || ' VE · Chat web'
                    when 'whatsapp' then initcap(ca.brand) || ' VE · WhatsApp'
                    else initcap(ca.brand) || ' VE · Instagram' end,
       'auto',
       case ca.kind when 'webchat' then 2000 else 8000 end,
       (select q.id from public.queues q where q.country = 'VE' and q.brand = ca.brand and q.vertical = 'ventas'),
       true
  from public.channel_accounts ca
 where ca.country = 'VE'
   and not exists (select 1 from public.inboxes i where i.channel_account_id = ca.id);

-- Public chat links
insert into public.chat_links (inbox_id, country, brand, slug, title, welcome_text, source, active)
select i.id, 'VE', v.brand, v.slug, v.title, v.welcome, 'link', true
  from (values
    ('cubitt', 'cubitt-ve', 'Cubitt Venezuela',
     '¡Hola! Bienvenido a Cubitt Venezuela. Cuéntanos qué estás buscando o en qué te ayudamos y te respondemos de una.'),
    ('casio',  'casio-ve',  'Casio Venezuela',
     '¡Hola! Bienvenido a Casio Venezuela. Dinos qué reloj buscas o en qué te podemos ayudar y te respondemos de una.')
  ) as v(brand, slug, title, welcome)
  join public.channel_accounts ca on ca.country = 'VE' and ca.brand = v.brand and ca.kind = 'webchat'
  join public.inboxes i on i.channel_account_id = ca.id
on conflict (slug) do nothing;

-- Commerce connections (read only). Odoo db name is NOT stored in the repo: config.db_env names the
-- env var; scripts/dev_bootstrap.py fills config.db in the database from .env.local.
insert into public.commerce_connections (country, brand, kind, name, base_url, config, secret_prefix, read_only, status) values
  ('VE', 'cubitt', 'shopify', 'Shopify · Cubitt Venezuela', 'https://cubitt-venezuela.myshopify.com',
   '{"store_url":"https://cubitt.com.ve"}', 'SHOPIFY_CUBITT_VE', true, 'active'),
  ('VE', 'casio',  'shopify', 'Shopify · Casio Venezuela (Casiolandia)', 'https://casiolandia-v.myshopify.com',
   '{"store_url":"https://casiostore.rower.com.ve"}', 'SHOPIFY_CASIO_VE', true, 'active'),
  ('VE', null,     'odoo',    'Odoo · Rower (Venezuela)', 'https://rower.odoo.com',
   '{"db_env":"ODOO_DB","version":"17","protocol":"jsonrpc","allowed_methods":["search_read","read","search_count","fields_get"],"max_limit":50}',
   'ODOO', true, 'active')
on conflict (country, kind, base_url) do nothing;

-- Pipelines and stages (PLAN §3.4b). Keys are stable; names are editable (never overwritten here).
insert into public.pipelines (country, vertical, name) values
  ('VE', 'ventas',    'Ventas'),
  ('VE', 'pedidos',   'Pedidos y postventa'),
  ('VE', 'garantias', 'Garantías y servicio técnico'),
  ('VE', 'info',      'Información general')
on conflict (country, vertical) do nothing;

insert into public.pipeline_stages (pipeline_id, position, key, name, kind)
select p.id, s.position, s.key, s.name, s.kind
  from (values
    ('ventas',    1, 'new',                 'Nuevo',                          'open'),
    ('ventas',    2, 'advising',            'Asesorando',                     'open'),
    ('ventas',    3, 'proposal_sent',       'Propuesta enviada',              'open'),
    ('ventas',    4, 'link_sent',           'Link de compra enviado',         'open'),
    ('ventas',    5, 'won',                 'Ganada',                         'won'),
    ('ventas',    6, 'lost',                'Perdida',                        'lost'),
    ('pedidos',   1, 'inquiry',             'Consulta',                       'open'),
    ('pedidos',   2, 'verifying_identity',  'Verificando identidad',          'open'),
    ('pedidos',   3, 'answered',            'Respondida',                     'open'),
    ('pedidos',   4, 'escalated',           'Escalada a humano',              'open'),
    ('pedidos',   5, 'resolved',            'Resuelta',                       'closed'),
    ('garantias', 1, 'request',             'Solicitud',                      'open'),
    ('garantias', 2, 'collecting_data',     'Recolectando datos',             'open'),
    ('garantias', 3, 'in_review',           'En revisión (gerencia)',         'open'),
    ('garantias', 4, 'approved_awaiting_device', 'Aprobada, esperando equipo', 'open'),
    ('garantias', 5, 'device_received',     'Equipo recibido',                'open'),
    ('garantias', 6, 'replacement_sent',    'Reemplazo enviado',              'open'),
    ('garantias', 7, 'closed_approved',     'Cerrada · aprobada',             'closed'),
    ('garantias', 8, 'closed_rejected',     'Cerrada · rechazada',            'closed'),
    ('info',      1, 'inquiry',             'Consulta',                       'open'),
    ('info',      2, 'answered',            'Respondida',                     'closed')
  ) as s(vertical, position, key, name, kind)
  join public.pipelines p on p.country = 'VE' and p.vertical = s.vertical
on conflict (pipeline_id, key) do nothing;
