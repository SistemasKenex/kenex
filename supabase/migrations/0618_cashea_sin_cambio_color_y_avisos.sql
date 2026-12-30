-- 0618 · PEN-15897: Nova no pide confirmar ni cambiar colores de compras ya hechas (Cashea), y ve los avisos automáticos.
--
-- Causa raíz (caso Pedro, 25-dic):
--   1. `motor_context` excluía `author_type = 'system'`, así que Nova nunca veía la plantilla «*Orden recibida* ...
--      Recibimos tu pedido Cashea 276039279» a la que respondió «Hola quiero escoger colores». Lo trató como venta nueva,
--      agregó termos al carrito y luego pidió «confírmame si esa compra incluye los dos Hydro Bottle (verde oliva y lila)».
--   2. `ve-cubitt-pedidos/cambiar-pedido` decía «Otros cambios en el pedido: si aún no se ha despachado, con gusto te ayudamos»
--      sin aclarar la excepción de color en Cashea; y `ve-casio-pagos-y-compras/cashea` no mencionaba la política de color.
--   3. `ai_profiles.settings.kb_digest` (VE/cubitt y VE/casio) no recordaba esta regla en el prefijo del agente.
--
-- Safe to run twice.

-- 1) motor_context: incluye avisos automáticos públicos (kind = 'template' y encuestas CSAT) en `messages` para que Nova
--    tenga el contexto y el número de orden cuando el cliente responde a una notificación de pedido recibido o despachado.
create or replace function public.motor_context(p_conversation_id uuid)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  c public.conversations%rowtype;
  v_last_out timestamptz;
  v_last_ai timestamptz;
  v_wa text;
begin
  select * into c from public.conversations where id = p_conversation_id;
  if not found then return null; end if;
  select max(created_at) filter (where author_type = 'user'), max(created_at) filter (where author_type = 'ai')
    into v_last_out, v_last_ai from public.messages
   where conversation_id = c.id and direction = 'out' and author_type in ('ai','user') and not is_private and kind not in ('note','event');
  v_last_out := greatest(v_last_out, coalesce(c.ai_seen_until, v_last_ai));
  if c.channel_kind = 'whatsapp' then
    select ci.external_id into v_wa from public.contact_identities ci
      join public.inboxes i on i.channel_account_id = ci.channel_account_id
     where ci.contact_id = c.contact_id and i.id = c.inbox_id limit 1;
  end if;
  return jsonb_build_object(
    'conversation', jsonb_build_object('id', c.id, 'country', c.country, 'brand', c.brand, 'channel', c.channel_kind,
       'status', c.status, 'handled_by', c.handled_by, 'ai_paused', c.ai_paused, 'human_replied_at', c.human_replied_at,
       'vertical', case when c.vertical = 'garantias_mayor' then 'garantias' else c.vertical end, 'intent', c.intent,
       'labels', c.labels, 'inbox_id', c.inbox_id, 'contact_id', c.contact_id, 'identity_level', c.identity_level,
       'stage_key', (select s.key from public.pipeline_stages s where s.id = c.stage_id)),
    'contact', (select jsonb_build_object('name', ct.name, 'attrs', ct.attrs, 'odoo_partner_id', ct.odoo_partner_id) from public.contacts ct where ct.id = c.contact_id),
    'wa_id', v_wa,
    'memory', (select cm.summary from public.contact_memory cm where cm.contact_id = c.contact_id),
    'state', (select to_jsonb(s) from kenex_motor.conversation_state s where s.conversation_id = c.id),
    'inbox', (select jsonb_build_object('ai_mode', i.ai_mode, 'debounce_ms', i.debounce_ms, 'channel_account_id', i.channel_account_id)
                from public.inboxes i where i.id = c.inbox_id),
    'switches', jsonb_build_object(
       'global', coalesce((select (value)::text::boolean from public.settings where key = 'ai_global_enabled'), true),
       'country', (select co.ai_enabled from public.countries co where co.code = c.country),
       'timezone', (select co.timezone from public.countries co where co.code = c.country)),
    'profile', (select to_jsonb(p) from public.ai_profiles p
                 where p.country = c.country and p.brand is not distinct from c.brand and p.active
                 order by p.version desc limit 1),
    'fx', public.motor_fx_rate(c.country),
    'hours', public.business_hours_info(c.country, c.brand, now()),
    'cart', public.motor_cart_items(c.id),
    'forbidden_tokens', coalesce((select value from public.settings where key = 'ai_forbidden_tokens'), '[]'::jsonb),
    'odoo_connection_id', (select cc.id from public.commerce_connections cc where cc.country = c.country and cc.kind = 'odoo' and cc.status = 'active' limit 1),
    'recent_cases', public.motor_recent_cases(c.id, c.contact_id, c.country, c.brand),
    'messages', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'author_type', m.author_type, 'direction', m.direction,
                   'kind', m.kind, 'body', m.body, 'payload', m.payload, 'created_at', m.created_at,
                   'is_new', (m.direction = 'in' and (v_last_out is null or m.created_at > v_last_out))) order by m.created_at), '[]'::jsonb)
                  from (select * from public.messages
                         where conversation_id = c.id and not is_private
                           and (
                             author_type <> 'system'
                             or (author_type = 'system' and direction = 'out' and (kind = 'template' or payload->>'type' = 'csat'))
                           )
                           and (kind not in ('note','event') or (kind = 'event' and payload ? 'cart'))
                         order by created_at desc limit 40) m),
    'media', (select coalesce(jsonb_agg(jsonb_build_object('id', md.id, 'message_id', md.message_id, 'kind', md.kind,
                'transcript', md.transcript, 'stt_status', md.stt_status, 'stt_confidence', md.stt_confidence,
                'duration_s', md.duration_s, 'storage_path', md.storage_path, 'mime', md.mime, 'bytes', md.bytes,
                'created_at', md.created_at) order by md.created_at), '[]'::jsonb)
                from public.media md where md.conversation_id = c.id and md.created_at > now() - interval '1 day')
  );
