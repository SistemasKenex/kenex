-- 0436 · Delete whole leads (contact + every conversation, message, media row, handoff, event, AI run) from the admin
--        (Gabriel, 6-dic-2026: "eliminar un lead entero con su conver, y seleccionar varios").
-- Admin of the contact's country only. Up to 200 contacts per call. Returns the media storage paths so the admin
-- removes the files from the "media" bucket (policy below) and an audit_log row keeps who deleted how many.

create or replace function public.admin_delete_contacts(p_contact_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids   uuid[];
  v_convs uuid[];
  v_paths text[];
  v_n_msg bigint;
begin
  select array_agg(distinct x) into v_ids from unnest(coalesce(p_contact_ids, '{}')) x where x is not null;
  if v_ids is null then
    return jsonb_build_object('contacts', 0, 'conversations', 0, 'messages', 0, 'storage_paths', '[]'::jsonb);
  end if;
  if cardinality(v_ids) > 200 then
    raise exception 'too many contacts (max 200)' using errcode = '22023';
  end if;
  if exists (select 1 from public.contacts k where k.id = any (v_ids) and not app.has_role(k.country, array['admin'])) then
    raise exception 'forbidden: only an admin of the contact''s country can delete it' using errcode = '42501';
  end if;

  select coalesce(array_agg(id), '{}') into v_convs from public.conversations where contact_id = any (v_ids);
  select coalesce(array_agg(storage_path) filter (where storage_path is not null), '{}') into v_paths
    from public.media where conversation_id = any (v_convs);

  delete from kenex_motor.outbox where conversation_id = any (v_convs);
  delete from kenex_motor.inbound_events where conversation_id = any (v_convs);
  delete from public.media where conversation_id = any (v_convs);
  delete from public.campaign_recipients where conversation_id = any (v_convs) or contact_id = any (v_ids);
  delete from public.tool_calls where conversation_id = any (v_convs);
  delete from public.ai_runs where conversation_id = any (v_convs);
  delete from public.order_lookups where conversation_id = any (v_convs);
  delete from public.stage_events where conversation_id = any (v_convs);
  delete from public.assignment_events where conversation_id = any (v_convs);
  delete from public.handoffs where conversation_id = any (v_convs);
  delete from public.webchat_sessions where conversation_id = any (v_convs) or contact_id = any (v_ids);
  delete from public.messages where conversation_id = any (v_convs);
  get diagnostics v_n_msg = row_count;
  delete from public.conversations where id = any (v_convs);  -- conversation_state and cart items cascade
  update public.contacts set merged_into = null where merged_into = any (v_ids);
  delete from public.contacts where id = any (v_ids);         -- identities, memory and consents cascade

  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (auth.uid(), 'contacts.delete', 'contact', null,
          jsonb_build_object('contacts', cardinality(v_ids), 'conversations', cardinality(v_convs), 'messages', v_n_msg,
                             'contact_ids', to_jsonb(v_ids)));

  return jsonb_build_object('contacts', cardinality(v_ids), 'conversations', cardinality(v_convs), 'messages', v_n_msg,
                            'storage_paths', to_jsonb(v_paths));
end $$;
revoke all on function public.admin_delete_contacts(uuid[]) from public, anon;
grant execute on function public.admin_delete_contacts(uuid[]) to authenticated;

-- Admins remove the files of deleted conversations from the media bucket.
drop policy if exists kenex_media_admin_delete on storage.objects;
create policy kenex_media_admin_delete on storage.objects for delete to authenticated
  using (bucket_id = 'media' and cardinality(app.my_countries(array['admin'])) > 0);
