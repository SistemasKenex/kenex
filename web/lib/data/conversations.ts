'use client';
import type { TablesUpdate } from '../database.types';
import { supabase } from '../supabase/client';
import { uuid } from '../format';
import { xhrPut } from '../webchat/adapter';
import type { Page } from '../hooks';
import type {
  ChannelKind,
  CommerceOrder,
  Contact,
  ContactIdentity,
  ContactMemory,
  Conversation,
  ConversationListItem,
  ConversationStatus,
  Handoff,
  InboxCounts,
  Media,
  Message,
  CasheaOnlyHit,
  OdooOrderHit,
  Vertical,
} from '../types';
import type { BrandFilter } from '../session';

/** todo / replied: the advisor's view (8-dic): mine waiting for my reply / mine waiting for the customer. */
export type InboxTab = 'mine' | 'unassigned' | 'ai' | 'waiting' | 'all' | 'todo' | 'replied';
export type StatusFilter = 'active' | ConversationStatus | 'any';
export interface InboxFilters {
  country: string;
  brand: BrandFilter;
  tab: InboxTab;
  status: StatusFilter;
  channel: ChannelKind | null;
  vertical: Vertical | null;
  stageId: string | null;
  label?: string | null; // 0483: only conversations with this colored label
  ids: string[] | null; // restrict to these ids (result of a text search)
  assignee: string | null; // «Asesor» filter (supervisors): only this advisor's conversations
  userId: string | null;
}
export interface ConvCursor {
  ts: string;
  id: string;
}

import { ACTIVE_STATUSES } from '../inboxList';
export { ACTIVE_STATUSES };
const PAGE = 30;
const CONV_SELECT = '*, contact:contacts(id, name, phone_e164)';

/** Keyset page of conversations ordered by last_message_at desc, id desc. RLS limits what the user sees. */
export async function fetchConversations(f: InboxFilters, cursor: ConvCursor | null): Promise<Page<ConversationListItem, ConvCursor>> {
  let q = supabase().from('conversations').select(CONV_SELECT).eq('country', f.country);
  if (f.brand !== 'all') q = q.eq('brand', f.brand);
  if (f.status === 'active') q = q.in('status', ACTIVE_STATUSES);
  else if (f.status !== 'any') q = q.eq('status', f.status);
  if (f.channel) q = q.eq('channel_kind', f.channel);
  if (f.vertical) q = q.eq('vertical', f.vertical);
  if (f.stageId) q = q.eq('stage_id', f.stageId);
  if (f.label) q = q.contains('labels', [f.label]);
  if (f.assignee) q = q.eq('assignee_user_id', f.assignee);
  if (f.ids) q = q.in('id', f.ids.length ? f.ids : ['00000000-0000-0000-0000-000000000000']);
  switch (f.tab) {
    case 'mine':
      q = q.eq('assignee_user_id', f.userId ?? '00000000-0000-0000-0000-000000000000');
      break;
    case 'unassigned':
      q = q.is('assignee_user_id', null).eq('handled_by', 'human');
      break;
    case 'ai':
      q = q.eq('handled_by', 'ai');
      break;
    case 'waiting':
      q = q.eq('awaiting_advisor', true);
      break;
    case 'todo':
      q = q.eq('assignee_user_id', f.userId ?? '00000000-0000-0000-0000-000000000000').eq('awaiting_advisor', true);
      break;
    case 'replied':
      q = q.eq('assignee_user_id', f.userId ?? '00000000-0000-0000-0000-000000000000').eq('awaiting_advisor', false);
      break;
  }
  if (cursor) q = q.or(`last_message_at.lt."${cursor.ts}",and(last_message_at.eq."${cursor.ts}",id.lt.${cursor.id})`);
  const { data, error } = await q
    .order('last_message_at', { ascending: false, nullsFirst: false })
    .order('id', { ascending: false })
    .limit(PAGE);
  if (error) throw error;
  const rows = (data ?? []) as ConversationListItem[];
  const last = rows[rows.length - 1];
  return { rows, next: rows.length === PAGE && last?.last_message_at ? { ts: last.last_message_at, id: last.id } : null };
}

