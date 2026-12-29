-- 0616: sección de Panamá, separada de Venezuela, lista para conectar sus dos números de WhatsApp.
-- Pedido de Gabriel (28-dic). Abre el país en el selector con sus embudos, colas, horario, etiquetas y bandejas propias.
-- Los canales quedan «pending_setup» y Nova apagada (ai_mode = 'off'): no entra ni sale ningún mensaje hasta suscribir las
-- cuentas de WhatsApp a la app de Kenex y activar los canales (docs/PANAMA.md). Ningún usuario de Venezuela ve Panamá.
begin;

insert into public.country_brands (country, brand, store_domain, store_url, whatsapp_public, active) values
  ('PA', 'cubitt', 'cubitt.com.pa', 'https://cubitt.com.pa', '+50768605110', true),
  ('PA', 'casio', 'casiostore.kenex.com.pa', 'https://casiostore.kenex.com.pa', '+50765467526', true)
on conflict (country, brand) do nothing;

-- Mismos embudos y etapas que Venezuela, con filas propias: cambiar uno no toca al otro
insert into public.pipelines (country, vertical, name)
select 'PA', p.vertical, p.name from public.pipelines p where p.country = 'VE' and p.active
on conflict (country, vertical) do nothing;

insert into public.pipeline_stages (pipeline_id, position, key, name, kind, color, sla_minutes)
select pa.id, s.position, s.key, s.name, s.kind, s.color, s.sla_minutes
  from public.pipeline_stages s
  join public.pipelines ve on ve.id = s.pipeline_id and ve.country = 'VE'
  join public.pipelines pa on pa.country = 'PA' and pa.vertical = ve.vertical
 where s.active
on conflict (pipeline_id, key) do nothing;

insert into public.queues (country, name, brand, vertical) values
  ('PA', 'PA · Cubitt · Ventas', 'cubitt', 'ventas'),
  ('PA', 'PA · Casio · Ventas', 'casio', 'ventas'),
  ('PA', 'PA · Pedidos y postventa', null, 'pedidos'),
  ('PA', 'PA · Información general', null, 'info'),
  ('PA', 'PA · Garantías retail', null, 'garantias'),
  ('PA', 'PA · Garantías al mayor', null, 'garantias_mayor')
on conflict (country, name) do nothing;

-- Cashea no existe en Panamá
insert into public.conversation_label_defs (country, key, name, color, description, auto_rule, position, sees_unlabeled)
select 'PA', d.key, d.name, d.color,
       case d.key when 'web' then 'Pedido de la tienda web Shopify de Panamá.' else d.description end,
       d.auto_rule, d.position, d.sees_unlabeled
  from public.conversation_label_defs d
 where d.country = 'VE' and d.active and d.key <> 'cashea'
   and not exists (select 1 from public.conversation_label_defs x where x.country = 'PA' and x.key = d.key);

-- Lunes a viernes de 8 a 5: horario de soporte del Manual Regional de Postventa (por confirmar con el equipo de Panamá)
insert into public.business_hours (country, brand, weekday, open_time, close_time)
select 'PA', null, d, '08:00', '17:00' from generate_series(1, 5) d
 where not exists (select 1 from public.business_hours where country = 'PA');

insert into public.followup_settings (country, interval_hours, max_followups)
select 'PA', interval_hours, max_followups from public.followup_settings where country = 'VE'
on conflict (country) do nothing;
-- Avisos de pedido y solicitudes desde Odoo: apagados hasta conectar el Odoo de Panamá
insert into public.order_notify_settings (country, enabled, received_enabled, agencies) values ('PA', false, false, '{}')
on conflict (country) do nothing;
insert into public.warehouse_settings (country, odoo_enabled) values ('PA', false)
on conflict (country) do nothing;

with acc as (
  insert into public.channel_accounts (country, brand, kind, name, external_id, waba_id, token_secret_name, status, config)
  select 'PA', v.brand, 'whatsapp', v.name, v.phone_id, v.waba, 'META_SYSTEM_USER_TOKEN', 'pending_setup',
         jsonb_build_object('phone_e164', v.e164, 'display_phone_number', v.display)
    from (values
      ('cubitt', 'Cubitt PA · WhatsApp', '1148723401648950', '1401161895390704', '+50768605110', '+507 6860-5110'),
      ('casio', 'Casio PA · WhatsApp', '1027426783796639', '2260845124744525', '+50765467526', '+507 6546-7526')) v(brand, name, phone_id, waba, e164, display)
   where not exists (select 1 from public.channel_accounts c where c.kind = 'whatsapp' and c.external_id = v.phone_id)
  returning id, brand, name
)
insert into public.inboxes (country, brand, name, channel_account_id, queue_id, ai_mode, debounce_ms)
select 'PA', acc.brand, acc.name, acc.id, q.id, 'off', 8000
  from acc join public.queues q on q.country = 'PA' and q.brand = acc.brand and q.vertical = 'ventas';

-- «6860-5110» → +50768605110 (antes quedaba +68605110)
create or replace function app.phone_e164(p text, p_default_cc text default '58')
returns text
language plpgsql
immutable parallel safe
set search_path to ''
as $function$
declare d text;
begin
  if p is null then return null; end if;
  d := regexp_replace(p, '\D', '', 'g');
  if d = '' then return null; end if;
  if btrim(p) like '+%' then return '+' || d; end if;
  if d like '00%' then return '+' || substr(d, 3); end if;
  if p_default_cc = '507' and length(d) in (7, 8) then return '+507' || d; end if;  -- 0616: fijo 7 dígitos, móvil 8
  if d like '0%' and length(d) = 11 then return '+' || p_default_cc || substr(d, 2); end if;
  if length(d) = 10 and p_default_cc = '58' and d like '4%' then return '+58' || d; end if;
  if d like p_default_cc || '%' and length(d) >= 11 then return '+' || d; end if;
  return '+' || d;
end $function$;

alter table public.contacts drop constraint contacts_doc_number_chk;
alter table public.contacts add constraint contacts_doc_number_chk check (
  doc_number is null or doc_number ~ '^[VEJPG]?[0-9]{5,10}$' or (country = 'PA' and doc_number ~ '^[A-Z0-9][A-Z0-9-]{3,19}$'));

-- Documento de Panamá en la ficha: 8-123-4567, E-8-12345, PE-1-234, RUC o pasaporte (los guiones importan). VE no cambia.
do $$
declare
  f text := replace(pg_get_functiondef('public.update_contact(uuid,jsonb)'::regprocedure), E'\r', '');
  n text;
begin
  if f like '%0616%' then return; end if;
  n := replace(f, $a$if v_doc is not null and v_doc !~ '^[VEJPG]?[0-9]{5,10}$' then$a$,
    $b$if k.country = 'PA' then  -- 0616
      v_doc := nullif(upper(regexp_replace(coalesce(p_patch->>'doc_number', ''), '\s', '', 'g')), '');
      if v_doc is not null and v_doc !~ '^[A-Z0-9][A-Z0-9-]{3,19}$' then
        raise exception 'Documento inválido: escribe la cédula (8-123-4567), el RUC o el pasaporte' using errcode = '22023';
      end if;
    elsif v_doc is not null and v_doc !~ '^[VEJPG]?[0-9]{5,10}$' then$b$);
  if n = f then raise exception '0616: update_contact changed, review the document rule'; end if;
  execute n;
end $$;

update public.countries set active = true where code = 'PA' and not active;

commit;

notify pgrst, 'reload schema';
