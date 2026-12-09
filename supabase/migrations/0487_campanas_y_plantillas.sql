-- 0487 · Campañas y plantillas de WhatsApp (Gabriel, 9-dic-2026: «haz todo el módulo de campañas y plantillas de
-- WhatsApp ahora que ya tenemos todo conectado»). Usa el esquema de 0006 (PLAN §6b) y le agrega:
--   · permisos «plantillas» y «campanas» (+ «aprobar») en Roles y permisos;
--   · reglas por país (consentimiento, horario sin envíos, tope de frecuencia);
--   · motor de audiencias con las exclusiones obligatorias y su conteo por motivo;
--   · ciclo de la campaña: borrador → aprobación de otra persona → programada → enviando → terminada;
--   · estados por destinatario desde el webhook de Meta, respuestas, bajas y conversación que hereda la campaña.
begin;

-- ───────────────────────────── permisos ─────────────────────────────
create or replace function app.permission_catalog()
returns jsonb language sql immutable set search_path = '' as $$
  select '[
    {"key":"conversaciones","name":"Conversaciones (Inbox)","actions":["view","create","edit","delete"],"extra":{"see_others":"Ver conversaciones de otros asesores","assign":"Asignar y reasignar a otros asesores"}},
    {"key":"contactos","name":"Contactos","actions":["view","edit","delete"]},
    {"key":"etapas","name":"Etapas","actions":["view","edit"],"extra":{"close":"Mover a etapas de cierre (ganada, perdida, respondida, resuelta)"}},
    {"key":"etiquetas","name":"Etiquetas","actions":["view","create","edit","delete"]},
    {"key":"pedidos","name":"Pedidos","actions":["view"]},
    {"key":"conocimiento","name":"Base de conocimiento","actions":["view","create","edit","delete"]},
    {"key":"novedades","name":"Novedades","actions":["view","create","edit","delete"]},
    {"key":"respuestas","name":"Respuestas rápidas","actions":["view","create","edit","delete"]},
    {"key":"plantillas","name":"Plantillas de WhatsApp","actions":["view","create","edit","delete"],"extra":{"send":"Enviar plantillas desde el Inbox (ventana de 24 h cerrada)"}},
    {"key":"campanas","name":"Campañas de WhatsApp","actions":["view","create","edit","delete"],"extra":{"approve":"Aprobar campañas de otras personas"}},
    {"key":"agente","name":"Agente IA","actions":["view","edit"]},
    {"key":"catalogo","name":"Catálogo","actions":["view"]},
    {"key":"chat_links","name":"Chat links","actions":["view","create","edit","delete"]},
    {"key":"equipo","name":"Equipo, colas y horarios","actions":["view","edit"]},
    {"key":"analitica","name":"Analítica","actions":["view"]},
    {"key":"encuestas","name":"Encuestas","actions":["view"]},
    {"key":"alertas","name":"Alertas del vigilante","actions":["view","edit"]},
    {"key":"usuarios","name":"Usuarios","actions":["view","create","edit","delete"]},
    {"key":"roles","name":"Roles y permisos","actions":["view","create","edit","delete"]},
    {"key":"configuracion","name":"Configuración y conexiones","actions":["view","edit"]}
  ]'::jsonb
$$;

-- system roles: admin everything; supervisor sees and approves; campaigns builds; advisors send templates from the Inbox
update public.roles set permissions = permissions
  || jsonb_build_object('plantillas', '{"view":true,"create":true,"edit":true,"delete":true,"send":true}'::jsonb,
                        'campanas', '{"view":true,"create":true,"edit":true,"delete":true,"approve":true}'::jsonb)
 where key = 'admin';
update public.roles set permissions = permissions
  || jsonb_build_object('plantillas', '{"view":true,"send":true}'::jsonb, 'campanas', '{"view":true,"approve":true}'::jsonb)
 where key = 'supervisor';
update public.roles set permissions = permissions
  || jsonb_build_object('plantillas', '{"view":true,"create":true,"edit":true,"delete":true}'::jsonb,
                        'campanas', '{"view":true,"create":true,"edit":true,"delete":true}'::jsonb)
 where key = 'campaigns';
update public.roles set permissions = permissions || jsonb_build_object('plantillas', '{"view":true,"send":true}'::jsonb)
 where key = 'agent';

-- ───────────────────────────── reglas por país ─────────────────────────────
create table if not exists public.campaign_settings (
  country        text primary key references public.countries(code),
  -- inbound: quien nos escribió por WhatsApp a esa marca cuenta como consentimiento, salvo baja
  -- explicit: solo contactos con consentimiento registrado (formulario, importación, checkout…)
  consent_rule   text not null default 'inbound' check (consent_rule in ('inbound','explicit')),
  quiet_from     time not null default '21:00',
  quiet_to       time not null default '08:00',
  frequency_days int  not null default 7 check (frequency_days between 1 and 90),
  marketing_cost_usd numeric(8,4),   -- costo por mensaje de marketing entregado (PLAN §6b.3: VE 0,074, fuente investigacion/10)
  updated_by     uuid references public.profiles(id),
  updated_at     timestamptz not null default now()
);
insert into public.campaign_settings (country, marketing_cost_usd) values ('VE', 0.074), ('PA', 0.074), ('CO', 0.0125)
on conflict (country) do nothing;
alter table public.campaign_settings enable row level security;
drop policy if exists campaign_settings_select on public.campaign_settings;
create policy campaign_settings_select on public.campaign_settings for select to authenticated
  using (country = any ((select app.countries_can('campanas', 'view'))::text[]));
