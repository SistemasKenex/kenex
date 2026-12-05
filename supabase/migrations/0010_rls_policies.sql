-- 0010 · Row Level Security on every public table + policies by role (contract §4, PLAN §5b.1).
-- Service role (Edge Functions) bypasses RLS. anon gets nothing: the public chat talks only to the `webchat` function.
-- Pattern: `(select app.fn())` so helper results are computed once per statement (initPlan), not per row.

do $$
declare r record;
begin
  for r in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind in ('r','p') loop
    execute format('alter table public.%I enable row level security', r.relname);
    execute format('revoke all on table public.%I from anon', r.relname);
  end loop;
end $$;

-- Users must not escalate themselves: profiles is only updatable on harmless columns.
revoke update on public.profiles from authenticated;
grant update (full_name, avatar_url) on public.profiles to authenticated;

-- ============================ configuration ============================
drop policy if exists countries_select on public.countries;
create policy countries_select on public.countries for select to authenticated using (true);
drop policy if exists countries_write on public.countries;
create policy countries_write on public.countries for all to authenticated
  using ((select app.is_platform_admin())) with check ((select app.is_platform_admin()));

drop policy if exists brands_select on public.brands;
create policy brands_select on public.brands for select to authenticated using (true);
drop policy if exists brands_write on public.brands;
create policy brands_write on public.brands for all to authenticated
  using ((select app.is_platform_admin())) with check ((select app.is_platform_admin()));

drop policy if exists country_brands_select on public.country_brands;
create policy country_brands_select on public.country_brands for select to authenticated
  using (country = any ((select app.my_countries())::text[]));
drop policy if exists country_brands_write on public.country_brands;
create policy country_brands_write on public.country_brands for all to authenticated
  using (country = any ((select app.my_countries(array['admin']))::text[]))
  with check (country = any ((select app.my_countries(array['admin']))::text[]));

drop policy if exists settings_select on public.settings;
create policy settings_select on public.settings for select to authenticated using (true);
drop policy if exists settings_write on public.settings;
create policy settings_write on public.settings for all to authenticated
  using ((select app.is_platform_admin())) with check ((select app.is_platform_admin()));

-- ============================ users and routing ============================
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
  using (id = (select auth.uid()) or app.can_manage_user(id));
drop policy if exists profiles_update on public.profiles;
create policy profiles_update on public.profiles for update to authenticated
  using (id = (select auth.uid()) or (select app.is_platform_admin()))
  with check (id = (select auth.uid()) or (select app.is_platform_admin()));

drop policy if exists memberships_select on public.memberships;
create policy memberships_select on public.memberships for select to authenticated
  using (user_id = (select auth.uid())
         or (select app.is_platform_admin())
         or (country is not null and country = any ((select app.my_countries(array['admin','supervisor']))::text[])));
drop policy if exists memberships_write on public.memberships;
create policy memberships_write on public.memberships for all to authenticated
  using ((select app.is_platform_admin())
         or (country is not null and role <> 'admin' and country = any ((select app.my_countries(array['admin']))::text[])))
  with check ((select app.is_platform_admin())
         or (country is not null and role <> 'admin' and country = any ((select app.my_countries(array['admin']))::text[])));

drop policy if exists user_presence_select on public.user_presence;
create policy user_presence_select on public.user_presence for select to authenticated
  using (user_id = (select auth.uid()) or app.can_manage_user(user_id));
drop policy if exists user_presence_upsert on public.user_presence;
create policy user_presence_upsert on public.user_presence for insert to authenticated
  with check (user_id = (select auth.uid()));
drop policy if exists user_presence_update on public.user_presence;
create policy user_presence_update on public.user_presence for update to authenticated
  using (user_id = (select auth.uid()) or app.can_manage_user(user_id))
  with check (user_id = (select auth.uid()) or app.can_manage_user(user_id));

drop policy if exists queues_select on public.queues;
create policy queues_select on public.queues for select to authenticated
  using (country = any ((select app.my_countries())::text[]));
drop policy if exists queues_write on public.queues;
create policy queues_write on public.queues for all to authenticated
  using (country = any ((select app.my_countries(array['admin']))::text[]))
  with check (country = any ((select app.my_countries(array['admin']))::text[]));

drop policy if exists queue_members_select on public.queue_members;
create policy queue_members_select on public.queue_members for select to authenticated
  using (user_id = (select auth.uid())
         or exists (select 1 from public.queues q where q.id = queue_id
                     and q.country = any ((select app.my_countries(array['admin','supervisor']))::text[])));
