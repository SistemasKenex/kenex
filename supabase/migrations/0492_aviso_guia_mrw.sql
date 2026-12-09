-- 0492 · Aviso automático de envío con la guía de MRW (Gabriel, 9-dic-2026: «cada vez que en un pedido se ponga la guía de
-- MRW, que el sistema mande la plantilla con la guía»; «la conversación se crea en Información, ya cerrada; si responde se
-- reabre»; «el número de MRW de la imagen, no el código de Cashea»; «por ahora solo MRW»).
--   · order_notify_settings: interruptor por país (APAGADO), agencias, plantilla por marca, desde cuándo y tope diario.
--   · order_notifications: un aviso por pedido (nunca dos), con su estado de Meta, la conversación y si respondió.
--   · El motor (guardian {action:"order_notify"}) toma los pedidos que pasaron a «enviado» con foto de guía, lee el número
--     de MRW de la foto (caché dispatch_labels, 0452), envía la plantilla y crea la conversación cerrada en Información.
begin;

create table if not exists public.order_notify_settings (
  country     text primary key references public.countries(code),
  enabled     boolean not null default false,
  agencies    text[] not null default '{MRW,MRW CASHEA}',
  templates   jsonb not null default '{}'::jsonb,       -- {"cubitt": "<wa_templates.id>", "casio": "<wa_templates.id>"}
  start_at    timestamptz not null default now(),       -- solo pedidos enviados desde aquí (nunca los viejos)
  daily_cap   int not null default 1500 check (daily_cap between 1 and 20000),
  updated_by  uuid references public.profiles(id),
  updated_at  timestamptz not null default now()
);
insert into public.order_notify_settings (country, templates)
select 'VE', jsonb_strip_nulls(jsonb_build_object(
  'cubitt', (select id from public.wa_templates where name = 'actualizacion_de_envio_nacional2' and brand = 'cubitt' and country = 'VE' limit 1),
  'casio',  (select id from public.wa_templates where name = 'envio_nacional_casio' and brand = 'casio' and country = 'VE' limit 1)))
on conflict (country) do nothing;
alter table public.order_notify_settings enable row level security;
drop policy if exists order_notify_settings_select on public.order_notify_settings;
create policy order_notify_settings_select on public.order_notify_settings for select to authenticated
  using (country = any ((select app.countries_can('campanas', 'view'))::text[]) or country = any ((select app.countries_can('pedidos', 'view'))::text[]));
drop policy if exists order_notify_settings_update on public.order_notify_settings;
create policy order_notify_settings_update on public.order_notify_settings for update to authenticated
  using (country = any ((select app.countries_can('campanas', 'approve'))::text[]))
  with check (country = any ((select app.countries_can('campanas', 'approve'))::text[]));

create table if not exists public.order_notifications (
  order_key       text primary key,                  -- order_queue.key ('o:<sale.order id>')
  country         text not null references public.countries(code),
  brand           text,
  kind            text not null default 'shipped_mrw',
  odoo_name       text,
  order_number    text,                              -- lo que ve el cliente en {{1}}
  dispatch_id     integer,
  phone_e164      text,
  template_id     uuid references public.wa_templates(id),
  variables       jsonb not null default '{}'::jsonb,
  status          text not null default 'pending' check (status in ('pending','sent','delivered','read','failed','skipped')),
  skip_reason     text,
  wamid           text unique,
  error_code      int,
  error           text,
  contact_id      uuid references public.contacts(id),
  conversation_id uuid references public.conversations(id),
  message_id      uuid,
  attempts        smallint not null default 0,
  next_attempt_at timestamptz,
  cost_usd        numeric(10,6),
  created_at      timestamptz not null default now(),
  sent_at         timestamptz,
  delivered_at    timestamptz,
  read_at         timestamptz,
  replied_at      timestamptz
);
create index if not exists order_notifications_conv_idx on public.order_notifications (conversation_id) where conversation_id is not null;
create index if not exists order_notifications_sent_idx on public.order_notifications (country, sent_at desc);
alter table public.order_notifications enable row level security;
drop policy if exists order_notifications_select on public.order_notifications;
create policy order_notifications_select on public.order_notifications for select to authenticated
  using (country = any ((select app.countries_can('campanas', 'view'))::text[]) or country = any ((select app.countries_can('pedidos', 'view'))::text[]));

-- utility price per delivered message (Rest of LatAm, from 1-oct-2026: investigacion/10 §2.5)
alter table public.campaign_settings add column if not exists utility_cost_usd numeric(8,4);
update public.campaign_settings set utility_cost_usd = 0.0113 where country in ('VE', 'PA') and utility_cost_usd is null;

