-- 0478 · Permisos por módulo (sigue a 0477): cada política que miraba el rol (admin/supervisor/agent) ahora mira el
-- permiso del módulo en el rol del usuario (app.countries_can / app.can). Lo que veían admin y supervisor «de todo el
-- país» (mensajes, traspasos, memoria del contacto…) queda para quien ve todas las conversaciones sin límite de marca,
-- embudo ni etiqueta (app.countries_see_all); el resto pasa por app.can_see_conversation, que ya respeta el alcance.
-- Generado desde pg_policies (9-dic-2026); campañas y consentimientos quedan como estaban (sin pantalla todavía).
begin;

create or replace function app.countries_see_all()
returns text[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(c.code), '{}') from public.countries c
   cross join lateral (select app.scope_of(app.my_scope(), c.code) s) x
   where coalesce((x.s->>'all')::boolean, false)
      or (coalesce((x.s->'perms'->'conversaciones'->>'see_others')::boolean, false)
          and jsonb_typeof(x.s->'brands') is distinct from 'array'
          and jsonb_typeof(x.s->'verticals') is distinct from 'array'
          and jsonb_typeof(x.s->'labels') is distinct from 'array')
$$;

alter policy queues_write_del on public.queues using ((country = ANY (( SELECT app.countries_can('equipo', 'edit') AS c)::text[])));
alter policy queues_write_ins on public.queues with check ((country = ANY (( SELECT app.countries_can('equipo', 'edit') AS c)::text[])));
alter policy queues_write_upd on public.queues using ((country = ANY (( SELECT app.countries_can('equipo', 'edit') AS c)::text[]))) with check ((country = ANY (( SELECT app.countries_can('equipo', 'edit') AS c)::text[])));
alter policy queue_members_select on public.queue_members using (((user_id = ( SELECT auth.uid() AS uid)) OR (EXISTS ( SELECT 1
   FROM queues q
  WHERE ((q.id = queue_members.queue_id) AND (q.country = ANY (( SELECT app.countries_can('equipo', 'view') AS c)::text[])))))));
alter policy queue_members_write_del on public.queue_members using ((EXISTS ( SELECT 1
   FROM queues q
  WHERE ((q.id = queue_members.queue_id) AND (q.country = ANY (( SELECT app.countries_can('equipo', 'edit') AS c)::text[]))))));
alter policy queue_members_write_ins on public.queue_members with check ((EXISTS ( SELECT 1
   FROM queues q
  WHERE ((q.id = queue_members.queue_id) AND (q.country = ANY (( SELECT app.countries_can('equipo', 'edit') AS c)::text[]))))));
alter policy queue_members_write_upd on public.queue_members using ((EXISTS ( SELECT 1
   FROM queues q
  WHERE ((q.id = queue_members.queue_id) AND (q.country = ANY (( SELECT app.countries_can('equipo', 'edit') AS c)::text[])))))) with check ((EXISTS ( SELECT 1
   FROM queues q
  WHERE ((q.id = queue_members.queue_id) AND (q.country = ANY (( SELECT app.countries_can('equipo', 'edit') AS c)::text[]))))));
alter policy pipelines_write_del on public.pipelines using ((country = ANY (( SELECT app.countries_can('etapas', 'edit') AS c)::text[])));
alter policy pipelines_write_ins on public.pipelines with check ((country = ANY (( SELECT app.countries_can('etapas', 'edit') AS c)::text[])));
alter policy pipelines_write_upd on public.pipelines using ((country = ANY (( SELECT app.countries_can('etapas', 'edit') AS c)::text[]))) with check ((country = ANY (( SELECT app.countries_can('etapas', 'edit') AS c)::text[])));
alter policy pipeline_stages_delete on public.pipeline_stages using ((EXISTS ( SELECT 1
   FROM pipelines p
  WHERE ((p.id = pipeline_stages.pipeline_id) AND (p.country = ANY (( SELECT app.countries_can('etapas', 'edit') AS c)::text[]))))));
alter policy pipeline_stages_insert on public.pipeline_stages with check ((EXISTS ( SELECT 1
   FROM pipelines p
  WHERE ((p.id = pipeline_stages.pipeline_id) AND (p.country = ANY (( SELECT app.countries_can('etapas', 'edit') AS c)::text[]))))));
