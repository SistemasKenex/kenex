-- 0613 · Limpieza de los contactos de carga de los audífonos (Gabriel, 26-dic-2026; hojas del fabricante de Power Buds,
-- Earbuds Pro y Open Earbuds, iguales entre sí). Nova la indica una vez antes de pasar el caso a una persona
-- (prompt 2026-12-26.1, earbudsCleaningDue). Las imágenes las sube scripts/kb_upload_assets.py. Same text in
-- kb/global/cubitt/soporte-tecnico.md. Safe to run twice.
insert into public.kb_sections (document_id, key, position, heading, body_md, tags, audience, status, change_note)
select d.id, 'auriculares-limpieza-contactos', 65, $t$Limpiar los contactos de carga de los audífonos (no cargan, no encienden o no suenan)$t$, $t$Si unos **Power Buds, Earbuds Pro u Open Earbuds** no cargan, no encienden o no suenan, primero limpia los contactos: el sudor y la suciedad pueden impedir la carga.

1. Revisa que los audífonos y el estuche estén completamente secos.
2. Con un paño suave, limpio y seco, o un hisopo de algodón sin pelusa, limpia los **contactos de carga** (parte inferior de cada audífono) y los **pines de carga** (dentro del estuche).
3. Coloca los audífonos bien alineados en el estuche y verifica que estén cargando.

No uses alcohol, productos de limpieza ni otros líquidos, y no los raspes con objetos metálicos o afilados.

Para prevenirlo: límpialos después de cada entrenamiento y, en uso diario, cada una o dos semanas.$t$,
       array['auriculares', 'audifonos', 'earbuds', 'power buds', 'earbuds pro', 'open earbuds', 'open ear', 'limpiar', 'limpieza', 'contactos de carga', 'pines', 'estuche', 'no cargan', 'no encienden', 'no prenden', 'no suenan', 'sudor', 'soporte', 'falla', 'problema'], 'cliente', 'published', '0613: hojas de limpieza del fabricante'
  from public.kb_documents d
 where d.slug = 'cubitt-soporte-tecnico'
   and not exists (select 1 from public.kb_sections s where s.document_id = d.id and s.key = 'auriculares-limpieza-contactos');

update public.kb_sections s
   set body_md = replace(s.body_md, $t$Si un auricular no suena, primero cárgalos **2 horas** con su cable original.$t$, $t$Si un auricular no suena, primero limpia los contactos de carga (ver «Limpiar los contactos de carga de los audífonos») y cárgalos **2 horas** con su cable original.$t$), change_note = '0613: la limpieza va primero', updated_at = now()
  from public.kb_documents d
 where d.id = s.document_id and d.slug = 'cubitt-soporte-tecnico' and s.key = 'auriculares-desincronizar'
   and position($t$Si un auricular no suena, primero cárgalos **2 horas** con su cable original.$t$ in s.body_md) > 0;

do $$
begin
  if (select count(*) from public.kb_sections s join public.kb_documents d on d.id = s.document_id
       where d.slug = 'cubitt-soporte-tecnico' and s.status = 'published' and s.body_md like '%ontactos de carga%') <> 2 then
    raise exception '0613: the cleaning steps are not in place';
  end if;
end $$;
