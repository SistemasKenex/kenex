-- 0597 (PEN-15835): closes once the Odoo changes still open for orders that left before 0592 (about 675 on 22-dic).
-- NOT APPLIED: it changes existing rows, so it needs Pedro's approval. Each one keeps its previous status in warehouse_request_events.
begin;

select kenex_meta.close_warehouse_reqs_of(null);

commit;