alter policy pipeline_stages_update on public.pipeline_stages using ((EXISTS ( SELECT 1
   FROM pipelines p
  WHERE ((p.id = pipeline_stages.pipeline_id) AND (p.country = ANY (( SELECT app.countries_can('etapas', 'edit') AS c)::text[])))))) with check ((EXISTS ( SELECT 1
   FROM pipelines p
  WHERE ((p.id = pipeline_stages.pipeline_id) AND (p.country = ANY (( SELECT app.countries_can('etapas', 'edit') AS c)::text[]))))));
alter policy channel_accounts_write_del on public.channel_accounts using ((country = ANY (( SELECT app.countries_can('configuracion', 'edit') AS c)::text[])));
alter policy channel_accounts_write_ins on public.channel_accounts with check ((country = ANY (( SELECT app.countries_can('configuracion', 'edit') AS c)::text[])));
alter policy channel_accounts_write_upd on public.channel_accounts using ((country = ANY (( SELECT app.countries_can('configuracion', 'edit') AS c)::text[]))) with check ((country = ANY (( SELECT app.countries_can('configuracion', 'edit') AS c)::text[])));
alter policy inboxes_write_del on public.inboxes using ((country = ANY (( SELECT app.countries_can('configuracion', 'edit') AS c)::text[])));
alter policy inboxes_write_ins on public.inboxes with check ((country = ANY (( SELECT app.countries_can('configuracion', 'edit') AS c)::text[])));
alter policy inboxes_write_upd on public.inboxes using ((country = ANY (( SELECT app.countries_can('configuracion', 'edit') AS c)::text[]))) with check ((country = ANY (( SELECT app.countries_can('configuracion', 'edit') AS c)::text[])));
alter policy chat_links_write_del on public.chat_links using (((country = ANY (( SELECT app.countries_can('chat_links', 'delete') AS c)::text[])) AND app.brand_ok(country, brand)));
alter policy chat_links_write_ins on public.chat_links with check (((country = ANY (( SELECT app.countries_can('chat_links', 'create') AS c)::text[])) AND app.brand_ok(country, brand)));
alter policy chat_links_write_upd on public.chat_links using (((country = ANY (( SELECT app.countries_can('chat_links', 'edit') AS c)::text[])) AND app.brand_ok(country, brand))) with check (((country = ANY (( SELECT app.countries_can('chat_links', 'edit') AS c)::text[])) AND app.brand_ok(country, brand)));
alter policy contacts_insert on public.contacts with check ((country = ANY (( SELECT app.countries_can('conversaciones', 'edit') AS c)::text[])));
alter policy contacts_select on public.contacts using (((country = ANY (( SELECT app.countries_see_all() AS c)::text[])) OR app.can_see_contact(id)));
alter policy contacts_update on public.contacts using (((country = ANY (( SELECT app.countries_see_all() AS c)::text[])) OR app.can_see_contact(id))) with check ((country = ANY (( SELECT app.countries_can('contactos', 'edit') AS c)::text[])));
alter policy messages_insert on public.messages with check (((author_type = 'user'::text) AND (author_id = ( SELECT auth.uid() AS uid)) AND (direction = 'out'::text) AND ( SELECT app.can(messages.country, 'conversaciones', 'edit') AS can) AND ((country = ANY (( SELECT app.countries_see_all() AS c)::text[])) OR app.can_see_conversation(conversation_id))));
alter policy messages_select on public.messages using (((country = ANY (( SELECT app.countries_see_all() AS c)::text[])) OR app.can_see_conversation(conversation_id)));
alter policy conversations_insert on public.conversations with check ((country = ANY (( SELECT app.countries_can('conversaciones', 'create') AS c)::text[])));
alter policy handoffs_select on public.handoffs using (((country = ANY (( SELECT app.countries_see_all() AS c)::text[])) OR app.can_see_conversation(conversation_id)));
alter policy handoffs_update on public.handoffs using (((country = ANY (( SELECT app.countries_see_all() AS c)::text[])) OR app.can_see_conversation(conversation_id))) with check (((country = ANY (( SELECT app.countries_see_all() AS c)::text[])) OR app.can_see_conversation(conversation_id)));
alter policy kb_documents_write_del on public.kb_documents using (((((country IS NULL) AND ( SELECT app.is_platform_admin() AS is_platform_admin)) OR (country = ANY (( SELECT app.countries_can('conocimiento', 'delete') AS c)::text[]))) AND app.brand_ok(country, brand)));
alter policy kb_documents_write_ins on public.kb_documents with check (((((country IS NULL) AND ( SELECT app.is_platform_admin() AS is_platform_admin)) OR (country = ANY (( SELECT app.countries_can('conocimiento', 'create') AS c)::text[]))) AND app.brand_ok(country, brand)));
alter policy kb_documents_write_upd on public.kb_documents using (((((country IS NULL) AND ( SELECT app.is_platform_admin() AS is_platform_admin)) OR (country = ANY (( SELECT app.countries_can('conocimiento', 'edit') AS c)::text[]))) AND app.brand_ok(country, brand))) with check (((((country IS NULL) AND ( SELECT app.is_platform_admin() AS is_platform_admin)) OR (country = ANY (( SELECT app.countries_can('conocimiento', 'edit') AS c)::text[]))) AND app.brand_ok(country, brand)));
alter policy assignment_events_select on public.assignment_events using (((user_id = ( SELECT auth.uid() AS uid)) OR (country = ANY (( SELECT app.countries_can('equipo', 'view') AS c)::text[])) OR app.can_see_conversation(conversation_id)));
alter policy stage_events_select on public.stage_events using (((country = ANY (( SELECT app.countries_see_all() AS c)::text[])) OR app.can_see_conversation(conversation_id)));
alter policy commerce_connections_write_del on public.commerce_connections using ((country = ANY (( SELECT app.countries_can('configuracion', 'edit') AS c)::text[])));
alter policy commerce_connections_write_ins on public.commerce_connections with check ((country = ANY (( SELECT app.countries_can('configuracion', 'edit') AS c)::text[])));
alter policy commerce_connections_write_upd on public.commerce_connections using ((country = ANY (( SELECT app.countries_can('configuracion', 'edit') AS c)::text[]))) with check ((country = ANY (( SELECT app.countries_can('configuracion', 'edit') AS c)::text[])));
alter policy kb_assets_write_del on public.kb_assets using ((EXISTS ( SELECT 1
   FROM kb_documents d
  WHERE ((d.id = kb_assets.document_id) AND (((d.country IS NULL) AND ( SELECT app.is_platform_admin() AS is_platform_admin)) OR (d.country = ANY (( SELECT app.countries_can('conocimiento', 'edit') AS c)::text[])))))));