drop policy if exists campaign_settings_update on public.campaign_settings;
create policy campaign_settings_update on public.campaign_settings for update to authenticated
  using (country = any ((select app.countries_can('campanas', 'approve'))::text[]))
  with check (country = any ((select app.countries_can('campanas', 'approve'))::text[]));

-- ───────────────────────────── RLS por permiso ─────────────────────────────
drop policy if exists wa_templates_all on public.wa_templates;
drop policy if exists wa_templates_select on public.wa_templates;
create policy wa_templates_select on public.wa_templates for select to authenticated
  using (country = any ((select app.countries_can('plantillas', 'view'))::text[]) and app.brand_ok(country, brand));
drop policy if exists wa_template_events_select on public.wa_template_events;
create policy wa_template_events_select on public.wa_template_events for select to authenticated
  using (exists (select 1 from public.wa_templates t where t.id = template_id
                  and t.country = any ((select app.countries_can('plantillas', 'view'))::text[])));
drop policy if exists audiences_all on public.audiences;
drop policy if exists audiences_select on public.audiences;
create policy audiences_select on public.audiences for select to authenticated
  using (country = any ((select app.countries_can('campanas', 'view'))::text[]));
drop policy if exists campaigns_select on public.campaigns;
drop policy if exists campaigns_insert on public.campaigns;
drop policy if exists campaigns_update on public.campaigns;
drop policy if exists campaigns_delete on public.campaigns;
create policy campaigns_select on public.campaigns for select to authenticated
  using (country = any ((select app.countries_can('campanas', 'view'))::text[]) and app.brand_ok(country, brand));
drop policy if exists campaign_variants_all on public.campaign_variants;
drop policy if exists campaign_variants_select on public.campaign_variants;
create policy campaign_variants_select on public.campaign_variants for select to authenticated
  using (exists (select 1 from public.campaigns c where c.id = campaign_id));
drop policy if exists campaign_recipients_select on public.campaign_recipients;
create policy campaign_recipients_select on public.campaign_recipients for select to authenticated
  using (country = any ((select app.countries_can('campanas', 'view'))::text[]));
drop policy if exists campaign_clicks_select on public.campaign_clicks;
create policy campaign_clicks_select on public.campaign_clicks for select to authenticated
  using (exists (select 1 from public.campaign_recipients r where r.id = recipient_id));
drop policy if exists consents_select on public.consents;
drop policy if exists consents_insert on public.consents;
create policy consents_select on public.consents for select to authenticated
  using (country = any ((select app.countries_can('campanas', 'view'))::text[]) or app.can_see_contact(contact_id));
create policy consents_insert on public.consents for insert to authenticated
  with check (app.can_edit_contact(contact_id) and captured_by = (select auth.uid()));

-- the approver needs «Aprobar campañas» (was: admin/supervisor role)
create or replace function kenex_meta.campaigns_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if tg_op = 'UPDATE' and old.approved_by is not null
     and (new.template_id is distinct from old.template_id
          or new.audience_id is distinct from old.audience_id
          or new.channel_account_id is distinct from old.channel_account_id)
     and new.status not in ('draft','pending_approval','cancelled') then
    raise exception 'La campaña ya está aprobada: plantilla, audiencia y número no se cambian (devuélvela a borrador)'
      using errcode = 'check_violation';
  end if;
  if tg_op = 'UPDATE' and new.status in ('draft','pending_approval') and old.status not in ('draft','pending_approval') then
    new.approved_by := null; new.approved_at := null; new.audience_frozen_at := null;
  end if;
  if new.approved_by is not null and (tg_op = 'INSERT' or new.approved_by is distinct from old.approved_by) then
    if v_uid is not null and new.approved_by <> v_uid then
      raise exception 'approved_by must be the approving user' using errcode = 'insufficient_privilege';
    end if;
    if v_uid is not null and not app.can(new.country, 'campanas', 'approve') then
      raise exception 'Tu rol no puede aprobar campañas' using errcode = 'insufficient_privilege';
    end if;
    new.approved_at := coalesce(new.approved_at, now());
  end if;
  if new.status = 'pending_approval' and (tg_op = 'INSERT' or old.status <> 'pending_approval') then
    new.submitted_at := now();
  end if;
  return new;
end $$;