end $function$;

-- 2) KB publicada: dejar explícito que en Cashea no se elige ni cambia el color tras la compra (Cubitt y Casio).
update public.kb_sections s
   set body_md = replace(
         s.body_md,
         $old$- **Revisa bien el color antes de pagar:** no hacemos cambios ni devoluciones si compras por error un color distinto al que querías, porque el stock es el que muestra la app.$old$,
         $new$- **Revisa bien el color antes de pagar:** cada color tiene su propia publicación y el inventario se reserva al confirmar la compra. **No se realizan cambios de color ni se elige o confirma el color por chat una vez generada la compra** (tampoco hay devoluciones por color elegido por error).$new$
       ),
       change_note = '0618 (PEN-15897): dejar explícito que en Cashea no se elige ni cambia color tras comprar',
       updated_at = now()
  from public.kb_documents d
 where d.id = s.document_id and d.slug = 've-cubitt-pagos' and s.key = 'cashea-app-compra'
   and position('no hacemos cambios ni devoluciones si compras por error' in s.body_md) > 0;

update public.kb_sections s
   set body_md = replace(
         s.body_md,
         $old$**Otros cambios en el pedido:** si aún no se ha despachado, con gusto te ayudamos.$old$,
         $new$**Cambios de color en compras con Cashea:** no se realizan cambios de color ni se elige el color por chat una vez generada la compra (cada color tiene su propia publicación y el inventario se reserva al confirmar el pedido).

**Otros cambios en el pedido (no aplica a cambio de color en Cashea):** si aún no se ha despachado, con gusto te ayudamos.$new$
       ),
       change_note = '0618 (PEN-15897): aclarar que no aplica cambio de color en compras con Cashea',
       updated_at = now()
  from public.kb_documents d
 where d.id = s.document_id and d.slug = 've-cubitt-pedidos' and s.key = 'cambiar-pedido'
   and position('**Otros cambios en el pedido:** si aún no se ha despachado' in s.body_md) > 0;

update public.kb_sections s
   set body_md = s.body_md || E'\n\n- **Revisa bien el modelo y color antes de pagar:** en Cashea cada color tiene su propia publicación y el inventario se reserva al confirmar la compra. **No se realizan cambios de color ni se elige o confirma el color por chat una vez generada la compra.**',
       change_note = '0618 (PEN-15897): agregar política de no cambio de color en Cashea para Casio',
       updated_at = now()
  from public.kb_documents d
 where d.id = s.document_id and d.slug = 've-casio-pagos-y-compras' and s.key = 'cashea'
   and position('No se realizan cambios de color' in s.body_md) = 0;

-- 3) ai_profiles (VE/cubitt y VE/casio): reforzar en kb_digest (prefijo cacheado de Nova).
update public.ai_profiles
   set settings = jsonb_set(
         settings,
         '{kb_digest}',
         to_jsonb(
           coalesce(settings->>'kb_digest', '') ||
           E'\nCashea: cada color tiene su propia publicación y el inventario se reserva al pagar; no se elige, confirma ni cambia el color por chat una vez generada la compra.'
         )
       )
 where country = 'VE'
   and brand in ('cubitt', 'casio')
   and active
   and coalesce(settings->>'kb_digest', '') not ilike '%no se elige, confirma ni cambia el color%';

do $$
begin
  if (select count(*) from public.kb_sections s join public.kb_documents d on d.id = s.document_id
       where (d.slug, s.key) in (('ve-cubitt-pagos','cashea-app-compra'), ('ve-cubitt-pedidos','cambiar-pedido'), ('ve-casio-pagos-y-compras','cashea'))
         and s.body_md ilike '%no se realizan cambios de color%') <> 3 then
    raise exception '0618: not all three KB sections updated';
  end if;
  if (select count(*) from public.ai_profiles
       where country = 'VE' and brand in ('cubitt', 'casio') and active
         and coalesce(settings->>'kb_digest', '') ilike '%no se elige, confirma ni cambia el color%') <> 2 then
    raise exception '0618: not both VE ai_profiles updated';
  end if;
end $$;
