'use client';
import type { Json as DbJson, TablesInsert } from '../database.types';
import { supabase } from '../supabase/client';
import type { Page } from '../hooks';
import type {
  AiUsage,
  Analytics,
  AiMode,
  AiRun,
  AssignmentEvent,
  CatalogProductWithVariants,
  ChatLink,
  CommerceConnection,
  Inbox,
  Json,
  Membership,
  NextEligibleRow,
  Profile,
  Queue,
  QueueMember,
  Role,
  SearchResult,
  Setting,
  ToolCall,
  UserPresence,
} from '../types';
import type { BrandFilter } from '../session';
import type { FollowupOptions } from './conversations';

// ---------- Inboxes ----------
export async function fetchInboxes(country: string): Promise<Inbox[]> {
  const { data, error } = await supabase().from('inboxes').select('*').eq('country', country).order('name');
  if (error) throw error;
  return (data ?? []) as Inbox[];
}
export async function setInboxAiMode(id: string, mode: AiMode): Promise<void> {
  const { error } = await supabase().from('inboxes').update({ ai_mode: mode }).eq('id', id);
  if (error) throw error;
}

// ---------- Chat links ----------
export interface LinkCursor {
  ts: string;
  id: string;
}
const LINK_PAGE = 30;
export async function fetchChatLinks(country: string, brand: BrandFilter, cursor: LinkCursor | null): Promise<Page<ChatLink, LinkCursor>> {
  let q = supabase().from('chat_links').select('*').eq('country', country);
  if (brand !== 'all') q = q.eq('brand', brand);
  if (cursor) q = q.or(`created_at.lt."${cursor.ts}",and(created_at.eq."${cursor.ts}",id.lt.${cursor.id})`);
  const { data, error } = await q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(LINK_PAGE);
  if (error) throw error;
  const rows = (data ?? []) as ChatLink[];
  const last = rows[rows.length - 1];
  return { rows, next: rows.length === LINK_PAGE && last ? { ts: last.created_at, id: last.id } : null };
}
export interface NewChatLink {
  inbox_id: string;
  country: string;
  brand: string | null;
  slug: string;
  title: string;
  welcome_text: string;
  source: string;
  utm: Json;
  prechat: Json;
  active: boolean;
  created_by: string | null;
}
export async function createChatLink(input: NewChatLink): Promise<ChatLink> {
  const { data, error } = await supabase().from('chat_links').insert(input as unknown as TablesInsert<'chat_links'>).select('*').single();
  if (error) throw error;
  return data as ChatLink;
}
export async function setChatLinkActive(id: string, active: boolean): Promise<void> {
  const { error } = await supabase().from('chat_links').update({ active }).eq('id', id);
  if (error) throw error;
}

// ---------- Agent ----------
export async function fetchSettings(keys: string[]): Promise<Setting[]> {
  const { data, error } = await supabase().from('settings').select('*').in('key', keys);
  if (error) throw error;
  return (data ?? []) as Setting[];
}
export async function upsertSetting(key: string, value: Json): Promise<void> {
  const { error } = await supabase().from('settings').upsert({ key, value: (value ?? null) as NonNullable<DbJson> });
  if (error) throw error;
}
export async function setCountryAi(code: string, enabled: boolean): Promise<void> {
  const { error } = await supabase().from('countries').update({ ai_enabled: enabled }).eq('code', code);
  if (error) throw error;
}
export interface RunCursor {
  ts: string;
  id: string;
}
const RUN_PAGE = 30;
export async function fetchAiRuns(country: string, brand: BrandFilter, outcome: string | null, cursor: RunCursor | null): Promise<Page<AiRun, RunCursor>> {
  // ai_runs is partitioned by month: always bound created_at (last 30 days) so the planner prunes partitions.
  const since = new Date(Date.now() - 30 * 86400000).toISOString();
  let q = supabase().from('ai_runs').select('*').eq('country', country).gte('created_at', since);
  if (brand !== 'all') q = q.eq('brand', brand);
  if (outcome) q = q.eq('outcome', outcome);
  if (cursor) q = q.or(`created_at.lt."${cursor.ts}",and(created_at.eq."${cursor.ts}",id.lt.${cursor.id})`);
  const { data, error } = await q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(RUN_PAGE);
  if (error) throw error;
  const rows = (data ?? []) as AiRun[];
  const last = rows[rows.length - 1];
  return { rows, next: rows.length === RUN_PAGE && last ? { ts: last.created_at, id: last.id } : null };
}
/** AI spend for the last `days` days, or the current month when `days` is null (RPC admin_ai_usage). */
export async function fetchAiUsage(country: string, brand: BrandFilter, days: number | null): Promise<AiUsage> {
  const { data, error } = await supabase().rpc('admin_ai_usage', {
    p_country: country,
    p_brand: (brand === 'all' ? null : brand) as string,
    p_days: days as number /* null = this month */,
  });
  if (error) throw error;
  return data as unknown as AiUsage;
}
/** Analítica (RPC admin_analytics, 0454): days [from, to] cut in the country's timezone, plus the previous period of the same length. */
export async function fetchAnalytics(country: string, brand: BrandFilter, from: string, to: string): Promise<Analytics> {
  const { data, error } = await supabase().rpc('admin_analytics', {
    p_country: country,
    p_brand: (brand === 'all' ? null : brand) as string,
    p_from: from,
    p_to: to,
  });
  if (error) throw error;
  return data as unknown as Analytics;
}
export async function fetchToolCalls(run: Pick<AiRun, 'id' | 'created_at'>): Promise<ToolCall[]> {
  const t = new Date(run.created_at).getTime();
  const { data, error } = await supabase()
    .from('tool_calls')
    .select('*')
    .eq('ai_run_id', run.id)
    .gte('created_at', new Date(t - 600000).toISOString())
    .lte('created_at', new Date(t + 600000).toISOString())
    .order('created_at');
  if (error) throw error;
  return (data ?? []) as ToolCall[];
}

