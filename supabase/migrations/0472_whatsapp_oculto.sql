-- 0472 · WhatsApp conectado a Meta pero oculto (Gabriel, 8-dic-2026: «déjalo oculto hasta que te diga»).
-- La app Kenex Platform está suscrita a la WABA de Cubitt VE y Mercately sigue atendiendo. Las bandejas de WhatsApp
-- están inactivas: cada mensaje de cliente queda guardado en kenex_motor.webhook_events con el error «no inbox…»
-- y, sin esto, el barrido lo reintentaría para siempre. Este cron lo da por procesado (el cuerpo y el error se
-- conservan para revisarlo o reprocesarlo). Al activar WhatsApp: borrar el cron
--   select cron.unschedule('kenex-meta-oculto');
begin;
select cron.schedule('kenex-meta-oculto', '* * * * *', $$
  update kenex_motor.webhook_events set processed_at = now()
   where processed_at is null and source = 'meta' and error like 'no inbox for channel account%'
$$);
update kenex_motor.webhook_events set processed_at = now()
 where processed_at is null and source = 'meta' and error like 'no inbox for channel account%';
commit;
