// Demo data for the tutorial studio: invented people and chats, never real customers.
// `sembrar()` wipes the demo tables of the LOCAL studio database and loads everything again,
// so every chapter starts from the same state.
//
// Users (password DEMO_PASSWORD): the videos are recorded as Daniela (admin).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { psql, LOCAL } from './local.mjs';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
export const DEMO_PASSWORD = 'Demo-Kenex-2026!';

export const USUARIOS = [
  { key: 'daniela', email: 'daniela.rojas@demo.kenex', name: 'Daniela Rojas', role: 'admin', admin: true, queues: [] },
  { key: 'carlos', email: 'carlos.mendez@demo.kenex', name: 'Carlos Méndez', role: 'supervisor', queues: ['VE · Cubitt · Ventas', 'VE · Casio · Ventas', 'VE · Pedidos y postventa', 'VE · Garantías'] },
  { key: 'andrea', email: 'andrea.perez@demo.kenex', name: 'Andrea Pérez', role: 'agent', queues: ['VE · Cubitt · Ventas', 'VE · Casio · Ventas', 'VE · Pedidos y postventa'] },
  { key: 'jose', email: 'jose.martinez@demo.kenex', name: 'José Martínez', role: 'agent', queues: ['VE · Garantías', 'VE · Información general', 'VE · Pedidos y postventa'] },
  { key: 'monica', email: 'monica.salas@demo.kenex', name: 'Mónica Salas', role: 'campaigns', queues: [] },
];