// ---------- Catalog ----------
export async function fetchShopifyConnections(country: string): Promise<CommerceConnection[]> {
  const { data, error } = await supabase().from('commerce_connections').select('*').eq('country', country).eq('kind', 'shopify').order('name');
  if (error) throw error;
  return (data ?? []) as CommerceConnection[];
}
export interface ProductCursor {
  title: string;
  id: string;
}
const PRODUCT_PAGE = 24;
export async function fetchProducts(conn: Pick<CommerceConnection, 'id' | 'country' | 'brand'>, q: string, onlyAvailable: boolean, cursor: ProductCursor | null): Promise<Page<CatalogProductWithVariants, ProductCursor>> {
  const sel = onlyAvailable
    ? '*, variants:catalog_variants!inner(id, sku, color_es, price_usd, compare_at_usd, available, low_stock, image_url)'
    : '*, variants:catalog_variants(id, sku, color_es, price_usd, compare_at_usd, available, low_stock, image_url)';
  let query = supabase().from('catalog_products').select(sel).eq('connection_id', conn.id);
  if (onlyAvailable) query = query.eq('variants.available', true);
  const term = q.trim();
  if (term) {
    // Text search goes through RPC `search` (search_tsv: model codes with/without dashes, SKU, accent-insensitive), ranked, one page.
    const r = await globalSearch(conn.country, term, 48, { types: ['products'], ...(conn.brand ? { brand: conn.brand } : {}) });
    const ids = r.products.map((p) => p.id);
    if (!ids.length) return { rows: [], next: null };
    const { data, error } = await query.in('id', ids);
    if (error) throw error;
    const order = new Map(ids.map((id, i) => [id, i]));
    const rows = ((data ?? []) as unknown as CatalogProductWithVariants[]).sort((x, y) => (order.get(x.id) ?? 0) - (order.get(y.id) ?? 0));
    return { rows, next: null };
  }
  if (cursor) {
    const t = cursor.title.replace(/"/g, '');
    query = query.or(`title.gt."${t}",and(title.eq."${t}",id.gt.${cursor.id})`);
  }
  const { data, error } = await query.order('title').order('id').limit(PRODUCT_PAGE);
  if (error) throw error;
  const rows = (data ?? []) as unknown as CatalogProductWithVariants[];
  const last = rows[rows.length - 1];
  return { rows, next: rows.length === PRODUCT_PAGE && last ? { title: last.title, id: last.id } : null };
}
export async function fetchProductsByRefs(country: string, refs: string[]): Promise<CatalogProductWithVariants[]> {
  if (!refs.length) return [];
  const list = refs.map((r) => `"${r.replace(/"/g, '')}"`).join(',');
  const { data, error } = await supabase()
    .from('catalog_products')
    .select('*, variants:catalog_variants(id, sku, color_es, price_usd, compare_at_usd, available, low_stock, image_url)')
    .eq('country', country)
    // conversations.products holds catalog titles (motor) or handles/GIDs; anything else (e.g. "Cashea") simply doesn't match.
    .or(`handle.in.(${list}),product_gid.in.(${list}),title.in.(${list})`)
    .eq('status', 'ACTIVE')
    .limit(6);
  if (error) throw error;
  return (data ?? []) as CatalogProductWithVariants[];
}
export async function resyncCatalog(connectionId: string): Promise<void> {
  const { error } = await supabase().functions.invoke('catalog-sync', { body: { connection_id: connectionId } });
  if (error) throw error;
}

// ---------- Team / round robin ----------
export async function fetchQueues(country: string): Promise<Queue[]> {
  const { data, error } = await supabase().from('queues').select('*').eq('country', country).eq('active', true).order('name');
  if (error) throw error;
  return (data ?? []) as Queue[];
}
export async function fetchNextEligible(queueId: string, n = 3): Promise<NextEligibleRow[]> {
  const { data, error } = await supabase().rpc('next_eligible', { p_queue_id: queueId, p_n: n });
  if (error) throw error;
  return (data ?? []) as NextEligibleRow[];
}
export interface TeamMember {
  profile: Profile;
  memberships: Membership[];
  presence: UserPresence | null;
  queues: QueueMember[];
  load: number;
}
/** Most simultaneous conversations the person may hold (highest cap among their memberships). */
export function capOf(m: TeamMember): number {
  return Math.max(0, ...m.memberships.map((x) => x.max_concurrent ?? 0));
}
/** Names of the queues the person is active in. */
export function queueNamesOf(m: TeamMember, queues: Pick<Queue, 'id' | 'name'>[]): string[] {
  return m.queues.filter((x) => x.active).map((x) => queues.find((q) => q.id === x.queue_id)?.name ?? '—');
}
/** Team of a country: memberships (country or global) + profiles + presence + queue membership + current load.
 *  includeInactive also brings people whose access was turned off (deactivated or cancelled invitation), for Usuarios. */
export async function fetchTeam(country: string, includeInactive = false): Promise<TeamMember[]> {
  const sb = supabase();
  let mq = sb.from('memberships').select('*').or(`country.eq.${country},country.is.null`);
  if (!includeInactive) mq = mq.eq('active', true);
  const ms = await mq;
  if (ms.error) throw ms.error;
  const memberships = (ms.data ?? []) as Membership[];
  const ids = [...new Set(memberships.map((m) => m.user_id))];
  if (!ids.length) return [];
  const [p, pr, qm, ld] = await Promise.all([
    sb.from('profiles').select('*').in('id', ids),
    sb.from('user_presence').select('*').in('user_id', ids),
    sb.from('queue_members').select('*').in('user_id', ids),
    sb.rpc('admin_team_load', { p_country: country }),
  ]);
  if (p.error) throw p.error;
  const loads = new Map<string, number>(((ld.data ?? []) as { user_id: string; open_count: number }[]).map((r) => [r.user_id, r.open_count]));
  return ((p.data ?? []) as Profile[])
    .map((profile) => ({
      profile,
      memberships: memberships.filter((m) => m.user_id === profile.id),
      presence: ((pr.data ?? []) as UserPresence[]).find((x) => x.user_id === profile.id) ?? null,
      queues: ((qm.data ?? []) as QueueMember[]).filter((x) => x.user_id === profile.id),
      load: loads.get(profile.id) ?? 0,
    }))
    .sort((a, b) => (a.profile.full_name ?? '').localeCompare(b.profile.full_name ?? ''));
}
export async function fetchAssignmentEvents(country: string, limit = 30, userId?: string | null): Promise<AssignmentEvent[]> {
  let q = supabase().from('assignment_events').select('*').eq('country', country);
  if (userId) q = q.eq('user_id', userId);
  const { data, error } = await q.order('created_at', { ascending: false }).limit(limit);
  if (error) throw error;
  return (data ?? []) as AssignmentEvent[];
}
export async function updateMembership(id: string, patch: Partial<Pick<Membership, 'role' | 'role_id' | 'max_concurrent' | 'active' | 'country' | 'brands' | 'verticals' | 'labels'>>): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- role_id/verticals/labels (0477) are newer than the generated types
  const { error } = await (supabase() as any).from('memberships').update(patch).eq('id', id);
  if (error) throw error;
}
export async function setQueueMember(queueId: string, userId: string, existing: QueueMember | undefined, active: boolean): Promise<void> {
  const sb = supabase();
  const r = existing
    ? await sb.from('queue_members').update({ active }).eq('id', existing.id)
    : await sb.from('queue_members').insert({ queue_id: queueId, user_id: userId, active });
  if (r.error) throw r.error;
}
export const ROLE_ORDER: Role[] = ['admin', 'supervisor', 'agent', 'campaigns'];

