-- 0528 · Conversaciones que abre un asesor con una plantilla: nacían asignadas sin assigned_at (wa_conversation.ts no lo
-- ponía), así que «Asignada hace…», el vigilante y el aviso «sin respuesta del asesor» no tenían desde cuándo contar.
-- La función ya lo pone al crear; aquí se rellenan las existentes (59 al 9-dic, todas creadas así: la asignación ocurrió
-- en el mismo momento de crearlas).
update public.conversations
   set assigned_at = created_at
 where assignee_user_id is not null and assigned_at is null;
