-- 0504 · Aviso de «pedido recibido» (Gabriel, 9-dic): cada pedido nuevo de Cashea o de la tienda web recibe la plantilla
-- aprobada de su marca y queda creada su conversación de WhatsApp (cerrada en Información, como el aviso MRW; si el
-- cliente responde se reabre y la atiende Nova o su asesor). «Mercately no manda nada»: no hay duplicados.
--   A · Cashea con retiro / acordar con la tienda (AGREE_WITH_STORE, Cashea link) → confirmacion_de_pedido / orden_recibida_casio {{1}} = n.º Cashea
--   B · Cashea con envío (SHIPMENT)                                            → pedido_recibido_con_envio {{1}} n.º Cashea, {{2}} modalidad
--   C · Tienda web (shopify, cashea_web)                                       → shopify_mensaje_automatico / mensaje_shopify (marketing, sin variables)
--   D · Pedidos creados en Odoo por un asesor (whatsapp, corporativo, Mercado Libre, otro) → nada
-- Solo si el pedido NO tiene conversación: ni ligada al pedido ni del mismo teléfono en esa marca desde un día antes del pedido.
-- Arranque: pedidos desde ayer 8-dic 00:00 (Gabriel: «los pedidos de hoy y de ayer»). Un aviso por pedido (order_key 'rcv:<key>').
begin;

alter table public.order_notify_settings add column if not exists received_enabled boolean not null default false;
alter table public.order_notify_settings add column if not exists received_start_at timestamptz not null default now();
alter table public.order_notify_settings add column if not exists received_templates jsonb not null default '{}'::jsonb;

update public.order_notify_settings set
  received_start_at = '2026-12-08 00:00-04',
  received_templates = jsonb_build_object(
    'cubitt', jsonb_strip_nulls(jsonb_build_object(
      'retiro', (select id from public.wa_templates where country = 'VE' and brand = 'cubitt' and name = 'confirmacion_de_pedido' and status = 'approved' limit 1),
      'envio',  (select id from public.wa_templates where country = 'VE' and brand = 'cubitt' and name = 'pedido_recibido_con_envio' and status = 'approved' limit 1),
      'web',    (select id from public.wa_templates where country = 'VE' and brand = 'cubitt' and name = 'shopify_mensaje_automatico' and status = 'approved' limit 1))),
    'casio', jsonb_strip_nulls(jsonb_build_object(
      'retiro', (select id from public.wa_templates where country = 'VE' and brand = 'casio' and name = 'orden_recibida_casio' and status = 'approved' limit 1),
      'envio',  (select id from public.wa_templates where country = 'VE' and brand = 'casio' and name = 'pedido_recibido_con_envio' and status = 'approved' limit 1),
      'web',    (select id from public.wa_templates where country = 'VE' and brand = 'casio' and name = 'mensaje_shopify' and status = 'approved' limit 1))))
 where country = 'VE';