export async function fetchConversation(id: string): Promise<ConversationListItem | null> {
  const { data, error } = await supabase().from('conversations').select(CONV_SELECT).eq('id', id).maybeSingle();
  if (error) throw error;
  return (data as ConversationListItem | null) ?? null;
}

/** Counters for the inbox tabs (RPC admin_inbox_counts, security invoker → respects RLS). 0539: includes `todo` in the same round-trip. */
export async function fetchInboxCounts(f: Omit<InboxFilters, 'tab' | 'ids' | 'status'>): Promise<InboxCounts> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- p_label (0483) and todo (0539) are newer than the generated types
  const { data, error } = await (supabase() as any).rpc('admin_inbox_counts', {
    p_country: f.country,
    p_brand: f.brand === 'all' ? undefined : f.brand,
    p_channel: f.channel ?? undefined,
    p_vertical: f.vertical ?? undefined,
    p_stage_id: f.stageId ?? undefined,
    p_assignee: f.assignee ?? undefined,
    p_label: f.label ?? undefined,
  });
  if (error) throw error;
  const row = (Array.isArray(data) ? data[0] : data) as Partial<InboxCounts> | null;
  return {
    mine: Number(row?.mine ?? 0),
    unassigned: Number(row?.unassigned ?? 0),
    ai: Number(row?.ai ?? 0),
    waiting: Number(row?.waiting ?? 0),
    all: Number(row?.all ?? 0),
    todo: Number(row?.todo ?? 0),
  };
}

// ---------- Messages ----------
export interface MsgCursor {
  ts: string;
  id: string;
}
const MSG_PAGE = 40;
/** Older-first page (returned in chronological order). cursor = oldest message already loaded. */
export async function fetchMessages(conversationId: string, cursor: MsgCursor | null): Promise<Page<Message, MsgCursor>> {
  let q = supabase().from('messages').select('*').eq('conversation_id', conversationId);
  if (cursor) q = q.or(`created_at.lt."${cursor.ts}",and(created_at.eq."${cursor.ts}",id.lt.${cursor.id})`);
  const { data, error } = await q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(MSG_PAGE);
  if (error) throw error;
  const desc = (data ?? []) as Message[];
  const oldest = desc[desc.length - 1];
  return { rows: desc.slice().reverse(), next: desc.length === MSG_PAGE && oldest ? { ts: oldest.created_at, id: oldest.id } : null };
}
/** One case (= one conversation) of a contact, with what the thread separator and the side panel list show. */
export interface CaseInfo
  extends Pick<Conversation, 'id' | 'number' | 'status' | 'created_at' | 'last_message_at' | 'channel_kind' | 'intent' | 'summary' | 'assignee_user_id' | 'handled_by'> {
  /** Reason of the latest AI handoff of the case, when there was one. */
  handoff_reason: string | null;
}
/** Every case of the contact this person can see, newest first, current one included. Besides their own, whoever holds an
 *  open case reads the earlier ones of that customer (0595). The thread pages into them as the advisor scrolls up; the
 *  side panel lists them (one thread per customer, PEN-15679). */
export async function fetchContactCases(contactId: string): Promise<CaseInfo[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- function newer than the generated types
  const { data, error } = await (supabase() as any).rpc('contact_cases', { p_contact_id: contactId });
  if (error) throw error;
  return (data ?? []) as CaseInfo[];
}
/** Specific messages (the ones quoted by others); those this person cannot read are simply absent. */
export async function fetchMessagesByIds(ids: string[]): Promise<Message[]> {
  if (!ids.length) return [];
  const { data, error } = await supabase().from('messages').select('*').in('id', ids);
  if (error) throw error;
  return (data ?? []) as Message[];
}
/** Messages at or after `sinceIso` (catch-up when the conversation row changes; messages is partitioned and Realtime
 *  postgres_changes does not deliver partitioned tables, see docs/CAMBIOS-CONTRATO.md · Admin). */
