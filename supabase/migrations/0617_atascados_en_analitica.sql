-- 0617 (29-dic, Gabriel): on screen «Yucas» is now «Atascados». The only label that came from the database is the
-- aging bar in «Analítica de almacén». Internal names (order_is_yuca, 'yucas', 'yucas_almacen') stay the same.
do $$
declare
  v_oid oid;
  v_def text;
begin
  select p.oid into strict v_oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'warehouse_analytics';
  v_def := pg_get_functiondef(v_oid);
  if position('''Yucas (sin stock)''' in v_def) > 0 then
    execute replace(v_def, '''Yucas (sin stock)''', '''Atascados (sin stock)''');
  elsif position('''Atascados (sin stock)''' in v_def) = 0 then
    raise exception '0617: label not found in warehouse_analytics';
  end if;
end $$;
