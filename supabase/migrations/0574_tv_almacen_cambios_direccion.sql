-- 0574 · TV Almacén: mostrar cambio de dirección/agencia recortado (enmascarando teléfonos, cédulas y correos
-- incluso dentro de observaciones) para que bodega vea rápido los cambios de envío y dirección en pantalla.
create or replace function public.tv_scrub_pii(p_txt text)
returns text
language sql immutable set search_path = '' as $$
  select case
    when p_txt is null then null
    else trim(
      regexp_replace(
        regexp_replace(
          regexp_replace(
            p_txt,
            '(\+?58[\s\-]?)?0?4\d{2}[\s\-]?\d{3}[\s\-]?\d{4}',
            '[tel.]',
            'gi'
          ),
          '(c[ée]dula|c\.?i\.?)[\s:#\-]*[vejgVEJG]?[\-\s]?\d{6,9}',
          '[CI]',
          'gi'
        ),
        '[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}',
        '[correo]',
        'gi'
      )
    )
  end;
$$;

create or replace function public.tv_safe_changes(p_changes jsonb)
returns jsonb
language sql immutable set search_path = '' as $$
  select coalesce(
    jsonb_agg(
      case
        when (c->>'field') in ('phone', 'vat', 'email', 'contact') then
          jsonb_build_object(
            'field', c->>'field',
            'label', coalesce(c->>'label', c->>'field'),
            'before', case when c->>'before' is not null then 'Anterior' else null end,
            'after', 'Actualizado'
          )
        when (c->>'field') = 'address' then
          jsonb_build_object(
            'field', 'address',
            'label', coalesce(c->>'label', 'Dirección'),
            'before', case
              when c->>'before' is null then null
              when length(public.tv_scrub_pii(c->>'before')) > 70 then left(public.tv_scrub_pii(c->>'before'), 70) || '…'
              else public.tv_scrub_pii(c->>'before')
            end,
            'after', case
              when length(coalesce(public.tv_scrub_pii(c->>'after'), '')) > 110 then left(public.tv_scrub_pii(c->>'after'), 110) || '…'
              else coalesce(public.tv_scrub_pii(c->>'after'), '')
            end
          )
        else
          jsonb_build_object(
            'field', c->>'field',
            'label', coalesce(c->>'label', c->>'field'),
            'before', public.tv_scrub_pii(c->>'before'),
            'after', coalesce(public.tv_scrub_pii(c->>'after'), '')
          )
      end
    ),
    '[]'::jsonb
  )
  from jsonb_array_elements(coalesce(p_changes, '[]'::jsonb)) c
  where coalesce(c->>'field', '') not in ('maps', 'location');
$$;

notify pgrst, 'reload schema';