export async function fetchNewerMessages(conversationId: string, sinceIso: string): Promise<Message[]> {
  const { data, error } = await supabase()
    .from('messages')
    .select('*')
    .eq('conversation_id', conversationId)
    .gte('created_at', sinceIso)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(100);
  if (error) throw error;
  return (data ?? []) as Message[];
}
export async function fetchMediaFor(messageIds: string[]): Promise<Media[]> {
  if (!messageIds.length) return [];
  const { data, error } = await supabase().from('media').select('*').in('message_id', messageIds);
  if (error) throw error;
  return (data ?? []) as Media[];
}
export async function fetchLatestHandoff(conversationId: string): Promise<Handoff | null> {
  const { data, error } = await supabase()
    .from('handoffs')
    .select('*')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return (data as Handoff | null) ?? null;
}

// ---------- Actions ----------
/** Manual reply through Edge Function `send-message` (validates JWT and permissions, writes outbox). */
export async function sendReply(conversationId: string, text: string, via?: string | null, replyTo?: string | null): Promise<void> {
  const clientMsgId = uuid();
  // 0525 (Gabriel, 9-dic: «se queda en Enviando»): never wait forever. After 20 s, if the message is already saved it
  // counts as sent (it goes out by itself); otherwise the advisor gets an error and the text stays in the box.
  const call = invokeFn('send-message', { conversation_id: conversationId, text, client_msg_id: clientMsgId, ...(via ? { via } : {}), ...(replyTo ? { reply_to: replyTo } : {}) });
  const timedOut = await Promise.race([call.then(() => false), new Promise<boolean>((r) => setTimeout(() => r(true), 20_000))]);
  if (!timedOut) return;
  call.catch(() => undefined); // a late failure is answered by the check below
  const { data } = await supabase().from('messages').select('id').eq('conversation_id', conversationId).eq('client_msg_id', clientMsgId).limit(1).maybeSingle();
  if (!data) throw new Error('El envío no respondió. Revisa la conversación antes de volver a enviarlo.');
}
/** 0507: channels this conversation has used (web chat, WhatsApp…); the composer lets the advisor pick one. */
export async function fetchConversationChannels(conversationId: string): Promise<{ channel_kind: string; last_at: string }[]> {
  const { data, error } = await supabase().from('conversation_channels').select('channel_kind, last_at').eq('conversation_id', conversationId);
  if (error) throw error;
  return (data ?? []) as { channel_kind: string; last_at: string }[];
}
/** Invokes an Edge Function and surfaces its Spanish `error` (supabase-js only says "non-2xx" otherwise). */
async function invokeFn<T>(name: string, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase().functions.invoke(name, { body });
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
/**
 * Image reply from the inbox: upload once (signed URL from send-message after it checks access), then send.
 * `pending` keeps the storage path and client_msg_id so a retry never uploads or inserts twice.
 */
export interface PendingImage {
  clientMsgId: string;
  storagePath: string | null;
}
export type ReplyFileKind = 'image' | 'document' | 'video';
/** Image, PDF/Office document or MP4 video from the composer (documents and video: WhatsApp only, 9-dic). */
export async function sendImageReply(
  conversationId: string,
  file: Blob,
  caption: string,
  pending: PendingImage,
  onProgress?: (f: number) => void,
  kind: ReplyFileKind = 'image',
  fileName?: string | null,
  via?: string | null,
  replyTo?: string | null,
): Promise<void> {
  if (!pending.storagePath) {
    const up = await invokeFn<{ upload_url: string; storage_path: string; content_type: string }>('send-message', {
      action: 'upload_url',
      conversation_id: conversationId,
      kind,
      mime: file.type || (kind === 'image' ? 'image/jpeg' : ''),
      bytes: file.size,
    });
    await xhrPut(up.upload_url, file, up.content_type, onProgress);
    pending.storagePath = up.storage_path;
  }
  onProgress?.(1);
  await invokeFn('send-message', {
    conversation_id: conversationId,
    client_msg_id: pending.clientMsgId,
    kind,
    storage_path: pending.storagePath,
    file_name: kind === 'image' ? undefined : fileName || undefined,
    text: caption || undefined,
    ...(via ? { via } : {}),
    ...(replyTo ? { reply_to: replyTo } : {}),
  });
}
/** Internal note: private message inserted directly (needs an insert policy for kind='note'; see CAMBIOS-CONTRATO). */
export async function addNote(c: Pick<Conversation, 'id' | 'country'>, userId: string, text: string): Promise<void> {
  const { error } = await supabase().from('messages').insert({
    conversation_id: c.id,
    country: c.country,
    direction: 'out',
    author_type: 'user',
    author_id: userId,
    kind: 'note',
    is_private: true,
    body: text,
    client_msg_id: uuid(),
  });
  if (error) throw error;
}
/** "Tomar conversación": RPC take_conversation (assigns + assignment_events + handoff taken), then pause the AI. */
export async function takeConversation(id: string): Promise<void> {
  const sb = supabase();
  const r = await sb.rpc('take_conversation', { p_conversation_id: id });
  if (r.error) throw r.error;
  const { error } = await sb.from('conversations').update({ ai_paused: true, status: 'open' }).eq('id', id);
  if (error) throw error;
}
/** Supervisor: assign to a specific person (null = back to the queue). */
export interface TransferTarget {
  user_id: string;
  full_name: string;
  role: string | null;
  online: boolean;
  absent: boolean;
  open_count: number;
  is_current: boolean;
}
/** Who can receive this conversation (RPC conversation_transfer_targets, 0445): admin/supervisor of the country or the
 *  advisor who holds it may ask. With `brand`, the team of that other brand (0546). */
export async function fetchTransferTargets(id: string, brand?: string): Promise<TransferTarget[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- p_brand is newer than the generated types
  const { data, error } = await (supabase() as any).rpc('conversation_transfer_targets', { p_conversation_id: id, ...(brand ? { p_brand: brand } : {}) });
  if (error) throw error;
  return (data ?? []) as TransferTarget[];
}
export async function reassignConversation(id: string, userId: string | null): Promise<void> {
  const { error } = await supabase().rpc('reassign_conversation', { p_conversation_id: id, p_user_id: userId as string /* null = back to the queue */ });
  if (error) throw error;
}
/** «Pasar a la otra marca» (0502): to a chosen person of that brand (0546) or, without one, to its round robin. */
export async function changeConversationBrand(id: string, brand: string, userId: string | null = null): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- function newer than the generated types
  const { error } = await (supabase() as any).rpc('conversation_change_brand', { p_conversation_id: id, p_brand: brand, p_user_id: userId });
  if (error) throw error;
}
/** "Devolver a la IA". */
export async function releaseToAi(id: string): Promise<void> {
  const { error } = await supabase().from('conversations').update({ handled_by: 'ai', ai_paused: false }).eq('id', id);
  if (error) throw error;
}
export async function setStatus(id: string, status: ConversationStatus): Promise<void> {
  const patch: TablesUpdate<'conversations'> = { status };
  if (status === 'resolved') patch.resolved_at = new Date().toISOString();
  const { error } = await supabase().from('conversations').update(patch).eq('id', id);
  if (error) throw error;
}
/** «Cerrar conversación» (0451): moves to the funnel's closing stage and resolves. With several closing stages
 *  (Ganada/Perdida, aprobada/rechazada) and no `stageKey`, returns 'choose_stage' so the screen asks.
 *  0556: if the last public message is an unanswered question it returns 'waiting' (the case is now «Esperando al
 *  cliente») unless `force` closes it on purpose. */
