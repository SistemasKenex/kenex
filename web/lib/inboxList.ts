// Pure rules of the Inbox conversation list: which rows belong to the current filters and how live updates, extra
// pages and periodic re-reads change the rows on screen. Kept free of React and Supabase so they can be unit tested.
import { awaitingAdvisor } from './labels';
import type { InboxFilters } from './data/conversations';
import type { ConversationListItem, ConversationStatus } from './types';

export const ACTIVE_STATUSES: ConversationStatus[] = ['open', 'pending'];

export function matchesInboxFilters(c: ConversationListItem, f: InboxFilters): boolean {
  if (c.country !== f.country) return false;
  if (f.brand !== 'all' && c.brand !== f.brand) return false;
  if (f.status === 'active' && !ACTIVE_STATUSES.includes(c.status)) return false;
  if (f.status !== 'active' && f.status !== 'any' && c.status !== f.status) return false;
  if (f.channel && c.channel_kind !== f.channel) return false;
  if (f.vertical && c.vertical !== f.vertical) return false;
  if (f.label && !(c.labels ?? []).includes(f.label)) return false;
  if (f.stageId && c.stage_id !== f.stageId) return false;
  if (f.ids && !f.ids.includes(c.id)) return false;
  if (f.assignee && c.assignee_user_id !== f.assignee) return false;
  if (f.tab === 'mine' && c.assignee_user_id !== f.userId) return false;
  if (f.tab === 'unassigned' && (c.assignee_user_id || c.handled_by !== 'human')) return false;
  if (f.tab === 'ai' && c.handled_by !== 'ai') return false;
  if (f.tab === 'waiting' && !awaitingAdvisor(c)) return false;
  if (f.tab === 'todo' && (c.assignee_user_id !== f.userId || !awaitingAdvisor(c))) return false;
  if (f.tab === 'replied' && (c.assignee_user_id !== f.userId || awaitingAdvisor(c))) return false;
  return true;
}

export const byRecent = (a: ConversationListItem, b: ConversationListItem) =>
  (b.last_message_at ?? '').localeCompare(a.last_message_at ?? '') || b.id.localeCompare(a.id);

/** A read that started before a newer one can land after it (slow fetch, realtime vs re-read): never go back in time. */
export function isOlderRow(next: Partial<ConversationListItem>, current: Partial<ConversationListItem>): boolean {
  return Boolean(next.updated_at && current.updated_at && next.updated_at < current.updated_at);
}

/** Apply one fresh copy of a conversation (realtime or a re-read) to the list: update it, add it, or drop it when it no
 *  longer belongs to the filters on screen. */
export function mergeInboxRow(items: ConversationListItem[], row: ConversationListItem, f: InboxFilters): ConversationListItem[] {
  const i = items.findIndex((x) => x.id === row.id);
  if (i >= 0 && isOlderRow(row, items[i])) return items;
  const merged = i >= 0 ? { ...items[i], ...row, contact: row.contact ?? items[i].contact } : { ...row, contact: row.contact ?? null };
  const next = items.filter((x) => x.id !== row.id);
  return matchesInboxFilters(merged, f) ? [...next, merged].sort(byRecent) : next;
}

/** Next keyset page: a row already on screen (added live while the page was loading) is not listed twice. */
export function appendById<T>(items: T[], rows: T[]): T[] {
  const id = (r: T): unknown => (r as { id?: unknown } | null)?.id;
  const seen = new Set<unknown>(items.map(id).filter((x) => x !== undefined));
  return [...items, ...rows.filter((r) => id(r) === undefined || !seen.has(id(r)))];
}

/** Periodic re-read of the rows on screen (missed realtime events: laptop asleep, dropped connection). `checked` are the
 *  ids that were re-read and `fresh` what the database returned for them (a missing id is no longer visible). */
export function reconcileInboxRows(
  items: ConversationListItem[],
  checked: string[],
  fresh: Map<string, Partial<ConversationListItem>>,
  f: InboxFilters,
): { items: ConversationListItem[]; invisible: Set<string>; changed: boolean } {
  const ids = new Set(checked);
  const invisible = new Set<string>();
  let changed = false;
  const next: ConversationListItem[] = [];
  for (const x of items) {
    if (!ids.has(x.id)) {
      next.push(x);
      continue;
    }
    const r = fresh.get(x.id);
    if (!r) {
      invisible.add(x.id);
      changed = true;
      continue;
    }
    const merged = isOlderRow(r, x) ? x : { ...x, ...r, contact: x.contact };
    if (merged !== x && (merged.updated_at !== x.updated_at || merged.assignee_user_id !== x.assignee_user_id || merged.last_message_at !== x.last_message_at)) changed = true;
    if (!matchesInboxFilters(merged, f)) {
      changed = true;
      continue;
    }
    next.push(merged);
  }
  return { items: changed ? next.sort(byRecent) : items, invisible, changed };
}