drop policy if exists queue_members_write on public.queue_members;
create policy queue_members_write on public.queue_members for all to authenticated
  using (exists (select 1 from public.queues q where q.id = queue_id
                  and q.country = any ((select app.my_countries(array['admin','supervisor']))::text[])))
  with check (exists (select 1 from public.queues q where q.id = queue_id
                  and q.country = any ((select app.my_countries(array['admin','supervisor']))::text[])));

drop policy if exists shifts_select on public.shifts;
create policy shifts_select on public.shifts for select to authenticated
  using (user_id = (select auth.uid()) or app.can_manage_user(user_id));
drop policy if exists shifts_write on public.shifts;
create policy shifts_write on public.shifts for all to authenticated
  using (app.can_manage_user(user_id)) with check (app.can_manage_user(user_id));

drop policy if exists absences_select on public.absences;
create policy absences_select on public.absences for select to authenticated
  using (user_id = (select auth.uid()) or app.can_manage_user(user_id));
drop policy if exists absences_write on public.absences;
create policy absences_write on public.absences for all to authenticated
  using (app.can_manage_user(user_id)) with check (app.can_manage_user(user_id));

-- ============================ channels and pipelines ============================
drop policy if exists channel_accounts_select on public.channel_accounts;
create policy channel_accounts_select on public.channel_accounts for select to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor','campaigns']))::text[]));
drop policy if exists channel_accounts_write on public.channel_accounts;
create policy channel_accounts_write on public.channel_accounts for all to authenticated
  using (country = any ((select app.my_countries(array['admin']))::text[]))
  with check (country = any ((select app.my_countries(array['admin']))::text[]));

drop policy if exists inboxes_select on public.inboxes;
create policy inboxes_select on public.inboxes for select to authenticated
  using (country = any ((select app.my_countries())::text[]));
drop policy if exists inboxes_write on public.inboxes;
create policy inboxes_write on public.inboxes for all to authenticated
  using (country = any ((select app.my_countries(array['admin']))::text[]))
  with check (country = any ((select app.my_countries(array['admin']))::text[]));

drop policy if exists chat_links_select on public.chat_links;
create policy chat_links_select on public.chat_links for select to authenticated
  using (country = any ((select app.my_countries())::text[]));
drop policy if exists chat_links_write on public.chat_links;
create policy chat_links_write on public.chat_links for all to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor','campaigns']))::text[]))
  with check (country = any ((select app.my_countries(array['admin','supervisor','campaigns']))::text[]));

drop policy if exists webchat_sessions_select on public.webchat_sessions;
create policy webchat_sessions_select on public.webchat_sessions for select to authenticated
  using ((select app.is_platform_admin()));

drop policy if exists pipelines_select on public.pipelines;
create policy pipelines_select on public.pipelines for select to authenticated
  using (country = any ((select app.my_countries())::text[]));
drop policy if exists pipelines_write on public.pipelines;
create policy pipelines_write on public.pipelines for all to authenticated
  using (country = any ((select app.my_countries(array['admin']))::text[]))
  with check (country = any ((select app.my_countries(array['admin']))::text[]));

drop policy if exists pipeline_stages_select on public.pipeline_stages;
create policy pipeline_stages_select on public.pipeline_stages for select to authenticated
  using (exists (select 1 from public.pipelines p where p.id = pipeline_id
                  and p.country = any ((select app.my_countries())::text[])));
drop policy if exists pipeline_stages_insert on public.pipeline_stages;
create policy pipeline_stages_insert on public.pipeline_stages for insert to authenticated
  with check (exists (select 1 from public.pipelines p where p.id = pipeline_id
                       and p.country = any ((select app.my_countries(array['admin']))::text[])));
drop policy if exists pipeline_stages_delete on public.pipeline_stages;
create policy pipeline_stages_delete on public.pipeline_stages for delete to authenticated
  using (exists (select 1 from public.pipelines p where p.id = pipeline_id
                  and p.country = any ((select app.my_countries(array['admin']))::text[])));
-- names are editable by admin AND supervisor
drop policy if exists pipeline_stages_update on public.pipeline_stages;
create policy pipeline_stages_update on public.pipeline_stages for update to authenticated
  using (exists (select 1 from public.pipelines p where p.id = pipeline_id
                  and p.country = any ((select app.my_countries(array['admin','supervisor']))::text[])))
  with check (exists (select 1 from public.pipelines p where p.id = pipeline_id
                  and p.country = any ((select app.my_countries(array['admin','supervisor']))::text[])));

