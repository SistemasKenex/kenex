'use client';
import { useSearchParams } from 'next/navigation';
import { ConvLabels, useLabelDefs } from '../LabelChip';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../Icon';
import { Avatar, BrandTag, Chan, Empty, ErrorState, LoadMore, SkeletonRows } from '../ui';
import { AssigneeChip } from '../AssigneeChip';
import { GOTO_CASE_EVENT, Thread } from './Thread';
import { SidePanel } from './SidePanel';
import { DeleteLeadsDialog, type LeadToDelete } from './DeleteLeadsDialog';
import { NewLeadModal } from './NewLead';
import { BulkCloseModal, BulkReassignModal } from './BulkReassign';
import { useSession } from '@/lib/session';
import { useListPanelPref, useSidePanelPref } from '@/lib/sidePanelPref';
import { useAsync, useDebounced, useKeyset, useMediaQuery, useNow } from '@/lib/hooks';
import { useMessageBroadcast, useRealtime } from '@/lib/realtime';
import { supabase } from '@/lib/supabase/client';
import { fetchAdvisors, useNames } from '@/lib/data/profiles';
import {
  fetchConversation,
  fetchConversations,
  fetchInboxCounts,
  type ConvCursor,
  type InboxFilters,
  type InboxTab,
  type StatusFilter,
} from '@/lib/data/conversations';
import { fetchStages, type StageWithPipeline } from '@/lib/data/stages';
import { globalSearch } from '@/lib/data/admin';
import { fmt, minutesSince, shortTime, waitTxt } from '@/lib/format';
import { CHANNEL_LABEL, VERTICAL_CLASS, VERTICAL_LABEL, aiCovering, awaitingAdvisor, contactLabel, conversationPreview, intentLabel } from '@/lib/labels';
import { CHANNEL_KINDS, VERTICALS, type ChannelKind, type ConversationListItem, type Vertical } from '@/lib/types';
import { byRecent, isOlderRow, matchesInboxFilters as matches, mergeInboxRow, reconcileInboxRows } from '@/lib/inboxList';

// What the list shows and filters on (no summary/contact: the row keeps them); `updated_at` orders concurrent copies.
const RECHECK_COLUMNS =
  'id, country, brand, status, channel_kind, vertical, labels, stage_id, assignee_user_id, handled_by, ai_paused, human_replied_at, intent, last_message_at, last_message_preview, last_message_author_type, last_message_kind, last_message_direction, last_inbound_at, updated_at';

function StageChip({ conv, stages }: { conv: ConversationListItem; stages: StageWithPipeline[] }) {
  if (!conv.vertical || !conv.stage_id) return null;
  const vs = stages.filter((s) => s.pipeline.vertical === conv.vertical && s.kind !== 'lost').sort((a, b) => a.position - b.position);
  const cur = stages.find((s) => s.id === conv.stage_id);
  if (!cur) return null;
  const idx = cur.kind === 'lost' ? vs.length : vs.findIndex((s) => s.id === cur.id);
  return (
    <span className={`stg ${VERTICAL_CLASS[conv.vertical]} ${cur.kind === 'lost' ? 'lost' : ''}`} title={`${VERTICAL_LABEL[conv.vertical]} · ${cur.name}`}>
      <span className="dots" aria-hidden="true">
        {vs.map((s, i) => (
          <i key={s.id} className={i <= idx ? 'on' : ''} />
        ))}
      </span>
      {cur.name}
    </span>
  );
}

