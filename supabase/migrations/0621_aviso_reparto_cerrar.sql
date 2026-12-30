-- 0621 · PEN-15923: my_idle_mark() reports whether the user belongs to any active reparto queue,
-- so TeamPopups can let non-queue users (admins/supervisors) close the notice permanently with «Entendido» / «×»
-- and let queue advisors either return to reparto or dismiss the banner without re-entering reparto.
begin;
set local lock_timeout = '5s';

create or replace function public.my_idle_mark()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select jsonb_build_object(
      'id', im.id,
      'country', im.country,
      'since', im.created_at,
      'minutes', im.minutes,
      'released', im.released,
      'in_queues', exists (
        select 1
          from public.queue_members qm
          join public.queues q on q.id = qm.queue_id
         where qm.user_id = im.user_id
           and qm.active
           and q.active
           and q.country = im.country
      )
    )
    from public.advisor_idle_marks im
   where im.user_id = auth.uid()
     and im.cleared_at is null
   order by im.created_at desc
   limit 1
  ), 'null'::jsonb)
$$;

revoke all on function public.my_idle_mark() from public, anon;
grant execute on function public.my_idle_mark() to authenticated, service_role;

commit;
