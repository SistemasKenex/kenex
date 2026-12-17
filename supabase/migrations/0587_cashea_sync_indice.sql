-- 0587 · La sincronización de Pedidos se caía cada minuto por tiempo de espera (17-dic-2026, desde 21:53 UTC).
-- order_queue_sync_cashea (0573) descarta las órdenes que la API de Cashea dejó de devolver con
-- cashea_order_dropped_by_api: «¿existe una orden más vieja de la misma marca sincronizada en las últimas 3 horas?».
-- Sin índice por (brand, synced_at) ese exists recorría cashea_orders por fecha de creación para cada orden no
-- resincronizada: 9,4 millones de páginas y 16 s, por encima del límite de 8 s del rol de la API, y cada fallo
-- deja Pedidos sin actualizar. Con el índice la misma llamada tarda 1,5 s (medido en producción, transacción revertida).
-- Solo aditiva: ninguna regla ni dato cambia.
begin;

create index if not exists cashea_orders_brand_synced on public.cashea_orders (brand, synced_at);

commit;
