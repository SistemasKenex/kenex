-- 0016 · Performance lint (multiple_permissive_policies): "FOR ALL" write policies overlapped the SELECT
-- policy of the same table, so SELECT evaluated both. Split every such ALL policy into INSERT/UPDATE/DELETE
-- with the same expressions. Semantics unchanged.

do $$
declare r record;
begin
  for r in
    select p.tablename, p.policyname, p.qual, p.with_check
      from pg_policies p
     where p.schemaname = 'public' and p.cmd = 'ALL'
       and exists (select 1 from pg_policies s
                    where s.schemaname = 'public' and s.tablename = p.tablename and s.cmd = 'SELECT')
  loop
    execute format('drop policy if exists %I on public.%I', r.policyname || '_ins', r.tablename);
    execute format('drop policy if exists %I on public.%I', r.policyname || '_upd', r.tablename);
    execute format('drop policy if exists %I on public.%I', r.policyname || '_del', r.tablename);
    execute format('create policy %I on public.%I for insert to authenticated with check (%s)',
                   r.policyname || '_ins', r.tablename, coalesce(r.with_check, r.qual));
    execute format('create policy %I on public.%I for update to authenticated using (%s) with check (%s)',
                   r.policyname || '_upd', r.tablename, r.qual, coalesce(r.with_check, r.qual));
    execute format('create policy %I on public.%I for delete to authenticated using (%s)',
                   r.policyname || '_del', r.tablename, r.qual);
    execute format('drop policy %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;
