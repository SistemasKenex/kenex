-- 0500: three sales channels as automatic labels (Gabriel, 9-dic): Shopify, Odoo and Cashea. Before, «Web / WhatsApp» mixed
-- the Shopify store (SCU/SCA) with orders created in Odoo by an advisor (S…: WhatsApp, corporativo, Mercado Libre).
-- The per-person scope in Usuarios (memberships.labels) and the round robin (user_scope_ok) already filter by label, so
-- an advisor with «Shopify» only receives conversations whose linked order is from Shopify (plus unlabeled ones,
-- sees_unlabeled, as before).
-- key 'web' stays (it is referenced by memberships and conversations) and now means Shopify only.

alter table public.conversation_label_defs drop constraint if exists conversation_label_defs_auto_rule_check;
alter table public.conversation_label_defs add constraint conversation_label_defs_auto_rule_check
  check (auto_rule = any (array['cashea','web','odoo','mayor']));

update public.conversation_label_defs
   set name = 'Shopify', description = 'Pedido de la tienda web Shopify (SCU/SCA) pagado sin Cashea.', updated_at = now()
 where key = 'web' and auto_rule = 'web';
update public.conversation_label_defs set position = 4, updated_at = now() where key = 'mayor' and position = 3;
insert into public.conversation_label_defs (country, key, name, color, active, position, auto_rule, description, sees_unlabeled)
select d.country, 'odoo', 'Odoo', 'green', true, 3, 'odoo',
       'Pedido creado en Odoo por un asesor (S…: WhatsApp, corporativo, Mercado Libre).', true
  from public.conversation_label_defs d where d.key = 'web'
on conflict (country, key) do nothing;

create or replace function kenex_meta.order_label(p_ref text)
returns text language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select case when q.cashea_order_id is not null or q.channel like 'cashea%' then 'cashea'
                 when q.channel = 'shopify' then 'web'
                 else 'odoo' end
       from public.order_queue q
      where upper(q.odoo_name) = upper(trim(p_ref)) or upper(q.client_ref) = upper(trim(p_ref))
      order by q.ordered_at desc nulls last limit 1),
    case
      when trim(p_ref) ~ '^\d{7,12}$' then 'cashea'
      when upper(trim(p_ref)) ~ '^SC[UA]\d' then
        case when exists (select 1 from public.shopify_order_refs s where upper(s.name) = upper(trim(p_ref)) and s.cashea_order_id is not null)
             then 'cashea' else 'web' end
      when upper(trim(p_ref)) ~ '^S\d' then 'odoo'
    end)
$$;

-- relabel open history: conversations labeled 'web' by an Odoo order get 'odoo'; 'web' stays only if a Shopify order backs it
with lk as (
  select c.id, array_agg(distinct kenex_meta.order_label(o.ref)) filter (where kenex_meta.order_label(o.ref) is not null) ls
    from public.conversations c join public.conversation_orders o on o.conversation_id = c.id
   where 'web' = any (c.labels)
   group by c.id)
update public.conversations c
   set labels = (select array_agg(distinct x) from unnest(
                   array_remove(c.labels, case when 'web' = any (lk.ls) then null else 'web' end)
                   || case when 'odoo' = any (lk.ls) then array['odoo'] else '{}'::text[] end) x)
  from lk where lk.id = c.id
   and (not ('web' = any (lk.ls)) or 'odoo' = any (lk.ls));

-- people who had «Web / WhatsApp» keep the same coverage: Shopify + Odoo
update public.memberships set labels = array(select distinct x from unnest(labels || array['odoo']) x)
 where 'web' = any (labels) and not ('odoo' = any (labels));
