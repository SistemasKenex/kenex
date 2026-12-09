-- 0491 · Plantillas de todos los tipos (imagen, video, documento, ubicación, carrusel, oferta por tiempo limitado, cupón):
-- los valores fijos de la campaña (enlace de la imagen, cupón, vencimiento, imágenes de las tarjetas) también pasan a cada
-- destinatario, que es lo que lee el motor al enviar.
begin;
create or replace function public.campaign_approve(p_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.campaigns; a public.audiences; t public.wa_templates; v_n int; v_ok int; v_var text;
begin
  select * into c from public.campaigns where id = p_id for update;
  if c.id is null then raise exception 'Esa campaña ya no existe'; end if;
  if not (app.is_platform_admin() or app.can(c.country, 'campanas', 'approve')) then raise exception 'Tu rol no aprueba campañas' using errcode = '42501'; end if;
  if c.status <> 'pending_approval' then raise exception 'La campaña no está esperando aprobación'; end if;
  if c.created_by = auth.uid() then raise exception 'La aprueba otra persona, no quien la creó'; end if;
  select * into t from public.wa_templates where id = c.template_id;
  if t.status <> 'approved' then raise exception 'La plantilla ya no está aprobada en Meta (%).', t.status; end if;
  select * into a from public.audiences where id = c.audience_id;

  delete from public.campaign_recipients where campaign_id = p_id;
  -- contacts from an uploaded list that are not in Kenex yet
  insert into public.contacts (country, phone_e164, attrs)
  select c.country, x.ph, jsonb_build_object('source', 'campaign_import', 'campaign_id', p_id)
    from (select distinct regexp_replace(e, '[^0-9+]', '', 'g') ph from jsonb_array_elements_text(coalesce(a.definition->'phones', '[]'::jsonb)) e) x
   where x.ph ~ '^\+[1-9][0-9]{7,14}$'
     and not exists (select 1 from public.contacts k where k.country = c.country and k.phone_e164 = x.ph and k.merged_into is null);

  insert into public.campaign_recipients (campaign_id, country, contact_id, phone_e164, wa_id, status, skip_reason, variables)
  select p_id, c.country, r.contact_id, r.phone, regexp_replace(coalesce(r.phone, ''), '\D', '', 'g'),
         case when r.skip_reason is null then 'queued' else 'skipped' end, r.skip_reason,
         coalesce((select jsonb_object_agg(b.key,
                    case b.value->>'source'
                      when 'contact.first_name' then coalesce(kenex_meta.first_name(r.name, b.value->>'fallback'), 'cliente')
                      when 'contact.name' then coalesce(kenex_meta.full_name(r.name, b.value->>'fallback'), 'cliente')
                      else coalesce(b.value->>'value', '') end)
                     from jsonb_each(c.var_bindings) b), '{}'::jsonb)
    from kenex_meta.audience_rows(c.country, c.brand, a.definition, p_id) r
   order by (r.skip_reason is null) desc, r.contact_id;  -- skipped rows are kept for the report

  -- max_recipients: the rest of the eligible ones are left out
  if c.max_recipients is not null then
    update public.campaign_recipients set status = 'skipped', skip_reason = 'max_recipients'
     where id in (select id from public.campaign_recipients where campaign_id = p_id and status = 'queued'
                   order by contact_id offset c.max_recipients);
  end if;
  select count(*), count(*) filter (where status = 'queued') into v_n, v_ok from public.campaign_recipients where campaign_id = p_id;
  if v_ok = 0 then raise exception 'Nadie de la audiencia puede recibirla (revisa las exclusiones)'; end if;

  update public.campaigns set status = 'scheduled', approved_by = auth.uid(), approved_at = now(), audience_frozen_at = now(),
         scheduled_at = case when send_mode = 'now' then now() else scheduled_at end,
         est_cost_usd = v_ok * coalesce((select marketing_cost_usd from public.campaign_settings where country = c.country), 0)
   where id = p_id;
  update public.audiences set estimated_count = v_ok, last_counted_at = now() where id = a.id;
  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (auth.uid(), 'campaign.approve', 'campaign', p_id, jsonb_build_object('name', c.name, 'recipients', v_ok, 'skipped', v_n - v_ok));
  return jsonb_build_object('recipients', v_ok, 'skipped', v_n - v_ok);
end $$;

-- video de hasta 16 MB (Meta); imagen hasta 5 MB se valida en el panel
update storage.buckets set file_size_limit = 16777216 where id = 'campaign-media';

commit;