-- ───────────────────────────── plantillas: texto con variables ─────────────────────────────
-- body text of a template with {{n}}/{{name}} replaced by the given values (for the thread and the preview)
create or replace function kenex_meta.tpl_render(p_text text, p_vars jsonb)
returns text language plpgsql immutable set search_path = '' as $$
declare k text; v text; t text := coalesce(p_text, '');
begin
  for k, v in select key, value #>> '{}' from jsonb_each(coalesce(p_vars, '{}'::jsonb)) loop
    t := replace(t, '{{' || k || '}}', coalesce(v, ''));
  end loop;
  return t;
end $$;

-- ───────────────────────────── audiencias ─────────────────────────────
-- Candidates of an audience with the first exclusion that applies (null = will be sent).
-- p_def: {"brand_only":true,"verticals":[],"stages":[],"labels":[],"intents":[],"last_contact_days":180,
--         "inactive_days":null,"has_order":null,"phones":["+58…"]}
create or replace function kenex_meta.audience_rows(p_country text, p_brand text, p_def jsonb, p_exclude_campaign uuid default null)
returns table(contact_id uuid, phone text, name text, skip_reason text)
language plpgsql stable security definer set search_path = '' as $$
declare
  st public.campaign_settings;
  v_phones text[] := array(select regexp_replace(x, '[^0-9+]', '', 'g') from jsonb_array_elements_text(coalesce(p_def->'phones', '[]'::jsonb)) x);
  v_verticals text[] := array(select jsonb_array_elements_text(coalesce(p_def->'verticals', '[]'::jsonb)));
  v_stages text[] := array(select jsonb_array_elements_text(coalesce(p_def->'stages', '[]'::jsonb)));
  v_labels text[] := array(select jsonb_array_elements_text(coalesce(p_def->'labels', '[]'::jsonb)));
  v_intents text[] := array(select jsonb_array_elements_text(coalesce(p_def->'intents', '[]'::jsonb)));
  v_last int := nullif(p_def->>'last_contact_days', '')::int;
  v_inactive int := nullif(p_def->>'inactive_days', '')::int;
  v_has_order boolean := nullif(p_def->>'has_order', '')::boolean;
  v_brand_only boolean := coalesce(nullif(p_def->>'brand_only', '')::boolean, true);
  v_csv boolean := cardinality(v_phones) > 0;
begin
  select * into st from public.campaign_settings s where s.country = p_country;
  if st.country is null then st.consent_rule := 'inbound'; st.frequency_days := 7; end if;
  return query
  with base as (
    select k.id, k.phone_e164, k.name,
           (v_csv and regexp_replace(coalesce(k.phone_e164, ''), '[^0-9+]', '', 'g') = any (v_phones)) as from_csv
      from public.contacts k
     where k.country = p_country and k.merged_into is null
       and (
         (v_csv and regexp_replace(coalesce(k.phone_e164, ''), '[^0-9+]', '', 'g') = any (v_phones))
         or (not v_csv and exists (
           select 1 from public.conversations c
             left join public.pipeline_stages s on s.id = c.stage_id
            where c.contact_id = k.id and c.country = p_country
              and not ('test' = any (coalesce(c.labels, '{}')))
              and (not v_brand_only or p_brand is null or c.brand = p_brand)
              and (cardinality(v_verticals) = 0 or c.vertical = any (v_verticals))
              and (cardinality(v_stages) = 0 or s.key = any (v_stages))
              and (cardinality(v_labels) = 0 or c.labels && v_labels)
              and (cardinality(v_intents) = 0 or c.intent = any (v_intents))
              and (v_last is null or coalesce(c.last_inbound_at, c.created_at) >= now() - make_interval(days => v_last))
              and (v_has_order is null or v_has_order = exists (select 1 from public.conversation_orders o where o.conversation_id = c.id))))
       )
       and (v_inactive is null or not exists (
             select 1 from public.conversations c2 where c2.contact_id = k.id
                and coalesce(c2.last_inbound_at, c2.created_at) >= now() - make_interval(days => v_inactive)))
  ),
  marks as (
    select b.*,
      (select c.status = 'opted_out' from public.consents c
        where c.contact_id = b.id and c.purpose = 'marketing' and (c.brand is null or c.brand = p_brand)
        order by c.created_at desc limit 1) as opted_out,
      exists (select 1 from public.consents c where c.contact_id = b.id and c.purpose = 'marketing' and c.status = 'opted_in'
                and (c.brand is null or c.brand = p_brand)) as consent_explicit,
      exists (select 1 from public.conversations c where c.contact_id = b.id and c.channel_kind = 'whatsapp'
                and c.last_inbound_at is not null and (p_brand is null or c.brand = p_brand)) as wrote_whatsapp,
      exists (select 1 from public.campaign_recipients r where r.contact_id = b.id
                and r.error_code = 131026 and r.failed_at > now() - interval '90 days') as unreachable,
      exists (select 1 from public.campaign_recipients r where r.contact_id = b.id
                and r.error_code = 131049 and r.failed_at > now() - interval '24 hours') as meta_limit,
      exists (select 1 from public.campaign_recipients r join public.campaigns cp on cp.id = r.campaign_id
               where r.contact_id = b.id and cp.id is distinct from p_exclude_campaign
                 and r.sent_at > now() - make_interval(days => st.frequency_days)) as freq,
      exists (select 1 from public.conversations c where c.contact_id = b.id and c.status in ('open','pending')
                and c.handled_by = 'human') as open_human
      from base b
  )
  select m.id, m.phone_e164, m.name,
         case
           when m.phone_e164 is null or m.phone_e164 !~ '^\+[1-9][0-9]{7,14}$' then 'unreachable'
           when coalesce(m.opted_out, false) then 'opted_out'
           when not (m.consent_explicit or m.from_csv or (st.consent_rule = 'inbound' and m.wrote_whatsapp)) then 'no_marketing_consent'
           when m.phone_e164 like '+1%' then 'us_numbers'
           when m.phone_e164 ~ '^\+(53|98|850|963)' then 'sanctioned_countries'
           when m.unreachable then 'unreachable'
           when m.meta_limit then 'meta_per_user_limit_24h'
           when m.freq then 'frequency_cap'
           when m.open_human then 'open_human_conversation'
         end
    from marks m;
