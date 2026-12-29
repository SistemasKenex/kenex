'use client';
import { supabase } from '../supabase/client';
import type { Json } from '../types';

// Contact card editing (0202). Every write goes through security-definer RPCs that check permissions and audit.

/** Extra data of the contact (0563): other phones, emails and cédulas, the name or address given in the chat, and
 *  another person's data (third_party: shipping recipient). Cédulas come masked to whoever cannot edit the card. */
export interface ContactDetail {
  kind: 'phone' | 'email' | 'doc' | 'name' | 'address';
  value: string;
  third_party: boolean;
  person: string | null;
  city: string | null;
  state: string | null;
  source: 'chat' | 'order' | 'advisor';
  at: string;
}

export interface ContactPrivate {
  can_edit: boolean;
  doc_number: string | null;
  details: ContactDetail[];
}
export async function fetchContactPrivate(contactId: string): Promise<ContactPrivate> {
  const { data, error } = await supabase().rpc('contact_private', { p_contact_id: contactId });
  if (error) throw error;
  const d = (data ?? {}) as { can_edit?: boolean; doc_number?: string | null; details?: ContactDetail[] };
  return { can_edit: !!d.can_edit, doc_number: d.doc_number ?? null, details: Array.isArray(d.details) ? d.details : [] };
}

export interface ContactPatch {
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  doc_number?: string | null;
  customer_type?: 'lead' | 'cliente' | null;
  city?: string | null;
  state?: string | null;
  notes?: string | null;
  tags?: string[];
  verified?: boolean;
  verify_conversation_id?: string;
  memory_summary?: string | null;
  memory_facts?: string[];
  allow_duplicate_phone?: boolean;
}
export type UpdateContactResult =
  | { ok: true; changed: string[] }
  | { ok: false; conflict: { id: string; name: string | null; phone_e164: string | null } };

export async function updateContact(contactId: string, patch: ContactPatch): Promise<UpdateContactResult> {
  const { data, error } = await supabase().rpc('update_contact', { p_contact_id: contactId, p_patch: patch as unknown as Json });
  if (error) throw error;
  const d = data as { ok: boolean; changed?: string[]; conflict?: { id: string; name: string | null; phone_e164: string | null } };
  return d.ok ? { ok: true, changed: d.changed ?? [] } : { ok: false, conflict: d.conflict! };
}

export async function requestContactMerge(contactId: string, otherId: string, note?: string): Promise<void> {
  const { error } = await supabase().rpc('request_contact_merge', { p_contact_id: contactId, p_other_id: otherId, p_note: note });
  if (error) throw error;
}

export async function updateConversationMeta(conversationId: string, patch: { products?: string[]; labels?: string[] }): Promise<{ products: string[]; labels: string[] }> {
  const { data, error } = await supabase().rpc('update_conversation_meta', { p_conversation_id: conversationId, p_patch: patch as unknown as Json });
  if (error) throw error;
  const d = data as { products?: string[]; labels?: string[] };
  return { products: d.products ?? [], labels: d.labels ?? [] };
}

/** Catalog titles (mirror, ACTIVE) for the "productos de interés" picker. */
export async function searchCatalogTitles(country: string, brand: string | null, q: string): Promise<{ title: string; image_url: string | null }[]> {
  const term = q.trim();
  if (term.length < 2) return [];
  let query = supabase()
    .from('catalog_products')
    .select('title, image_url')
    .eq('country', country)
    .eq('status', 'ACTIVE')
    .ilike('title', `%${term.replace(/[%_\\]/g, (m) => '\\' + m)}%`)
    .order('title')
    .limit(8);
  if (brand) query = query.eq('brand', brand);
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as { title: string; image_url: string | null }[];
}

/** Client-side mirror of update_contact's checks (the server is authoritative). */
export function normalizePhone(raw: string, country: string): { e164: string | null; error: string | null } {
  const t = raw.trim();
  if (!t) return { e164: null, error: null };
  let d = t.replace(/\D/g, '');
  if (t.startsWith('+')) {
    /* already international */
  } else if (d.startsWith('00')) d = d.slice(2);
  else if (country === 'PA') d = /^\d{7,8}$/.test(d) ? '507' + d : d;
  else if (d.startsWith('0') && d.length === 11) d = '58' + d.slice(1);
  else if (d.length === 10 && d.startsWith('4')) d = '58' + d;
  const e = '+' + d;
  if (country === 'PA' && e.startsWith('+507') && !/^\+507\d{7,8}$/.test(e)) return { e164: e, error: 'Teléfono de Panamá inválido: usa 6123-4567 o +507 6123-4567' };
  if (e.startsWith('+58') && !/^\+58(4(12|14|16|22|24|26)\d{7}|2\d{9})$/.test(e)) return { e164: e, error: 'Teléfono venezolano inválido: usa 0414-1234567 o +58 414 1234567' };
  if (!/^\+[1-9]\d{7,14}$/.test(e)) return { e164: e, error: 'Teléfono inválido' };
  return { e164: e, error: null };
}
export function normalizeDoc(raw: string, country: string): { doc: string | null; error: string | null } {
  if (country === 'PA') {
    const p = raw.replace(/\s/g, '').toUpperCase();
    if (!p) return { doc: null, error: null };
    return { doc: p, error: /^[A-Z0-9][A-Z0-9-]{3,19}$/.test(p) ? null : 'Documento inválido: cédula (8-123-4567), RUC o pasaporte' };
  }
  const d = raw.replace(/[\s.-]/g, '').toUpperCase();
  if (!d) return { doc: null, error: null };
  return /^[VEJPG]?\d{5,10}$/.test(d) ? { doc: d, error: null } : { doc: d, error: 'Cédula/RIF inválido: V12345678, E12345678 o solo números' };
}
/** Example shown in the phone fields of each country. */
export const phoneExample = (country: string) => (country === 'PA' ? '+507 6123-4567' : '+58 412 1234567');
export const maskDoc = (last4: string | null | undefined) => (last4 ? `•••• ${last4}` : '—');

export const VE_STATES = [
  'Amazonas', 'Anzoátegui', 'Apure', 'Aragua', 'Barinas', 'Bolívar', 'Carabobo', 'Cojedes', 'Delta Amacuro', 'Distrito Capital', 'Falcón', 'Guárico',
  'La Guaira', 'Lara', 'Mérida', 'Miranda', 'Monagas', 'Nueva Esparta', 'Portuguesa', 'Sucre', 'Táchira', 'Trujillo', 'Yaracuy', 'Zulia',
];

// ---------- Delete whole leads (0436, admin only) ----------
export interface DeleteContactsResult {
  contacts: number;
  conversations: number;
  messages: number;
}
/** Deletes the contacts with every conversation, message and media file (irreversible; audited in audit_log). */
export async function deleteContacts(contactIds: string[]): Promise<DeleteContactsResult> {
  const sb = supabase();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (sb.rpc as any)('admin_delete_contacts', { p_contact_ids: contactIds });
  if (error) throw error;
  const r = (data ?? {}) as DeleteContactsResult & { storage_paths?: string[] };
  const paths = (r.storage_paths ?? []).filter(Boolean);
  // Files of the deleted conversations; a failure here only leaves orphan files (rows are already gone).
  for (let i = 0; i < paths.length; i += 100) await sb.storage.from('media').remove(paths.slice(i, i + 100)).catch(() => undefined);
  return { contacts: r.contacts ?? 0, conversations: r.conversations ?? 0, messages: r.messages ?? 0 };
}
