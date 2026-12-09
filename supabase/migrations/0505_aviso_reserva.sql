-- 0505: reserve an order before sending its notice, so two overlapping runs (cron + a manual run) never send twice.
-- The reservation is a 'pending' row with next_attempt_at 10 minutes ahead: the candidates skip it until then; the result
-- (sent / failed / skipped) overwrites it through motor_order_notify_record.
create or replace function public.motor_order_notify_claim(p_key text, p_kind text, p_country text, p_brand text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_ok boolean;
begin
  insert into public.order_notifications as n (order_key, country, brand, kind, status, attempts, next_attempt_at)
  values (p_key, coalesce(p_country, 'VE'), p_brand, coalesce(p_kind, 'shipped_mrw'), 'pending', 0, now() + interval '10 minutes')
  on conflict (order_key) do update set next_attempt_at = now() + interval '10 minutes'
   where n.status = 'pending' and coalesce(n.next_attempt_at, now()) <= now()
  returning true into v_ok;
  return coalesce(v_ok, false);
end $$;
revoke all on function public.motor_order_notify_claim(text, text, text, text) from public, anon, authenticated;
grant execute on function public.motor_order_notify_claim(text, text, text, text) to service_role;
