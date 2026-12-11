-- 0564 · Envíos automáticos a la vista en Campañas + «pedido recibido» que esperaba el teléfono (Gabriel, 11-dic-2026:
-- «en las campañas de WhatsApp que salgan las que están automáticas como el envío de órdenes o de guías, poner todas para
-- saber cuáles están activas y cuántas se envían»).
--   A · public.auto_sends_overview(country): cada envío automático por WhatsApp con su estado (encendido, apagado, siempre
--       activo, lo programa el asesor) y sus números de 24 h y 7 días (enviados, leídos, respondieron, fallidos, omitidos,
--       costo de Meta cuando es plantilla). Lo lee la pestaña «Automáticos» de Campañas.
--   B · order_notify_overview: los números de la tarjeta del aviso MRW cuentan solo el aviso MRW (antes sumaban también
--       «pedido recibido», que vive en la misma tabla) y cada fila reciente dice de qué aviso es.
--   C · motor_order_received_candidates: el pedido se revisaba 2-3 min después de creado, antes de que Odoo trajera el
--       teléfono, y quedaba «sin teléfono» para siempre (881 de 1.311 del 9 al 11-dic; ~740 tenían teléfono minutos
--       después). Ahora espera el teléfono hasta 6 h y solo entonces se omite. Además la copia del espejo de Cashea (c:)
--       y la de Odoo (o:) del mismo pedido eran dos candidatos: 3 clientes recibieron el aviso dos veces. Ahora es uno
--       por número de pedido (gana la fila con teléfono, y entre iguales la de Odoo).
--   Los omitidos «sin teléfono» de las últimas 6 h se borran para que el motor corregido los vuelva a evaluar.
begin;