// ---------- Global search (RPC search → jsonb grouped, 0012) ----------
export async function globalSearch(country: string, q: string, limit = 10, filters: Record<string, unknown> = {}): Promise<SearchResult> {
  const { data, error } = await supabase().rpc('search', { p_q: q, p_filters: { country, ...filters }, p_limit: limit });
  if (error) throw error;
  const r = (data ?? {}) as Partial<SearchResult>;
  return { query: r.query ?? q, contacts: r.contacts ?? [], conversations: r.conversations ?? [], messages: r.messages ?? [], products: r.products ?? [], orders: r.orders ?? [] };
}

// ---------- Round-robin widget (0437) ----------
export interface RoundRobinRow {
  user_id: string;
  full_name: string | null;
  email: string | null;
  role: string;
  rr_active: boolean;
  queues_active: number;
  queues_total: number;
  online: boolean;
  last_seen_at: string | null;
  has_shifts: boolean;
  in_shift: boolean;
  absent: boolean;
  open_count: number;
  max_concurrent: number | null;
  last_assigned_at: string | null;
  eligible: boolean;
  next_pos: number | null;
  reason: string | null;
  /** 0541: live presence distinguishing manual away from offline. */
  presence_status?: 'online' | 'away' | 'away_offline' | 'offline';
  idle_out?: boolean;
  /** 0541: effective scope (null = all brands / verticals / channels). */
  brands?: string[] | null;
  verticals?: string[] | null;
  labels?: string[] | null;
  /** 0541: active queues covered by this person's brand/vertical scope. */
  queue_ids?: string[] | null;
  /** 0541: last_assigned_at per queue_id for exact per-queue round-robin order. */
  queue_last_assigned?: Record<string, string | null> | null;
}
/* eslint-disable @typescript-eslint/no-explicit-any */
export async function fetchRoundRobin(country: string): Promise<RoundRobinRow[]> {
  const { data, error } = await (supabase().rpc as any)('admin_round_robin', { p_country: country });
  if (error) throw error;
  return (data ?? []) as RoundRobinRow[];
}
export async function setRoundRobin(country: string, userId: string, active: boolean): Promise<void> {
  const { error } = await (supabase().rpc as any)('admin_set_round_robin', { p_country: country, p_user_id: userId, p_active: active });
  if (error) throw error;
}
/** 0585 (PEN-15800): an administrator connects (online) or disconnects (away) someone. Returns the stored status:
 *  connecting someone without Kenex open gives offline (they go online when they open it). */