alter policy kb_assets_write_ins on public.kb_assets with check ((EXISTS ( SELECT 1
   FROM kb_documents d
  WHERE ((d.id = kb_assets.document_id) AND (((d.country IS NULL) AND ( SELECT app.is_platform_admin() AS is_platform_admin)) OR (d.country = ANY (( SELECT app.countries_can('conocimiento', 'edit') AS c)::text[])))))));
alter policy kb_assets_write_upd on public.kb_assets using ((EXISTS ( SELECT 1
   FROM kb_documents d
  WHERE ((d.id = kb_assets.document_id) AND (((d.country IS NULL) AND ( SELECT app.is_platform_admin() AS is_platform_admin)) OR (d.country = ANY (( SELECT app.countries_can('conocimiento', 'edit') AS c)::text[]))))))) with check ((EXISTS ( SELECT 1
   FROM kb_documents d
  WHERE ((d.id = kb_assets.document_id) AND (((d.country IS NULL) AND ( SELECT app.is_platform_admin() AS is_platform_admin)) OR (d.country = ANY (( SELECT app.countries_can('conocimiento', 'edit') AS c)::text[])))))));
alter policy order_lookups_select on public.order_lookups using (((country = ANY (( SELECT app.countries_see_all() AS c)::text[])) OR ((conversation_id IS NOT NULL) AND app.can_see_conversation(conversation_id))));
alter policy contact_memory_select on public.contact_memory using (((country = ANY (( SELECT app.countries_see_all() AS c)::text[])) OR app.can_see_contact(contact_id)));
alter policy contact_memory_update on public.contact_memory using (((country = ANY (( SELECT app.countries_see_all() AS c)::text[])) OR app.can_see_contact(contact_id))) with check ((country = ANY (( SELECT app.countries_can('contactos', 'edit') AS c)::text[])));
alter policy learned_rules_select on public.learned_rules using ((country = ANY (( SELECT app.countries_can('agente', 'view') AS c)::text[])));
alter policy learned_rules_update on public.learned_rules using ((country = ANY (( SELECT app.countries_can('agente', 'edit') AS c)::text[]))) with check ((country = ANY (( SELECT app.countries_can('agente', 'edit') AS c)::text[])));
alter policy ai_profiles_select on public.ai_profiles using ((country = ANY (( SELECT app.countries_can('agente', 'view') AS c)::text[])));
alter policy ai_profiles_write_del on public.ai_profiles using ((country = ANY (( SELECT app.countries_can('agente', 'edit') AS c)::text[])));
alter policy ai_profiles_write_ins on public.ai_profiles with check ((country = ANY (( SELECT app.countries_can('agente', 'edit') AS c)::text[])));
alter policy ai_profiles_write_upd on public.ai_profiles using ((country = ANY (( SELECT app.countries_can('agente', 'edit') AS c)::text[]))) with check ((country = ANY (( SELECT app.countries_can('agente', 'edit') AS c)::text[])));
alter policy ai_runs_select on public.ai_runs using ((((country = ANY (( SELECT app.countries_see_all() AS c)::text[])) OR ((conversation_id IS NOT NULL) AND app.can_see_conversation(conversation_id))) AND app.brand_ok(country, brand)));
alter policy tool_calls_select on public.tool_calls using (((country = ANY (( SELECT app.countries_see_all() AS c)::text[])) OR ((conversation_id IS NOT NULL) AND app.can_see_conversation(conversation_id))));
alter policy incidents_select on public.incidents using ((((country IS NULL) AND ( SELECT app.is_platform_admin() AS is_platform_admin)) OR (country = ANY (( SELECT app.countries_can('alertas', 'view') AS c)::text[]))));
alter policy incidents_update on public.incidents using ((((country IS NULL) AND ( SELECT app.is_platform_admin() AS is_platform_admin)) OR (country = ANY (( SELECT app.countries_can('alertas', 'edit') AS c)::text[])))) with check ((((country IS NULL) AND ( SELECT app.is_platform_admin() AS is_platform_admin)) OR (country = ANY (( SELECT app.countries_can('alertas', 'edit') AS c)::text[]))));
alter policy quick_replies_delete on public.quick_replies using (( SELECT app.can(quick_replies.country, 'respuestas', 'delete') AS can));
alter policy quick_replies_insert on public.quick_replies with check (( SELECT app.can(quick_replies.country, 'respuestas', 'create') AS can));
alter policy quick_replies_update on public.quick_replies using (( SELECT app.can(quick_replies.country, 'respuestas', 'edit') AS can)) with check (( SELECT app.can(quick_replies.country, 'respuestas', 'edit') AS can));
alter policy business_hours_del on public.business_hours using ((country = ANY (( SELECT app.countries_can('equipo', 'edit') AS c)::text[])));
alter policy business_hours_ins on public.business_hours with check ((country = ANY (( SELECT app.countries_can('equipo', 'edit') AS c)::text[])));
alter policy business_hours_upd on public.business_hours using ((country = ANY (( SELECT app.countries_can('equipo', 'edit') AS c)::text[]))) with check ((country = ANY (( SELECT app.countries_can('equipo', 'edit') AS c)::text[])));
alter policy business_holidays_del on public.business_holidays using ((country = ANY (( SELECT app.countries_can('equipo', 'edit') AS c)::text[])));
alter policy business_holidays_ins on public.business_holidays with check ((country = ANY (( SELECT app.countries_can('equipo', 'edit') AS c)::text[])));
alter policy business_holidays_upd on public.business_holidays using ((country = ANY (( SELECT app.countries_can('equipo', 'edit') AS c)::text[]))) with check ((country = ANY (( SELECT app.countries_can('equipo', 'edit') AS c)::text[])));
alter policy csat_surveys_read on public.csat_surveys using ((app.is_platform_admin() OR (app.can(country, 'encuestas', 'view') AND app.brand_ok(country, brand))));
alter policy user_invitations_select on public.user_invitations using ((( SELECT app.is_platform_admin() AS is_platform_admin) OR ((country IS NOT NULL) AND ( SELECT app.can(user_invitations.country, 'usuarios', 'view') AS can))));
alter policy kb_sections_write_del on public.kb_sections using ((EXISTS ( SELECT 1
   FROM kb_documents d
  WHERE ((d.id = kb_sections.document_id) AND (((d.country IS NULL) AND ( SELECT app.is_platform_admin() AS is_platform_admin)) OR (d.country = ANY (( SELECT app.countries_can('conocimiento', 'edit') AS c)::text[])))))));
