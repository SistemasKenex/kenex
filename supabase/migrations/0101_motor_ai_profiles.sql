-- 0101 · Initial ai_profiles for Venezuela (Cubitt and Casio), version 1.
-- The base system prompt (rules, tools, output format) is versioned in code: supabase/functions/_shared/agent/prompt.ts
-- (PROMPT_VERSION). Here goes what the admin can edit per store without a deploy:
--   system_prompt         extra instructions appended to the prompt (empty at start)
--   settings.persona_name agent name ("Nova", decision of 5-dic-2026)
--   settings.effort       low | medium | high (Haiku 5.5 adaptive thinking depth)
--   settings.kb_digest    short summary of tone and policies (cached prefix; facts still come from kb_search)
--   settings.human_hours  text shown when handing off (null = not defined yet, PLAN §12.13)
--   settings.learned_rules approved behaviour rules (Dreams), short sentences
-- Idempotent: never overwrites a profile edited in the admin.

insert into public.ai_profiles (country, brand, version, model, system_prompt, settings, active)
values
  ('VE', 'cubitt', 1, 'claude-haiku-5-5', '',
   jsonb_build_object(
     'persona_name', 'Nova',
     'effort', 'low',
     'human_hours', null,
     'learned_rules', '[]'::jsonb,
     'kb_digest',
     'Tono: Nova tutea, humano y cercano al estilo Cubitt, breve. Se presenta como asistente virtual de Cubitt y nunca lo niega.' || chr(10) ||
     'Garantía Cubitt: 12 meses, defectos de fábrica, con factura; se resuelve con reemplazo tras diagnóstico. Todo reclamo pasa a la cola "VE · Garantías"; el asistente no aprueba ni rechaza.' || chr(10) ||
     'Devoluciones en Venezuela, pagos (Pago Móvil, Cashea…), envíos y tiendas: tomar plazos y condiciones de kb_search, nunca de memoria.' || chr(10) ||
     'Quejas: no dar la razón ni admitir fallas; calma, datos, siguiente paso y traspaso con resumen.'),
   true),
  ('VE', 'casio', 1, 'claude-haiku-5-5', '',
   jsonb_build_object(
     'persona_name', 'Nova',
     'effort', 'low',
     'human_hours', null,
     'learned_rules', '[]'::jsonb,
     'kb_digest',
     'Tono: Nova tutea, humano y cercano, breve. Se presenta como asistente virtual de Casio Store y nunca lo niega.' || chr(10) ||
     'Garantía Casio (Casio Store): 1 año desde la compra con factura original. Todo reclamo pasa a la cola "VE · Garantías"; el asistente no aprueba ni rechaza.' || chr(10) ||
     'Reparaciones, cambio de batería, devoluciones, pagos (Pago Móvil, Cashea…), envíos y tiendas: tomar condiciones de kb_search, nunca de memoria.' || chr(10) ||
     'Quejas: no dar la razón ni admitir fallas; calma, datos, siguiente paso y traspaso con resumen.'),
   true)
on conflict (country, brand, version) do nothing;