-- ── C · pedido recibido: esperar el teléfono y uno por número de pedido ─────────────────────────────────────────
create or replace function public.motor_order_received_candidates(p_limit integer default 30, p_dry boolean default false)
returns setof jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with base as (
    select q.*, co.delivery_type,
           case when q.channel in ('shopify', 'cashea_web') then 'web'
                when co.delivery_type = 'SHIPMENT' then 'envio'
                else 'retiro' end as variant,
           coalesce(q.cashea_order_id::text, q.client_ref, q.odoo_name, q.key) as order_no
      from public.order_queue q
      join public.order_notify_settings s on s.country = q.country
      left join public.cashea_orders co on co.order_id = q.cashea_order_id and co.brand = q.brand
     where (s.received_enabled or p_dry)
       and q.ordered_at >= s.received_start_at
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
    join public.order_notify_settings s on s.country = b.country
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
     and (p_dry or (select count(*) from public.order_notifications x
                     where x.country = b.country and x.kind = 'order_received' and x.sent_at > now() - interval '24 hours') < s.daily_cap)
   order by b.ordered_at
   limit greatest(1, least(coalesce(p_limit, 30), 200))
$$;
revoke all on function public.motor_order_received_candidates(integer, boolean) from public, anon, authenticated;
grant execute on function public.motor_order_received_candidates(integer, boolean) to service_role;

delete from public.order_notifications
 where kind = 'order_received' and status = 'skipped' and skip_reason = 'sin_telefono' and created_at > now() - interval '6 hours';

-- ── B · tarjeta del aviso MRW: solo el aviso MRW en los números; las filas dicen su tipo ─────────────────────────
create or replace function public.order_notify_overview(p_country text default 'VE')
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when not (app.is_platform_admin() or app.can(p_country, 'campanas', 'view') or app.can(p_country, 'pedidos', 'view')) then null else
  jsonb_build_object(
    'settings', (select to_jsonb(s) from public.order_notify_settings s where s.country = p_country),
    'day', (select jsonb_build_object('sent', count(*) filter (where sent_at is not null), 'delivered', count(delivered_at), 'read', count(read_at),
                                      'replied', count(replied_at), 'failed', count(*) filter (where status = 'failed'),
                                      'waiting', count(*) filter (where status = 'pending'), 'cost_usd', coalesce(sum(cost_usd), 0))
              from public.order_notifications where country = p_country and kind = 'shipped_mrw'
               and coalesce(sent_at, created_at) > now() - interval '24 hours'),
    'week', (select jsonb_build_object('sent', count(*) filter (where sent_at is not null), 'read', count(read_at), 'replied', count(replied_at),
                                       'cost_usd', coalesce(sum(cost_usd), 0))
              from public.order_notifications where country = p_country and kind = 'shipped_mrw'
               and coalesce(sent_at, created_at) > now() - interval '7 days'),
    'recent', coalesce((select jsonb_agg(x order by x.t desc) from (
        select coalesce(n.sent_at, n.created_at) t, n.order_key, n.kind, n.odoo_name, n.order_number, n.brand, n.status, n.skip_reason, n.error,
               case when n.kind = 'shipped_mrw' then n.variables->>'3' end guide, n.conversation_id, n.replied_at, n.read_at
          from public.order_notifications n where n.country = p_country order by coalesce(n.sent_at, n.created_at) desc limit 60) x), '[]'::jsonb))
  end
$$;
revoke all on function public.order_notify_overview(text) from public, anon;
grant execute on function public.order_notify_overview(text) to authenticated, service_role;

-- ── A · todos los envíos automáticos con su estado y sus números ─────────────────────────────────────────────────
create or replace function public.auto_sends_overview(p_country text default 'VE')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  s public.order_notify_settings%rowtype;
  v_out jsonb := '[]'::jsonb;
  v_cron jsonb;
  v_csat boolean;
  v_trg boolean;
begin
  if not (app.is_platform_admin() or app.can(p_country, 'campanas', 'view')) then return null; end if;
  select * into s from public.order_notify_settings where country = p_country;
  select coalesce(jsonb_object_agg(j.jobname, j.active), '{}'::jsonb) into v_cron
    from cron.job j where j.jobname in ('kenex-order-received', 'kenex-order-notify', 'kenex-csat-dispatch', 'kenex-followups');
  select coalesce((value #>> '{}')::boolean, false) into v_csat from public.settings where key = 'csat_enabled';
  select coalesce(bool_or(t.tgenabled <> 'D'), false) into v_trg
    from pg_trigger t where t.tgfoid = 'kenex_meta.notify_assignment'::regproc;

  -- plantillas de pedido (order_notifications): pedido recibido y aviso de envío MRW
  v_out := v_out || coalesce((
    select jsonb_agg(jsonb_build_object(
             'key', k.kind,
             'state', case when k.kind = 'order_received' then (case when coalesce(s.received_enabled, false) and coalesce((v_cron->>'kenex-order-received')::boolean, false) then 'on' else 'off' end)
                           else (case when coalesce(s.enabled, false) and coalesce((v_cron->>'kenex-order-notify')::boolean, false) then 'on' else 'off' end) end,
             'since', case when k.kind = 'order_received' then s.received_start_at else s.start_at end,
             'd1', (select jsonb_build_object('sent', count(*) filter (where n.sent_at is not null), 'read', count(n.read_at), 'replied', count(n.replied_at),
                                              'failed', count(*) filter (where n.status = 'failed'), 'skipped', count(*) filter (where n.status = 'skipped'),
                                              'pending', count(*) filter (where n.status = 'pending'), 'cost_usd', coalesce(sum(n.cost_usd), 0))
                      from public.order_notifications n where n.country = p_country and n.kind = k.kind and coalesce(n.sent_at, n.created_at) > now() - interval '24 hours'),
             'd7', (select jsonb_build_object('sent', count(*) filter (where n.sent_at is not null), 'read', count(n.read_at), 'replied', count(n.replied_at),
                                              'failed', count(*) filter (where n.status = 'failed'), 'skipped', count(*) filter (where n.status = 'skipped'),
                                              'pending', count(*) filter (where n.status = 'pending'), 'cost_usd', coalesce(sum(n.cost_usd), 0))
                      from public.order_notifications n where n.country = p_country and n.kind = k.kind and coalesce(n.sent_at, n.created_at) > now() - interval '7 days'),
             'skip_reasons', (select coalesce(jsonb_object_agg(r.skip_reason, r.n), '{}'::jsonb) from (
                                select coalesce(n.skip_reason, 'error') skip_reason, count(*) n from public.order_notifications n
                                 where n.country = p_country and n.kind = k.kind and n.status in ('skipped', 'failed')
                                   and coalesce(n.sent_at, n.created_at) > now() - interval '7 days' group by 1) r))
           order by k.ord)
      from (values ('order_received', 1), ('shipped_mrw', 2)) k(kind, ord)), '[]'::jsonb);

  -- seguimientos que programa el asesor (plantilla)
  v_out := v_out || jsonb_build_array(jsonb_build_object(
    'key', 'followups',
    'state', case when coalesce((v_cron->>'kenex-followups')::boolean, false) then 'advisor' else 'off' end,
    'd1', (select jsonb_build_object('sent', count(f.sent_at), 'read', count(*) filter (where m.delivery_status = 'read'),
                                     'failed', count(*) filter (where f.status = 'failed'), 'pending', count(*) filter (where f.status = 'pending'),
                                     'skipped', count(*) filter (where f.status = 'cancelled'))
             from public.conversation_followups f left join public.messages m on m.id = f.message_id
            where f.country = p_country and coalesce(f.sent_at, f.created_at) > now() - interval '24 hours'),
    'd7', (select jsonb_build_object('sent', count(f.sent_at), 'read', count(*) filter (where m.delivery_status = 'read'),
                                     'failed', count(*) filter (where f.status = 'failed'), 'pending', count(*) filter (where f.status = 'pending'),
                                     'skipped', count(*) filter (where f.status = 'cancelled'))
             from public.conversation_followups f left join public.messages m on m.id = f.message_id
            where f.country = p_country and coalesce(f.sent_at, f.created_at) > now() - interval '7 days')));

  -- encuesta de satisfacción (texto dentro de la ventana de 24 h)
  v_out := v_out || jsonb_build_array(jsonb_build_object(
    'key', 'csat',
    'state', case when v_csat and coalesce((v_cron->>'kenex-csat-dispatch')::boolean, false) then 'on' else 'off' end,
    'd1', (select jsonb_build_object('sent', count(c.sent_at), 'replied', count(c.answered_at), 'pending', count(*) filter (where c.status = 'pending'),
                                     'skipped', count(*) filter (where c.status in ('skipped', 'cancelled')))
             from public.csat_surveys c where c.country = p_country and not c.is_test and c.channel_kind = 'whatsapp'
              and coalesce(c.sent_at, c.created_at) > now() - interval '24 hours'),
    'd7', (select jsonb_build_object('sent', count(c.sent_at), 'replied', count(c.answered_at), 'pending', count(*) filter (where c.status = 'pending'),
                                     'skipped', count(*) filter (where c.status in ('skipped', 'cancelled')))
             from public.csat_surveys c where c.country = p_country and not c.is_test and c.channel_kind = 'whatsapp'
              and coalesce(c.sent_at, c.created_at) > now() - interval '7 days'),
    'skip_reasons', (select coalesce(jsonb_object_agg(r.skip_reason, r.n), '{}'::jsonb) from (
                       select coalesce(c.skip_reason, c.status) skip_reason, count(*) n from public.csat_surveys c
                        where c.country = p_country and not c.is_test and c.channel_kind = 'whatsapp' and c.status in ('skipped', 'cancelled')
                          and c.created_at > now() - interval '7 days' group by 1) r)));

  -- mensajes automáticos dentro de la conversación: aviso de asesor, fuera de horario y foto de la guía
  v_out := v_out || coalesce((
    select jsonb_agg(jsonb_build_object(
             'key', k.t,
             'state', case when k.t = 'assignment_notice' then (case when v_trg then 'always' else 'off' end)
                           when k.t = 'dispatch_label' then 'on_request' else 'always' end,
             'd1', jsonb_build_object('sent', coalesce(x.s1, 0), 'read', coalesce(x.r1, 0), 'replied', coalesce(x.a1, 0), 'failed', coalesce(x.f1, 0)),
             'd7', jsonb_build_object('sent', coalesce(x.s7, 0), 'read', coalesce(x.r7, 0), 'replied', coalesce(x.a7, 0), 'failed', coalesce(x.f7, 0)))
           order by k.ord)
      from (values ('assignment_notice', 1), ('ooh_notice', 2), ('dispatch_label', 3)) k(t, ord)
      left join (
        select m.payload->>'type' t,
               count(*) filter (where m.created_at > now() - interval '24 hours' and m.delivery_status in ('sent', 'delivered', 'read')) s1,
               count(*) filter (where m.created_at > now() - interval '24 hours' and m.delivery_status = 'read') r1,
               count(*) filter (where m.created_at > now() - interval '24 hours' and m.delivery_status = 'failed') f1,
               count(*) filter (where m.created_at > now() - interval '24 hours' and m.delivery_status in ('sent', 'delivered', 'read')
                                  and exists (select 1 from public.messages i where i.conversation_id = m.conversation_id and i.direction = 'in'
                                                 and i.created_at > m.created_at and i.created_at < m.created_at + interval '24 hours')) a1,
               count(*) filter (where m.delivery_status in ('sent', 'delivered', 'read')) s7,
               count(*) filter (where m.delivery_status = 'read') r7,
               count(*) filter (where m.delivery_status = 'failed') f7,
               count(*) filter (where m.delivery_status in ('sent', 'delivered', 'read')
                                  and exists (select 1 from public.messages i where i.conversation_id = m.conversation_id and i.direction = 'in'
                                                 and i.created_at > m.created_at and i.created_at < m.created_at + interval '24 hours')) a7
          from public.messages m join public.conversations c on c.id = m.conversation_id
         where m.country = p_country and m.direction = 'out' and not m.is_private and m.created_at > now() - interval '7 days'
           and m.payload->>'type' in ('assignment_notice', 'ooh_notice', 'dispatch_label')
           and c.channel_kind = 'whatsapp' and not ('test' = any(coalesce(c.labels, '{}')))
         group by 1) x on x.t = k.t), '[]'::jsonb);

  return jsonb_build_object('items', v_out, 'at', now());
end $$;
revoke all on function public.auto_sends_overview(text) from public, anon;
grant execute on function public.auto_sends_overview(text) to authenticated, service_role;

commit;