// m: minutes ago. Messages: [who, minutesAgo, text, extra?] with who = c (customer) | n (Nova) | a:<user> | p:<user> (private note) | s (system)
export const CONVERSACIONES = [
  {
    contacto: { name: 'María Fernanda Gil', phone: '+584125550101', email: 'mafer.gil@correo-demo.com' },
    canal: 'whatsapp', marca: 'cubitt', vertical: 'ventas', etapa: 'advising', estado: 'open', por: 'ai',
    intent: 'comprar reloj', products: ['AURA Pro'], resumen: 'Busca un reloj para correr con GPS; Nova le recomendó el AURA Pro y lo agregó al carrito.',
    carrito: [{ title: 'AURA Pro', qty: 1, price: 89 }],
    msgs: [
      ['c', 42, 'Hola! Quiero un reloj para salir a correr, que mida el ritmo cardíaco'],
      ['n', 41, '¡Hola, María Fernanda! Soy Nova, la asistente virtual de Cubitt. Para correr te recomiendo el AURA Pro: mide frecuencia cardíaca y oxígeno, tiene más de 100 modos deportivos y resiste el agua. ¿Lo quieres en negro o en rosado?'],
      ['c', 38, 'Negro. Cuánto cuesta y hacen envíos a Valencia?'],
      ['n', 37, 'El AURA Pro negro está en $89. Sí enviamos a Valencia por MRW o Zoom, de 24 a 72 horas hábiles. Te lo dejé en el carrito. ¿Cómo prefieres pagar?'],
      ['c', 5, 'Déjame pensarlo y te escribo en la tarde'],
    ],
  },
  {
    contacto: { name: 'Luis Alberto Rangel', ig: 'luisrangel.demo' },
    canal: 'instagram', marca: 'casio', vertical: 'ventas', etapa: 'link_sent', estado: 'open', por: 'ai',
    intent: 'comprar G-Shock', products: ['GA-2100-4A'], resumen: 'Quiere el G-Shock GA-2100 rojo; pagará con tarjeta en divisas, Nova le envió el link prellenado.',
    carrito: [{ title: 'Reloj G-shock correa de resina GA-2100-4A', qty: 1, price: 129 }],
    msgs: [
      ['c', 95, 'Buenas, tienen el GA-2100 en rojo?'],
      ['n', 94, '¡Hola, Luis! Sí, el G-Shock GA-2100-4A rojo está disponible en $129. Es resistente a golpes y sumergible a 200 metros. ¿Te lo agrego al carrito?'],
      ['c', 90, 'Dale, pago con Zelle'],
      ['n', 89, 'Perfecto. Para dejarte el pago listo necesito tu correo, nombre, apellido y teléfono.'],
      ['c', 86, 'Luis Rangel, luis.rangel@correo-demo.com, 0414 555 0102'],
      ['n', 85, 'Listo, Luis. Aquí tienes el link con tus datos precargados para terminar el pago. Después de pagar, confirma el pago por WhatsApp.'],
    ],
  },
  {
    contacto: { name: 'Carolina Suárez', phone: '+584145550103' },
    canal: 'whatsapp', marca: 'casio', vertical: 'ventas', etapa: 'link_sent', estado: 'open', por: 'human', cola: 'VE · Casio · Ventas',
    intent: 'pagar con pago móvil', products: ['CT-S300'], resumen: 'Compra un teclado CT-S300 y quiere pagar por Pago Móvil: espera que el asesor le pase los datos.',
    carrito: [{ title: 'Teclado para estudiante CT-S300', qty: 1, price: 189 }],
    handoff: { reason: 'pago_asistido', summary: 'Pago asistido · Pago Móvil\nCarrito: 1 × Teclado para estudiante CT-S300 ($189)\nLa clienta pide los datos para pagar por Pago Móvil.' },
    msgs: [
      ['c', 30, 'Hola, quiero el teclado CT-S300 para mi hija'],
      ['n', 29, '¡Hola, Carolina! El CT-S300 es ideal para empezar: 61 teclas sensibles al toque y 400 sonidos. Está en $189. ¿Cómo quieres pagar?'],
      ['c', 25, 'Por pago móvil'],
      ['n', 24, 'Perfecto. Un asesor te pasa los datos del Pago Móvil y confirma tu pago en un momento.'],
      ['s', 24, 'Traspaso a humano · pago asistido'],
      ['c', 3, 'Hola? sigo esperando los datos'],
    ],
  },
  {
    contacto: { name: 'Pedro Castillo', phone: '+584245550104', doc: 'V18555104' },
    canal: 'whatsapp', marca: 'cubitt', vertical: 'garantias', etapa: 'collecting_data', estado: 'open', por: 'human', cola: 'VE · Garantías',
    intent: 'garantía reloj no carga', products: ['VIVA Pro'], resumen: 'Su VIVA Pro dejó de cargar a los 4 meses de comprado. Ya envió factura y fotos.',
    handoff: { reason: 'garantia_reclamo', summary: 'Garantía · VIVA Pro no carga\nComprado hace 4 meses en la web (factura enviada).\nProbó con otro cargador y otro enchufe. Envió fotos del conector.' },
    msgs: [
      ['c', 70, 'Buenas tardes, mi reloj VIVA Pro no quiere cargar'],
      ['n', 69, 'Hola, Pedro. Lamento el inconveniente. Para ayudarte con la garantía, ¿me envías la factura o el número de pedido y una foto del conector de carga?'],
      ['c', 65, 'Aquí está la factura, lo compré en julio por la web'],
      ['c', 64, '[foto del conector]'],
      ['n', 63, 'Gracias, Pedro. Ya tengo todo: le paso tu caso al equipo de Garantías, que lo revisa y te escribe por aquí.'],
      ['s', 63, 'Traspaso a humano · garantía'],
    ],
  },
  {
    contacto: { name: 'Valentina Ortiz', email: 'vale.ortiz@correo-demo.com' },
    canal: 'webchat', marca: 'cubitt', vertical: 'info', etapa: 'answered', estado: 'resolved', por: 'ai',
    intent: 'horario de tienda', resumen: 'Preguntó por el horario y la dirección del retiro en Boleíta; Nova respondió.',
    msgs: [
      ['c', 300, '¿A qué hora puedo retirar mi pedido?'],
      ['n', 299, 'Los pedidos de la web se retiran en nuestra sede de Boleíta, de lunes a viernes de 9:00 a 17:00 y los sábados de 9:00 a 14:00. ¿Te ayudo con algo más?'],
      ['c', 296, 'No, gracias!'],
    ],
  },
  {
    contacto: { name: 'Jesús Herrera', phone: '+584125550106' },
    canal: 'whatsapp', marca: 'casio', vertical: 'ventas', etapa: 'won', estado: 'resolved', por: 'human', asesor: 'andrea', cola: 'VE · Casio · Ventas',
    intent: 'comprar calculadora', products: ['HL-4A'], resumen: 'Compró 3 calculadoras HL-4A para su negocio; pagó por transferencia.', outcome: 'won',
    msgs: [
      ['c', 1500, 'Necesito 3 calculadoras sencillas para la tienda'],
      ['n', 1499, 'Te recomiendo la HL-4A: portátil, pantalla grande y funciona con pila. ¿Te agrego 3 al carrito?'],
      ['c', 1495, 'Sí, pago por transferencia'],
      ['a:andrea', 1470, 'Hola Jesús, soy Andrea. Te paso los datos para la transferencia. Cuando la hagas, envíame el comprobante por aquí.'],
      ['c', 1440, 'Listo, ahí va el comprobante'],
      ['a:andrea', 1430, '¡Recibido! Tu pedido ya está en preparación. Gracias por tu compra.'],
    ],
  },
  {
    contacto: { name: 'Gabriela Rivas', ig: 'gaby.rivas.demo' },
    canal: 'instagram', marca: 'cubitt', vertical: 'pedidos', etapa: 'verifying_identity', estado: 'open', por: 'ai',
    intent: 'estado del pedido', order_refs: ['#CV1842'], resumen: 'Pregunta por su pedido #CV1842; Nova le pidió la cédula para ver los datos.',
    msgs: [
      ['c', 18, 'Hola, hice un pedido el lunes y no me ha llegado'],
      ['n', 17, 'Hola, Gabriela. Con gusto lo reviso. ¿Me das el número de pedido?'],
      ['c', 15, 'CV1842'],
      ['n', 14, 'Gracias. Para mostrarte los datos de envío necesito confirmar tu identidad: ¿me das tu número de cédula?'],
    ],
  },
  {
    contacto: { name: 'Ricardo Paredes', phone: '+584165550108' },
    canal: 'whatsapp', marca: 'casio', vertical: 'ventas', etapa: 'new', estado: 'open', por: 'ai',
    intent: 'accesorio teclado', products: ['LK-S250', 'AD-E95100L'], resumen: 'Tiene un LK-S250 y pregunta por el adaptador; Nova le indicó el AD-E95100L.',
    msgs: [
      ['c', 2, 'Qué cargador le sirve a mi teclado LK-S250?'],
      ['n', 1, 'Hola, Ricardo. El LK-S250 usa el adaptador AD-E95100L. ¿Quieres que te diga el precio y la disponibilidad?'],
    ],
  },
  {
    contacto: { name: 'Andreína Colmenares', email: 'andreina.c@correo-demo.com' },
    canal: 'webchat', marca: 'casio', vertical: 'ventas', etapa: 'lost', estado: 'resolved', por: 'ai',
    intent: 'comprar reloj', products: ['AE-1200WH-1AV'], resumen: 'Buscaba el AE-1200 en otro color que no hay; no compró.', outcome: 'lost',
    msgs: [
      ['c', 2900, 'Tienen el AE-1200 en verde militar?'],
      ['n', 2899, 'Por ahora lo tenemos en negro (AE-1200WH-1AV) y negro con detalles (AE-1200WH-1BV). En verde no hay disponibilidad. ¿Te muestro alguno?'],
      ['c', 2890, 'No, quería ese color. Gracias'],
    ],
  },
  {
    contacto: { name: 'Miguel Ángel Torres', phone: '+584125550110', doc: 'V20555110' },
    canal: 'whatsapp', marca: 'cubitt', vertical: 'garantias', etapa: 'in_review', estado: 'open', por: 'human', asesor: 'jose', cola: 'VE · Garantías',
    intent: 'garantía pantalla', products: ['AURA'], resumen: 'Pantalla del AURA con líneas; caso en revisión de gerencia.', humano: true,
    handoff: { reason: 'garantia_reclamo', summary: 'Garantía · AURA con líneas en la pantalla\nComprado hace 2 meses. Sin golpes visibles.' },
    msgs: [
      ['c', 400, 'Mi AURA tiene unas líneas en la pantalla'],
      ['n', 399, 'Lo siento, Miguel. ¿Me envías la factura y una foto de la pantalla? Con eso lo paso a Garantías.'],
      ['c', 395, 'Listo, enviadas'],
      ['s', 394, 'Traspaso a humano · garantía'],
      ['a:jose', 360, 'Hola Miguel, soy José de Garantías. Ya recibí las fotos y la factura; tu caso pasó a revisión y te aviso apenas tenga respuesta.'],
      ['p:jose', 358, 'Gerencia: revisar si aplica cambio directo; es el segundo caso del mismo lote.'],
    ],
  },
  {
    contacto: { name: 'Patricia Lugo', phone: '+584145550111' },
    canal: 'whatsapp', marca: 'casio', vertical: 'pedidos', etapa: 'answered', estado: 'open', por: 'ai',
    intent: 'estado del pedido', order_refs: ['#CL5512'], resumen: 'Su pedido #CL5512 salió por MRW; Nova le dio la guía.',
    msgs: [
      ['c', 120, 'Buenas, quiero saber de mi pedido CL5512'],
      ['n', 119, 'Hola, Patricia. Tu pedido #CL5512 salió ayer por MRW y debería llegar entre hoy y mañana. ¿Necesitas algo más?'],
      ['c', 110, 'Perfecto, gracias'],
    ],
  },
  {
    contacto: { name: 'Oscar Briceño', ig: 'oscarbriceno.demo' },
    canal: 'instagram', marca: 'casio', vertical: 'ventas', etapa: 'proposal_sent', estado: 'open', por: 'human', asesor: 'andrea', cola: 'VE · Casio · Ventas', humano: true,
    intent: 'compra corporativa', products: ['F-91W-1D'], resumen: 'Pide 40 relojes F-91W para regalos corporativos; Andrea le envió propuesta.',
    handoff: { reason: 'venta_especial', summary: 'Compra al mayor · 40 relojes F-91W-1D para regalos de fin de año.' },
    msgs: [
      ['c', 200, 'Hola, necesito 40 relojes F-91W para regalos de la empresa'],
      ['n', 199, '¡Hola, Oscar! Para compras al mayor te atiende un asesor que te arma la propuesta. Te paso con el equipo.'],
      ['s', 199, 'Traspaso a humano · venta al mayor'],
      ['a:andrea', 170, 'Hola Oscar, soy Andrea. Te envié la propuesta por 40 unidades con precio especial. ¿Te parece bien la entrega para el viernes?'],
      ['p:andrea', 168, 'Cliente corporativo: si confirma, coordinar factura con RIF de la empresa.'],
    ],
  },
  {
    contacto: { name: 'Sofía Mendoza', phone: '+584245550113' },
    canal: 'whatsapp', marca: 'cubitt', vertical: 'info', etapa: 'inquiry', estado: 'open', por: 'ai',
    intent: 'app Cubitt Pro', resumen: 'Pregunta cómo vincular el reloj con la app Cubitt Pro.',
    msgs: [
      ['c', 9, 'Cómo conecto el reloj al teléfono?'],
      ['n', 8, 'Descarga la app Cubitt Pro, activa el Bluetooth y pulsa «Agregar dispositivo». Si quieres, te envío el video paso a paso.'],
      ['c', 7, 'Sí porfa'],
    ],
  },
];