end $$;

-- preview for the wizard: counts, exclusions by reason, estimated cost and a sample
create or replace function public.audience_preview(p_country text, p_brand text, p_definition jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb; v_cost numeric;
begin
  if not (app.is_platform_admin() or app.can(p_country, 'campanas', 'view')) then
    raise exception 'Tu rol no ve campañas' using errcode = 'insufficient_privilege';
  end if;
  select marketing_cost_usd into v_cost from public.campaign_settings where country = p_country;
  with r as (select * from kenex_meta.audience_rows(p_country, p_brand, coalesce(p_definition, '{}'::jsonb)))
  select jsonb_build_object(
    'total', count(*),
    'eligible', count(*) filter (where skip_reason is null),
    'excluded', coalesce((select jsonb_object_agg(skip_reason, n) from (select skip_reason, count(*) n from r where skip_reason is not null group by 1) x), '{}'::jsonb),
    'cost_per_msg', v_cost,
    'est_cost_usd', round(count(*) filter (where skip_reason is null) * coalesce(v_cost, 0), 2),
    'sample', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'phone', phone)) from (select name, phone from r where skip_reason is null limit 8) s), '[]'::jsonb))
    into v from r;
  return v;
end $$;
revoke all on function public.audience_preview(text, text, jsonb) from public, anon;
grant execute on function public.audience_preview(text, text, jsonb) to authenticated;