export async function setPresenceOf(country: string, userId: string, status: 'online' | 'away'): Promise<'online' | 'away' | 'offline'> {
  const { data, error } = await (supabase().rpc as any)('admin_set_presence', { p_country: country, p_user_id: userId, p_status: status });
  if (error) throw error;
  return data as 'online' | 'away' | 'offline';
}
/** Hands out the conversations waiting without an advisor; returns how many were assigned. */
export async function assignQueued(country: string): Promise<number> {
  const { data, error } = await (supabase().rpc as any)('admin_assign_queued', { p_country: country });
  if (error) throw error;
  return Number(data ?? 0);
}
/** Per queue (0468): conversations waiting without an advisor, since when, and who gets the next ones in that queue. */
export interface RoundRobinQueue {
  queue_id: string | null;
  name: string;
  brand: string | null;
  vertical: string | null;
  waiting: number;
  oldest_wait_at: string | null;
  members: number;
  members_online: number;
  eligible: number;
  next_names: string[] | null;
  free_slots: number;
  member_ids: string[] | null;
  /** Online members whose brand/funnel scope does not cover this queue (0527): they never get its conversations. */
  members_out_of_scope: number;
  /** 0541: waiting conversations grouped by channel/label key (or 'sin'). */
  waiting_labels?: Record<string, number> | null;
}
export async function fetchRoundRobinQueues(country: string): Promise<RoundRobinQueue[]> {
  const { data, error } = await (supabase().rpc as any)('admin_round_robin_queues', { p_country: country });
  if (error) throw error;
  return (data ?? []) as RoundRobinQueue[];
}
/* eslint-enable @typescript-eslint/no-explicit-any */
/** Same set that «Repartir pendientes» hands out (test conversations excluded). */
export async function countUnassigned(country: string): Promise<number> {
  const { count, error } = await supabase()
    .from('conversations')
    .select('id', { count: 'exact', head: true })
    .eq('country', country)
    .eq('handled_by', 'human')
    .is('assignee_user_id', null)
    .not('labels', 'cs', '{test}')
    .in('status', ['open', 'pending']);
  if (error) throw error;
  return count ?? 0;
}

