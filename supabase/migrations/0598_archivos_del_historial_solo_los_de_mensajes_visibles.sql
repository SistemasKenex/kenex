-- 0598 (PEN-15846): in an earlier case, a file opens only when a message that person can read carries it. 0595 denied the files
-- of internal notes but let through a path without a media row (an upload that was never sent). Same signature and grants.
begin;

CREATE OR REPLACE FUNCTION app.can_read_media(p_name text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  p1 text := split_part(p_name, '/', 1);
  v_conv text;
begin
  v_conv := case p1 when 'inbox' then split_part(p_name, '/', 3)
                    when 'webchat' then split_part(p_name, '/', 2)
                    when 'whatsapp' then split_part(p_name, '/', 2)
                    else null end;
  if v_conv ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return app.can_see_conversation(v_conv::uuid) or (v_conv::uuid in (select app.held_history_ids())
      and exists (select 1 from public.media md join public.messages m on m.id = md.message_id
                   where md.conversation_id = v_conv::uuid and md.storage_path = p_name and not m.is_private and m.kind <> 'note'));
  end if;
  -- any other path in the media bucket: people who see the whole country's conversations
  return app.is_platform_admin() or cardinality(app.countries_can('conversaciones', 'see_others')) > 0;
end $function$;

commit;
