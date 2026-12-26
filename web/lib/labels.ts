import type { AiMode, AiOutcome, ChannelKind, Conversation, ConversationStatus, KbTopic, MessageKind, ProductCardPayload, Role, StageKind, Vertical } from './types';

export const VERTICAL_LABEL: Record<Vertical, string> = {
  ventas: 'Ventas',
  pedidos: 'Pedidos y postventa',
  garantias: 'Garantías retail',
  garantias_mayor: 'Garantías al mayor',
  info: 'Información',
};
export const VERTICAL_SHORT: Record<Vertical, string> = { ventas: 'Ventas', pedidos: 'Pedidos', garantias: 'Garantías retail', garantias_mayor: 'Garantías al mayor', info: 'Información' };
/** Knowledge base topics: warranties are one topic for both funnels. */
export const KB_TOPIC_LABEL: Record<KbTopic, string> = { ventas: 'Ventas', pedidos: 'Pedidos y postventa', garantias: 'Garantías', info: 'Información' };
/** CSS class from the prototype (.v-ventas, .v-postventa, .v-garantia, .v-garantia-mayor, .v-info). */
export const VERTICAL_CLASS: Record<Vertical, string> = { ventas: 'v-ventas', pedidos: 'v-postventa', garantias: 'v-garantia', garantias_mayor: 'v-garantia-mayor', info: 'v-info' };
export const VERTICAL_SOURCE: Record<Vertical, string> = { ventas: 'Shopify', pedidos: 'Odoo', garantias: 'Odoo + KB', garantias_mayor: 'Odoo + KB', info: 'KB' };

export const CHANNEL_LABEL: Record<ChannelKind, string> = { whatsapp: 'WhatsApp', instagram: 'Instagram', webchat: 'Chat web' };
/** Prototype classes: .chan.wa / .chan.ig / .chan.web */
export const CHANNEL_CLASS: Record<ChannelKind, 'wa' | 'ig' | 'web'> = { whatsapp: 'wa', instagram: 'ig', webchat: 'web' };

export const STATUS_LABEL: Record<ConversationStatus, string> = { open: 'Abierta', pending: 'Esperando al cliente', snoozed: 'Pospuesta', resolved: 'Resuelta' };
export const ROLE_LABEL: Record<Role, string> = { admin: 'Admin', supervisor: 'Supervisor', agent: 'Asesor', campaigns: 'Campañas' };
export const ROLE_PILL: Record<Role, string> = { admin: 'r-admin', supervisor: 'r-sup', agent: 'r-asesor', campaigns: 'r-camp' };
export const AI_MODE_LABEL: Record<AiMode, string> = { off: 'Apagado', shadow: 'Sombra', auto: 'Automático' };
export const AI_OUTCOME_LABEL: Record<AiOutcome, string> = {
  answered: 'Respondió',
  handoff: 'Traspasó',
  silent: 'Sin respuesta',
  blocked: 'Bloqueada',
  error: 'Error',
  shadow: 'Sombra',
};
export const AI_OUTCOME_PILL: Record<AiOutcome, string> = { answered: 'ok', handoff: 'warn', silent: '', blocked: 'bad', error: 'bad', shadow: 'ai' };
export const STAGE_KIND_PILL: Record<StageKind, string> = { open: '', won: 'ok', lost: 'bad', closed: 'ok' };
export const BRAND_LABEL: Record<string, string> = { cubitt: 'Cubitt', casio: 'Casio' };
export function brandLabel(code: string | null | undefined): string {
  if (!code) return 'Ambas';
  return BRAND_LABEL[code] ?? code;
}
const KIND_PREVIEW: Partial<Record<MessageKind, string>> = {
  image: 'Imagen',
  audio: 'Nota de voz',
  video: 'Video',
  document: 'Documento',
  product_card: 'Ficha de producto',
  template: 'Plantilla',
};
/** List preview: last public message (0019), with author prefix for outgoing ones; falls back to summary/intent. */
export function conversationPreview(c: Pick<Conversation, 'last_message_preview' | 'last_message_kind' | 'last_message_author_type' | 'last_message_direction' | 'summary' | 'intent'>): string {
  const body = c.last_message_preview?.trim() || (c.last_message_kind && c.last_message_kind !== 'text' ? (KIND_PREVIEW[c.last_message_kind] ?? '') : '');
  if (!body) return c.summary ?? c.intent ?? '';
  const who = c.last_message_direction === 'out' ? (c.last_message_author_type === 'ai' ? 'IA: ' : c.last_message_author_type === 'user' ? 'Equipo: ' : '') : '';
  return who + body;
}
/** Why a sale was lost. The advisor must choose one; «Otro» needs a comment (lib/lostReason.ts, 0612). */
export const LOST_REASONS = [
  'El cliente dejó de responder',
  'Solo preguntaba, no decidió comprar',
  'Sin stock',
  'Precio',
  'Sin el método de pago o las cuotas que quería',
  'Envío: costo, zona o tiempo',
  'Eligió otro canal o la tienda física',
  'Compró en otro lugar',
  'Otro',
];

/** Display name of a conversation's contact: name (also from the web chat pre-chat) → phone → anonymous label. Never the conversation number. */
/** A person owes the customer a reply (same rule as conversations.awaiting_advisor, 0435; Realtime does not send
 *  generated columns, so it is computed here from the base fields). */
