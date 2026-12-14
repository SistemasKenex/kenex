'use client';
// WhatsApp templates and campaigns (0487–0488). Writes go through RPCs (campaign_*) and the wa-templates Edge Function.
import { supabase } from '../supabase/client';

/* eslint-disable @typescript-eslint/no-explicit-any */
const db = () => supabase() as any;

export interface WaButton {
  type: string;
  text: string;
  url?: string;
  phone_number?: string;
  example?: string | string[];
}
export interface WaCard {
  header_format: 'image' | 'video';
  media_url: string | null;
  body_text: string | null;
  buttons: WaButton[];
}
export interface WaTemplate {
  id: string;
  country: string;
  brand: string | null;
  channel_account_id: string;
  account_name: string;
  name: string;
  language: string;
  category: 'marketing' | 'utility' | 'authentication';
  category_current: string | null;
  parameter_format: 'positional' | 'named';
  header_format: string;
  header_text: string | null;
  header_media_path: string | null;
  body_text: string;
  body_examples: { body_text?: string[][] } | string[] | null;
  footer_text: string | null;
  buttons: WaButton[];
  template_type: string | null;
  cards: WaCard[] | null;
  lto: { text?: string | null; has_expiration?: boolean } | null;
  status: string;
  quality_rating: string | null;
  rejected_reason: string | null;
  submitted_at: string | null;
  last_synced_at: string | null;
  campaigns: number;
}
export interface WaAccount {
  id: string;
  brand: string | null;
  name: string;
}
export interface AudienceDef {
  brand_only?: boolean;
  verticals?: string[];
  stages?: string[];
  labels?: string[];
  last_contact_days?: number | null;
  inactive_days?: number | null;
  has_order?: boolean | null;
  phones?: string[];
}
export interface AudiencePreview {
  total: number;
  eligible: number;
  excluded: Record<string, number>;
  cost_per_msg: number | null;
  est_cost_usd: number;
  sample: { name: string | null; phone: string }[];
}
export interface VarBinding {
  source: 'contact.first_name' | 'contact.name' | 'fixed';
  value?: string;
  fallback?: string;
}
export interface Campaign {
  id: string;
  country: string;
  brand: string | null;
  channel_account_id: string;
  audience_id: string | null;
  template_id: string | null;
  name: string;
  objective: string | null;
  status: 'draft' | 'pending_approval' | 'approved' | 'scheduled' | 'sending' | 'paused' | 'done' | 'cancelled' | 'failed';
  send_mode: 'now' | 'scheduled' | 'recurring';
  scheduled_at: string | null;
  max_recipients: number | null;
  est_cost_usd: number | null;
  actual_cost_usd: number | null;
  var_bindings: Record<string, VarBinding | { value: string }>;
  created_by: string;
  approved_by: string | null;
  submitted_at: string | null;
  approved_at: string | null;
  started_at: string | null;
  finished_at: string | null;
  rejection_reason: string | null;
  paused_reason: string | null;
  created_at: string;
  audience?: { definition: AudienceDef; estimated_count: number | null } | null;
  template?: { name: string; category: string; status: string } | null;
}
export interface CampaignStats {
  total: number;
  skipped: number;
  skipped_by: Record<string, number>;
  queued: number;
  sent: number;
  delivered: number;
  read: number;
  replied: number;
  failed: number;
  opted_out: number;
  failed_by: Record<string, number>;
  cost_usd: number;
}
export interface Recipient {
  id: string;
  phone_e164: string | null;
  status: string;
  skip_reason: string | null;
  error_es: string | null;
  sent_at: string | null;
  delivered_at: string | null;
  read_at: string | null;
  replied_at: string | null;
  conversation_id: string | null;
  contact: { name: string | null } | null;
}
export interface CampaignSettings {
  country: string;
  consent_rule: 'inbound' | 'explicit';
  quiet_from: string;
  quiet_to: string;
  frequency_days: number;
  marketing_cost_usd: number | null;
}

async function invoke<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase().functions.invoke('wa-templates', { body });
  if (error) {
    const ctx = (error as { context?: unknown }).context;
    if (ctx instanceof Response) {
      const j = (await ctx.json().catch(() => null)) as { error?: string } | null;
      if (j?.error) throw new Error(j.error);
    }
    throw error;
  }
  return data as T;
}

