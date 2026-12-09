-- 0526 · Llamadas de la base a las funciones sin hacer cola (seguimiento de 0525).
-- pg_net manda su cola por tandas y espera a la llamada más lenta de cada tanda antes de mandar la siguiente: una
-- sincronización de 60–120 s retenía todo lo demás (vaciado de la cola de salida, turnos de la IA, crons) hasta un
-- minuto. Medido el 9-dic: respuestas en oleadas cada 40–60 s y los mensajes de la IA esperando ~20 s para salir.
-- Ahora motor_call marca sus llamadas con x-kenex-async: 1 y las funciones responden al instante y trabajan en segundo
-- plano (_shared/async_call.ts). Para que dos corridas del mismo trabajo no se pisen, un candado por nombre con vencimiento.
create table if not exists kenex_motor.locks (
  name text primary key,
  until timestamptz not null,
  taken_at timestamptz not null default now()
);

create or replace function public.motor_lock_try(p_name text, p_seconds int default 400)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  insert into kenex_motor.locks (name, until, taken_at) values (p_name, now() + make_interval(secs => p_seconds), now())
  on conflict (name) do update set until = excluded.until, taken_at = now() where kenex_motor.locks.until < now();
  get diagnostics v = row_count;
  return v > 0;
end $$;
create or replace function public.motor_lock_release(p_name text)
returns void language sql security definer set search_path = '' as $$
  delete from kenex_motor.locks where name = p_name;
$$;
revoke all on function public.motor_lock_try(text, int), public.motor_lock_release(text) from public, anon, authenticated;
grant execute on function public.motor_lock_try(text, int), public.motor_lock_release(text) to service_role;

create or replace function public.motor_call(p_function text, p_body jsonb default '{}'::jsonb, p_timeout_ms integer default 60000)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_secret text; v_jwt text; v_headers jsonb;
begin
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'kenex_internal_secret' limit 1;
  if v_secret is null then
    raise warning 'motor_call: vault secret kenex_internal_secret missing';
    return null;
  end if;
  select decrypted_secret into v_jwt from vault.decrypted_secrets where name = 'kenex_gateway_jwt' limit 1;
  -- 0526: the function answers at once (202) and does the work in the background
  v_headers := jsonb_build_object('Content-Type', 'application/json', 'x-kenex-secret', v_secret, 'x-kenex-async', '1');
  if v_jwt is not null then
    v_headers := v_headers || jsonb_build_object('Authorization', 'Bearer ' || v_jwt);
  end if;
  return net.http_post(
    url := public.motor_functions_base() || '/' || p_function,
    body := p_body,
    headers := v_headers,
    -- the answer is immediate now; a short timeout keeps a slow gateway from holding pg_net's batch
    timeout_milliseconds := least(p_timeout_ms, 15000));
end $$;
notify pgrst, 'reload schema';
