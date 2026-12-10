-- 0553 · «Repuestos y servicio» only when Nova hands off for parts or repairs (follow-up to 0552, 10-dic-2026). In the
-- first minutes the model could pick intent garantia.servicio on its own (a Cubitt sync question got the label without
-- any handoff). The engine now owns that intent; this clears the label put by mistake before the fix.
begin;
update public.conversations c
   set labels = array_remove(c.labels, 'servicio'), intent = 'garantia.requisitos'
 where 'servicio' = any (coalesce(c.labels, '{}'))
   and c.created_at >= now() - interval '2 days'
   and not exists (select 1 from public.handoffs h where h.conversation_id = c.id and h.reason = 'repuesto_o_servicio');
commit;