export async function fetchTemplates(country: string): Promise<WaTemplate[]> {
  const { data, error } = await db().rpc('wa_templates_list', { p_country: country });
  if (error) throw error;
  return (data ?? []) as WaTemplate[];
}
export async function fetchWaAccounts(country: string): Promise<WaAccount[]> {
  const { data, error } = await supabase().from('channel_accounts').select('id,brand,name').eq('country', country).eq('kind', 'whatsapp').order('brand');
  if (error) throw error;
  return (data ?? []) as WaAccount[];
}
export const syncTemplates = (country: string) => invoke<{ synced: Record<string, unknown> }>({ action: 'sync', country });
export const submitTemplate = (country: string, channelAccountId: string, template: Record<string, unknown>) =>
  invoke<{ id: string; status: string }>({ action: 'submit', country, channel_account_id: channelAccountId, template });
export const deleteTemplate = (id: string) => invoke<{ ok: true }>({ action: 'delete', id });
export const testTemplate = (id: string, phone: string, variables: Record<string, string>) => invoke<{ ok: true }>({ action: 'test', id, phone, variables });
/** Template from a conversation (0494): to the lead's WhatsApp, or to `phone`; from web chat it opens / continues that number's WhatsApp. */
export const sendTemplateInConversation = (conversationId: string, id: string, variables: Record<string, string>, phone?: string | null) =>
  invoke<{ ok: true; conversation_id: string; moved: boolean }>({ action: 'send_conversation', conversation_id: conversationId, id, variables, ...(phone ? { phone } : {}) });

/** New lead from scratch or from an order (9-dic): contact + WhatsApp conversation assigned to me, opened with a template. */
export const sendTemplateNewLead = (a: {
  id: string;
  phone: string;
  name: string;
  vertical: string;
  variables: Record<string, string>;
  order?: { ref: string; odoo_order_id: number | null } | null;
}) => invoke<{ ok: true; conversation_id: string; created: boolean; other_assignee: boolean }>({ action: 'send_new', ...a });

