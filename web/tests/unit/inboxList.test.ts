// PEN-15792: with «Asesor» picked the list showed other advisors' chats, and a row said one advisor while the open chat
// said another. Cause: realtime changes missed while the connection was down (laptop asleep) were never re-read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendById, matchesInboxFilters, mergeInboxRow, reconcileInboxRows } from '../../lib/inboxList';
import type { InboxFilters } from '../../lib/data/conversations';
import type { ConversationListItem } from '../../lib/types';

const GIAN = 'gian';
const SOFIA = 'sofia';
const ELILLIS = 'elillis';
const f = (over: Partial<InboxFilters> = {}): InboxFilters => ({
  country: 'VE', brand: 'all', tab: 'all', status: 'active', channel: null, vertical: null, stageId: null, label: null, ids: null, assignee: null, userId: 'me', ...over,
});
const recheck = (c: ConversationListItem): Partial<ConversationListItem> => {
  const { contact: _omit, ...rest } = c;
  void _omit;
  return rest;
};
const conv = (id: string, over: Partial<ConversationListItem> = {}) =>
  ({
    id, country: 'VE', brand: 'cubitt', status: 'open', channel_kind: 'whatsapp', handled_by: 'human', assignee_user_id: GIAN,
    last_message_at: '2026-12-16T17:00:00Z', updated_at: '2026-12-16T17:00:00Z', labels: [], contact: { id: 'k' + id, name: 'A.', phone_e164: null }, ...over,
  }) as ConversationListItem;

test('the «Asesor» filter keeps only that advisor’s conversations', () => {
  assert.equal(matchesInboxFilters(conv('a'), f({ assignee: GIAN })), true);
  assert.equal(matchesInboxFilters(conv('a', { assignee_user_id: SOFIA }), f({ assignee: GIAN })), false);
  assert.equal(matchesInboxFilters(conv('a', { assignee_user_id: SOFIA }), f()), true);
});

test('re-reading the rows on screen drops a chat reassigned to someone else while the connection was down', () => {
  const items = [conv('a'), conv('b', { last_message_at: '2026-12-16T16:00:00Z' })];
  const fresh = new Map<string, Partial<ConversationListItem>>([
    ['a', recheck(conv('a', { assignee_user_id: ELILLIS, updated_at: '2026-12-16T18:00:00Z' }))],
    ['b', conv('b', { last_message_at: '2026-12-16T16:00:00Z' })],
  ]);
  const r = reconcileInboxRows(items, ['a', 'b'], fresh, f({ assignee: GIAN }));
  assert.deepEqual(r.items.map((x) => x.id), ['b']);
  assert.equal(r.changed, true);
  assert.equal(r.invisible.size, 0);
});

test('re-reading updates the advisor and last message shown in the row, keeping its contact', () => {
  const items = [conv('a', { assignee_user_id: SOFIA, last_message_at: '2026-12-16T17:25:00Z' })];
  const fresh = new Map<string, Partial<ConversationListItem>>([['a', recheck(conv('a', { assignee_user_id: ELILLIS, last_message_at: '2026-12-16T17:59:00Z', updated_at: '2026-12-16T18:00:00Z' }))]]);
  const r = reconcileInboxRows(items, ['a'], fresh, f());
  assert.equal(r.items[0].assignee_user_id, ELILLIS);
  assert.equal(r.items[0].last_message_at, '2026-12-16T17:59:00Z');
  assert.equal(r.items[0].contact?.name, 'A.');
});

test('a row that can no longer be read leaves the list and is reported', () => {
  const r = reconcileInboxRows([conv('a'), conv('b')], ['a', 'b'], new Map([['b', conv('b')]]), f());
  assert.deepEqual(r.items.map((x) => x.id), ['b']);
  assert.deepEqual([...r.invisible], ['a']);
});

test('nothing changes when the rows on screen are already current', () => {
  const items = [conv('a')];
  const r = reconcileInboxRows(items, ['a'], new Map([['a', conv('a')]]), f({ assignee: GIAN }));
  assert.equal(r.changed, false);
  assert.equal(r.items, items);
});

test('a late, older copy of a conversation never overwrites a newer one', () => {
  const items = [conv('a', { assignee_user_id: ELILLIS, updated_at: '2026-12-16T18:00:00Z' })];
  const late = conv('a', { assignee_user_id: SOFIA, updated_at: '2026-12-16T17:54:00Z' });
  assert.equal(mergeInboxRow(items, late, f())[0].assignee_user_id, ELILLIS);
  const r = reconcileInboxRows(items, ['a'], new Map([['a', late]]), f());
  assert.equal(r.items[0].assignee_user_id, ELILLIS);
});

test('a live change adds, updates or removes the row according to the filters on screen (previous behavior)', () => {
  const g = f({ assignee: GIAN });
  assert.deepEqual(mergeInboxRow([], conv('a', { assignee_user_id: SOFIA }), g), []);
  assert.deepEqual(mergeInboxRow([], conv('a'), g).map((x) => x.id), ['a']);
  const moved = mergeInboxRow([conv('a')], conv('a', { assignee_user_id: SOFIA, updated_at: '2026-12-16T18:00:00Z', contact: null }), g);
  assert.deepEqual(moved, []);
  const kept = mergeInboxRow([conv('a')], conv('a', { last_message_at: '2026-12-16T18:00:00Z', updated_at: '2026-12-16T18:00:00Z', contact: null }), g);
  assert.equal(kept[0].contact?.name, 'A.');
});

test('loading the next page does not list a conversation twice', () => {
  assert.deepEqual(appendById([conv('a'), conv('b')], [conv('b'), conv('c')]).map((x) => x.id), ['a', 'b', 'c']);
});