/** Team minutes editable from Equipo (0463): inactivity release and the «asesor sin responder» pop-up. */
export async function setTeamMinutes(key: 'advisor_inactive_release_minutes' | 'advisor_idle_minutes', minutes: number): Promise<void> {
  const { error } = await supabase().rpc('admin_team_settings_set' as never, { p_key: key, p_minutes: minutes } as never);
  if (error) throw error;
}
export type IdleMark = { id: string; country: string; since: string; minutes: number; released: number; in_queues?: boolean } | null;
/** The signed-in user's inactivity mark (0463): out of the round robin until they write or come back. */
export async function fetchMyIdleMark(): Promise<IdleMark> {
  const { data, error } = await supabase().rpc('my_idle_mark' as never);
  if (error) throw error;
  return (data ?? null) as unknown as IdleMark;
}
export async function clearIdleMark(userId?: string): Promise<void> {
  const { error } = await supabase().rpc('idle_mark_clear' as never, (userId ? { p_user_id: userId } : {}) as never);
  if (error) throw error;
}

/** «Reasignar sus conversaciones» (0466): saca a la persona del reparto y devuelve sus abiertas al round robin. */
export async function releaseUser(country: string, userId: string): Promise<{ liberadas: number; asignadas: number; en_cola: number }> {
  const { data, error } = await supabase().rpc('admin_release_user' as never, { p_country: country, p_user_id: userId } as never);
  if (error) throw error;
  return data as unknown as { liberadas: number; asignadas: number; en_cola: number };
}

// ---------- Alert / SLA times (Configuración → Alertas y SLA, 0497) ----------
export interface AlertSettings {
  watchdog_enabled: boolean;
  watchdog_minutes: number;
  advisor_idle_minutes: number;
  advisor_inactive_release_minutes: number;
  /** 0530: «Posponer» options of the country (null = not configured) */
  followup: FollowupOptions | null;
  default_sla: number;
  queues: { id: string; name: string; brand: string | null; sla_first_reply_min: number | null }[];
}
export async function fetchAlertSettings(country: string): Promise<AlertSettings> {
  const { data, error } = await supabase().rpc('admin_alert_settings' as never, { p_country: country } as never);
  if (error) throw error;
  return data as unknown as AlertSettings;
}
export async function saveAlertSettings(
  country: string,
  values: Partial<Omit<AlertSettings, 'queues' | 'default_sla'>> & { queues?: { id: string; sla_first_reply_min: number | null }[] },
): Promise<void> {
  const { error } = await supabase().rpc('admin_alert_settings_set' as never, { p_country: country, p_values: values } as never);
  if (error) throw error;
}

/** 0508: per advisor, open conversations split by alert (customer waiting past the queue SLA), sales channel and funnel. */
export interface LoadCell {
  n: number;
  alerta: number;
}
export interface TeamBreakdown {
  total: number;
  alerta: number;
  espera: number;
  al_dia: number;
  canal: Record<string, LoadCell>;
  embudo: Record<string, LoadCell>;
}
export async function fetchTeamBreakdown(country: string): Promise<Record<string, TeamBreakdown>> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- function newer than database.types.ts
  const { data, error } = await (supabase().rpc as any)('admin_team_breakdown', { p_country: country });
  if (error) throw error;
  return (data ?? {}) as Record<string, TeamBreakdown>;
}

/** 0522: automatic load rebalance every 30 min (who has more than `high` gives unanswered chats to who has fewer than `low`). */
export type Rebalance = { enabled: boolean; low: number; high: number; fill: number };
export async function setRebalance(r: Rebalance): Promise<void> {
  const { error } = await supabase().rpc('admin_rebalance_set' as never, { p_enabled: r.enabled, p_low: r.low, p_high: r.high, p_fill: r.fill } as never);
  if (error) throw error;
}
export type RebalancePreview = { moved: number; pairs: { from: string; to: string; n: number }[] };
export async function fetchRebalancePreview(): Promise<RebalancePreview> {
  const { data, error } = await supabase().rpc('admin_rebalance_preview' as never);
  if (error) throw error;
  return data as unknown as RebalancePreview;
}