/** 'waiting' (0556): the last public message is an unanswered question; it closes by itself after `waitHours`. */
export type CloseResult = { result: 'ok' | 'choose_stage' | 'waiting'; waitHours: number };
export async function closeConversation(id: string, stageKey?: string | null, reason?: string | null, force = false): Promise<CloseResult> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- p_force (0556) is newer than the generated types
  const { data, error } = await (supabase() as any).rpc('close_conversation', { p_conversation_id: id, p_stage_key: stageKey ?? undefined, p_reason: reason ?? undefined, p_force: force });
  if (error) throw error;
  const r = data as { error?: string; waiting?: boolean; hours?: number } | null;
  return { result: r?.waiting ? 'waiting' : r?.error === 'choose_stage' ? 'choose_stage' : 'ok', waitHours: r?.hours ?? 24 };
}
/** The customer wrote last and nobody answered (0612): what the screen shows before closing. */
export interface Unanswered {
  conversation_id: string;
  body: string | null;
  kind: string;
  created_at: string;
  n: number;
}
/** Open conversations of `ids` with a message nobody answered (a «gracias» or a goodbye does not count). */
export async function fetchUnanswered(ids: string[]): Promise<Unanswered[]> {
  const { data, error } = await supabase().rpc('close_check' as never, { p_conversation_ids: ids } as never);
  if (error) throw error;
  return (data ?? []) as unknown as Unanswered[];
}
/** The advisor says the last message needs no reply: noted in the conversation and not asked again. */
export async function confirmNoReply(id: string): Promise<void> {
  const { error } = await supabase().rpc('confirm_no_reply' as never, { p_conversation_id: id } as never);
  if (error) throw error;
}
/** «Reabrir» (0451): open again, back to the open stage it was in before closing. Also «Reactivar» a postponed one
 *  (0530: its pending follow-ups are cancelled). */