-- next orders to notify. p_dry: preview (ignores the switch and start_at, last 24 h, nothing is reserved)
create or replace function public.motor_order_notify_candidates(p_limit int default 30, p_dry boolean default false)
returns setof jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
           'key', q.key, 'country', q.country, 'brand', q.brand, 'odoo_id', q.odoo_id, 'odoo_name', q.odoo_name, 'channel', q.channel,
           'cashea_order_id', q.cashea_order_id, 'client_ref', q.client_ref, 'dispatch_id', q.dispatch_id, 'label_at', q.label_at,
           'phone_e164', q.phone_e164, 'customer_name', q.customer_name, 'agency', q.agency, 'tracking_code', q.tracking_code,
           'template_id', s.templates->>q.brand, 'attempts', coalesce(n.attempts, 0), 'first_try_at', n.created_at)
    from public.order_queue q
    join public.order_notify_settings s on s.country = q.country
    left join public.order_notifications n on n.order_key = q.key
   where (s.enabled or p_dry)
     and q.stage = 'shipped' and q.label_at is not null and q.dispatch_id is not null
     and q.stage_since >= case when p_dry then now() - interval '24 hours' else s.start_at end
     and upper(btrim(coalesce(q.agency, ''))) = any (select upper(x) from unnest(s.agencies) x)
     and s.templates ? coalesce(q.brand, '')
     and (n.order_key is null or (n.status = 'pending' and coalesce(n.next_attempt_at, now()) <= now()))
     and (p_dry or (select count(*) from public.order_notifications x where x.country = q.country and x.sent_at > now() - interval '24 hours') < s.daily_cap)
   order by q.stage_since
   limit greatest(1, least(coalesce(p_limit, 30), 200))
$$;

