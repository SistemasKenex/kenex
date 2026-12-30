-- 0620 · PEN-15903: «Atascados por confirmar» uses available stock in (0114) ONLINE without incoming transfers in transit.
--
-- Why S83604 (28-dic, CT-PWEP5) and SCU31670 (30-dic, CT-PWPRO2-2) were missing from «Atascados por confirmar»:
-- Odoo's «(E.D)» column on sale.order.line (it_available_quantity) is `qty_available - outgoing_qty` (stock physically
-- on hand in (0114) ONLINE minus outgoing commitments). It does NOT include incoming replenishment transfers «(T.D)»
-- that have not arrived yet.
-- Previously, app.order_draft_shortage compared `product_stock.forecast` (Odoo's `virtual_available = on_hand + incoming
-- - outgoing`), so whenever an incoming transfer was in transit (e.g. 80 units of CT-PWEP5 created 27-dic and received
-- 29-dic, or 4 units of CT-PWPRO2-2 in transit on 30-dic), `forecast` looked positive even though `(E.D)` was <= 0 and
-- Odoo blocked confirmation.
--
-- Fix: compare `coalesce(ps.on_hand - ps.outgoing, ps.forecast)` (falls back to forecast only if outgoing is null).
begin;
set local lock_timeout = '5s';

create or replace function app.order_draft_shortage(q public.order_queue)
returns text
language plpgsql
stable
set search_path to ''
as $function$
declare v text;
begin
  if q.stage is distinct from 'draft' or q.odoo_state is not distinct from 'sale' or q.odoo_id is null
     or public.order_is_unready_quote(q) then
    return null;
  end if;
  select 'Falta ' || string_agg(x.label, ', ' order by x.label) into v
    from (
      select coalesce(substring(ps.name from '^\[([^\]]+)\]'), ps.name) as label
        from public.order_queue_lines ql
        cross join jsonb_array_elements(ql.lines) e
        join public.product_stock ps on ps.name = e->>'p'
       where ql.odoo_id = q.odoo_id
         and coalesce(e->>'p', '') !~* '(delivery|env[ií]o|flete|despacho|^impresi[oó]n$)'
         and coalesce(ps.ptype, 'product') <> 'service'
         and ((ps.on_hand is not null and ps.outgoing is not null) or ps.forecast is not null)
       group by ps.name, ps.on_hand, ps.outgoing, ps.forecast
      having coalesce(ps.on_hand - ps.outgoing, ps.forecast) < sum(coalesce((e->>'q')::numeric, 0))
    ) x;
  return v;
end $function$;

revoke all on function app.order_draft_shortage(public.order_queue) from public, anon, authenticated;

commit;