-- ───────────────────────────── campañas: ciclo ─────────────────────────────
create or replace function public.campaign_save(p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid := nullif(p->>'id', '')::uuid;
  c public.campaigns;
  v_country text := coalesce(p->>'country', 'VE');
  v_acc public.channel_accounts;
  v_tpl public.wa_templates;
  v_aud uuid;
begin
  if v_id is not null then
    select * into c from public.campaigns where id = v_id for update;
    if c.id is null then raise exception 'Esa campaña ya no existe'; end if;
    v_country := c.country;
    if c.status not in ('draft','pending_approval') then raise exception 'Solo se editan campañas en borrador'; end if;
    if not app.can(v_country, 'campanas', 'edit') then raise exception 'Tu rol no edita campañas' using errcode = '42501'; end if;
  elsif not app.can(v_country, 'campanas', 'create') then
    raise exception 'Tu rol no crea campañas' using errcode = '42501';
  end if;
  select * into v_acc from public.channel_accounts where id = (p->>'channel_account_id')::uuid and kind = 'whatsapp' and country = v_country;
  if v_acc.id is null then raise exception 'Elige el número de WhatsApp'; end if;
  if not app.brand_ok(v_country, v_acc.brand) then raise exception 'No trabajas esa marca' using errcode = '42501'; end if;
  if nullif(p->>'template_id', '') is not null then
    select * into v_tpl from public.wa_templates where id = (p->>'template_id')::uuid;
    if v_tpl.channel_account_id is distinct from v_acc.id then raise exception 'La plantilla es de otro número'; end if;
  end if;
  if trim(coalesce(p->>'name', '')) = '' then raise exception 'Ponle un nombre a la campaña'; end if;

  -- the audience lives in its own row (one per campaign)
  v_aud := c.audience_id;
  if v_aud is null then
    insert into public.audiences (country, brand, name, kind, definition)
    values (v_country, v_acc.brand, trim(p->>'name'), case when jsonb_array_length(coalesce(p->'audience'->'phones', '[]'::jsonb)) > 0 then 'upload' else 'dynamic' end,
            coalesce(p->'audience', '{}'::jsonb))
    returning id into v_aud;
  else
    update public.audiences set definition = coalesce(p->'audience', '{}'::jsonb), name = trim(p->>'name'), brand = v_acc.brand,
           kind = case when jsonb_array_length(coalesce(p->'audience'->'phones', '[]'::jsonb)) > 0 then 'upload' else 'dynamic' end
     where id = v_aud;
  end if;

  if v_id is null then
    insert into public.campaigns (country, brand, channel_account_id, audience_id, template_id, name, objective, send_mode,
                                  scheduled_at, timezone, quiet_hours, rate_limit_mps, max_recipients, var_bindings)
    values (v_country, v_acc.brand, v_acc.id, v_aud, v_tpl.id, trim(p->>'name'), nullif(p->>'objective', ''),
            coalesce(nullif(p->>'send_mode', ''), 'now'), nullif(p->>'scheduled_at', '')::timestamptz, 'America/Caracas',
            p->'quiet_hours', coalesce(nullif(p->>'rate_limit_mps', '')::int, 20), nullif(p->>'max_recipients', '')::int,
            coalesce(p->'var_bindings', '{}'::jsonb))
    returning id into v_id;
  else
    update public.campaigns set channel_account_id = v_acc.id, brand = v_acc.brand, template_id = v_tpl.id, name = trim(p->>'name'),
           objective = nullif(p->>'objective', ''), send_mode = coalesce(nullif(p->>'send_mode', ''), 'now'),
           scheduled_at = nullif(p->>'scheduled_at', '')::timestamptz, quiet_hours = p->'quiet_hours',
           rate_limit_mps = coalesce(nullif(p->>'rate_limit_mps', '')::int, 20), max_recipients = nullif(p->>'max_recipients', '')::int,
           var_bindings = coalesce(p->'var_bindings', '{}'::jsonb), status = 'draft', rejection_reason = null
     where id = v_id;
  end if;
  return v_id;
end $$;

create or replace function public.campaign_submit(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare c public.campaigns; t public.wa_templates;
begin
  select * into c from public.campaigns where id = p_id for update;
  if c.id is null or not app.can(c.country, 'campanas', 'edit') then raise exception 'No puedes enviar esta campaña a aprobación' using errcode = '42501'; end if;
  if c.status <> 'draft' then raise exception 'Solo un borrador va a aprobación'; end if;
  select * into t from public.wa_templates where id = c.template_id;
  if t.id is null then raise exception 'Elige una plantilla'; end if;
  if t.status <> 'approved' then raise exception 'La plantilla aún no está aprobada por Meta (%).', t.status; end if;
  if c.send_mode = 'scheduled' and (c.scheduled_at is null or c.scheduled_at < now()) then raise exception 'Elige una fecha de envío futura'; end if;
  update public.campaigns set status = 'pending_approval' where id = p_id;
  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (auth.uid(), 'campaign.submit', 'campaign', p_id, jsonb_build_object('name', c.name));
end $$;

-- approve = freeze the audience into campaign_recipients (with each skip reason) and schedule it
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
                      when 'contact.first_name' then coalesce(nullif(split_part(btrim(r.name), ' ', 1), ''), b.value->>'fallback', 'cliente')
                      when 'contact.name' then coalesce(nullif(btrim(r.name), ''), b.value->>'fallback', 'cliente')
                      else coalesce(b.value->>'value', '') end)
                     from jsonb_each(c.var_bindings) b where b.key <> 'header_media'), '{}'::jsonb)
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