export function InboxView() {
  const s = useSession();
  const [sideOpen, toggleSide] = useSidePanelPref(s.userId);
  // Conversation list collapsible from 768 px up, for more room in the chat on small screens (Gabriel, 6-dic).
  const [listOpen, toggleList] = useListPanelPref(s.userId);
  const params = useSearchParams();
  const now = useNow(30000);
  const [tab, setTab] = useState<InboxTab>('all');
  const [status, setStatusF] = useState<StatusFilter>('active');
  const [channel, setChannel] = useState<ChannelKind | null>(null);
  const [vertical, setVertical] = useState<Vertical | null>(null);
  const [label, setLabel] = useState<string | null>(null);
  const { byKey: labelByKey } = useLabelDefs();
  const [stageId, setStageId] = useState<string | null>(null);
  // «Asesor» (supervisors and admins): only one advisor's conversations. Mías / Sin asignar / IA are the tabs.
  const [assignee, setAssignee] = useState<string | null>(null);
  const [q, setQ] = useState(params.get('q') ?? '');
  const dq = useDebounced(q.trim(), 350);
  const [sel, setSel] = useState<string | null>(params.get('c'));
  const [selConv, setSelConv] = useState<ConversationListItem | null>(null);
  // deep link to a conversation this person cannot see (other brand, funnel or label) or that no longer exists
  const [selDenied, setSelDenied] = useState<string | null>(null);
  // Select several conversations to delete their whole leads (admin, 0436)
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [toDelete, setToDelete] = useState<LeadToDelete[] | null>(null);
  const [newLead, setNewLead] = useState(false);
  const [bulkAssign, setBulkAssign] = useState(false);
  const [bulkClose, setBulkClose] = useState(false);
  // 9-dic: advisors also select (reassign their own, close); supervisors reassign any
  const canAssignAll = s.can('conversaciones', 'assign');
  const canBulk = canAssignAll || s.can('conversaciones', 'edit');
  // Phones (≤767 px): master-detail, the list or the thread fills the screen. Tablets and phones (≤1024 px): the contact
  // card is a slide-over sheet opened from the thread header instead of a third column (Gabriel, 6-dic).
  const compact = useMediaQuery('(max-width: 1024px)');
  const [mOpen, setMOpen] = useState(() => !!params.get('c'));
  const [sheet, setSheet] = useState(false);
  const sideVisible = compact ? sheet : sideOpen;
  const phone = useMediaQuery('(max-width: 767px)');
  const listHidden = !listOpen && !phone;

  // PEN-15621: Escape exits multi-select mode when no bulk modal is open
  useEffect(() => {
    if (!picking || bulkAssign || bulkClose || toDelete) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPicking(false);
        setPicked(new Set());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [picking, bulkAssign, bulkClose, toDelete]);

  // Advisors open on «Mías» (9-dic)
  const isAdvisor = s.status === 'ready' && !s.canSupervise;
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- default tab once the role is known
    if (isAdvisor) setTab((t) => (t === 'all' && !params.get('stage') ? 'mine' : t));
  }, [isAdvisor, params]);

  // Deep links (?c=, ?stage=) from ⌘K or Etapas.
  useEffect(() => {
    const c = params.get('c');
    const st = params.get('stage');
    const v = params.get('vertical') as Vertical | null;
    if (c) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- sync state from the URL
      setSel(c);
      setMOpen(true);
    }
    if (st) {
      setStageId(st);
      setStatusF('any'); // the stage is the state: a closed stage shows its closed conversations
      setTab('all');
    }
    if (v && VERTICALS.includes(v)) setVertical(v);
    if (params.get('q')) setQ(params.get('q') ?? '');
  }, [params]);

  const stages = useAsync(() => fetchStages(s.country), [s.country], []);
  const stageList = useMemo(() => stages.data ?? [], [stages.data]);

  // Text search → ids through RPC `search` (no ILIKE over growing tables).
  const searchIds = useAsync(
    async () => {
      const r = await globalSearch(s.country, dq, 50, { types: ['contacts', 'conversations', 'messages'] });
      return [...new Set([...r.conversations.map((c) => c.id), ...r.messages.map((m) => m.conversation_id)])];
    },
    [dq, s.country],
    [],
    dq.length >= 2,
  );

  const filters: InboxFilters = useMemo(
    () => ({
      country: s.country,
      brand: s.brand,
      tab,
      status,
      channel,
      vertical,
      stageId,
      label,
      ids: dq.length >= 2 ? (searchIds.data ?? []) : null,
      assignee: s.canSupervise ? assignee : null,
      userId: s.userId,
    }),
    [s.country, s.brand, tab, status, channel, vertical, stageId, label, dq, searchIds.data, s.userId, s.canSupervise, assignee],
  );
  const ready = s.status === 'ready' || s.status === 'preview';
  const searching = dq.length >= 2 && searchIds.loading;
  const list = useKeyset<ConversationListItem, ConvCursor>((cur) => fetchConversations(filters, cur), [JSON.stringify(filters)], ready && !searching);
  const counts = useAsync(
    () => fetchInboxCounts({ country: s.country, brand: s.brand, channel, vertical, stageId, label, assignee: filters.assignee, userId: s.userId }),
    [s.country, s.brand, channel, vertical, stageId, label, filters.assignee, s.userId],
    { mine: 0, unassigned: 0, ai: 0, waiting: 0, all: 0, todo: 0 },
    ready,
  );
  const names = useNames(list.items.map((c) => c.assignee_user_id), s.country);
  // only people of the brand on screen (or of the viewer's brands when «both») (Gabriel, 9-dic)
  const advBrands = s.brand !== 'all' ? [s.brand] : (s.allowedBrands ?? null);
  const advisors = useAsync(() => fetchAdvisors(s.country, advBrands), [s.country, advBrands?.join(',')], [], s.status === 'ready' && s.canSupervise);
  // Counters reload at most every 3 s even under a burst of realtime events.
  const countsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reloadCounts = () => {
    if (countsTimer.current) return;
    countsTimer.current = setTimeout(() => {
      countsTimer.current = null;
      counts.reload();
    }, 3000);
  };

  // Selected conversation: from the list, or fetched (deep link outside current filters).
  const fromList = list.items.find((c) => c.id === sel) ?? null;
  useEffect(() => {
    if (!sel || fromList || s.status !== 'ready') return;
    let live = true;
    fetchConversation(sel)
      .then((c) => {
        if (!live) return;
        setSelConv(c);
        setSelDenied(c ? null : sel);
      })
      .catch(() => live && setSelConv(null));
    return () => {
      live = false;
    };
  }, [sel, fromList, s.status]);
  // Keep the open thread mounted while the list reloads (filters, tabs, URL sync): mirror the list row into selConv.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sticky copy of the selected row
    if (fromList) setSelConv(fromList);
  }, [fromList]);
  const selected = fromList ?? (selConv?.id === sel ? selConv : null);

  // Auto-select the first conversation.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- default selection once the list arrives
    if (!sel && list.items.length) setSel(list.items[0].id);
  }, [sel, list.items]);

  // Async callers (timers, fetches, realtime) always read the filters on screen now, not the ones of the render that
  // scheduled them (PEN-15792).
  const filtersRef = useRef(filters);
  useEffect(() => {
    filtersRef.current = filters;
  }, [filters]);
  const mergeRow = (row: ConversationListItem) => {
    list.setItems((items) => mergeInboxRow(items, row, filtersRef.current));
    setSelConv((c) => (c && c.id === row.id ? { ...c, ...row, contact: row.contact ?? c.contact } : c));
    reloadCounts();
  };

  // The list stays where the advisor left it when rows move (their own reply sends the chat to the top, realtime
  // adds or removes rows): the first visible row other than the open one keeps its place (Kenex, PEN-15663). At the
  // very top nothing is pinned, so new chats show up.
  const convsRef = useRef<HTMLDivElement>(null);
  const listAnchor = useRef<{ id: string; top: number } | null>(null);
  const captureListAnchor = () => {
    const box = convsRef.current;
    listAnchor.current = null;
    if (!box || box.scrollTop <= 0) return;
    const boxTop = box.getBoundingClientRect().top;
    for (const row of box.querySelectorAll<HTMLElement>('[data-conv]')) {
      const r = row.getBoundingClientRect();
      if (row.dataset.conv === sel || r.bottom <= boxTop) continue;
      listAnchor.current = { id: row.dataset.conv!, top: r.top - boxTop };
      return;
    }
  };
  useLayoutEffect(() => {
    const box = convsRef.current;
    const a = listAnchor.current;
    if (box && a) {
      const row = box.querySelector<HTMLElement>(`[data-conv="${a.id}"]`);
      if (row) box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top - a.top;
    }
    captureListAnchor();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-pin only when the rows change
  }, [list.items]);

  const itemsRef = useRef(list.items);
  useEffect(() => {
    itemsRef.current = list.items;
  }, [list.items]);

  const lastRtAt = useRef(new Map<string, number>());
  const staleWhileHidden = useRef(false);
  const refetchTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const scheduleRowFetch = (convId: string, delayMs: number) => {
    const timers = refetchTimers.current;
    const prev = timers.get(convId);
    if (prev) clearTimeout(prev);
    timers.set(
      convId,
      setTimeout(() => {
        timers.delete(convId);
        if (document.hidden) {
          staleWhileHidden.current = true;
          return;
        }
        fetchConversation(convId)
          .then((row) => row && mergeRow(row))
          .catch(() => undefined);
      }, delayMs),
    );
  };
  useEffect(() => {
    const timers = refetchTimers.current;
    return () => {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    };
  }, []);

  // Realtime on conversations of this country (status, assignment, stage, preview).
  const rt = useRealtime<ConversationListItem & Record<string, unknown>>(
    `conv-${s.country}`,
    [{ table: 'conversations', filter: `country=eq.${s.country}` }],
    (p) => {
      if (p.eventType === 'DELETE') return;
      const row = p.new as ConversationListItem;
      lastRtAt.current.set(row.id, Date.now());
      const prevTimer = refetchTimers.current.get(row.id);
      if (prevTimer) {
        clearTimeout(prevTimer);
        refetchTimers.current.delete(row.id);
      }
      const existing = itemsRef.current.find((x) => x.id === row.id);
      mergeRow(row);
      // Postgres Changes omits joined contact: only fetch contact once when a brand-new row matches the current view.
      if (!existing && row.contact_id && matches(row, filtersRef.current)) scheduleRowFetch(row.id, 300);
    },
    s.status === 'ready',
  );

  // Message broadcast for the list (0020): supervisor/admin → inbox:<country>; agent → user:<me> + queue:<each queue>.
  const myQueues = useAsync(
    async () => {
      const { data, error } = await supabase().from('queue_members').select('queue_id, queue:queues!inner(country)').eq('user_id', s.userId!).eq('active', true).eq('queue.country', s.country);
      if (error) throw error;
      return (data ?? []).map((r) => r.queue_id as string);
    },
    [s.userId, s.country],
    [],
    s.status === 'ready' && !s.canSupervise && Boolean(s.userId),
  );
  const listTopics = s.canSupervise ? [`inbox:${s.country}`] : s.userId ? [`user:${s.userId}`, ...(myQueues.data ?? []).map((q) => `queue:${q}`)] : [];
  const rtList = useMessageBroadcast(
    listTopics,
    (m) => {
      // 0539: avoid refetch storm (157k+ redundant calls). Regular messages already arrive via `useRealtime` on
      // `conversations` within ~200 ms; wait 1.5 s and only fall back to fetchConversation when Realtime didn't update it
      // (e.g. internal notes or missed event), and skip while tab is hidden.
      if (document.hidden) {
        staleWhileHidden.current = true;
        return;
      }
      const seenAt = lastRtAt.current.get(m.conversation_id) ?? 0;
      if (Date.now() - seenAt < 3000) return;
      scheduleRowFetch(m.conversation_id, 1500);
    },
    s.status === 'ready' && (s.canSupervise || myQueues.data !== null),
  );
  const live = rt === 'live' && (rtList === 'live' || !listTopics.length);
  const rtErr = rt === 'error' || rtList === 'error';

  // Every 30 s re-read the rows on screen: update what changed and drop the ones that left this view or are no longer
  // visible. Advisors (Gabriel, 9-dic): a conversation a supervisor took away never sends them its UPDATE (RLS).
  // Everyone (PEN-15792): realtime does not replay changes missed while the connection was down (laptop asleep, network
  // drop), so without this the «Asesor» filter showed other advisors' chats and rows kept an old advisor.
  useEffect(() => {
    if (s.status !== 'ready') return;
    const t = setInterval(async () => {
      if (document.hidden) return;
      const ids = itemsRef.current.slice(0, 200).map((x) => x.id);
      if (!ids.length) return;
      const { data, error } = await supabase().from('conversations').select(RECHECK_COLUMNS).in('id', ids);
      if (error || !data) return;
      const fresh = new Map((data as unknown as Partial<ConversationListItem>[]).map((r) => [r.id as string, r]));
      const { invisible, changed } = reconcileInboxRows(itemsRef.current, ids, fresh, filtersRef.current);
      if (changed) list.setItems((items) => reconcileInboxRows(items, ids, fresh, filtersRef.current).items);
      setSelConv((c) => {
        const r = c ? fresh.get(c.id) : undefined;
        return c && r && r.updated_at !== c.updated_at && !isOlderRow(r, c) ? { ...c, ...r, contact: c.contact } : c;
      });
      if (invisible.size) {
        setSel((cur) => (cur && invisible.has(cur) ? null : cur));
        setSelConv((c) => (c && invisible.has(c.id) ? null : c));
      }
      if (changed) counts.reload();
    }, 30000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- list/counts are stable handles; filtersRef has the view
  }, [s.status]);

  // Back from sleep, offline or a long time in another tab: realtime missed whatever happened meanwhile, so read the
  // list and the counters again (PEN-15792).
  const hiddenAt = useRef<number | null>(null);
  const wasLive = useRef(false);
  const everLive = useRef(false);
  const resync = () => {
    list.reload();
    counts.reload();
  };
  useEffect(() => {
    const onVis = () => {
      if (document.hidden) {
        hiddenAt.current = Date.now();
        return;
      }
      // a list update skipped while hidden, or a long absence (realtime may have dropped meanwhile)
      const away = hiddenAt.current ? Date.now() - hiddenAt.current : 0;
      hiddenAt.current = null;
      if (staleWhileHidden.current || away > 60000) {
        staleWhileHidden.current = false;
        resync();
      }
    };
    window.addEventListener('online', resync);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('online', resync);
      document.removeEventListener('visibilitychange', onVis);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- list/counts handles are stable
  }, []);
  useEffect(() => {
    // live again after a drop (not the first subscription): catch up
    if (live && !wasLive.current) {
      if (everLive.current) resync();
      everLive.current = true;
    }
    wasLive.current = live;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on connection changes
  }, [live]);

  const selectConv = (id: string) => {
    setSel(id);
    // the row may be older than the open chat: refresh it so the list and the thread show the same advisor (PEN-15792)
    fetchConversation(id)
      .then((row) => row && mergeRow(row))
      .catch(() => undefined);
    setMOpen(true);
    setSheet(false);
    const u = new URL(window.location.href);
    u.searchParams.set('c', id);
    window.history.replaceState(null, '', u.toString());
  };
  const backToList = () => {
    setMOpen(false);
    setSheet(false);
    const u = new URL(window.location.href);
    u.searchParams.delete('c');
    window.history.replaceState(null, '', u.toString());
  };
  useEffect(() => {
    if (!sheet) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setSheet(false);
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [sheet]);
  // jumping to a case from the contact sheet (phone/tablet) closes the sheet so the thread shows
  useEffect(() => {
    const close = () => setSheet(false);
    window.addEventListener(GOTO_CASE_EVENT, close);
    return () => window.removeEventListener(GOTO_CASE_EVENT, close);
  }, []);
  const patchSelected = (patch: Partial<ConversationListItem>) => {
    if (!selected) return;
    // Gabriel, 9-dic: after passing it to someone else (or to the other brand) it leaves this view right away. Realtime
    // cannot do it: once reassigned, RLS no longer sends this person the row's changes.
    const after = { ...selected, ...patch };
    if (after.assignee_user_id !== s.userId && (selected.assignee_user_id === s.userId || after.brand !== selected.brand) && !matches(after, filters)) {
      list.setItems((items) => items.filter((x) => x.id !== selected.id));
      setSel(null);
      setSelConv(null);
      const u = new URL(window.location.href);
      u.searchParams.delete('c');
      window.history.replaceState(null, '', u.toString());
      counts.reload();
      return;
    }
    list.setItems((items) => {
      const next = items.map((x) => (x.id === selected.id ? { ...x, ...patch } : x));
      return patch.last_message_at ? next.sort(byRecent) : next;
    });
    setSelConv((c) => (c && c.id === selected.id ? { ...c, ...patch } : c));
    counts.reload();
  };

  // Advisors (Gabriel, 9-dic): «Mías», «Por responder» and «Sin asignar» (their queue). «IA» and «Esperan asesor» are for
  // supervisors and admins; for an advisor «Esperan asesor» is the same as «Mías».
  const advisorView = s.status === 'ready' && !s.canSupervise;
  const tabs: [InboxTab, string, number][] = advisorView
    ? [
        ['mine', 'Mías', counts.data?.mine ?? 0],
        // Gabriel, 9-dic: mine still waiting for the advisor's answer
        ['todo', 'Por responder', counts.data?.todo ?? 0],
        ['unassigned', 'Sin asignar', counts.data?.unassigned ?? 0],
      ]
    : [
        ['mine', 'Mías', counts.data?.mine ?? 0],
        ['unassigned', 'Sin asignar', counts.data?.unassigned ?? 0],
        ['ai', 'IA', counts.data?.ai ?? 0],
        ['waiting', 'Esperan asesor', counts.data?.waiting ?? 0],
      ];
  // Funnel first, then its stages (Gabriel, 8-dic). The stage is the conversation's state: open stages = active,
  // closed stages (won, lost, closed) = resolved, so there is no separate «Estado» filter.
  const vStages = vertical ? stageList.filter((x) => x.pipeline.vertical === vertical).sort((a, b) => a.position - b.position) : [];
  const stageValue = stageId ?? (status === 'resolved' ? '__closed' : status === 'snoozed' ? '__snoozed' : '');
  const pickStage = (v: string) => {
    if (v === '__closed') return (setStageId(null), setStatusF('resolved'));
    if (v === '__snoozed') return (setStageId(null), setStatusF('snoozed'));
    if (!v) return (setStageId(null), setStatusF('active'));
    setStageId(v);
    setStatusF('any');
  };
  const anyFilter = channel || vertical || stageId || label || status !== 'active' || q || assignee;

  return (
    <div className={`inbox ${sideOpen ? '' : 'side-closed'} ${listOpen ? '' : 'list-closed'} ${mOpen && selected ? 'm-thread' : ''} ${sheet ? 'sheet-open' : ''}`}>
      <section className="col list" id="inbox-list" aria-label="Lista de conversaciones" inert={listHidden} aria-hidden={listHidden || undefined}>
        <div className="list-h">
          <div className="row1">
            <h2>Conversaciones</h2>
            <span
              className={`pill ${live ? 'ok' : rtErr ? 'bad' : ''}`}
              style={{ height: 20 }}
              data-rt={live ? 'live' : rtErr ? 'error' : 'connecting'}
              title={live ? 'Recibiendo cambios en tiempo real' : rtErr ? 'Sin tiempo real: recarga la página' : 'Conectando tiempo real'}
            >
              <span className="d" />
              {live ? 'En vivo' : rtErr ? 'Sin conexión' : s.status === 'preview' ? 'Sin datos' : 'Conectando'}
            </span>
            {s.can('conversaciones', 'create') && s.can('plantillas', 'send') ? (
              <button type="button" className="btn sm pri" style={{ marginLeft: 'auto' }} onClick={() => setNewLead(true)} title="Crear un lead y escribirle con una plantilla">
                <Icon name="plus" size="xs" />
                Nuevo lead
              </button>
            ) : null}
          </div>
        </div>
        <div className="list-search">
          <input className="inp" type="search" placeholder="Buscar por nombre, teléfono, pedido o texto…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar conversaciones" />
        </div>
        <div className={`qtabs ${advisorView ? 'two' : ''}`} role="tablist" aria-label="Bandejas">
          {tabs.map(([k, l, n]) => (
            <button
              key={k}
              role="tab"
              aria-selected={tab === k}
              className={(k === 'waiting' || k === 'todo' || (advisorView && k === 'mine' && (counts.data?.todo ?? 0) > 0)) && n ? 'hot' : ''}
              // no «Todas» tab (Gabriel, 8-dic): clicking the selected tab again shows everything (advisors always have one)
              onClick={() =>
                advisorView ? setTab(k) : (setTab(tab === k ? 'all' : k), k !== tab && (k === 'mine' || k === 'unassigned') && setAssignee(null))
              }
              aria-label={`${l}: ${n}`}
              title={tab === k && !advisorView ? 'Clic otra vez para ver todas' : undefined}
            >
              <b>{fmt(n)}</b>
              <span>{l}</span>
              {advisorView && k === 'mine' && counts.data?.todo ? <small className="qt-sub">{fmt(counts.data.todo)} por responder</small> : null}
            </button>
          ))}
        </div>
        <div className="filters">
          {s.canSupervise ? (
            <select
              className={`sel chip ${assignee ? 'on' : ''}`}
              value={assignee ?? ''}
              onChange={(e) => {
                const v = e.target.value || null;
                setAssignee(v);
                if (v && (tab === 'mine' || tab === 'unassigned')) setTab('all');
              }}
              aria-label="Asesor"
              title="Ver solo las conversaciones asignadas a un asesor"
            >
              <option value="">Asesor: todos</option>
              {(advisors.data ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  Asesor: {a.id === s.userId ? `${a.name} (tú)` : a.name}
                </option>
              ))}
            </select>
          ) : null}
          <select className={`sel chip ${channel ? 'on' : ''}`} value={channel ?? ''} onChange={(e) => setChannel((e.target.value || null) as ChannelKind | null)} aria-label="Canal">
            <option value="">Canal: todos</option>
            {CHANNEL_KINDS.map((x) => (
              <option key={x} value={x}>
                {CHANNEL_LABEL[x]}
              </option>
            ))}
          </select>
          <select
            className={`sel chip ${vertical ? 'on' : ''}`}
            value={vertical ?? ''}
            onChange={(e) => {
              setVertical((e.target.value || null) as Vertical | null);
              if (stageId) pickStage('');
            }}
            aria-label="Embudo"
          >
            <option value="">Embudo: todos</option>
            {VERTICALS.filter((x) => !s.scope.verticals || s.scope.verticals.includes(x)).map((x) => (
              <option key={x} value={x}>
                {VERTICAL_LABEL[x]}
              </option>
            ))}
          </select>
          <select className={`sel chip ${stageValue ? 'on' : ''}`} value={stageValue} onChange={(e) => pickStage(e.target.value)} aria-label="Etapa">
            <option value="">Etapa: abiertas</option>
            <option value="__closed">Etapa: cerradas</option>
            <option value="__snoozed">Pospuestas</option>
            {vertical ? (
              <>
                <optgroup label={`${VERTICAL_LABEL[vertical]} · abiertas`}>
                  {vStages
                    .filter((x) => x.kind === 'open')
                    .map((x) => (
                      <option key={x.id} value={x.id}>
                        Etapa: {x.name}
                      </option>
                    ))}
                </optgroup>
                <optgroup label={`${VERTICAL_LABEL[vertical]} · cerradas`}>
                  {vStages
                    .filter((x) => x.kind !== 'open')
                    .map((x) => (
                      <option key={x.id} value={x.id}>
                        Etapa: {x.name}
                      </option>
                    ))}
                </optgroup>
              </>
            ) : (
              <option disabled value="__hint">
                Elige un embudo para ver sus etapas
              </option>
            )}
          </select>
          {labelByKey.size ? (
            <select className={`sel chip ${label ? 'on' : ''}`} value={label ?? ''} onChange={(e) => setLabel(e.target.value || null)} aria-label="Etiqueta">
              <option value="">Etiqueta: todas</option>
              {[...labelByKey.values()]
                .filter((d) => d.active)
                .map((d) => (
                  <option key={d.key} value={d.key}>
                    Etiqueta: {d.name}
                  </option>
                ))}
            </select>
          ) : null}
          {anyFilter ? (
            <button
              className="chip add"
              style={{ border: 0 }}
              onClick={() => {
                setChannel(null);
                setVertical(null);
                setStageId(null);
                setLabel(null);
                setStatusF('active');
                setQ('');
                setAssignee(null);
              }}
            >
              Limpiar
            </button>
          ) : null}
        </div>
        {picking ? (
          <div className="list-meta pickbar">
            <div className="pickbar-top">
              <label className="row" style={{ gap: 6 }}>
                <input
                  type="checkbox"
                  aria-label="Seleccionar todas las de esta vista"
                  checked={list.items.length > 0 && list.items.every((c) => picked.has(c.id))}
                  onChange={(e) => setPicked(e.target.checked ? new Set(list.items.map((c) => c.id)) : new Set())}
                />
                <b className="tnum">{fmt(picked.size)} seleccionadas</b>
              </label>
              <button
                type="button"
                className="btn xs ghost pickbar-exit"
                onClick={() => {
                  setPicking(false);
                  setPicked(new Set());
                }}
                title="Salir del modo selección (Esc)"
              >
                <Icon name="x" size="xs" />
                Salir
              </button>
            </div>
            <div className="pickbar-acts">
              {canBulk ? (
                <button type="button" className="btn xs" disabled={!picked.size} onClick={() => setBulkAssign(true)}>
                  <Icon name="swap" size="xs" />
                  Reasignar
                </button>
              ) : null}
              {canBulk ? (
                <button type="button" className="btn xs" disabled={!picked.size} onClick={() => setBulkClose(true)}>
                  <Icon name="check" size="xs" />
                  Cerrar
                </button>
              ) : null}
              {s.can('contactos', 'delete') ? (
                <button
                  type="button"
                  className="btn xs danger"
                  disabled={!picked.size}
                  onClick={() =>
                    setToDelete(
                      list.items
                        .filter((c) => picked.has(c.id) && c.contact_id)
                        .map((c) => ({ contactId: c.contact_id as string, name: contactLabel(c) })),
                    )
                  }
                >
                  <Icon name="trash" size="xs" />
                  Eliminar
                </button>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="list-meta">
            <span className="tnum">
              {list.loading || searching ? 'Cargando…' : `${fmt(list.items.length)}${list.hasMore ? '+' : ''} en esta vista`}
            </span>
            {(s.can('contactos', 'delete') || canBulk) && list.items.length ? (
              <button type="button" className="lnk" onClick={() => setPicking(true)}>
                Seleccionar
              </button>
            ) : (
              <span>Más recientes primero</span>
            )}
          </div>
        )}
        <div className="convs" role="list" ref={convsRef} onScroll={captureListAnchor}>
          {list.error ? <ErrorState error={`No se pudieron cargar las conversaciones: ${list.error}`} onRetry={list.reload} /> : null}
          {(list.loading || searching) && !list.items.length ? <SkeletonRows n={7} /> : null}
          {!list.loading && !searching && !list.error && !list.items.length ? (
            <Empty icon={dq ? 'search' : 'inbox'} title={dq ? `Sin resultados para «${dq}»` : s.status === 'preview' ? 'Sin conversaciones todavía' : 'Sin conversaciones con estos filtros'}>
              {s.status === 'preview'
                ? 'Cuando el esquema de Supabase esté aplicado y entren mensajes por WhatsApp, Instagram o chat web, aparecerán aquí en tiempo real.'
                : 'Prueba con otra bandeja o limpia los filtros.'}
            </Empty>
          ) : null}
          {list.items.map((c) => {
            const awaiting = awaitingAdvisor(c);
            const wait = awaiting ? minutesSince(c.last_inbound_at, now || undefined) : 0;
            const sla = wait >= 30 ? 'late' : 'warn';
            const nm = contactLabel(c);
            const assignee = names(c.assignee_user_id);
            const preview = conversationPreview(c);
            return (
              // a link, so right click → «Abrir en pestaña nueva» and Ctrl/⌘/middle click open the chat in another tab (msg 5077)
              <a
                key={c.id}
                data-conv={c.id}
                href={`/inbox?c=${c.id}`}
                // shaded when the customer wrote last (waits for a reply); no shade once an advisor or Nova answered (8-dic)
                className={`cv ${sel === c.id && !picking ? 'on' : ''} ${awaiting ? 'await' : ''} ${c.last_message_direction === 'in' ? 'client-last' : ''} ${picking && picked.has(c.id) ? 'picked' : ''}`}
                onClick={(e) => {
                  if (!picking && (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) return;
                  e.preventDefault();
                  if (picking)
                    setPicked((x) => {
                      const n = new Set(x);
                      if (n.has(c.id)) n.delete(c.id);
                      else n.add(c.id);
                      return n;
                    });
                  else selectConv(c.id);
                }}
                role={picking ? 'button' : undefined}
                aria-current={sel === c.id ? 'true' : undefined}
                aria-pressed={picking ? picked.has(c.id) : undefined}
              >
                <span className="avwrap" style={{ display: 'block' }}>
                  {picking ? (
                    <span className={`pickbox ${picked.has(c.id) ? 'on' : ''}`} aria-hidden="true">
                      {picked.has(c.id) ? <Icon name="check" size="xs" /> : null}
                    </span>
                  ) : (
                    <>
                      <Avatar name={nm} />
                      <Chan kind={c.channel_kind} title={false} />
                    </>
                  )}
                </span>
                <span style={{ display: 'block', minWidth: 0 }}>
                  <span className="l1">
                    <span className="nm">{nm}</span>
                    <BrandTag brand={c.brand} />
                    <span className="tm">{shortTime(c.last_message_at)}</span>
                  </span>
                  <span className="pv" style={{ display: 'block' }}>
                    {preview || <span className="faint">Sin vista previa</span>}
                  </span>
                  <span className="l3">
                    <StageChip conv={c} stages={stageList} />
                    <ConvLabels labels={c.labels} byKey={labelByKey} />
                    {c.intent ? (
                      <span className="faint" style={{ fontSize: 11.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>
                        · {intentLabel(c.intent)}
                      </span>
                    ) : null}
                    <span className="who">
                      {awaiting ? (
                        <span
                          className={`sla ${sla}`}
                          title={`Espera respuesta del asesor desde hace ${waitTxt(wait)}${aiCovering(c) ? ' · la IA responde mientras tanto' : ''}`}
                        >
                          <Icon name="clock" size="xs" />
                          {wait >= 1 ? `Espera · ${waitTxt(wait)}` : 'Espera asesor'}
                        </span>
                      ) : null}
                      <AssigneeChip assigneeId={c.assignee_user_id} name={assignee} viewerId={s.userId} ai={c.handled_by === 'ai'} />
                    </span>
                  </span>
                </span>
              </a>
            );
          })}
          <LoadMore hasMore={list.hasMore} loading={list.loadingMore} onMore={list.loadMore} />
        </div>
      </section>
      <section className="col thread" aria-label="Conversación">
        {selected ? (
          <Thread key={selected.id} conv={selected} stages={stageList} onChanged={patchSelected} onBack={backToList} onOpenSide={() => setSheet(true)} />
        ) : (
          <div className="thread-empty">
            {sel && selDenied === sel ? (
              <Empty icon="shield" title="No puedes ver esta conversación">
                Está fuera de tu alcance (otra marca, embudo o etiqueta, como Cashea) o ya no existe. Si deberías verla, pide a un administrador que revise tus permisos en Equipo.
              </Empty>
            ) : (
              <Empty icon="msg" title={list.loading ? 'Cargando…' : 'Elige una conversación'}>
                {list.loading ? null : 'Selecciona una conversación de la lista para ver el hilo, responder o dejar notas internas.'}
              </Empty>
            )}
          </div>
        )}
      </section>
      {newLead ? <NewLeadModal onClose={() => setNewLead(false)} /> : null}
      {bulkAssign ? (
        <BulkReassignModal
          ids={canAssignAll ? [...picked] : list.items.filter((c) => picked.has(c.id) && c.assignee_user_id === s.userId).map((c) => c.id)}
          advisors={s.canSupervise ? (advisors.data ?? []) : undefined}
          onClose={() => setBulkAssign(false)}
          onDone={() => {
            setBulkAssign(false);
            setPicking(false);
            setPicked(new Set());
            list.reload();
            counts.reload();
          }}
        />
      ) : null}
      {bulkClose ? (
        <BulkCloseModal
          items={list.items.filter((c) => picked.has(c.id)).map((c) => ({ id: c.id, vertical: c.vertical ?? null }))}
          onClose={() => setBulkClose(false)}
          onDone={() => {
            setBulkClose(false);
            setPicking(false);
            setPicked(new Set());
            list.reload();
            counts.reload();
          }}
        />
      ) : null}
      {toDelete ? (
        <DeleteLeadsDialog
          leads={toDelete}
          onClose={() => setToDelete(null)}
          onDone={(ids) => {
            const gone = new Set(ids);
            list.setItems((items) => items.filter((x) => !x.contact_id || !gone.has(x.contact_id)));
            if (selected?.contact_id && gone.has(selected.contact_id)) setSel(null);
            setToDelete(null);
            setPicking(false);
            setPicked(new Set());
            counts.reload();
          }}
        />
      ) : null}
      <button
        type="button"
        className="list-toggle"
        onClick={toggleList}
        aria-controls="inbox-list"
        aria-expanded={listOpen}
        aria-label={listOpen ? 'Ocultar lista de conversaciones' : 'Mostrar lista de conversaciones'}
        title={`${listOpen ? 'Ocultar' : 'Mostrar'} lista de conversaciones ([)`}
      >
        <Icon name="right" size="xs" />
      </button>
      <button
        type="button"
        className="side-toggle"
        onClick={toggleSide}
        aria-controls="inbox-side"
        aria-expanded={sideOpen}
        aria-label={sideOpen ? 'Ocultar ficha del contacto' : 'Mostrar ficha del contacto'}
        title={`${sideOpen ? 'Ocultar' : 'Mostrar'} ficha del contacto (])`}
      >
        <Icon name="right" size="xs" />
      </button>
      {compact && sheet ? <div className="side-scrim" onClick={() => setSheet(false)} aria-hidden="true" /> : null}
      <aside className="side" id="inbox-side" aria-label="Contexto del cliente" inert={!sideVisible} aria-hidden={!sideVisible}>
        {compact ? (
          <div className="side-sheet-h">
            <b>Ficha del contacto</b>
            <button type="button" className="iconbtn" onClick={() => setSheet(false)} aria-label="Cerrar ficha del contacto">
              <Icon name="x" size="sm" />
            </button>
          </div>
        ) : null}
        {selected ? (
          <SidePanel
            conv={selected}
            onChanged={() => fetchConversation(selected.id).then((r) => r && mergeRow(r)).catch(() => undefined)}
            onDeleteLead={s.can('contactos', 'delete') && selected.contact_id ? () => setToDelete([{ contactId: selected.contact_id as string, name: contactLabel(selected) }]) : undefined}
          />
        ) : (
          <div className="sb faint" style={{ fontSize: 12.5 }}>
            La ficha del contacto aparece al elegir una conversación.
          </div>
        )}
      </aside>
    </div>
  );
}
