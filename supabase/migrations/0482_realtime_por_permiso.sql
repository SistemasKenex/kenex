-- 0482 · Tiempo real por permiso (sigue a 0477): el canal del país (solo ids, sin texto) lo escucha quien puede ver
-- conversaciones de otros asesores; antes era admin o supervisor.
begin;
alter policy kenex_realtime_receive on realtime.messages using (
  (extension = 'broadcast') and
  case split_part((select realtime.topic()), ':', 1)
    when 'conversation' then app.can_see_conversation(app.try_uuid(split_part((select realtime.topic()), ':', 2)))
    when 'inbox' then app.can(split_part((select realtime.topic()), ':', 2), 'conversaciones', 'see_others')
    when 'user' then app.try_uuid(split_part((select realtime.topic()), ':', 2)) = (select auth.uid())
    when 'queue' then app.can_watch_queue(app.try_uuid(split_part((select realtime.topic()), ':', 2)))
    else false
  end);
commit;

begin;
create or replace function app.can_watch_queue(p_queue_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(
    p_queue_id = any (app.my_queue_ids())
    or exists (select 1 from public.queues q where q.id = p_queue_id
                and app.can(q.country, 'conversaciones', 'see_others')),
    false)
$$;
commit;

-- media outside a conversation (KB images, product shots…) and KB assets: by permission too
begin;
create or replace function app.can_read_media(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  p1 text := split_part(p_name, '/', 1);
  v_conv text;
begin
  v_conv := case p1 when 'inbox' then split_part(p_name, '/', 3)
                    when 'webchat' then split_part(p_name, '/', 2)
                    when 'whatsapp' then split_part(p_name, '/', 2)
                    else null end;
  if v_conv ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return app.can_see_conversation(v_conv::uuid);
  end if;
  -- any other path in the media bucket: people who see the whole country's conversations
  return app.is_platform_admin() or cardinality(app.countries_can('conversaciones', 'see_others')) > 0;
end $$;

create or replace function app.can_write_kb_asset(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.is_platform_admin()
      or coalesce(split_part(p_name, '/', 1) = any (app.countries_can('conocimiento', 'edit')), false)
$$;
commit;