create or replace function public.campaign_set_status(p_id uuid, p_action text, p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare c public.campaigns;
begin
  select * into c from public.campaigns where id = p_id for update;
  if c.id is null then raise exception 'Esa campaña ya no existe'; end if;
  case p_action
    when 'reject' then
      if not (app.is_platform_admin() or app.can(c.country, 'campanas', 'approve')) then raise exception 'Tu rol no aprueba campañas' using errcode = '42501'; end if;
      if c.status <> 'pending_approval' then raise exception 'No está esperando aprobación'; end if;
      update public.campaigns set status = 'draft', rejection_reason = nullif(trim(coalesce(p_reason, '')), '') where id = p_id;
    when 'back_to_draft' then
      if not app.can(c.country, 'campanas', 'edit') then raise exception 'Tu rol no edita campañas' using errcode = '42501'; end if;
      if c.status not in ('pending_approval','scheduled') then raise exception 'Solo se devuelve a borrador antes de empezar a enviar'; end if;
      delete from public.campaign_recipients where campaign_id = p_id;
      update public.campaigns set status = 'draft' where id = p_id;
    when 'pause' then
      if not (app.can(c.country, 'campanas', 'edit') or app.can(c.country, 'campanas', 'approve')) then raise exception 'Sin permiso' using errcode = '42501'; end if;
      if c.status not in ('scheduled','sending') then raise exception 'Solo se pausa una campaña programada o enviando'; end if;
      update public.campaigns set status = 'paused', paused_reason = coalesce(nullif(trim(coalesce(p_reason, '')), ''), 'Pausada a mano') where id = p_id;
    when 'resume' then
      if not (app.is_platform_admin() or app.can(c.country, 'campanas', 'approve')) then raise exception 'Reanudar la decide quien aprueba campañas' using errcode = '42501'; end if;
      if c.status <> 'paused' then raise exception 'No está pausada'; end if;
      update public.campaigns set status = case when started_at is null then 'scheduled' else 'sending' end, paused_reason = null where id = p_id;
    when 'cancel' then
      if not (app.can(c.country, 'campanas', 'edit') or app.can(c.country, 'campanas', 'approve')) then raise exception 'Sin permiso' using errcode = '42501'; end if;
      if c.status in ('done','cancelled') then raise exception 'Ya terminó'; end if;
      update public.campaign_recipients set status = 'skipped', skip_reason = 'cancelled' where campaign_id = p_id and status = 'queued';
      update public.campaigns set status = 'cancelled', finished_at = now() where id = p_id;
    when 'delete' then
      if not app.can(c.country, 'campanas', 'delete') then raise exception 'Tu rol no elimina campañas' using errcode = '42501'; end if;
      if c.status not in ('draft','cancelled') or c.started_at is not null then raise exception 'Solo se eliminan borradores; una campaña enviada queda en el historial'; end if;
      delete from public.campaign_recipients where campaign_id = p_id;
      delete from public.campaigns where id = p_id;
      delete from public.audiences where id = c.audience_id;
    else raise exception 'Acción desconocida';
  end case;
  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (auth.uid(), 'campaign.' || p_action, 'campaign', p_id, jsonb_build_object('name', c.name, 'reason', p_reason));
end $$;

-- funnel of a campaign (recipients, exclusions, delivery, replies, cost)
create or replace function public.campaign_stats(p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when not exists (select 1 from public.campaigns c where c.id = p_id
                                and (app.is_platform_admin() or app.can(c.country, 'campanas', 'view'))) then null else
  (select jsonb_build_object(
     'total', count(*),
     'skipped', count(*) filter (where r.status = 'skipped'),
     'skipped_by', coalesce((select jsonb_object_agg(skip_reason, n) from (select skip_reason, count(*) n from public.campaign_recipients
                              where campaign_id = p_id and status = 'skipped' group by 1) x), '{}'::jsonb),
     'queued', count(*) filter (where r.status in ('queued','sending')),
     'sent', count(*) filter (where r.sent_at is not null),
     'delivered', count(*) filter (where r.delivered_at is not null),
     'read', count(*) filter (where r.read_at is not null),
     'replied', count(*) filter (where r.replied_at is not null),
     'failed', count(*) filter (where r.status = 'failed'),
     'opted_out', count(*) filter (where r.status = 'opted_out'),
     'failed_by', coalesce((select jsonb_object_agg(coalesce(error_es, error_title, 'Error'), n) from (select error_es, error_title, count(*) n
                              from public.campaign_recipients where campaign_id = p_id and status = 'failed' group by 1, 2) x), '{}'::jsonb),
     'cost_usd', coalesce(sum(r.cost_usd), 0))
     from public.campaign_recipients r where r.campaign_id = p_id) end
$$;

revoke all on function public.campaign_save(jsonb) from public, anon;
revoke all on function public.campaign_submit(uuid) from public, anon;
revoke all on function public.campaign_approve(uuid) from public, anon;
revoke all on function public.campaign_set_status(uuid, text, text) from public, anon;
revoke all on function public.campaign_stats(uuid) from public, anon;
grant execute on function public.campaign_save(jsonb) to authenticated;
grant execute on function public.campaign_submit(uuid) to authenticated;
grant execute on function public.campaign_approve(uuid) to authenticated;
grant execute on function public.campaign_set_status(uuid, text, text) to authenticated;
grant execute on function public.campaign_stats(uuid) to authenticated;

-- ───────────────────────────── motor de envío (lo llama la Edge Function campaign-runner) ─────────────────────────────
-- starts due campaigns and claims the next recipients to send, outside quiet hours
create or replace function kenex_meta.campaign_claim(p_limit int default 200)
returns table(recipient_id uuid, campaign_id uuid, wa_id text, variables jsonb, phone_number_id text, token_secret_name text,
              template_name text, template_language text, header_format text, header_media text, body_text text, buttons jsonb)
language plpgsql security definer set search_path = '' as $$
declare st public.campaign_settings; v_local time; c record;
begin
  update public.campaigns set status = 'sending', started_at = coalesce(started_at, now())
   where status = 'scheduled' and scheduled_at <= now();
  -- the template got paused or disabled in Meta: stop
  update public.campaigns cp set status = 'paused', paused_reason = 'Meta pausó o deshabilitó la plantilla (' || t.status || ')'
    from public.wa_templates t where t.id = cp.template_id and cp.status = 'sending' and t.status <> 'approved';
  for c in select cp.* from public.campaigns cp where cp.status = 'sending' loop
    select * into st from public.campaign_settings where country = c.country;
    v_local := (now() at time zone coalesce(c.timezone, 'America/Caracas'))::time;
    if st.country is not null and (
         (coalesce((c.quiet_hours->>'from')::time, st.quiet_from) > coalesce((c.quiet_hours->>'to')::time, st.quiet_to)
           and (v_local >= coalesce((c.quiet_hours->>'from')::time, st.quiet_from) or v_local < coalesce((c.quiet_hours->>'to')::time, st.quiet_to)))
      or (coalesce((c.quiet_hours->>'from')::time, st.quiet_from) < coalesce((c.quiet_hours->>'to')::time, st.quiet_to)
           and v_local >= coalesce((c.quiet_hours->>'from')::time, st.quiet_from) and v_local < coalesce((c.quiet_hours->>'to')::time, st.quiet_to))) then
      continue;  -- quiet hours: wait
    end if;
    -- nothing left: done
    if not exists (select 1 from public.campaign_recipients r where r.campaign_id = c.id and r.status in ('queued','sending')) then
      update public.campaigns set status = 'done', finished_at = now() where id = c.id;
      continue;
    end if;
    -- too many failures after the first 50: pause to protect the number's quality
    if (select count(*) filter (where r.status = 'failed') * 1.0 / nullif(count(*) filter (where r.sent_at is not null or r.status = 'failed'), 0)
          from public.campaign_recipients r where r.campaign_id = c.id) > 0.3
       and (select count(*) from public.campaign_recipients r where r.campaign_id = c.id and (r.sent_at is not null or r.status = 'failed')) >= 50 then
      update public.campaigns set status = 'paused', paused_reason = 'Más del 30 % de los envíos falló: revisa los errores antes de reanudar' where id = c.id;
      continue;
    end if;
  end loop;

  return query
  with picked as (
    select r.id from public.campaign_recipients r join public.campaigns cp on cp.id = r.campaign_id
     where cp.status = 'sending' and (r.status = 'queued' or (r.status = 'sending' and r.updated_at < now() - interval '10 minutes'))
       and (r.next_attempt_at is null or r.next_attempt_at <= now())
     order by cp.started_at, r.created_at
     limit greatest(1, least(coalesce(p_limit, 200), 500))
     for update of r skip locked
  ), upd as (
    update public.campaign_recipients r set status = 'sending', attempts = r.attempts + 1
      from picked where r.id = picked.id returning r.*
  )
  select u.id, u.campaign_id, u.wa_id, u.variables, a.external_id, a.token_secret_name, t.name, t.language, t.header_format,
         coalesce(cp.var_bindings->'header_media'->>'value', t.header_media_path), t.body_text, t.buttons
    from upd u join public.campaigns cp on cp.id = u.campaign_id
    join public.wa_templates t on t.id = cp.template_id
    join public.channel_accounts a on a.id = cp.channel_account_id;
end $$;

-- result of one send (from the runner)
create or replace function kenex_meta.campaign_sent(p_recipient uuid, p_wamid text, p_error_code int, p_error text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_wamid is not null then
    update public.campaign_recipients set status = 'accepted', wamid = p_wamid, sent_at = now(), error_code = null, error_title = null where id = p_recipient;
  elsif p_error_code in (130429, 131056, 80007) then  -- throughput / pair rate limit: retry later
    update public.campaign_recipients set status = 'queued', next_attempt_at = now() + interval '2 minutes', error_code = p_error_code, error_title = left(p_error, 300)
     where id = p_recipient and attempts < 5;
    update public.campaign_recipients set status = 'failed', failed_at = now(), error_code = p_error_code, error_title = left(p_error, 300),
           error_es = kenex_meta.wa_error_es(p_error_code, p_error)
     where id = p_recipient and status = 'sending';
  else
    update public.campaign_recipients set status = 'failed', failed_at = now(), error_code = p_error_code, error_title = left(p_error, 300),
           error_es = kenex_meta.wa_error_es(p_error_code, p_error)
     where id = p_recipient;
  end if;
end $$;

create or replace function kenex_meta.wa_error_es(p_code int, p_text text)
returns text language sql immutable set search_path = '' as $$
  select case p_code
    when 131026 then 'El número no tiene WhatsApp o no puede recibir el mensaje'
    when 131049 then 'Meta no lo entregó para cuidar la experiencia del usuario (límite de marketing por persona)'
    when 131050 then 'La persona dejó de aceptar mensajes de marketing de esta empresa'
    when 131047 then 'Pasaron más de 24 h desde su último mensaje'
    when 131051 then 'Tipo de mensaje no soportado'
    when 131053 then 'No se pudo subir o descargar la imagen de la plantilla'
    when 132000 then 'La cantidad de variables no coincide con la plantilla'
    when 132001 then 'La plantilla no existe en ese idioma o aún no está aprobada'
    when 132005 then 'El texto con las variables es demasiado largo'
    when 132007 then 'El contenido viola las políticas de Meta'
    when 132012 then 'El formato de una variable no es válido'
    when 132015 then 'La plantilla está pausada por baja calidad'
    when 132016 then 'La plantilla está deshabilitada'
    when 130472 then 'El usuario está en un experimento de Meta y no recibe marketing'
    when 131031 then 'La cuenta de WhatsApp está bloqueada'
    when 131042 then 'Problema con el método de pago de la cuenta de WhatsApp'
    when 368 then 'La cuenta está restringida temporalmente por políticas'
    when 130429 then 'Se superó la velocidad de envío'
    else coalesce(nullif(p_text, ''), 'Error de Meta') end
$$;

-- status webhook of a sent message (sent → delivered → read, or failed)
create or replace function kenex_meta.campaign_status(p_wamid text, p_status text, p_ts timestamptz, p_error_code int, p_error text,
                                                      p_pricing_category text, p_billable boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.campaign_recipients; v_cost numeric;
begin
  select * into r from public.campaign_recipients where wamid = p_wamid;
  if r.id is null then return; end if;
  if p_status = 'failed' then
    update public.campaign_recipients set status = 'failed', failed_at = coalesce(p_ts, now()), error_code = p_error_code, error_title = left(p_error, 300),
           error_es = kenex_meta.wa_error_es(p_error_code, p_error)
     where id = r.id;
    return;
  end if;
  select marketing_cost_usd into v_cost from public.campaign_settings where country = r.country;
  update public.campaign_recipients set
     status = case when status in ('replied','clicked','converted','opted_out') then status
                   when p_status = 'read' then 'read'
                   when p_status = 'delivered' and status not in ('read') then 'delivered'
                   when p_status = 'sent' and status in ('accepted','sending') then 'sent'
                   else status end,
     delivered_at = case when p_status in ('delivered','read') then coalesce(delivered_at, p_ts, now()) else delivered_at end,
     read_at = case when p_status = 'read' then coalesce(read_at, p_ts, now()) else read_at end,
     pricing_category = coalesce(p_pricing_category, pricing_category),
     billable = coalesce(p_billable, billable),
     cost_usd = case when p_status = 'delivered' and coalesce(p_billable, true) and cost_usd is null and coalesce(p_pricing_category, 'marketing') = 'marketing'
                     then v_cost else cost_usd end
   where id = r.id;
  update public.campaigns set actual_cost_usd = (select coalesce(sum(cost_usd), 0) from public.campaign_recipients where campaign_id = r.campaign_id)
   where id = r.campaign_id and p_status = 'delivered';
end $$;

-- an inbound WhatsApp message: reply to a campaign (attribution window) and opt-out keywords
create or replace function kenex_meta.campaign_inbound(p_conversation_id uuid, p_text text)
returns void language plpgsql security definer set search_path = '' as $$
declare c public.conversations; r record; v_norm text;
begin
  select * into c from public.conversations where id = p_conversation_id;
  if c.id is null then return; end if;
  select cr.*, cp.name campaign_name, cp.attribution_window_h, t.body_text into r
    from public.campaign_recipients cr join public.campaigns cp on cp.id = cr.campaign_id
    left join public.wa_templates t on t.id = cp.template_id
   where cr.contact_id = c.contact_id and cr.sent_at is not null and cp.brand is not distinct from c.brand
     and cr.sent_at > now() - make_interval(hours => cp.attribution_window_h)
   order by cr.sent_at desc limit 1;
  v_norm := lower(btrim(translate(coalesce(p_text, ''), 'áéíóúÁÉÍÓÚ', 'aeiouAEIOU')));
  if v_norm ~ '^(no quiero (mas )?promociones|stop|baja|darme de baja|no me escriban( mas)?|no quiero (mas )?mensajes|cancelar suscripcion)[.! ]*$' then
    insert into public.consents (country, contact_id, brand, channel, purpose, status, source, evidence)
    values (c.country, c.contact_id, c.brand, 'whatsapp', 'marketing', 'opted_out',
            case when r.id is not null then 'quick_reply' else 'keyword' end,
            jsonb_build_object('text', left(p_text, 200), 'conversation_id', c.id, 'campaign_recipient_id', r.id));
    if r.id is not null then update public.campaign_recipients set status = 'opted_out' where id = r.id; end if;
    return;
  end if;
  if r.id is null or r.replied_at is not null then return; end if;
  update public.campaign_recipients set replied_at = now(), conversation_id = c.id,
         status = case when status in ('converted','opted_out') then status else 'replied' end
   where id = r.id;
  if c.campaign_id is null then
    update public.conversations set campaign_id = r.campaign_id, campaign_recipient_id = r.id where id = c.id;
    -- the thread shows what the customer received
    insert into public.messages (conversation_id, country, direction, author_type, kind, body, is_private, payload, created_at)
    values (c.id, c.country, 'out', 'system', 'event',
            'Campaña «' || r.campaign_name || '» que recibió: ' || left(kenex_meta.tpl_render(r.body_text, r.variables), 600),
            true, jsonb_build_object('type', 'campaign', 'campaign_id', r.campaign_id, 'campaign_recipient_id', r.id), r.sent_at);
  end if;
end $$;

-- ───────────────────────────── conteo rápido para el menú ─────────────────────────────
create index if not exists campaign_recipients_wamid_idx on public.campaign_recipients (wamid) where wamid is not null;
create index if not exists campaign_recipients_contact_sent_idx on public.campaign_recipients (contact_id, sent_at desc) where sent_at is not null;
create index if not exists consents_marketing_idx on public.consents (contact_id, purpose, created_at desc);

commit;
