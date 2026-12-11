-- 0566: «Posponer» offers 24, 48 or 72 h (PEN-15692). 0530 loaded 42 h because the original request said so; the client
-- confirmed it should be 48. Only that option changes: other options edited in Alertas y SLA are kept, sorted and
-- without duplicates. Follow-ups already scheduled keep their dates (none was using 42 h on 11-dic).
update public.followup_settings f
   set interval_hours = (select array_agg(distinct h order by h) from unnest(array_replace(f.interval_hours, 42, 48)) h),
       updated_at = now()
 where 42 = any(f.interval_hours);
