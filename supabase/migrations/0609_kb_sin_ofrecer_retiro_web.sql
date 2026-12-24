-- PEN-15887: the web-shipping texts of Cubitt and Casio no longer offer pickup at the Boleíta office as «lo más rápido».
-- Web orders go by delivery in Caracas or national shipping; pickup is only answered when the customer asks for it
-- (section `retiro-pedido-online`, unchanged). Touches two sections; the previous text stays in kb_section_versions.
-- Same change in kb/ve/cubitt/envios.md and kb/ve/casio/pagos-y-compras.md. Safe to run twice.
do $$
declare
  r record;
  n int;
begin
  for r in
    select * from (values
      ('ve-cubitt-envios', 'tiempo-entrega',
       E'- **Lo más rápido es retirarlo en nuestra sede de Boleíta, Caracas**: pídelo por este chat y un asesor confirma el cambio y cuándo puedes pasar (ver «¿Puedo retirar mi pedido de la web en una tienda o en la oficina?»).\n'),
      ('ve-casio-pagos-y-compras', 'envio-web',
       E'- **Lo más rápido es retirarlo en nuestra sede de Boleíta, Caracas** (no en las tiendas): pídelo por este chat y un asesor confirma el cambio y cuándo puedes pasar (ver «¿Puedo retirar mi pedido de la web en una tienda o en la oficina?»).\n')
    ) v(slug, key, line)
  loop
    update public.kb_sections s
       set body_md = replace(s.body_md, r.line, ''), updated_at = now()
      from public.kb_documents d
     where d.id = s.document_id and d.slug = r.slug and s.key = r.key
       and position(r.line in s.body_md) > 0;

    select count(*) into n
      from public.kb_sections s join public.kb_documents d on d.id = s.document_id
     where d.slug = r.slug and s.key = r.key and s.body_md !~* 'r[aá]pido es retirar';
    if n <> 1 then
      raise exception '0609: %/% still offers pickup or does not exist', r.slug, r.key;
    end if;
  end loop;
end $$;