export async function reopenConversation(id: string): Promise<void> {
  const { error } = await supabase().rpc('reopen_conversation', { p_conversation_id: id });
  if (error) throw error;
}
// ---------- «Posponer» with automatic follow-ups (0530) ----------
export interface ConversationFollowup {
  id: string;
  step: number;
  total: number;
  hours: number;
  due_at: string;
  status: 'pending' | 'sending' | 'sent' | 'cancelled' | 'failed';
  error: string | null;
  created_at: string;
}
/** What «Posponer» offers in a country (Configuración → Alertas y SLA); null = not configured there. */
export interface FollowupOptions {
  interval_hours: number[];
  max_followups: number;
}
export async function fetchFollowupOptions(country: string): Promise<FollowupOptions | null> {
  const { data, error } = await supabase().rpc('followup_options' as never, { p_country: country } as never);
  if (error) throw error;
  return (data as unknown as FollowupOptions | null) ?? null;
}
/** The latest plan of follow-ups of a conversation (one row per step). */
export async function fetchFollowups(conversationId: string): Promise<ConversationFollowup[]> {
  const { data, error } = await supabase()
    .from('conversation_followups' as never)
    .select('id,step,total,hours,due_at,status,error,created_at')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: false })
    .order('step')
    .limit(5);
  if (error) throw error;
  const rows = (data ?? []) as unknown as ConversationFollowup[];
  return rows.filter((r) => r.created_at === rows[0]?.created_at);
}
/** Snoozes the conversation and queues the follow-ups every `intervalHours` with this template; replaces a previous plan. */
export async function snoozeConversation(id: string, templateId: string, intervalHours: number, variables: Record<string, string>): Promise<void> {
  const { error } = await supabase().rpc('snooze_conversation' as never, { p_conversation_id: id, p_template_id: templateId, p_interval_hours: intervalHours, p_variables: variables } as never);
  if (error) throw error;
}
/** RPC move_stage: people use stage `key`; the UI shows `name`. */
export async function moveStage(conversationId: string, stageKey: string, reason: string | null, vertical?: string | null): Promise<void> {
  const { error } = await supabase().rpc('move_stage', {
    p_conversation_id: conversationId,
    p_stage_key: stageKey,
    p_actor: 'user',
    p_reason: reason ?? undefined,
    p_vertical: vertical ?? undefined, // another funnel: the conversation also moves to that funnel's queue (0451)
  });
  if (error) throw error;
}

