-- 0018 · Storage kb-assets: write (insert/update/delete) for admins/supervisors of the country, platform admins anywhere.
-- Path convention (web/lib/data/kb.ts): '<COUNTRY>/<document-slug>/<file>' (e.g. 'VE/cubitt-garantia/123-video.mp4');
-- documents for all countries use 'all/...' and, like kb_documents with country null, only platform admins write there.
-- Read stays as in 0013 (authenticated users with an active membership).

create or replace function app.can_write_kb_asset(p_name text)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select app.is_platform_admin()
      or coalesce(split_part(p_name, '/', 1) = any (app.my_countries(array['admin','supervisor'])), false)
$$;
revoke all on function app.can_write_kb_asset(text) from public, anon;
grant execute on function app.can_write_kb_asset(text) to authenticated, service_role;

drop policy if exists kenex_kb_assets_insert on storage.objects;
create policy kenex_kb_assets_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'kb-assets' and app.can_write_kb_asset(name));

drop policy if exists kenex_kb_assets_update on storage.objects;
create policy kenex_kb_assets_update on storage.objects for update to authenticated
  using (bucket_id = 'kb-assets' and app.can_write_kb_asset(name))
  with check (bucket_id = 'kb-assets' and app.can_write_kb_asset(name));

drop policy if exists kenex_kb_assets_delete on storage.objects;
create policy kenex_kb_assets_delete on storage.objects for delete to authenticated
  using (bucket_id = 'kb-assets' and app.can_write_kb_asset(name));