-- kind travels in the record (shipped_mrw by default, order_received here)
create or replace function public.motor_order_notify_record(p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.order_notifications as n (order_key, country, brand, kind, odoo_name, order_number, dispatch_id, phone_e164, template_id,
         variables, status, skip_reason, wamid, error_code, error, contact_id, conversation_id, message_id, attempts, next_attempt_at, sent_at)
  values (p->>'key', coalesce(p->>'country', 'VE'), p->>'brand', coalesce(p->>'kind', 'shipped_mrw'), p->>'odoo_name', p->>'order_number',
          nullif(p->>'dispatch_id', '')::int,
          p->>'phone_e164', nullif(p->>'template_id', '')::uuid, coalesce(p->'variables', '{}'::jsonb), p->>'status', p->>'skip_reason',
          p->>'wamid', nullif(p->>'error_code', '')::int, left(p->>'error', 500), nullif(p->>'contact_id', '')::uuid,
          nullif(p->>'conversation_id', '')::uuid, nullif(p->>'message_id', '')::uuid, 1, nullif(p->>'next_attempt_at', '')::timestamptz,
          case when p->>'status' = 'sent' then now() end)
  on conflict (order_key) do update set
     status = excluded.status, skip_reason = excluded.skip_reason, wamid = coalesce(excluded.wamid, n.wamid),
     error_code = excluded.error_code, error = excluded.error, variables = excluded.variables, order_number = excluded.order_number,
     contact_id = coalesce(excluded.contact_id, n.contact_id), conversation_id = coalesce(excluded.conversation_id, n.conversation_id),
     message_id = coalesce(excluded.message_id, n.message_id), attempts = n.attempts + 1, next_attempt_at = excluded.next_attempt_at,
     sent_at = coalesce(excluded.sent_at, n.sent_at)
   where n.status in ('pending', 'failed');
end $$;

-- next new orders to greet. p_dry: preview (ignores the switch; nothing is reserved)
create or replace function public.motor_order_received_candidates(p_limit int default 30, p_dry boolean default false)
returns setof jsonb language sql stable security definer set search_path = '' as $$
  with base as (
    select q.*, co.delivery_type,
           case when q.channel in ('shopify', 'cashea_web') then 'web'
                when co.delivery_type = 'SHIPMENT' then 'envio'
                else 'retiro' end as variant
      from public.order_queue q
      join public.order_notify_settings s on s.country = q.country
      left join public.cashea_orders co on co.order_id = q.cashea_order_id and co.brand = q.brand
     where (s.received_enabled or p_dry)
       and q.ordered_at >= s.received_start_at
       and q.channel in ('cashea_app', 'cashea_link', 'cashea_web', 'shopify')
       and q.stage not in ('cancelled', 'shipped')
       and q.brand in ('cubitt', 'casio'))
  select jsonb_build_object(
           'key', 'rcv:' || b.key, 'order_key', b.key, 'country', b.country, 'brand', b.brand, 'odoo_id', b.odoo_id, 'odoo_name', b.odoo_name,
           'channel', b.channel, 'cashea_order_id', b.cashea_order_id, 'client_ref', b.client_ref, 'phone_e164', b.phone_e164,
           'customer_name', b.customer_name, 'variant', b.variant, 'delivery_type', b.delivery_type, 'ordered_at', b.ordered_at,
           'template_id', s.received_templates->b.brand->>b.variant, 'attempts', coalesce(n.attempts, 0))
    from base b
    join public.order_notify_settings s on s.country = b.country
    left join public.order_notifications n on n.order_key = 'rcv:' || b.key
   where s.received_templates->b.brand ? b.variant
     and (n.order_key is null or (n.status = 'pending' and coalesce(n.next_attempt_at, now()) <= now()))
     -- already has a conversation: linked to the order, or the same phone wrote/was written in that brand since the day before
     and not exists (select 1 from public.conversation_orders o
                      where upper(o.ref) in (upper(coalesce(b.odoo_name, '-')), upper(coalesce(b.client_ref, '-')), coalesce(b.cashea_order_id::text, '-')))
     and not exists (select 1 from public.contacts ct join public.conversations c on c.contact_id = ct.id
                      where b.phone_e164 is not null and ct.phone_e164 = b.phone_e164 and ct.country = b.country and c.brand = b.brand
                        and coalesce(c.last_message_at, c.created_at) >= b.ordered_at - interval '1 day')
     and (p_dry or (select count(*) from public.order_notifications x
                     where x.country = b.country and x.kind = 'order_received' and x.sent_at > now() - interval '24 hours') < s.daily_cap)
   order by b.ordered_at
   limit greatest(1, least(coalesce(p_limit, 30), 200))
$$;
revoke all on function public.motor_order_received_candidates(int, boolean) from public, anon, authenticated;
grant execute on function public.motor_order_received_candidates(int, boolean) to service_role;

-- every 2 minutes (even minutes; the MRW notice runs on odd ones), only when the switch is on
select cron.unschedule(jobname) from cron.job where jobname = 'kenex-order-received';
select cron.schedule('kenex-order-received', '*/2 * * * *', $c$select public.motor_call('guardian', '{"action":"order_received"}'::jsonb, 90000)
  where exists (select 1 from public.order_notify_settings where received_enabled)$c$);

commit;