// ---------- Contact panel ----------
export interface ContactPanel {
  contact: Contact | null;
  identities: (ContactIdentity & { channel: { kind: ChannelKind; name: string } | null })[];
  memory: ContactMemory | null;
}
/** contacts.doc_number is not readable by SELECT (0202): list columns explicitly, never '*'. */
export const CONTACT_COLS = 'id, country, name, phone_e164, email, doc_last4, attrs, odoo_partner_id, shopify_customer_id, merged_into, created_at, updated_at';
export async function fetchContactPanel(contactId: string): Promise<ContactPanel> {
  const sb = supabase();
  const [c, ids, mem] = await Promise.all([
    sb.from('contacts').select(CONTACT_COLS).eq('id', contactId).maybeSingle(),
    sb.from('contact_identities').select('*, channel:channel_accounts(kind, name)').eq('contact_id', contactId),
    sb.from('contact_memory').select('*').eq('contact_id', contactId).maybeSingle(),
  ]);
  if (c.error) throw c.error;
  return {
    contact: (c.data as Contact | null) ?? null,
    identities: ids.error ? [] : ((ids.data ?? []) as ContactPanel['identities']),
    memory: mem.error ? null : ((mem.data as ContactMemory | null) ?? null),
  };
}
const ORDERS_CACHE_TTL = 60_000;
const ordersCache = new Map<string, { at: number; data: CommerceOrder[] }>();
const ordersInflight = new Map<string, Promise<CommerceOrder[]>>();

export function invalidateOrdersCache(conversationId?: string): void {
  if (!conversationId) {
    ordersCache.clear();
    return;
  }
  for (const k of ordersCache.keys()) if (k.endsWith(`:${conversationId}`)) ordersCache.delete(k);
}

/** Orders from Odoo/Shopify (read-only) via Edge Function `commerce-lookup`. Cached 60 s per contact+conversation. */
export async function fetchOrders(contactId: string, conversationId: string, opts?: { force?: boolean }): Promise<CommerceOrder[]> {
  const key = `${contactId}:${conversationId}`;
  if (!opts?.force) {
    const hit = ordersCache.get(key);
    if (hit && Date.now() - hit.at < ORDERS_CACHE_TTL) return hit.data;
    const pending = ordersInflight.get(key);
    if (pending) return pending;
  }
  const req = (async () => {
    const { data, error } = await supabase().functions.invoke('commerce-lookup', {
      body: { contact_id: contactId, conversation_id: conversationId },
    });
    if (error) throw error;
    const d = data as { orders?: CommerceOrder[] } | CommerceOrder[] | null;
    const rows = Array.isArray(d) ? d : (d?.orders ?? []);
    if (ordersCache.size > 100) {
      const oldest = ordersCache.keys().next().value;
      if (oldest) ordersCache.delete(oldest);
    }
    ordersCache.set(key, { at: Date.now(), data: rows });
    return rows;
  })();
  ordersInflight.set(key, req);
  try {
    return await req;
  } finally {
    if (ordersInflight.get(key) === req) ordersInflight.delete(key);
  }
}

/** «Asignar orden» (0453): search Odoo orders (read only) by number, phone, cédula or customer name. */
export async function searchOdooOrders(conversationId: string, q: string): Promise<{ hits: OdooOrderHit[]; cashea: CasheaOnlyHit | null }> {
  const d = await invokeFn<{ results?: OdooOrderHit[]; cashea?: CasheaOnlyHit | null } | null>('commerce-lookup', { action: 'search', conversation_id: conversationId, q });
  return { hits: d?.results ?? [], cashea: d?.cashea ?? null };
}
/** Assign an Odoo order to the conversation; the function looks it up again in Odoo before saving. */
export async function linkOdooOrder(conversationId: string, ref: string): Promise<void> {
  await invokeFn('commerce-lookup', { action: 'link', conversation_id: conversationId, ref });
  invalidateOrdersCache(conversationId);
}
/** Orders the customer only asked about in this conversation: not a sale until an advisor assigns one (0611). */
export async function fetchAskedOrders(conversationId: string): Promise<string[]> {
  const { data, error } = await supabase().from('conversation_orders').select('ref').eq('conversation_id', conversationId).eq('source', 'consulta').order('linked_at', { ascending: false }).limit(5);
  if (error) throw error;
  return (data ?? []).map((r) => r.ref);
}
export async function unlinkOdooOrder(conversationId: string, ref: string): Promise<void> {
  const { error } = await supabase().rpc('unlink_conversation_order', { p_conversation_id: conversationId, p_ref: ref });
  if (error) throw error;
  invalidateOrdersCache(conversationId);
}