alter policy kb_sections_write_ins on public.kb_sections with check ((EXISTS ( SELECT 1
   FROM kb_documents d
  WHERE ((d.id = kb_sections.document_id) AND (((d.country IS NULL) AND ( SELECT app.is_platform_admin() AS is_platform_admin)) OR (d.country = ANY (( SELECT app.countries_can('conocimiento', 'edit') AS c)::text[])))))));
alter policy kb_sections_write_upd on public.kb_sections using ((EXISTS ( SELECT 1
   FROM kb_documents d
  WHERE ((d.id = kb_sections.document_id) AND (((d.country IS NULL) AND ( SELECT app.is_platform_admin() AS is_platform_admin)) OR (d.country = ANY (( SELECT app.countries_can('conocimiento', 'edit') AS c)::text[]))))))) with check ((EXISTS ( SELECT 1
   FROM kb_documents d
  WHERE ((d.id = kb_sections.document_id) AND (((d.country IS NULL) AND ( SELECT app.is_platform_admin() AS is_platform_admin)) OR (d.country = ANY (( SELECT app.countries_can('conocimiento', 'edit') AS c)::text[])))))));
alter policy media_select on public.media using (((country = ANY (( SELECT app.countries_see_all() AS c)::text[])) OR app.can_see_conversation(conversation_id)));
alter policy csat_insights_read on public.csat_insights using ((app.is_platform_admin() OR (app.can(country, 'encuestas', 'view') AND ((brand = 'all'::text) OR app.brand_ok(country, brand)))));
alter policy order_queue_meta_read on public.order_queue_meta using ((( SELECT app.is_platform_admin() AS is_platform_admin) OR ( SELECT app.can(order_queue_meta.country, 'pedidos', 'view') AS can)));
alter policy kb_gap_insights_select on public.kb_gap_insights using (((app.is_platform_admin() OR app.can(country, 'conocimiento', 'edit')) AND ((brand IS NULL) OR app.brand_ok(country, brand))));
alter policy analytics_digests_select on public.analytics_digests using (((app.is_platform_admin() OR app.can(country, 'analitica', 'view')) AND (app.my_brands(country) IS NULL)));
alter policy shifts_select on public.shifts using (((user_id = ( SELECT auth.uid() AS uid)) OR app.can_view_user(user_id)));
alter policy user_presence_select on public.user_presence using (((user_id = ( SELECT auth.uid() AS uid)) OR app.can_view_user(user_id)));
alter policy profiles_select on public.profiles using (((id = ( SELECT auth.uid() AS uid)) OR app.can_view_user(id)));
alter policy absences_select on public.absences using (((user_id = ( SELECT auth.uid() AS uid)) OR app.can_view_user(user_id)));