const TOOLS = { ventas: ['catalog_search'], pedidos: ['odoo_order_by_ref'], info: ['kb_search'], garantias: ['kb_search', 'odoo_warranty'] };
const TOOL_ARGS = {
  catalog_search: (c) => ({ query: (c.products || [c.intent])[0], brand: c.marca }),
  odoo_order_by_ref: (c) => ({ ref: (c.order_refs || ['#'])[0] }),
  kb_search: (c) => ({ query: c.intent }),
  odoo_warranty: () => ({ verified: false }),
  handoff_to_human: (c) => ({ reason: c.handoff?.reason || 'otro' }),
};
const TOOL_RES = {
  catalog_search: '3 productos', odoo_order_by_ref: '1 pedido (datos sensibles ocultos hasta verificar)', kb_search: '2 secciones',
  odoo_warranty: 'pide factura y fotos', handoff_to_human: 'traspaso creado',
};

const lit = (v) => (v == null ? 'null' : "'" + String(v).replace(/'/g, "''") + "'");
const arr = (a) => (a && a.length ? 'array[' + a.map(lit).join(',') + ']::text[]' : "'{}'::text[]");

async function authAdmin(pathname, method, body) {
  const r = await fetch(LOCAL.url + '/auth/v1/admin/' + pathname, {
    method, headers: { apikey: LOCAL.service, Authorization: 'Bearer ' + LOCAL.service, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`auth ${pathname}: ${r.status} ${t}`);
  return t ? JSON.parse(t) : null;
}

/** Creates the demo users once (idempotent) and returns {key: uuid}. */
export async function usuarios() {
  const lista = await authAdmin('users?per_page=200', 'GET');
  const ids = {};
  for (const u of USUARIOS) {
    let x = lista.users.find((y) => y.email === u.email);
    if (!x) x = await authAdmin('users', 'POST', { email: u.email, password: DEMO_PASSWORD, email_confirm: true, user_metadata: { full_name: u.name } });
    ids[u.key] = x.id;
  }
  return ids;
}

export async function sembrar({ catalogo = true } = {}) {
  const ids = await usuarios();
  const q = [];
  q.push(`set session_replication_role = default;`);
  // ── team ──
  q.push(`delete from public.queue_members; delete from public.memberships; delete from public.user_presence;`);
  for (const u of USUARIOS) {
    const id = lit(ids[u.key]);
    q.push(`update public.profiles set full_name = ${lit(u.name)}, email = ${lit(u.email)}, is_platform_admin = ${u.admin ? 'true' : 'false'}, active = true where id = ${id};`);
    q.push(`insert into public.memberships (user_id, country, role, max_concurrent, active) values (${id}, ${u.admin ? 'null' : "'VE'"}, '${u.role}', 15, true);`);
    for (const qn of u.queues) q.push(`insert into public.queue_members (queue_id, user_id, active) select id, ${id}, true from public.queues where name = ${lit(qn)};`);
    if (u.role === 'agent' || u.role === 'supervisor') q.push(`insert into public.user_presence (user_id, status, last_seen_at) values (${id}, '${u.key === 'jose' ? 'away' : 'online'}', now());`);
  }
  // ── customers ──
  // LOCAL studio database only: start every run from an empty set of customers and chats.
  q.push(`truncate public.contacts, public.contact_identities, public.conversations, public.messages, public.ai_runs, public.tool_calls,
    public.handoffs, public.conversation_cart_items, public.assignment_events, public.contact_memory, public.media cascade;`);
  q.push(`alter sequence if exists public.conversations_number_seq restart with 1042;`);
  // The «Embudo y nombres» chapter renames a stage: put the original name back so every chapter sees the same board.
  q.push(`update public.pipeline_stages set name = 'Propuesta enviada' where key = 'proposal_sent' and name <> 'Propuesta enviada';`);
  for (const [i, c] of CONVERSACIONES.entries()) {
    const k = c.contacto;
    const ext = k.phone ? k.phone.slice(1) : k.ig ? k.ig : 'web-demo-' + (i + 1);
    const asesor = c.asesor ? lit(ids[c.asesor]) : 'null';
    const first = Math.max(...c.msgs.map((m) => m[1]));
    const last = Math.min(...c.msgs.map((m) => m[1]));
    const humanReplied = c.msgs.some((m) => m[0].startsWith('a:'));
    const lastIn = Math.min(...c.msgs.filter((m) => m[0] === 'c').map((m) => m[1]));
    q.push(`
with ct as (
  insert into public.contacts (country, name, phone_e164, email, doc_number, doc_last4)
  values ('VE', ${lit(k.name)}, ${lit(k.phone)}, ${lit(k.email)}, ${lit(k.doc)}, ${lit(k.doc ? k.doc.slice(-4) : null)}) returning id),
ib as (select i.id, i.channel_account_id from public.inboxes i join public.channel_accounts ca on ca.id = i.channel_account_id
       where i.country = 'VE' and i.brand = '${c.marca}' and ca.kind = '${c.canal}' limit 1),
idn as (insert into public.contact_identities (contact_id, channel_account_id, external_id, verified_level)
        select ct.id, ib.channel_account_id, ${lit(ext)}, ${k.doc ? 1 : 0} from ct, ib returning contact_id),
st as (select s.id from public.pipeline_stages s join public.pipelines p on p.id = s.pipeline_id
       where p.country = 'VE' and p.vertical = '${c.vertical}' and s.key = '${c.etapa}' limit 1)
insert into public.conversations (country, brand, inbox_id, contact_id, channel_kind, status, handled_by, ai_paused, assignee_user_id,
  queue_id, vertical, intent, stage_id, stage_entered_at, stage_actor, outcome, summary, products, order_refs, labels, identity_level,
  created_at, assigned_at, resolved_at, human_replied_at, window_expires_at, first_reply_at, chat_link_id)
select 'VE', '${c.marca}', ib.id, ct.id, '${c.canal}', '${c.estado}', '${c.por}', ${c.por === 'human' && humanReplied ? 'true' : 'false'}, ${asesor},
  ${c.cola ? `(select id from public.queues where name = ${lit(c.cola)})` : 'null'}, '${c.vertical}', ${lit(c.intent)}, st.id,
  now() - interval '${last} minutes', 'ai', ${lit(c.outcome)}, ${lit(c.resumen)}, ${arr(c.products)}, ${arr(c.order_refs)}, '{}'::text[], ${k.doc ? 1 : 0},
  now() - interval '${first} minutes', ${c.asesor ? `now() - interval '${last} minutes'` : 'null'},
  ${c.estado === 'resolved' ? `now() - interval '${last} minutes'` : 'null'},
  ${humanReplied ? `now() - interval '${Math.min(...c.msgs.filter((m) => m[0].startsWith('a:')).map((m) => m[1]))} minutes'` : 'null'},
  now() - interval '${lastIn} minutes' + interval '24 hours', now() - interval '${first - 1} minutes',
  ${c.canal === 'webchat' ? `(select id from public.chat_links where brand = '${c.marca}' limit 1)` : 'null'}
from ct, ib, st;`);
    const conv = `(select cv.id from public.conversations cv join public.contacts ct on ct.id = cv.contact_id where ct.name = ${lit(k.name)} limit 1)`;
    for (const [who, mins, body] of c.msgs) {
      let dir = 'out', author = 'ai', authorId = 'null', kind = 'text', priv = 'false';
      if (who === 'c') { dir = 'in'; author = 'contact'; }
      else if (who === 's') { author = 'system'; kind = 'event'; }
      else if (who.startsWith('a:')) { author = 'user'; authorId = lit(ids[who.slice(2)]); }
      else if (who.startsWith('p:')) { author = 'user'; authorId = lit(ids[who.slice(2)]); kind = 'note'; priv = 'true'; }
      q.push(`insert into public.messages (conversation_id, country, direction, author_type, author_id, kind, is_private, body, delivery_status, created_at)
              values (${conv}, 'VE', '${dir}', '${author}', ${authorId}, '${kind}', ${priv}, ${lit(body)}, ${dir === 'out' && kind === 'text' ? "'read'" : 'null'}, now() - interval '${mins} minutes');`);
    }
    if (c.handoff) {
      const hm = c.msgs.find((m) => m[0] === 's')?.[1] ?? last;
      q.push(`insert into public.handoffs (conversation_id, country, reason, summary, created_at, taken_by, taken_at)
              values (${conv}, 'VE', ${lit(c.handoff.reason)}, ${lit(c.handoff.summary)}, now() - interval '${hm} minutes', ${asesor}, ${c.asesor ? `now() - interval '${hm - 1} minutes'` : 'null'});`);
    }
    for (const [j, it] of (c.carrito || []).entries()) {
      q.push(`insert into public.conversation_cart_items (conversation_id, country, brand, variant_gid, legacy_id, product_title, qty, price_usd, added_by)
              values (${conv}, 'VE', '${c.marca}', 'gid://shopify/ProductVariant/9${i}${j}000', 9${i}${j}000, ${lit(it.title)}, ${it.qty}, ${it.price}, 'ai');`);
    }
    // One AI turn per Nova message (Agente IA screen), with the tools a real turn would use.
    const tools = TOOLS[c.vertical] || [];
    c.msgs.forEach(([who, mins], j) => {
      if (who !== 'n') return;
      const handoff = c.msgs[j + 1]?.[0] === 's';
      const tin = 5200 + ((i * 7 + j * 13) % 9) * 310, tout = 90 + ((i + j) % 5) * 37;
      const used = handoff ? [...tools, 'handoff_to_human'] : tools;
      q.push(`with r as (insert into public.ai_runs (conversation_id, country, brand, model, vertical, intent, stage_key, tokens_in, tokens_cache_read, tokens_out, cost_usd, latency_ms, tools, outcome, created_at)
        values (${conv}, 'VE', '${c.marca}', 'claude-haiku-5-5', '${c.vertical}', ${lit(c.intent)}, '${c.etapa}', ${tin}, ${Math.round(tin * 0.8)}, ${tout},
          ${(tin * 0.2 * 1e-6 + tin * 0.8 * 0.1e-6 + tout * 5e-6).toFixed(5)}, ${1400 + ((i * 11 + j * 17) % 13) * 140}, ${lit(JSON.stringify(used))}::jsonb,
          '${handoff ? 'handoff' : 'answered'}', now() - interval '${mins} minutes' - interval '4 seconds') returning id)
        insert into public.tool_calls (ai_run_id, conversation_id, country, tool, args, ok, latency_ms, result_summary, created_at)
        select r.id, ${conv}, 'VE', t.tool, t.args::jsonb, true, t.ms, t.res, now() - interval '${mins} minutes' - interval '5 seconds'
        from r, (values ${used.map((t, k) => `(${lit(t)}, ${lit(JSON.stringify(TOOL_ARGS[t]?.(c) ?? {}))}, ${180 + k * 95}, ${lit(TOOL_RES[t] ?? 'ok')})`).join(', ')}) as t(tool, args, ms, res);`);
    });
    // Keep the trigger-computed preview but make sure the conversation's own fields match the script.
    q.push(`update public.conversations set status = '${c.estado}', handled_by = '${c.por}' where id = ${conv};`);
  }
  if (catalogo) q.push(...catalogoSql());
  q.push(`update public.commerce_connections set status = 'active', last_sync_at = now() - interval '12 minutes' where country = 'VE';`);
  q.push(`update public.channel_accounts set status = 'active' where country = 'VE';`);
  await psql(q.join('\n'));
  return ids;
}

function catalogoSql() {
  const f = path.join(AQUI, '..', 'out', 'catalogo.json');
  if (!fs.existsSync(f)) return [];
  const rows = JSON.parse(fs.readFileSync(f, 'utf8'));
  const out = ['truncate public.catalog_products, public.catalog_variants cascade;'];
  for (let i = 0; i < rows.length; i += 200) {
    const vals = rows.slice(i, i + 200).map((r) => `((select id from public.commerce_connections where kind = 'shopify' and brand = ${lit(r.brand)} and country = 'VE' limit 1),
      'VE', ${lit(r.brand)}, ${lit(r.product_gid)}, ${lit(r.handle)}, ${lit(r.title)}, ${lit(r.product_type)}, ${lit(r.vendor)}, ${arr(r.tags)},
      ${lit(r.status)}, ${lit(r.url)}, ${lit(r.description_text)}, ${lit(JSON.stringify(r.specs || {}))}::jsonb, ${lit(r.family_code)}, ${lit(r.image_url)}, ${lit(r.search_text)})`);
    out.push(`insert into public.catalog_products (connection_id, country, brand, product_gid, handle, title, product_type, vendor, tags, status, url,
      description_text, specs, family_code, image_url, search_text) values ${vals.join(',\n')};`);
  }
  const fv = path.join(AQUI, '..', 'out', 'variantes.json');
  const vs = fs.existsSync(fv) ? JSON.parse(fs.readFileSync(fv, 'utf8')) : [];
  for (let i = 0; i < vs.length; i += 300) {
    const vals = vs.slice(i, i + 300).map((v) => `(${lit(v.product_gid)}, ${lit(v.variant_gid)}, ${v.legacy_id ?? 'null'}::bigint, ${lit(v.sku)}, ${lit(v.title)}, ${lit(JSON.stringify(v.options ?? null))}::jsonb,
      ${lit(v.color_es)}, ${v.price_usd ?? 'null'}::numeric, ${v.compare_at_usd ?? 'null'}::numeric, ${v.available ? 'true' : 'false'}, ${v.low_stock ? 'true' : 'false'}, ${lit(v.image_url)})`);
    out.push(`insert into public.catalog_variants (product_id, variant_gid, legacy_id, sku, title, options, color_es, price_usd, compare_at_usd, available, low_stock, image_url)
      select p.id, x.variant_gid, x.legacy_id, x.sku, x.title, x.options, x.color_es, x.price_usd, x.compare_at_usd, x.available, x.low_stock, x.image_url
      from (values ${vals.join(',\n')}) as x(product_gid, variant_gid, legacy_id, sku, title, options, color_es, price_usd, compare_at_usd, available, low_stock, image_url)
      join public.catalog_products p on p.product_gid = x.product_gid;`);
  }
  return out;
}

// «Por asesor» chapters (Inbox and Etapas): spread a few conversations so each person holds something.
// LOCAL studio database only; the next chapter reseeds.
const asignar = (cliente, email) => `update public.conversations c set assignee_user_id = u.id, handled_by = 'human', ai_paused = true
  from public.contacts k, auth.users u where c.contact_id = k.id and k.name = '${cliente}' and u.email = '${email}';`;
export const REPARTO_DEMO = [
  asignar('María Fernanda Gil', 'daniela.rojas@demo.kenex'),
  asignar('Luis Alberto Rangel', 'andrea.perez@demo.kenex'),
  asignar('Gabriela Rivas', 'jose.martinez@demo.kenex'),
].join('\n');