-- result of one notice (sent, waiting for the guide number, failed or skipped)
create or replace function public.motor_order_notify_record(p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.order_notifications as n (order_key, country, brand, odoo_name, order_number, dispatch_id, phone_e164, template_id,
         variables, status, skip_reason, wamid, error_code, error, contact_id, conversation_id, message_id, attempts, next_attempt_at, sent_at)
  values (p->>'key', coalesce(p->>'country', 'VE'), p->>'brand', p->>'odoo_name', p->>'order_number', nullif(p->>'dispatch_id', '')::int,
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

-- a resolved notice conversation of this contact in this inbox (last 15 days, nothing newer): the reply reopens it
create or replace function public.motor_notice_conversation(p_contact_id uuid, p_inbox_id uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select c.id from public.order_notifications n join public.conversations c on c.id = n.conversation_id
   where c.contact_id = p_contact_id and c.inbox_id = p_inbox_id and c.status = 'resolved' and n.sent_at > now() - interval '15 days'
     and not exists (select 1 from public.conversations c2 where c2.contact_id = p_contact_id and c2.inbox_id = p_inbox_id and c2.created_at > c.created_at)
   order by n.sent_at desc limit 1
$$;
revoke all on function public.motor_order_notify_candidates(int, boolean) from public, anon, authenticated;
revoke all on function public.motor_order_notify_record(jsonb) from public, anon, authenticated;
revoke all on function public.motor_notice_conversation(uuid, uuid) from public, anon, authenticated;
grant execute on function public.motor_order_notify_candidates(int, boolean) to service_role;
grant execute on function public.motor_order_notify_record(jsonb) to service_role;
grant execute on function public.motor_notice_conversation(uuid, uuid) to service_role;

-- delivery statuses: campaigns and notices share the webhook entry point
create or replace function kenex_meta.campaign_status(p_wamid text, p_status text, p_ts timestamptz, p_error_code int, p_error text,
                                                      p_pricing_category text, p_billable boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.campaign_recipients; v_cost numeric;
begin
  update public.order_notifications set
     status = case when p_status = 'failed' then 'failed'
                   when p_status = 'read' then 'read'
                   when p_status = 'delivered' and status <> 'read' then 'delivered' else status end,
     delivered_at = case when p_status in ('delivered','read') then coalesce(delivered_at, p_ts, now()) else delivered_at end,
     read_at = case when p_status = 'read' then coalesce(read_at, p_ts, now()) else read_at end,
     error_code = case when p_status = 'failed' then p_error_code else error_code end,
     error = case when p_status = 'failed' then kenex_meta.wa_error_es(p_error_code, p_error) else error end,
     cost_usd = case when p_status = 'delivered' and coalesce(p_billable, true) and cost_usd is null
                     then (select utility_cost_usd from public.campaign_settings cs where cs.country = order_notifications.country) else cost_usd end
   where wamid = p_wamid;
  if found then return; end if;

  select * into r from public.campaign_recipients where wamid = p_wamid;
  if r.id is null then return; end if;
  if p_status = 'failed' then
    update public.campaign_recipients set status = 'failed', failed_at = coalesce(p_ts, now()), error_code = p_error_code, error_title = left(p_error, 300),
           error_es = kenex_meta.wa_error_es(p_error_code, p_error)
     where id = r.id;
    return;
  end if;
  select marketing_cost_usd into v_cost from public.campaign_settings where country = r.country;
  update public.campaign_recipients set
     status = case when status in ('replied','clicked','converted','opted_out') then status
                   when p_status = 'read' then 'read'
                   when p_status = 'delivered' and status not in ('read') then 'delivered'
                   when p_status = 'sent' and status in ('accepted','sending') then 'sent'
                   else status end,
     delivered_at = case when p_status in ('delivered','read') then coalesce(delivered_at, p_ts, now()) else delivered_at end,
     read_at = case when p_status = 'read' then coalesce(read_at, p_ts, now()) else read_at end,
     pricing_category = coalesce(p_pricing_category, pricing_category),
     billable = coalesce(p_billable, billable),
     cost_usd = case when p_status = 'delivered' and coalesce(p_billable, true) and cost_usd is null and coalesce(p_pricing_category, 'marketing') = 'marketing'
                     then v_cost else cost_usd end
   where id = r.id;
  update public.campaigns set actual_cost_usd = (select coalesce(sum(cost_usd), 0) from public.campaign_recipients where campaign_id = r.campaign_id)
   where id = r.campaign_id and p_status = 'delivered';
end $$;

-- the customer answered a notice
create or replace function kenex_meta.trg_campaign_inbound()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.order_notifications set replied_at = now()
   where conversation_id = new.conversation_id and replied_at is null and sent_at is not null;
  if exists (select 1 from public.conversations c where c.id = new.conversation_id and c.channel_kind = 'whatsapp')
     and (exists (select 1 from public.campaign_recipients r join public.conversations c on c.contact_id = r.contact_id
                   where c.id = new.conversation_id and r.sent_at is not null)
          or lower(coalesce(new.body, '')) ~ '(promociones|baja|stop|no me escriban|mensajes|suscripci)') then
    perform kenex_meta.campaign_inbound(new.conversation_id, new.body);
  end if;
  return null;
exception when others then
  raise warning 'campaign_inbound: %', sqlerrm;
  return null;
end $$;

-- web: summary of the notices (last 24 h / 7 days) and the latest ones
create or replace function public.order_notify_overview(p_country text default 'VE')
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when not (app.is_platform_admin() or app.can(p_country, 'campanas', 'view') or app.can(p_country, 'pedidos', 'view')) then null else
  jsonb_build_object(
    'settings', (select to_jsonb(s) from public.order_notify_settings s where s.country = p_country),
    'day', (select jsonb_build_object('sent', count(*) filter (where sent_at is not null), 'delivered', count(delivered_at), 'read', count(read_at),
                                      'replied', count(replied_at), 'failed', count(*) filter (where status = 'failed'),
                                      'waiting', count(*) filter (where status = 'pending'), 'cost_usd', coalesce(sum(cost_usd), 0))
              from public.order_notifications where country = p_country and coalesce(sent_at, created_at) > now() - interval '24 hours'),
    'week', (select jsonb_build_object('sent', count(*) filter (where sent_at is not null), 'read', count(read_at), 'replied', count(replied_at),
                                       'cost_usd', coalesce(sum(cost_usd), 0))
              from public.order_notifications where country = p_country and coalesce(sent_at, created_at) > now() - interval '7 days'),
    'recent', coalesce((select jsonb_agg(x order by x.t desc) from (
        select coalesce(n.sent_at, n.created_at) t, n.order_key, n.odoo_name, n.order_number, n.brand, n.status, n.skip_reason, n.error,
               n.variables->>'3' guide, n.conversation_id, n.replied_at, n.read_at
          from public.order_notifications n where n.country = p_country order by coalesce(n.sent_at, n.created_at) desc limit 60) x), '[]'::jsonb))
  end
$$;
revoke all on function public.order_notify_overview(text) from public, anon;
grant execute on function public.order_notify_overview(text) to authenticated;

-- every 2 minutes, only when the switch is on
select cron.unschedule(jobname) from cron.job where jobname = 'kenex-order-notify';
select cron.schedule('kenex-order-notify', '1-59/2 * * * *', $c$select public.motor_call('guardian', '{"action":"order_notify"}'::jsonb, 90000)
  where exists (select 1 from public.order_notify_settings where enabled)$c$);

commit;