export function awaitingAdvisor(c: Pick<Conversation, 'handled_by' | 'status' | 'human_replied_at' | 'last_message_direction'>): boolean {
  return c.handled_by === 'human' && (c.status === 'open' || c.status === 'pending') && (!c.human_replied_at || c.last_message_direction === 'in');
}
/** While nobody has replied after the handoff the AI keeps answering (0430). */
export function aiCovering(c: Pick<Conversation, 'handled_by' | 'status' | 'human_replied_at' | 'ai_paused'>): boolean {
  return c.handled_by === 'human' && !c.ai_paused && !c.human_replied_at && (c.status === 'open' || c.status === 'pending');
}

export function contactLabel(c: { contact?: { name?: string | null; phone_e164?: string | null } | null; channel_kind?: ChannelKind | null }): string {
  return c.contact?.name?.trim() || c.contact?.phone_e164 || (c.channel_kind === 'webchat' ? 'Visitante web' : 'Contacto sin nombre');
}

/** Persona of the AI agent shown to customers. */
export const AGENT_PERSONA = 'Nova';
export function storeName(brand: string | null | undefined): string {
  return brand === 'casio' ? 'Casio Store' : 'Cubitt';
}

const squash = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** True when a product_card message body only repeats a card title (the motor sends the title as fallback text for WhatsApp). */
export function cardEchoesTitle(body: string | null | undefined, cards: ProductCardPayload[]): boolean {
  const b = squash(body ?? '');
  if (!b) return true;
  return cards.some((c) => {
    const t = squash(c.title ?? '');
    return !!t && (t === b || t.includes(b) || b.includes(t)) && b.length <= t.length + 40;
  });
}

/** Why the AI handed the conversation to a person (HANDOFF_REASONS in supabase/functions/_shared/agent/types.ts). */
export const HANDOFF_REASON_LABEL: Record<string, string> = {
  pide_persona: 'pide hablar con una persona',
  enojo_reclamo: 'reclamo o cliente molesto',
  garantia_reclamo: 'garantía',
  repuesto_o_servicio: 'repuesto o servicio técnico',
  difiere_de_asesor: 'difiere de lo que dijo un asesor',
  pago_no_reflejado: 'pago no reflejado',
  cambio_o_cancelacion: 'cambio o cancelación',
  pedido_no_encontrado: 'pedido no encontrado',
  pedido_atrasado: 'pedido atrasado',
  cambio_entrega: 'cambio de entrega',
  identidad_no_verificada: 'identidad no verificada',
  venta_especial: 'venta especial o al mayor',
  disponibilidad_tienda: 'pregunta disponibilidad en tienda',
  quiere_comprar: 'quiere comprar',
  pago_asistido: 'pago asistido',
  kb_sin_respuesta: 'sin respuesta en la base de conocimiento',
  fuera_de_alcance_repetido: 'fuera de alcance',
  verificador_bloqueo: 'bloqueo del verificador',
  nota_de_voz_ininteligible: 'nota de voz ininteligible',
  refusal: 'la IA no pudo responder',
  error_sistema: 'error del sistema',
  otro: 'otro',
};
export const handoffReasonLabel = (r: string | null | undefined): string => (r ? (HANDOFF_REASON_LABEL[r] ?? r.replace(/_/g, ' ')) : '');
/** Short «why» of a case for the thread separator and the case list: the topic, else why Nova handed it over, else its summary. */
export const caseMotive = (c: { intent: string | null; handoff_reason: string | null; summary: string | null }): string =>
  intentLabel(c.intent) || handoffReasonLabel(c.handoff_reason) || (c.summary ?? '').trim() || 'Sin motivo';

/** "Andrea Pérez" → "Andrea P." for tight spots (inbox rows, board cards). */
export function shortPersonName(full: string | null | undefined): string {
  const parts = (full ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '…';
  return parts.length > 1 ? `${parts[0]} ${parts[1][0]}.` : parts[0];
}

/** What the customer asked, as Nova classified it (agent/types.ts INTENTS): readable everywhere it is shown. */
export const INTENT_LABEL: Record<string, string> = {
  'ventas.recomendacion': 'Recomendación de producto',
  'ventas.precio': 'Precio',
  'ventas.disponibilidad': 'Disponibilidad',
  'ventas.compatibilidad': 'Compatibilidad',
  'ventas.metodos_pago': 'Métodos de pago',
  'ventas.mayor': 'Ventas al mayor',
  'pedido.estado': 'Estado del pedido',
  'pedido.factura': 'Factura del pedido',
  'pedido.cambio': 'Cambio o cancelación',
  'garantia.requisitos': 'Requisitos de garantía',
  'garantia.estado': 'Estado de la garantía',
  'garantia.reclamo': 'Reclamo de garantía',
  'garantia.servicio': 'Repuestos y servicio técnico',
  'info.tiendas': 'Tiendas',
  'info.horarios': 'Horarios',
  'info.envios': 'Envíos',
  'info.general': 'Información general',
  otro: 'Otro o sin clasificar',
};
export const intentLabel = (k: string | null | undefined): string => (k ? (INTENT_LABEL[k] ?? k.replace(/[._]/g, ' ')) : '');
