-- 0467 · Cashea en las tarjetas de Etapas (7-dic, noche).
-- Las tarjetas muestran la orden de Cashea de la conversación y su estatus (copia local cashea_orders, 0459).
-- Enlace conversación → orden de Cashea:
--   · número de Cashea (9 dígitos) en order_refs o en conversation_orders → directo;
--   · referencia de Odoo (S…/SCU…) → public.order_cashea_map, que llena el guardian (acción cashea_map, cada 5 min,
--     solo lectura en Odoo) y commerce-lookup cada vez que abre la ficha.
-- Odoo y Cashea siguen siendo solo lectura: aquí solo se guarda el cruce.

create table if not exists public.order_cashea_map (
  ref             text primary key,          -- referencia de Odoo en mayúsculas (S74579, SCU30084)
  cashea_order_id bigint,                    -- null = la orden no es de Cashea (no se vuelve a consultar en 7 días)
  odoo_state      text,                      -- draft | sale | done | cancel
  checked_at      timestamptz not null default now()
);
create index if not exists order_cashea_map_cashea on public.order_cashea_map (cashea_order_id);
alter table public.order_cashea_map enable row level security;
revoke all on public.order_cashea_map from anon, authenticated;
grant all on public.order_cashea_map to service_role;
comment on table public.order_cashea_map is 'Cruce referencia de Odoo → orden de Cashea (csh_order_id), para las tarjetas de Etapas. 0467.';

-- Referencias de Odoo de conversaciones recientes que aún no están en el cruce (o cuyo dato tiene más de 6 h si el
-- pedido no está cerrado, para seguir el estado de Odoo). Lo consume el guardian.
create or replace function public.cashea_map_pending(p_limit int default 40)
returns setof text
language sql
stable
security definer
set search_path = ''
as $$
  with refs as (
    select upper(trim(r)) ref, c.last_message_at
      from public.conversations c, unnest(coalesce(c.order_refs, '{}')) r
     where c.last_message_at > now() - interval '30 days'
    union all
    select upper(trim(co.ref)), c.last_message_at
      from public.conversation_orders co join public.conversations c on c.id = co.conversation_id
     where c.last_message_at > now() - interval '30 days'
  )
  select r.ref
    from refs r
    left join public.order_cashea_map m on m.ref = r.ref
   where r.ref ~ '^S(CU|CA)?[0-9]{4,7}$'
     and (m.ref is null
          or (m.cashea_order_id is null and m.checked_at < now() - interval '7 days')
          or (m.cashea_order_id is not null and coalesce(m.odoo_state, '') not in ('done', 'cancel') and m.checked_at < now() - interval '6 hours'))
   group by r.ref
   order by max(r.last_message_at) desc
   limit greatest(1, least(p_limit, 50));
$$;
revoke all on function public.cashea_map_pending(int) from public, anon, authenticated;
grant execute on function public.cashea_map_pending(int) to service_role;

-- Una orden de Cashea por conversación (la viva primero) para las tarjetas visibles. Respeta la visibilidad.
create or replace function public.cards_cashea(p_ids uuid[])
returns table (
  conversation_id uuid,
  order_id bigint,
  status text,
  delivery_status text,
  cancellation_origin text,
  synced_at timestamptz,
  odoo_ref text,
  odoo_state text,
  orders int
)
language sql
stable
security definer
set search_path = ''
as $$
  with ids as (
    select c.id, c.order_refs
      from public.conversations c
     where c.id = any (p_ids[1:300])
       and app.can_see_conversation(c.id)
  ),
  refs as (
    select i.id cid, upper(trim(r)) ref from ids i, unnest(coalesce(i.order_refs, '{}')) r
    union
    select co.conversation_id, upper(trim(co.ref)) from public.conversation_orders co join ids i on i.id = co.conversation_id
  ),
  cand as (
    select distinct r.cid,
           coalesce(m.cashea_order_id, case when r.ref ~ '^[0-9]{6,12}$' then r.ref::bigint end) oid
      from refs r left join public.order_cashea_map m on m.ref = r.ref
  ),
  hit as (
    select c.cid, o.*, count(*) over (partition by c.cid) n
      from cand c join public.cashea_orders o on o.order_id = c.oid
  )
  select distinct on (h.cid)
         h.cid, h.order_id, h.status, h.delivery_status, h.cancellation_origin, h.synced_at,
         od.ref, od.odoo_state, h.n::int
    from hit h
    left join lateral (
      select m.ref, m.odoo_state
        from public.order_cashea_map m
       where m.cashea_order_id = h.order_id
       order by (m.odoo_state = 'cancel'), m.checked_at desc
       limit 1
    ) od on true
   order by h.cid, (h.status in ('OPEN', 'IN_PROGRESS')) desc, h.created_at desc;
$$;
revoke all on function public.cards_cashea(uuid[]) from public, anon;
grant execute on function public.cards_cashea(uuid[]) to authenticated;

select cron.schedule('kenex-cashea-map', '2-59/5 * * * *', $c$select public.motor_call('guardian', '{"action":"cashea_map"}'::jsonb, 60000)$c$);