/** Values of the template variables kept in the lead's card (Variables tab, 0494), by template id. */
export async function fetchContactTemplateVars(contactId: string): Promise<Record<string, Record<string, string>>> {
  const { data, error } = await db().from('contact_template_vars').select('template_id,vars').eq('contact_id', contactId);
  if (error) throw error;
  return Object.fromEntries(((data ?? []) as { template_id: string; vars: Record<string, string> }[]).map((r) => [r.template_id, r.vars ?? {}]));
}
export async function saveContactTemplateVars(contactId: string, templateId: string, vars: Record<string, string>, userId: string | null): Promise<void> {
  const { error } = await db()
    .from('contact_template_vars')
    .upsert({ contact_id: contactId, template_id: templateId, vars, updated_by: userId, updated_at: new Date().toISOString() });
  if (error) throw error;
}
/** First values for a template with nothing saved: the customer's first name in a greeting {{1}}. */
export function defaultVars(t: WaTemplate, contactName: string | null | undefined): Record<string, string> {
  const first = (contactName ?? '').trim().split(/\s+/)[0] ?? '';
  return Object.fromEntries(placeholders(t.body_text).map((k, i) => [k, i === 0 && /^\s*¡?(hola|buen[oa]s?|estimad|saludos|hey)\b[^{]{0,12}\{\{1\}\}/i.test(t.body_text) ? first : '']));
}

/** Placeholders in order: {{1}}, {{2}}… (or the names of a named template). */
export function placeholders(text: string | null | undefined): string[] {
  const out: string[] = [];
  for (const m of String(text ?? '').matchAll(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi)) if (!out.includes(m[1])) out.push(m[1]);
  return out.every((x) => /^\d+$/.test(x)) ? out.sort((a, b) => Number(a) - Number(b)) : out;
}
export type VarSpec = { key: string; label: string; kind: 'text' | 'media' | 'coupon' | 'datetime' | 'number'; optional?: boolean; media?: 'image' | 'video' | 'document' };
/** Every value a send needs (same keys as the Edge Function, supabase/functions/_shared/campaigns.ts requiredVars). */
export function requiredVars(t: WaTemplate): VarSpec[] {
  const out: VarSpec[] = [];
  if (t.header_format === 'text') for (const k of placeholders(t.header_text)) out.push({ key: `header_${k}`, label: `Encabezado {{${k}}}`, kind: 'text' });
  if (['image', 'video', 'document'].includes(t.header_format)) {
    const m = t.header_format as 'image' | 'video' | 'document';
    out.push({ key: 'header_media', label: m === 'image' ? 'Imagen del encabezado' : m === 'video' ? 'Video del encabezado' : 'Documento del encabezado', kind: 'media', media: m, optional: !!t.header_media_path });
  }
  if (t.header_format === 'location') {
    out.push(
      { key: 'location_lat', label: 'Latitud', kind: 'number' },
      { key: 'location_lng', label: 'Longitud', kind: 'number' },
      { key: 'location_name', label: 'Nombre del lugar', kind: 'text' },
      { key: 'location_address', label: 'Dirección', kind: 'text' },
    );
  }
  for (const k of placeholders(t.body_text)) out.push({ key: k, label: `Variable {{${k}}}`, kind: 'text' });
  if (t.lto?.has_expiration) out.push({ key: 'lto_expires', label: 'La oferta vence', kind: 'datetime' });
  (t.buttons ?? []).forEach((b, i) => {
    if (b.type === 'url' && /\{\{/.test(b.url ?? '')) out.push({ key: `button_${i}`, label: `Final del enlace «${b.text}»`, kind: 'text' });
    if (b.type === 'copy_code') out.push({ key: 'coupon', label: 'Código del cupón', kind: 'coupon' });
  });
  (t.cards ?? []).forEach((c, ci) => {
    out.push({ key: `card${ci}_media`, label: `Tarjeta ${ci + 1}: ${c.header_format === 'video' ? 'video' : 'imagen'}`, kind: 'media', media: c.header_format, optional: !!c.media_url });
    for (const k of placeholders(c.body_text)) out.push({ key: `card${ci}_${k}`, label: `Tarjeta ${ci + 1}: {{${k}}}`, kind: 'text' });
    (c.buttons ?? []).forEach((b, j) => {
      if (b.type === 'url' && /\{\{/.test(b.url ?? '')) out.push({ key: `card${ci}_button_${j}`, label: `Tarjeta ${ci + 1}: final del enlace «${b.text}»`, kind: 'text' });
    });
  });
  return out;
}
export function missingVars(t: WaTemplate, vars: Record<string, string>): string[] {
  return requiredVars(t)
    .filter((v) => !v.optional && !String(vars[v.key] ?? '').trim())
    .map((v) => v.label);
}
/** Image, video or document for a template or a campaign: public bucket campaign-media (Meta downloads it). */
export async function uploadCampaignMedia(country: string, file: File): Promise<string> {
  const ext = (file.name.split('.').pop() ?? 'bin').toLowerCase().replace(/[^a-z0-9]/g, '');
  const path = `${country}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const { error } = await supabase().storage.from('campaign-media').upload(path, file, { contentType: file.type, upsert: false });
  if (error) throw error;
  return supabase().storage.from('campaign-media').getPublicUrl(path).data.publicUrl;
}
export const MEDIA_ACCEPT: Record<'image' | 'video' | 'document', string> = { image: 'image/jpeg,image/png', video: 'video/mp4', document: 'application/pdf' };
export const MEDIA_MAX_MB: Record<'image' | 'video' | 'document', number> = { image: 5, video: 16, document: 16 };

export function renderTpl(text: string | null | undefined, vars: Record<string, string>): string {
  return String(text ?? '').replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (_, k) => (vars[k] ? vars[k] : `{{${k}}}`));
}
/** Example values Meta keeps for a template (body_text[0]). */
export function exampleVars(t: WaTemplate): Record<string, string> {
  const ex = t.body_examples && !Array.isArray(t.body_examples) ? t.body_examples.body_text?.[0] ?? [] : [];
  const out: Record<string, string> = {};
  placeholders(t.body_text).forEach((k, i) => {
    out[k] = ex[i] ?? '';
  });
  return out;
}

export async function fetchCampaigns(country: string): Promise<Campaign[]> {
  const { data, error } = await db()
    .from('campaigns')
    .select('*, audience:audiences(definition,estimated_count), template:wa_templates(name,category,status)')
    .eq('country', country)
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) throw error;
  return (data ?? []) as Campaign[];
}
export async function previewAudience(country: string, brand: string | null, def: AudienceDef): Promise<AudiencePreview> {
  const { data, error } = await db().rpc('audience_preview', { p_country: country, p_brand: brand, p_definition: def });
  if (error) throw error;
  return data as AudiencePreview;
}
export async function saveCampaign(p: Record<string, unknown>): Promise<string> {
  const { data, error } = await db().rpc('campaign_save', { p });
  if (error) throw error;
  return data as string;
}
export async function submitCampaign(id: string): Promise<void> {
  const { error } = await db().rpc('campaign_submit', { p_id: id });
  if (error) throw error;
}
export async function approveCampaign(id: string): Promise<{ recipients: number; skipped: number }> {
  const { data, error } = await db().rpc('campaign_approve', { p_id: id });
  if (error) throw error;
  return data;
}
export async function campaignAction(id: string, action: 'reject' | 'back_to_draft' | 'pause' | 'resume' | 'cancel' | 'delete', reason?: string): Promise<void> {
  const { error } = await db().rpc('campaign_set_status', { p_id: id, p_action: action, p_reason: reason ?? null });
  if (error) throw error;
}
export async function fetchCampaignStats(id: string): Promise<CampaignStats | null> {
  const { data, error } = await db().rpc('campaign_stats', { p_id: id });
  if (error) throw error;
  return data as CampaignStats | null;
}
export async function fetchRecipients(id: string, filter: string): Promise<Recipient[]> {
  let q = db()
    .from('campaign_recipients')
    .select('id,phone_e164,status,skip_reason,error_es,sent_at,delivered_at,read_at,replied_at,conversation_id,contact:contacts(name)')
    .eq('campaign_id', id)
    .order('sent_at', { ascending: false, nullsFirst: false })
    .limit(300);
  if (filter === 'replied') q = q.not('replied_at', 'is', null);
  else if (filter === 'failed') q = q.eq('status', 'failed');
  else if (filter === 'skipped') q = q.eq('status', 'skipped');
  else if (filter === 'read') q = q.not('read_at', 'is', null);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as Recipient[];
}
export async function fetchCampaignSettings(country: string): Promise<CampaignSettings | null> {
  const { data, error } = await db().from('campaign_settings').select('*').eq('country', country).maybeSingle();
  if (error) throw error;
  return data as CampaignSettings | null;
}
export async function saveCampaignSettings(s: CampaignSettings): Promise<void> {
  const { error } = await db()
    .from('campaign_settings')
    .update({ consent_rule: s.consent_rule, quiet_from: s.quiet_from, quiet_to: s.quiet_to, frequency_days: s.frequency_days, marketing_cost_usd: s.marketing_cost_usd, updated_at: new Date().toISOString() })
    .eq('country', s.country);
  if (error) throw error;
}
export async function fetchProfileNames(ids: string[]): Promise<Record<string, string>> {
  if (!ids.length) return {};
  const { data } = await supabase().from('profiles').select('id,full_name,email').in('id', ids);
  const out: Record<string, string> = {};
  for (const p of (data ?? []) as { id: string; full_name: string | null; email: string | null }[]) out[p.id] = p.full_name || (p.email ?? '').split('@')[0];
  return out;
}

export const SKIP_LABEL: Record<string, string> = {
  opted_out: 'Se dieron de baja',
  no_marketing_consent: 'Sin consentimiento',
  us_numbers: 'Números de EE. UU. (+1)',
  sanctioned_countries: 'Países sancionados',
  unreachable: 'Sin WhatsApp o número inválido',
  meta_per_user_limit_24h: 'Límite de marketing de Meta (24 h)',
  frequency_cap: 'Ya recibieron una campaña hace poco',
  open_human_conversation: 'Están conversando con un asesor',
  max_recipients: 'Fuera del tope de envíos',
  cancelled: 'Campaña cancelada',
};
export const CAMPAIGN_STATUS: Record<Campaign['status'], { label: string; cls: string }> = {
  draft: { label: 'Borrador', cls: '' },
  pending_approval: { label: 'Por aprobar', cls: 'warn' },
  approved: { label: 'Aprobada', cls: 'info' },
  scheduled: { label: 'Programada', cls: 'info' },
  sending: { label: 'Enviando', cls: 'pri' },
  paused: { label: 'Pausada', cls: 'warn' },
  done: { label: 'Terminada', cls: 'ok' },
  cancelled: { label: 'Cancelada', cls: 'line' },
  failed: { label: 'Falló', cls: 'bad' },
};
export const TPL_STATUS: Record<string, { label: string; cls: string }> = {
  approved: { label: 'Aprobada', cls: 'ok' },
  pending: { label: 'En revisión', cls: 'warn' },
  rejected: { label: 'Rechazada', cls: 'bad' },
  paused: { label: 'Pausada', cls: 'warn' },
  disabled: { label: 'Deshabilitada', cls: 'bad' },
  in_appeal: { label: 'En apelación', cls: 'warn' },
  draft: { label: 'Borrador', cls: '' },
  limit_exceeded: { label: 'Límite excedido', cls: 'bad' },
  archived: { label: 'Archivada', cls: 'line' },
  pending_deletion: { label: 'Eliminándose', cls: 'line' },
};
export const TYPE_LABEL: Record<string, string> = { standard: 'Estándar', media_carousel: 'Carrusel', lto: 'Oferta por tiempo limitado', coupon: 'Cupón' };
export const CATEGORY_LABEL: Record<string, string> = { marketing: 'Marketing', utility: 'Servicio', authentication: 'Autenticación' };
export const RECIPIENT_STATUS: Record<string, string> = {
  queued: 'En cola',
  sending: 'Enviando',
  accepted: 'Enviado',
  sent: 'Enviado',
  delivered: 'Entregado',
  read: 'Leído',
  replied: 'Respondió',
  failed: 'Falló',
  skipped: 'Excluido',
  opted_out: 'Se dio de baja',
  clicked: 'Hizo clic',
  converted: 'Compró',
  held: 'Retenido',
  holdout: 'Grupo de control',
};

// ── Shipping notice with the MRW guide (0492–0493) ──
export interface OrderNotifyOverview {
  settings: { enabled: boolean; agencies: string[]; start_at: string; daily_cap: number; updated_at: string } | null;
  day: { sent: number; delivered: number; read: number; replied: number; failed: number; waiting: number; cost_usd: number };
  week: { sent: number; read: number; replied: number; cost_usd: number };
  recent: { t: string; order_key: string; kind?: string | null; odoo_name: string | null; order_number: string | null; brand: string | null; status: string; skip_reason: string | null; error: string | null; guide: string | null; conversation_id: string | null; replied_at: string | null; read_at: string | null }[];
}
export async function fetchOrderNotify(country: string): Promise<OrderNotifyOverview | null> {
  const { data, error } = await db().rpc('order_notify_overview', { p_country: country });
  if (error) throw error;
  return data as OrderNotifyOverview | null;
}
export async function setOrderNotify(country: string, enabled: boolean): Promise<void> {
  const { error } = await db().rpc('order_notify_set', { p_country: country, p_enabled: enabled });
  if (error) throw error;
}
export const NOTICE_STATUS: Record<string, { label: string; tone: string }> = {
  pending: { label: 'Esperando guía', tone: 'warn' },
  sent: { label: 'Enviado', tone: 'info' },
  delivered: { label: 'Entregado', tone: 'info' },
  read: { label: 'Leído', tone: 'ok' },
  failed: { label: 'Falló', tone: 'bad' },
  skipped: { label: 'No enviado', tone: 'line' },
};
export const NOTICE_SKIP: Record<string, string> = {
  sin_telefono: 'Sin teléfono venezolano',
  sin_guia_mrw: 'Sin número MRW en 48 h (o la foto no coincide con Odoo)',
  guia_de_otra_agencia: 'La guía es de otra agencia (Odoo dice MRW)',
  sin_numero_de_orden: 'Sin número de orden',
  sin_numero_cashea: 'Sin número de orden de Cashea',
};

// ── Every automatic WhatsApp send (0564): state and numbers of 24 h and 7 days ──
export type AutoSendKey = 'order_received' | 'shipped_mrw' | 'followups' | 'csat' | 'assignment_notice' | 'ooh_notice' | 'dispatch_label';
export interface AutoSendCounts { sent: number; read?: number; replied?: number; failed?: number; skipped?: number; pending?: number; cost_usd?: number }
export interface AutoSend {
  key: AutoSendKey;
  /** on/off: has a switch · always: runs whenever it applies · advisor: an advisor schedules it · on_request: Nova sends it when asked */
  state: 'on' | 'off' | 'always' | 'advisor' | 'on_request';
  since?: string | null;
  d1: AutoSendCounts;
  d7: AutoSendCounts;
  skip_reasons?: Record<string, number> | null;
}
export async function fetchAutoSends(country: string): Promise<AutoSend[] | null> {
  const { data, error } = await db().rpc('auto_sends_overview', { p_country: country });
  if (error) throw error;
  return (data as { items: AutoSend[] } | null)?.items ?? null;
}
export const AUTO_SKIP: Record<string, string> = {
  ...NOTICE_SKIP,
  sin_telefono: 'Sin teléfono venezolano al revisar el pedido',
  error: 'Error de Meta',
  enviada_hace_poco: 'Recibió otra encuesta hace poco',
  fuera_ventana_24h: 'Pasaron las 24 h de WhatsApp',
  sin_atencion_humana: 'Solo la atendió Nova',
  ya_respondio: 'Ya había respondido',
  reabierta: 'Se reabrió la conversación',
};
