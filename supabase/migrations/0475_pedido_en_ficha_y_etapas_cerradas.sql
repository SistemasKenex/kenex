-- 0475 · 8-dic (Gabriel)
-- 1) El pedido de la ficha del lead en el Inbox abre el mismo detalle que /pedidos: order_queue_find busca por número
--    (Odoo, Shopify SCU/SCA o Cashea) con el mismo permiso que order_queue_get.
-- 2) Pedidos y postventa: «Respondida» pasa después de «Escalada a humano», junto a «Resuelta» (las cerradas juntas).
begin;

create index if not exists order_queue_odoo_name_upper_idx on public.order_queue (upper(odoo_name));
create index if not exists order_queue_client_ref_upper_idx on public.order_queue (upper(client_ref));

create or replace function public.order_queue_find(p_ref text)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  r public.order_queue;
  v text := upper(trim(coalesce(p_ref, '')));
begin
  if v = '' then return null; end if;
  select * into r from public.order_queue q
   where upper(q.odoo_name) = v or upper(q.client_ref) = v
      or (v ~ '^\d{4,18}$' and q.cashea_order_id = v::bigint)
   order by (upper(q.odoo_name) = v) desc nulls last, q.ordered_at desc nulls last
   limit 1;
  if r.key is null then return null; end if;
  if not ((select app.is_platform_admin()) or (select app.has_role(r.country, array['admin','supervisor','agent']))) then
    raise exception 'sin permiso' using errcode = '42501';
  end if;
  return to_jsonb(r);
end $$;
revoke all on function public.order_queue_find(text) from public, anon;
grant execute on function public.order_queue_find(text) to authenticated;

-- posiciones: escalada 3, respondida 4 (resuelta sigue en 5); sin restricción única sobre position
update public.pipeline_stages s set position = case s.key when 'escalated' then 3 when 'answered' then 4 end
  from public.pipelines p
 where p.id = s.pipeline_id and p.vertical = 'pedidos' and s.key in ('escalated', 'answered');

select p.country, s.key, s.kind, s.position from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id
 where p.vertical = 'pedidos' order by p.country, s.position;
commit;
