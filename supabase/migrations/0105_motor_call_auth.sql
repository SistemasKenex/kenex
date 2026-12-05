-- 0105 · motor_call also sends a gateway JWT.
-- catalog-sync, send-message and commerce-lookup are deployed with JWT verification at the gateway,
-- so the nightly cron call (x-kenex-secret only) was rejected with 401 before reaching the function.
-- The anon key (a public JWT, no privileges by itself) is read from Vault as 'kenex_gateway_jwt';
-- the function still requires x-kenex-secret to act. The Vault value is set outside versioned SQL.

create or replace function public.motor_call(p_function text, p_body jsonb default '{}'::jsonb, p_timeout_ms int default 60000)
returns bigint
language plpgsql volatile security definer set search_path = '' as $$
declare v_secret text; v_jwt text; v_headers jsonb;
begin
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'kenex_internal_secret' limit 1;
  if v_secret is null then
    raise warning 'motor_call: vault secret kenex_internal_secret missing';
    return null;
  end if;
  select decrypted_secret into v_jwt from vault.decrypted_secrets where name = 'kenex_gateway_jwt' limit 1;
  v_headers := jsonb_build_object('Content-Type', 'application/json', 'x-kenex-secret', v_secret);
  if v_jwt is not null then
    v_headers := v_headers || jsonb_build_object('Authorization', 'Bearer ' || v_jwt);
  end if;
  return net.http_post(
    url := public.motor_functions_base() || '/' || p_function,
    body := p_body,
    headers := v_headers,
    timeout_milliseconds := p_timeout_ms);
end $$;

revoke all on function public.motor_call(text, jsonb, int) from public, anon, authenticated;
grant execute on function public.motor_call(text, jsonb, int) to service_role;