-- conversaciones: escribir exige seguir viéndola después (mismo criterio que la lectura)
alter policy conversations_update on public.conversations with check (
  app.conv_ok((select app.my_scope()), (select auth.uid()), (select app.my_queue_ids()), country, brand, vertical, labels, assignee_user_id, queue_id));

-- novedades: la política ALL se separa en crear, editar y eliminar
drop policy if exists announcements_write on public.announcements;
create policy announcements_write_ins on public.announcements for insert to authenticated
  with check (country = any ((select app.countries_can('novedades', 'create'))::text[]) and app.brand_ok(country, brand));
create policy announcements_write_upd on public.announcements for update to authenticated
  using (country = any ((select app.countries_can('novedades', 'edit'))::text[]) and app.brand_ok(country, brand))
  with check (country = any ((select app.countries_can('novedades', 'edit'))::text[]) and app.brand_ok(country, brand));
create policy announcements_write_del on public.announcements for delete to authenticated
  using (country = any ((select app.countries_can('novedades', 'delete'))::text[]) and app.brand_ok(country, brand));

-- usuarios: ver la ficha de otros = usuarios.ver o equipo.ver
alter policy memberships_select on public.memberships using (
  user_id = (select auth.uid()) or (select app.is_platform_admin())
  or (country is not null and (country = any ((select app.countries_can('usuarios', 'view'))::text[])
                               or country = any ((select app.countries_can('equipo', 'view'))::text[]))));

commit;