-- ============================ contacts and conversations ============================
drop policy if exists contacts_select on public.contacts;
create policy contacts_select on public.contacts for select to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor']))::text[]) or app.can_see_contact(id));
drop policy if exists contacts_insert on public.contacts;
create policy contacts_insert on public.contacts for insert to authenticated
  with check (country = any ((select app.my_countries(array['admin','supervisor','agent']))::text[]));
drop policy if exists contacts_update on public.contacts;
create policy contacts_update on public.contacts for update to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor']))::text[]) or app.can_see_contact(id))
  with check (country = any ((select app.my_countries(array['admin','supervisor','agent']))::text[]));

drop policy if exists contact_identities_select on public.contact_identities;
create policy contact_identities_select on public.contact_identities for select to authenticated
  using (app.can_see_contact(contact_id));

drop policy if exists contact_memory_select on public.contact_memory;
create policy contact_memory_select on public.contact_memory for select to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor']))::text[]) or app.can_see_contact(contact_id));
drop policy if exists contact_memory_update on public.contact_memory;
create policy contact_memory_update on public.contact_memory for update to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor']))::text[]) or app.can_see_contact(contact_id))
  with check (country = any ((select app.my_countries(array['admin','supervisor','agent']))::text[]));

drop policy if exists conversations_select on public.conversations;
create policy conversations_select on public.conversations for select to authenticated
  using (
    country = any ((select app.my_countries(array['admin','supervisor']))::text[])
    or (country = any ((select app.my_countries(array['agent']))::text[])
        and (assignee_user_id = (select auth.uid())
             or (assignee_user_id is null and queue_id = any ((select app.my_queue_ids())::uuid[]))))
  );
drop policy if exists conversations_update on public.conversations;
create policy conversations_update on public.conversations for update to authenticated
  using (
    country = any ((select app.my_countries(array['admin','supervisor']))::text[])
    or (country = any ((select app.my_countries(array['agent']))::text[])
        and (assignee_user_id = (select auth.uid())
             or (assignee_user_id is null and queue_id = any ((select app.my_queue_ids())::uuid[]))))
  )
  with check (
    country = any ((select app.my_countries(array['admin','supervisor']))::text[])
    or (country = any ((select app.my_countries(array['agent']))::text[])
        and (assignee_user_id = (select auth.uid())
             or (assignee_user_id is null and queue_id = any ((select app.my_queue_ids())::uuid[]))))
  );
drop policy if exists conversations_insert on public.conversations;
create policy conversations_insert on public.conversations for insert to authenticated
  with check (country = any ((select app.my_countries(array['admin','supervisor']))::text[]));

-- Conversation-scoped tables: supervisors/admins by country, otherwise the conversation rule.
drop policy if exists messages_select on public.messages;
create policy messages_select on public.messages for select to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor']))::text[]) or app.can_see_conversation(conversation_id));
drop policy if exists messages_insert on public.messages;
create policy messages_insert on public.messages for insert to authenticated
  with check (
    author_type = 'user' and author_id = (select auth.uid()) and direction = 'out'
    and (country = any ((select app.my_countries(array['admin','supervisor']))::text[]) or app.can_see_conversation(conversation_id))
  );

drop policy if exists media_select on public.media;
create policy media_select on public.media for select to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor']))::text[]) or app.can_see_conversation(conversation_id));

drop policy if exists handoffs_select on public.handoffs;
create policy handoffs_select on public.handoffs for select to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor']))::text[]) or app.can_see_conversation(conversation_id));
drop policy if exists handoffs_update on public.handoffs;
create policy handoffs_update on public.handoffs for update to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor']))::text[]) or app.can_see_conversation(conversation_id))
  with check (country = any ((select app.my_countries(array['admin','supervisor']))::text[]) or app.can_see_conversation(conversation_id));

drop policy if exists assignment_events_select on public.assignment_events;
create policy assignment_events_select on public.assignment_events for select to authenticated
  using (user_id = (select auth.uid())
         or country = any ((select app.my_countries(array['admin','supervisor']))::text[])
         or app.can_see_conversation(conversation_id));

drop policy if exists stage_events_select on public.stage_events;
create policy stage_events_select on public.stage_events for select to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor']))::text[]) or app.can_see_conversation(conversation_id));

drop policy if exists order_lookups_select on public.order_lookups;
create policy order_lookups_select on public.order_lookups for select to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor']))::text[])
         or (conversation_id is not null and app.can_see_conversation(conversation_id)));

