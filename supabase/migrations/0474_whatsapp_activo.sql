-- 0474 · WhatsApp de Cubitt VE y Casio VE activo en Kenex (Gabriel, 8-dic-2026, 11:30 p. m.: «ya en Mercately se
-- detuvieron todos los flujos… activa los WhatsApp de Cubitt Venezuela y de Casio Venezuela»). Nova responde (ai_mode
-- auto, como el chat web). Se quita el cron de 0472 que daba por procesados los mensajes de las bandejas ocultas; los
-- mensajes que llegaron mientras estaban ocultas no se reprocesan (los atendió Mercately).
begin;
select cron.unschedule('kenex-meta-oculto') where exists (select 1 from cron.job where jobname = 'kenex-meta-oculto');
update kenex_motor.webhook_events set processed_at = now()
 where processed_at is null and source = 'meta' and error like 'no inbox for channel account%';
update public.channel_accounts set status = 'active', updated_at = now()
 where id in ('a0fee8be-1296-43dd-9f7a-0e6009d1f979', 'db8656b3-63e2-41c0-9155-983a96cf24d6');
update public.inboxes set active = true, ai_mode = 'auto'
 where id in ('ff9b8ff5-6387-49cc-a472-0d14ef32f3d7', '73a33f53-cf4c-4eb6-8046-44886fc1d952');
select i.name, i.active, i.ai_mode, ca.status, ca.external_id from public.inboxes i join public.channel_accounts ca on ca.id = i.channel_account_id
 where i.id in ('ff9b8ff5-6387-49cc-a472-0d14ef32f3d7', '73a33f53-cf4c-4eb6-8046-44886fc1d952');
commit;
