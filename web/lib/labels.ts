import type { AiMode, AiOutcome, ChannelKind, Conversation, ConversationStatus, MessageKind, Role, StageKind, Vertical } from './types';

export const VERTICAL_LABEL: Record<Vertical, string> = {
  ventas: 'Ventas',
  pedidos: 'Pedidos y postventa',
  garantias: 'Garantías',
  info: 'Información',
};
export const VERTICAL_SHORT: Record<Vertical, string> = { ventas: 'Ventas', pedidos: 'Pedidos', garantias: 'Garantías', info: 'Información' };
/** CSS class from the prototype (.v-ventas, .v-postventa, .v-garantia, .v-info). */
export const VERTICAL_CLASS: Record<Vertical, string> = { ventas: 'v-ventas', pedidos: 'v-postventa', garantias: 'v-garantia', info: 'v-info' };
export const VERTICAL_SOURCE: Record<Vertical, string> = { ventas: 'Shopify', pedidos: 'Odoo', garantias: 'Odoo + KB', info: 'KB' };

export const CHANNEL_LABEL: Record<ChannelKind, string> = { whatsapp: 'WhatsApp', instagram: 'Instagram', webchat: 'Chat web' };
/** Prototype classes: .chan.wa / .chan.ig / .chan.web */
export const CHANNEL_CLASS: Record<ChannelKind, 'wa' | 'ig' | 'web'> = { whatsapp: 'wa', instagram: 'ig', webchat: 'web' };

export const STATUS_LABEL: Record<ConversationStatus, string> = { open: 'Abierta', pending: 'Pendiente', snoozed: 'Pospuesta', resolved: 'Resuelta' };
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
export const LOST_REASONS = ['Sin respuesta 48 h', 'Sin stock', 'Precio', 'Eligió otro canal o la tienda física', 'Otro'];
