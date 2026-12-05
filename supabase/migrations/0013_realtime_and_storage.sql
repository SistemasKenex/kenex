-- 0013 · Realtime publication and Storage buckets/policies.

-- Realtime: partitioned `messages` must publish through its root.
do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
end $$;

alter publication supabase_realtime set (publish_via_partition_root = true);

do $$
declare t text;
begin
  foreach t in array array['conversations','messages','handoffs','assignment_events'] loop
    if not exists (select 1 from pg_publication_rel pr
                     join pg_publication p on p.oid = pr.prpubid
                    where p.pubname = 'supabase_realtime' and pr.prrelid = ('public.' || t)::regclass) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- Storage: private buckets. Read = authenticated users with at least one active membership;
-- write = service role only (no insert/update/delete policies for authenticated).
insert into storage.buckets (id, name, public)
values ('media', 'media', false), ('kb-assets', 'kb-assets', false), ('kb-sources', 'kb-sources', false)
on conflict (id) do update set public = false;

create or replace function app.has_any_membership()
returns boolean
language sql stable security definer
set search_path = ''
as $$ select cardinality(app.my_countries()) > 0 $$;
revoke all on function app.has_any_membership() from public, anon;
grant execute on function app.has_any_membership() to authenticated, service_role;

drop policy if exists kenex_storage_read on storage.objects;
create policy kenex_storage_read on storage.objects for select to authenticated
  using (bucket_id in ('media', 'kb-assets', 'kb-sources') and (select app.has_any_membership()));
