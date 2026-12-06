-- Studio isolation: the local copy must never call production. Run right after `supabase start`.
-- Cron jobs out; motor_call / fx_refresh / motor_sweep replaced by no-ops (same signatures, so the
-- triggers that call them keep working).
select cron.unschedule(jobid) from cron.job;
create or replace function public.motor_call(p_function text, p_body jsonb default '{}'::jsonb, p_timeout_ms int default 60000)
returns bigint language sql volatile security definer set search_path = '' as $$ select null::bigint $$;
create or replace function public.fx_refresh(p_body jsonb default '{}'::jsonb, p_timeout_ms int default 60000)
returns bigint language sql volatile security definer set search_path = '' as $$ select null::bigint $$;
create or replace function public.motor_sweep()
returns int language sql volatile security definer set search_path = '' as $$ select 0 $$;
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p where p.proname ~ '_disabled_[0-9]+$' loop
    execute format('drop function %s', f.sig);
  end loop;
end $$;
-- Any http call left would fail anyway: no vault secrets exist locally.
select (select count(*) from cron.job) as cron_jobs,
       (select count(*) from vault.secrets) as vault_secrets;
