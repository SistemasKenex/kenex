-- 0104 · Payment facts from Gabriel (5-dic-2026) in the VE profiles: no IGTF is charged; Binance is not accepted;
-- the Bs reference is USD × official BCV rate of the day (only when the day's rate exists).
-- Only touches the seed rows (created_by is null) and only once.
update public.ai_profiles
   set settings = jsonb_set(settings, '{kb_digest}', to_jsonb((settings->>'kb_digest') || chr(10) ||
       'Pagos en Venezuela: no se cobra IGTF; no se acepta Binance. Referencia en Bs = precio USD × tasa oficial BCV del día (solo si la herramienta la trae).'))
 where country = 'VE' and created_by is null and version = 1
   and position('IGTF' in coalesce(settings->>'kb_digest', '')) = 0;