drop policy if exists ai_runs_select on public.ai_runs;
create policy ai_runs_select on public.ai_runs for select to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor']))::text[])
         or (conversation_id is not null and app.can_see_conversation(conversation_id)));

drop policy if exists tool_calls_select on public.tool_calls;
create policy tool_calls_select on public.tool_calls for select to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor']))::text[])
         or (conversation_id is not null and app.can_see_conversation(conversation_id)));

-- ============================ knowledge base ============================
drop policy if exists kb_documents_select on public.kb_documents;
create policy kb_documents_select on public.kb_documents for select to authenticated
  using ((country is null and cardinality((select app.my_countries())) > 0)
         or country = any ((select app.my_countries())::text[]));
drop policy if exists kb_documents_write on public.kb_documents;
create policy kb_documents_write on public.kb_documents for all to authenticated
  using ((country is null and (select app.is_platform_admin()))
         or country = any ((select app.my_countries(array['admin','supervisor']))::text[]))
  with check ((country is null and (select app.is_platform_admin()))
         or country = any ((select app.my_countries(array['admin','supervisor']))::text[]));

drop policy if exists kb_sections_select on public.kb_sections;
create policy kb_sections_select on public.kb_sections for select to authenticated
  using (exists (select 1 from public.kb_documents d where d.id = document_id));   -- inherits kb_documents RLS
drop policy if exists kb_sections_write on public.kb_sections;
create policy kb_sections_write on public.kb_sections for all to authenticated
  using (exists (select 1 from public.kb_documents d where d.id = document_id
                  and ((d.country is null and (select app.is_platform_admin()))
                       or d.country = any ((select app.my_countries(array['admin','supervisor']))::text[]))))
  with check (exists (select 1 from public.kb_documents d where d.id = document_id
                  and ((d.country is null and (select app.is_platform_admin()))
                       or d.country = any ((select app.my_countries(array['admin','supervisor']))::text[]))));

drop policy if exists kb_section_versions_select on public.kb_section_versions;
create policy kb_section_versions_select on public.kb_section_versions for select to authenticated
  using (exists (select 1 from public.kb_sections s where s.id = section_id));

drop policy if exists kb_assets_select on public.kb_assets;
create policy kb_assets_select on public.kb_assets for select to authenticated
  using (exists (select 1 from public.kb_documents d where d.id = document_id));
drop policy if exists kb_assets_write on public.kb_assets;
create policy kb_assets_write on public.kb_assets for all to authenticated
  using (exists (select 1 from public.kb_documents d where d.id = document_id
                  and ((d.country is null and (select app.is_platform_admin()))
                       or d.country = any ((select app.my_countries(array['admin','supervisor']))::text[]))))
  with check (exists (select 1 from public.kb_documents d where d.id = document_id
                  and ((d.country is null and (select app.is_platform_admin()))
                       or d.country = any ((select app.my_countries(array['admin','supervisor']))::text[]))));

-- ============================ commerce ============================
drop policy if exists commerce_connections_select on public.commerce_connections;
create policy commerce_connections_select on public.commerce_connections for select to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor']))::text[]));
drop policy if exists commerce_connections_write on public.commerce_connections;
create policy commerce_connections_write on public.commerce_connections for all to authenticated
  using (country = any ((select app.my_countries(array['admin']))::text[]))
  with check (country = any ((select app.my_countries(array['admin']))::text[]));

drop policy if exists catalog_products_select on public.catalog_products;
create policy catalog_products_select on public.catalog_products for select to authenticated
  using (country = any ((select app.my_countries())::text[]));
drop policy if exists catalog_variants_select on public.catalog_variants;
create policy catalog_variants_select on public.catalog_variants for select to authenticated
  using (exists (select 1 from public.catalog_products p where p.id = product_id));

drop policy if exists fx_rates_select on public.fx_rates;
create policy fx_rates_select on public.fx_rates for select to authenticated
  using (country = any ((select app.my_countries())::text[]));
drop policy if exists fx_rates_write on public.fx_rates;
create policy fx_rates_write on public.fx_rates for all to authenticated
  using (country = any ((select app.my_countries(array['admin']))::text[]))
  with check (country = any ((select app.my_countries(array['admin']))::text[]));

-- ============================ agent ============================
drop policy if exists ai_profiles_select on public.ai_profiles;
create policy ai_profiles_select on public.ai_profiles for select to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor']))::text[]));
drop policy if exists ai_profiles_write on public.ai_profiles;
create policy ai_profiles_write on public.ai_profiles for all to authenticated
  using (country = any ((select app.my_countries(array['admin']))::text[]))
  with check (country = any ((select app.my_countries(array['admin']))::text[]));

