-- 0521 · Almacén → «Impresión» (Gabriel, 9-dic-2026: «cada vez que hay un servicio de impresión… una pestaña Impresión con
-- esas órdenes y el producto… y el campo donde describen cómo es la impresión, para que almacén sepa qué imprimir»).
-- print_jobs: un registro por pedido de Odoo con la línea IMPRESION. Lo llena el guardián (acción print_jobs, cada 10 min):
-- en pedidos de Shopify (SCU/SCA) la personalización viene en las propiedades de cada producto (texto, fuente, vista
-- previa); en pedidos solo de Odoo, de la nota del pedido, las instrucciones de embalaje y la descripción de las líneas.
create table if not exists public.print_jobs (
  odoo_id     int primary key,
  country     text not null default 'VE',
  brand       text,
  order_name  text,
  client_ref  text,
  ordered_at  timestamptz,
  items       jsonb not null default '[]'::jsonb,   -- [{product, sku, qty, attrs: [{key, value}], preview}]
  note        text,
  source      text,                                  -- shopify | odoo
  updated_at  timestamptz not null default now()
);
alter table public.print_jobs enable row level security;
grant select on public.print_jobs to authenticated;
drop policy if exists print_jobs_select on public.print_jobs;
create policy print_jobs_select on public.print_jobs for select to authenticated
  using ((country = any (app.countries_can('almacen', 'view')) or country = any (app.countries_can('pedidos', 'view')))
         and (brand is null or app.brand_ok(country, brand)));
comment on table public.print_jobs is 'Pedidos con servicio de IMPRESION (personalización/sublimación) y qué imprimir en cada producto. 0521.';

create or replace function public.print_jobs_set(p_rows jsonb)
returns int language sql security definer set search_path = '' as $$
  with up as (
    insert into public.print_jobs (odoo_id, country, brand, order_name, client_ref, ordered_at, items, note, source, updated_at)
    select (r->>'odoo_id')::int, coalesce(r->>'country', 'VE'), r->>'brand', r->>'order_name', r->>'client_ref', (r->>'ordered_at')::timestamptz,
           coalesce(r->'items', '[]'::jsonb), r->>'note', r->>'source', now()
      from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) r
    on conflict (odoo_id) do update set brand = excluded.brand, order_name = excluded.order_name, client_ref = excluded.client_ref,
      ordered_at = excluded.ordered_at, items = excluded.items, note = excluded.note, source = excluded.source, updated_at = now()
    returning 1
  ) select count(*)::int from up;
$$;
revoke all on function public.print_jobs_set(jsonb) from public, anon, authenticated;
grant execute on function public.print_jobs_set(jsonb) to service_role;

-- orders with an IMPRESION line (last 45 days) not read yet, or read more than 6 h ago while still pending
create or replace function public.print_jobs_wanted(p_country text default 'VE', p_limit int default 40)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from (
    select q.odoo_id, q.brand, q.odoo_name, q.client_ref, q.ordered_at
      from public.order_queue q join public.order_queue_lines l on l.odoo_id = q.odoo_id
      left join public.print_jobs pj on pj.odoo_id = q.odoo_id
     where q.country = p_country and q.ordered_at > now() - interval '45 days' and q.stage <> 'cancelled'
       and exists (select 1 from jsonb_array_elements(l.lines) e where e->>'p' ~* '^impresi[oó]n$')
       and (pj.odoo_id is null or (pj.updated_at < now() - interval '6 hours' and q.stage in ('draft', 'confirmed', 'preparing')))
     order by pj.odoo_id is not null, q.ordered_at desc
     limit p_limit) x;
$$;
revoke all on function public.print_jobs_wanted(text, int) from public, anon, authenticated;
grant execute on function public.print_jobs_wanted(text, int) to service_role;

-- the list for the tab, with the order's stage
create or replace function public.print_jobs_list(p_country text default 'VE', p_pending boolean default true)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(x) order by x.ordered_at desc nulls last), '[]'::jsonb) from (
    select pj.*, q.stage, q.key as order_key, q.customer_name, q.wms_state, q.dispatch_name, q.tracking_code
      from public.print_jobs pj left join public.order_queue q on q.odoo_id = pj.odoo_id
     where pj.country = p_country
       and (not p_pending or coalesce(q.stage, 'confirmed') in ('missing', 'draft', 'confirmed', 'preparing'))
     limit 300) x;
$$;
grant execute on function public.print_jobs_list(text, boolean) to authenticated;

select cron.unschedule('kenex-print-jobs') where exists (select 1 from cron.job where jobname = 'kenex-print-jobs');
select cron.schedule('kenex-print-jobs', '5-59/10 * * * *', $c$
  select public.motor_call('guardian', '{"action":"print_jobs"}'::jsonb, 90000)
$c$);
notify pgrst, 'reload schema';
