-- 0488 · Campañas: entradas del motor (solo service_role), respuesta/baja por trigger, crons y bucket de imágenes.
begin;

-- the runner and the webhook call these through PostgREST with the service role
create or replace function public.motor_campaign_claim(p_limit int default 60)
returns setof jsonb language sql security definer set search_path = '' as $$
  select to_jsonb(x) from kenex_meta.campaign_claim(p_limit) x
$$;
create or replace function public.motor_campaign_sent(p_recipient uuid, p_wamid text, p_error_code int, p_error text)
returns void language sql security definer set search_path = '' as $$
  select kenex_meta.campaign_sent(p_recipient, p_wamid, p_error_code, p_error)
$$;
create or replace function public.motor_campaign_status(p_wamid text, p_status text, p_ts timestamptz, p_error_code int, p_error text,
                                                        p_pricing_category text, p_billable boolean)
returns void language sql security definer set search_path = '' as $$
  select kenex_meta.campaign_status(p_wamid, p_status, p_ts, p_error_code, p_error, p_pricing_category, p_billable)
$$;
-- template status webhook (message_template_status_update / _quality_update / template_category_update)
create or replace function public.motor_template_event(p_meta_id text, p_field text, p_value jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare t public.wa_templates; v_status text; v_q text; v_cat text;
begin
  select * into t from public.wa_templates where meta_template_id = p_meta_id;
  if t.id is null then return; end if;
  if p_field = 'message_template_status_update' then
    v_status := lower(p_value->>'event');
    if v_status not in ('pending','approved','rejected','paused','disabled','in_appeal','pending_deletion','deleted','archived','limit_exceeded') then
      v_status := t.status;
    end if;
    update public.wa_templates set status = v_status,
           rejected_reason = case when v_status = 'rejected' then nullif(p_value->>'reason', 'NONE') else rejected_reason end,
           pause_count = pause_count + case when v_status = 'paused' then 1 else 0 end,
           decided_at = case when v_status in ('approved','rejected') then now() else decided_at end,
           last_synced_at = now()
     where id = t.id;
  elsif p_field = 'message_template_quality_update' then
    v_q := lower(p_value->>'new_quality_score');
    update public.wa_templates set quality_rating = case when v_q in ('green','yellow','red') then v_q else 'unknown' end where id = t.id;
  elsif p_field = 'template_category_update' then
    v_cat := lower(p_value->>'new_category');
    if v_cat in ('marketing','utility','authentication') then update public.wa_templates set category_current = v_cat where id = t.id; end if;
  end if;
  insert into public.wa_template_events (template_id, kind, payload)
  values (t.id, case p_field when 'message_template_quality_update' then 'quality' when 'template_category_update' then 'category' else 'status' end, p_value);
end $$;
revoke all on function public.motor_campaign_claim(int) from public, anon, authenticated;
revoke all on function public.motor_campaign_sent(uuid, text, int, text) from public, anon, authenticated;
revoke all on function public.motor_campaign_status(text, text, timestamptz, int, text, text, boolean) from public, anon, authenticated;
revoke all on function public.motor_template_event(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.motor_campaign_claim(int) to service_role;
grant execute on function public.motor_campaign_sent(uuid, text, int, text) to service_role;
grant execute on function public.motor_campaign_status(text, text, timestamptz, int, text, text, boolean) to service_role;
grant execute on function public.motor_template_event(text, text, jsonb) to service_role;

-- reply to a campaign and opt-out keywords: every inbound WhatsApp text
create or replace function kenex_meta.trg_campaign_inbound()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.direction = 'in' and new.author_type = 'contact'
     and exists (select 1 from public.conversations c where c.id = new.conversation_id and c.channel_kind = 'whatsapp')
     and exists (select 1 from public.campaign_recipients r join public.conversations c on c.contact_id = r.contact_id
                  where c.id = new.conversation_id and r.sent_at is not null)
       or (new.direction = 'in' and new.author_type = 'contact'
           and lower(coalesce(new.body, '')) ~ '(promociones|baja|stop|no me escriban|mensajes|suscripci)') then
    perform kenex_meta.campaign_inbound(new.conversation_id, new.body);
  end if;
  return null;
exception when others then
  raise warning 'campaign_inbound: %', sqlerrm;
  return null;
end $$;
drop trigger if exists trg_messages_campaign_inbound on public.messages;
create trigger trg_messages_campaign_inbound after insert on public.messages
  for each row when (new.direction = 'in' and new.author_type = 'contact') execute function kenex_meta.trg_campaign_inbound();

-- opt-out by keyword only counts in WhatsApp
create or replace function kenex_meta.campaign_inbound(p_conversation_id uuid, p_text text)
returns void language plpgsql security definer set search_path = '' as $$
declare c public.conversations; r record; v_norm text;
begin
  select * into c from public.conversations where id = p_conversation_id;
  if c.id is null or c.channel_kind <> 'whatsapp' then return; end if;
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
    insert into public.messages (conversation_id, country, direction, author_type, kind, body, is_private, payload)
    values (c.id, c.country, 'out', 'system', 'event', 'Se dio de baja de las promociones de WhatsApp', true,
            jsonb_build_object('type', 'opt_out'));
    return;
  end if;
  if r.id is null or r.replied_at is not null then return; end if;
  update public.campaign_recipients set replied_at = now(), conversation_id = c.id,
         status = case when status in ('converted','opted_out') then status else 'replied' end
   where id = r.id;
  if c.campaign_id is null then
    update public.conversations set campaign_id = r.campaign_id, campaign_recipient_id = r.id where id = c.id;
    insert into public.messages (conversation_id, country, direction, author_type, kind, body, is_private, payload, created_at)
    values (c.id, c.country, 'out', 'system', 'event',
            'Campaña «' || r.campaign_name || '» que recibió: ' || left(kenex_meta.tpl_render(r.body_text, r.variables), 600),
            true, jsonb_build_object('type', 'campaign', 'campaign_id', r.campaign_id, 'campaign_recipient_id', r.id), r.sent_at);
  end if;
end $$;

-- the runner only wakes up when something is due; templates resync every 30 min
select cron.unschedule(jobname) from cron.job where jobname in ('kenex-campaigns', 'kenex-templates-sync');
select cron.schedule('kenex-campaigns', '* * * * *', $c$select public.motor_call('guardian', '{"action":"campaigns"}'::jsonb, 70000)
  where exists (select 1 from public.campaigns where status = 'sending' or (status = 'scheduled' and scheduled_at <= now()))$c$);
select cron.schedule('kenex-templates-sync', '7,37 * * * *', $c$select public.motor_call('guardian', '{"action":"templates_sync"}'::jsonb, 60000)$c$);

-- header images of templates and campaigns: public link (Meta downloads it when sending)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('campaign-media', 'campaign-media', true, 5242880, array['image/jpeg','image/png','video/mp4','application/pdf'])
on conflict (id) do nothing;
drop policy if exists kenex_campaign_media_insert on storage.objects;
create policy kenex_campaign_media_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'campaign-media'
              and (cardinality(app.countries_can('plantillas', 'create')::text[]) > 0 or cardinality(app.countries_can('campanas', 'create')::text[]) > 0));

-- web: list of templates with the use per template
create or replace function public.wa_templates_list(p_country text default 'VE')
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(t) || jsonb_build_object('account_name', a.name, 'campaigns', (select count(*) from public.campaigns c where c.template_id = t.id))
                            order by t.status = 'approved' desc, t.category, t.name), '[]'::jsonb)
    from public.wa_templates t join public.channel_accounts a on a.id = t.channel_account_id
   where t.country = p_country and t.status <> 'deleted'
     and (app.is_platform_admin() or (app.can(p_country, 'plantillas', 'view') or app.can(p_country, 'plantillas', 'send') or app.can(p_country, 'campanas', 'view')))
     and app.brand_ok(t.country, t.brand)
$$;
revoke all on function public.wa_templates_list(text) from public, anon;
grant execute on function public.wa_templates_list(text) to authenticated;

commit;