drop policy if exists learned_rules_select on public.learned_rules;
create policy learned_rules_select on public.learned_rules for select to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor']))::text[]));
drop policy if exists learned_rules_update on public.learned_rules;
create policy learned_rules_update on public.learned_rules for update to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor']))::text[]))
  with check (country = any ((select app.my_countries(array['admin','supervisor']))::text[]));

drop policy if exists incidents_select on public.incidents;
create policy incidents_select on public.incidents for select to authenticated
  using ((country is null and (select app.is_platform_admin()))
         or country = any ((select app.my_countries(array['admin','supervisor']))::text[]));
drop policy if exists incidents_update on public.incidents;
create policy incidents_update on public.incidents for update to authenticated
  using ((country is null and (select app.is_platform_admin()))
         or country = any ((select app.my_countries(array['admin','supervisor']))::text[]))
  with check ((country is null and (select app.is_platform_admin()))
         or country = any ((select app.my_countries(array['admin','supervisor']))::text[]));

drop policy if exists audit_log_select on public.audit_log;
create policy audit_log_select on public.audit_log for select to authenticated
  using ((select app.is_platform_admin()));
drop policy if exists audit_log_insert on public.audit_log;
create policy audit_log_insert on public.audit_log for insert to authenticated
  with check (actor_id = (select auth.uid()));

-- ============================ campaigns (admin, supervisor, campaigns roles) ============================
drop policy if exists wa_templates_all on public.wa_templates;
create policy wa_templates_all on public.wa_templates for all to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor','campaigns']))::text[]))
  with check (country = any ((select app.my_countries(array['admin','supervisor','campaigns']))::text[]));

drop policy if exists wa_template_events_select on public.wa_template_events;
create policy wa_template_events_select on public.wa_template_events for select to authenticated
  using (exists (select 1 from public.wa_templates t where t.id = template_id));

drop policy if exists audiences_all on public.audiences;
create policy audiences_all on public.audiences for all to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor','campaigns']))::text[]))
  with check (country = any ((select app.my_countries(array['admin','supervisor','campaigns']))::text[]));

drop policy if exists campaigns_select on public.campaigns;
create policy campaigns_select on public.campaigns for select to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor','campaigns']))::text[]));
drop policy if exists campaigns_insert on public.campaigns;
create policy campaigns_insert on public.campaigns for insert to authenticated
  with check (country = any ((select app.my_countries(array['admin','supervisor','campaigns']))::text[])
              and created_by = (select auth.uid()));
drop policy if exists campaigns_update on public.campaigns;
create policy campaigns_update on public.campaigns for update to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor','campaigns']))::text[]))
  with check (country = any ((select app.my_countries(array['admin','supervisor','campaigns']))::text[]));
drop policy if exists campaigns_delete on public.campaigns;
create policy campaigns_delete on public.campaigns for delete to authenticated
  using (status = 'draft' and country = any ((select app.my_countries(array['admin','supervisor','campaigns']))::text[]));

drop policy if exists campaign_variants_all on public.campaign_variants;
create policy campaign_variants_all on public.campaign_variants for all to authenticated
  using (exists (select 1 from public.campaigns c where c.id = campaign_id))
  with check (exists (select 1 from public.campaigns c where c.id = campaign_id));

drop policy if exists campaign_recipients_select on public.campaign_recipients;
create policy campaign_recipients_select on public.campaign_recipients for select to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor','campaigns']))::text[]));

drop policy if exists campaign_clicks_select on public.campaign_clicks;
create policy campaign_clicks_select on public.campaign_clicks for select to authenticated
  using (exists (select 1 from public.campaign_recipients r where r.id = recipient_id));

drop policy if exists consents_select on public.consents;
create policy consents_select on public.consents for select to authenticated
  using (country = any ((select app.my_countries(array['admin','supervisor','campaigns']))::text[]) or app.can_see_contact(contact_id));
drop policy if exists consents_insert on public.consents;
create policy consents_insert on public.consents for insert to authenticated
  with check (country = any ((select app.my_countries(array['admin','supervisor','campaigns']))::text[]) or app.can_see_contact(contact_id));

-- Guard: fail loudly if a public table ends up without RLS (also re-checked in docs/SCHEMA.md verification).
do $$
declare v text;
begin
  select string_agg(c.relname, ', ') into v
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r','p') and not c.relrowsecurity;
  if v is not null then raise exception 'tables without RLS: %', v; end if;
end $$;
