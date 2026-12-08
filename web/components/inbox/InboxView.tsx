'use client';
import { useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../Icon';
import { Avatar, BrandTag, Chan, Empty, ErrorState, LoadMore, SkeletonRows } from '../ui';
import { Thread } from './Thread';
import { SidePanel } from './SidePanel';
import { DeleteLeadsDialog, type LeadToDelete } from './DeleteLeadsDialog';
import { useSession } from '@/lib/session';
import { useListPanelPref, useSidePanelPref } from '@/lib/sidePanelPref';
import { useAsync, useDebounced, useKeyset, useMediaQuery, useNow } from '@/lib/hooks';
import { useMessageBroadcast, useRealtime } from '@/lib/realtime';
import { supabase } from '@/lib/supabase/client';
import { fetchAdvisors, useNames } from '@/lib/data/profiles';
import {
  ACTIVE_STATUSES,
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
import { CHANNEL_LABEL, STATUS_LABEL, VERTICAL_CLASS, VERTICAL_LABEL, aiCovering, awaitingAdvisor, contactLabel, conversationPreview, shortPersonName } from '@/lib/labels';
import { CHANNEL_KINDS, CONVERSATION_STATUSES, VERTICALS, type ChannelKind, type ConversationListItem, type Vertical } from '@/lib/types';

function matches(c: ConversationListItem, f: InboxFilters): boolean {
  if (c.country !== f.country) return false;
  if (f.brand !== 'all' && c.brand !== f.brand) return false;
  if (f.status === 'active' && !ACTIVE_STATUSES.includes(c.status)) return false;
  if (f.status !== 'active' && f.status !== 'any' && c.status !== f.status) return false;
  if (f.channel && c.channel_kind !== f.channel) return false;
  if (f.vertical && c.vertical !== f.vertical) return false;
  if (f.stageId && c.stage_id !== f.stageId) return false;
  if (f.ids && !f.ids.includes(c.id)) return false;
  if (f.assignee && c.assignee_user_id !== f.assignee) return false;
  if (f.tab === 'mine' && c.assignee_user_id !== f.userId) return false;
  if (f.tab === 'unassigned' && (c.assignee_user_id || c.handled_by !== 'human')) return false;
  if (f.tab === 'ai' && c.handled_by !== 'ai') return false;
  if (f.tab === 'waiting' && !awaitingAdvisor(c)) return false;
  return true;
}
const byRecent = (a: ConversationListItem, b: ConversationListItem) =>
  (b.last_message_at ?? '').localeCompare(a.last_message_at ?? '') || b.id.localeCompare(a.id);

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
  const [stageId, setStageId] = useState<string | null>(null);
  // «Asesor» (supervisors and admins): only one advisor's conversations. Mías / Sin asignar / IA are the tabs.
  const [assignee, setAssignee] = useState<string | null>(null);
  const [q, setQ] = useState(params.get('q') ?? '');
  const dq = useDebounced(q.trim(), 350);
  const [sel, setSel] = useState<string | null>(params.get('c'));
  const [selConv, setSelConv] = useState<ConversationListItem | null>(null);
  // Select several conversations to delete their whole leads (admin, 0436)
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [toDelete, setToDelete] = useState<LeadToDelete[] | null>(null);
  // Phones (≤767 px): master-detail, the list or the thread fills the screen. Tablets and phones (≤1024 px): the contact
  // card is a slide-over sheet opened from the thread header instead of a third column (Gabriel, 6-dic).
  const compact = useMediaQuery('(max-width: 1024px)');
  const [mOpen, setMOpen] = useState(() => !!params.get('c'));
  const [sheet, setSheet] = useState(false);
  const sideVisible = compact ? sheet : sideOpen;
  const phone = useMediaQuery('(max-width: 767px)');
  const listHidden = !listOpen && !phone;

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
      ids: dq.length >= 2 ? (searchIds.data ?? []) : null,
      assignee: s.canSupervise ? assignee : null,
      userId: s.userId,
    }),
    [s.country, s.brand, tab, status, channel, vertical, stageId, dq, searchIds.data, s.userId, s.canSupervise, assignee],
  );
  const ready = s.status === 'ready' || s.status === 'preview';
  const searching = dq.length >= 2 && searchIds.loading;
  const list = useKeyset<ConversationListItem, ConvCursor>((cur) => fetchConversations(filters, cur), [JSON.stringify(filters)], ready && !searching);
  const counts = useAsync(
    () => fetchInboxCounts({ country: s.country, brand: s.brand, channel, vertical, stageId, assignee: filters.assignee, userId: s.userId }),
    [s.country, s.brand, channel, vertical, stageId, filters.assignee, s.userId],
    { mine: 0, unassigned: 0, ai: 0, waiting: 0, all: 0 },
    ready,
  );
  const names = useNames(list.items.map((c) => c.assignee_user_id), s.country);
  const advisors = useAsync(() => fetchAdvisors(s.country), [s.country], [], s.status === 'ready' && s.canSupervise);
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
      .then((c) => live && setSelConv(c))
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

  const mergeRow = (row: ConversationListItem) => {
    list.setItems((items) => {
      const i = items.findIndex((x) => x.id === row.id);
      const merged = i >= 0 ? { ...items[i], ...row, contact: row.contact ?? items[i].contact } : { ...row, contact: row.contact ?? null };
      const keep = matches(merged, filters);
      let next = i >= 0 ? items.filter((x) => x.id !== row.id) : items.slice();
      if (keep) next = [...next, merged].sort(byRecent);
      return next;
    });
    setSelConv((c) => (c && c.id === row.id ? { ...c, ...row, contact: row.contact ?? c.contact } : c));
    reloadCounts();
  };

  // Realtime on conversations of this country (status, assignment, stage, preview).
  const rt = useRealtime<ConversationListItem & Record<string, unknown>>(
    `conv-${s.country}`,
    [{ table: 'conversations', filter: `country=eq.${s.country}` }],
    (p) => {
      if (p.eventType === 'DELETE') return;
      mergeRow(p.new as ConversationListItem);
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
  const refetchTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const rtList = useMessageBroadcast(
    listTopics,
    (m) => {
      // Minimal payload: refresh that row (debounced per conversation) so notes and out-of-order inserts show up too.
      const timers = refetchTimers.current;
      const prev = timers.get(m.conversation_id);
      if (prev) clearTimeout(prev);
      timers.set(
        m.conversation_id,
        setTimeout(() => {
          timers.delete(m.conversation_id);
          fetchConversation(m.conversation_id)
            .then((row) => row && mergeRow(row))
            .catch(() => undefined);
        }, 400),
      );
    },
    s.status === 'ready' && (s.canSupervise || myQueues.data !== null),
  );
  const live = rt === 'live' && (rtList === 'live' || !listTopics.length);
  const rtErr = rt === 'error' || rtList === 'error';

  const selectConv = (id: string) => {
    setSel(id);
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
  const patchSelected = (patch: Partial<ConversationListItem>) => {
    if (!selected) return;
    list.setItems((items) => items.map((x) => (x.id === selected.id ? { ...x, ...patch } : x)));
    setSelConv((c) => (c && c.id === selected.id ? { ...c, ...patch } : c));
    counts.reload();
  };

  const tabs: [InboxTab, string, number][] = [
    ['mine', 'Mías', counts.data?.mine ?? 0],
    ['unassigned', 'Sin asignar', counts.data?.unassigned ?? 0],
    ['ai', 'IA', counts.data?.ai ?? 0],
    ['waiting', 'Esperan asesor', counts.data?.waiting ?? 0],
    ['all', 'Todas', counts.data?.all ?? 0],
  ];
  const vStages = stageList.filter((x) => !vertical || x.pipeline.vertical === vertical);
  const anyFilter = channel || vertical || stageId || status !== 'active' || q || assignee;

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
          </div>
        </div>
        <div className="list-search">
          <input className="inp" type="search" placeholder="Buscar por nombre, teléfono, pedido o texto…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar conversaciones" />
        </div>
        <div className="qtabs" role="tablist" aria-label="Bandejas">
          {tabs.map(([k, l, n]) => (
            <button key={k} role="tab" aria-selected={tab === k} className={k === 'waiting' && n ? 'hot' : ''} onClick={() => (setTab(k), (k === 'mine' || k === 'unassigned') && setAssignee(null))} aria-label={`${l}: ${n}`}>
              <b>{fmt(n)}</b>
              <span>{l}</span>
            </button>
          ))}
        </div>
        <div className="filters">
          <span className="chip on">
            <span>País:</span>
            <b>{s.countries.find((c) => c.code === s.country)?.name ?? s.country}</b>
          </span>
          <select className={`sel chip ${status !== 'active' ? 'on' : ''}`} value={status} onChange={(e) => setStatusF(e.target.value as StatusFilter)} aria-label="Estado">
            <option value="active">Estado: activas</option>
            {CONVERSATION_STATUSES.map((x) => (
              <option key={x} value={x}>
                Estado: {STATUS_LABEL[x].toLowerCase()}
              </option>
            ))}
            <option value="any">Estado: todas</option>
          </select>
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
              setStageId(null);
            }}
            aria-label="Vertical"
          >
            <option value="">Vertical: todas</option>
            {VERTICALS.map((x) => (
              <option key={x} value={x}>
                {VERTICAL_LABEL[x]}
              </option>
            ))}
          </select>
          <select className={`sel chip ${stageId ? 'on' : ''}`} value={stageId ?? ''} onChange={(e) => setStageId(e.target.value || null)} aria-label="Etapa">
            <option value="">Etapa: todas</option>
            {vStages.map((x) => (
              <option key={x.id} value={x.id}>
                {vertical ? '' : `${VERTICAL_LABEL[x.pipeline.vertical]} · `}
                {x.name}
              </option>
            ))}
          </select>
          {anyFilter ? (
            <button
              className="chip add"
              style={{ border: 0 }}
              onClick={() => {
                setChannel(null);
                setVertical(null);
                setStageId(null);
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
            <label className="row" style={{ gap: 6 }}>
              <input
                type="checkbox"
                aria-label="Seleccionar todas las de esta vista"
                checked={list.items.length > 0 && list.items.every((c) => picked.has(c.id))}
                onChange={(e) => setPicked(e.target.checked ? new Set(list.items.map((c) => c.id)) : new Set())}
              />
              <b className="tnum">{fmt(picked.size)} seleccionadas</b>
            </label>
            <span className="row" style={{ gap: 6 }}>
              <button
                type="button"
                className="btn sm danger"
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
              <button type="button" className="btn sm ghost" onClick={() => (setPicking(false), setPicked(new Set()))}>
                Cancelar
              </button>
            </span>
          </div>
        ) : (
          <div className="list-meta">
            <span className="tnum">
              {list.loading || searching ? 'Cargando…' : `${fmt(list.items.length)}${list.hasMore ? '+' : ''} en esta vista`}
            </span>
            {s.isAdmin && list.items.length ? (
              <button type="button" className="lnk" onClick={() => setPicking(true)}>
                Seleccionar
              </button>
            ) : (
              <span>Más recientes primero</span>
            )}
          </div>
        )}
        <div className="convs" role="list">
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
                href={`/inbox?c=${c.id}`}
                className={`cv ${sel === c.id && !picking ? 'on' : ''} ${awaiting ? 'await' : ''} ${picking && picked.has(c.id) ? 'picked' : ''}`}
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
                    {c.intent ? (
                      <span className="faint" style={{ fontSize: 11.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>
                        · {c.intent}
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
                      {c.handled_by === 'ai' ? (
                        <span className="iabadge" title="Atendida por la IA">
                          <Icon name="spark" />
                          IA
                        </span>
                      ) : c.assignee_user_id ? (
                        <span className="owner" title={`Asignada a ${assignee ?? '…'}`}>
                          <Avatar name={assignee ?? '?'} size="xs" />
                          <span>{c.assignee_user_id === s.userId ? 'Tú' : shortPersonName(assignee)}</span>
                        </span>
                      ) : (
                        <span className="pill line" style={{ height: 18, fontSize: 10.5 }}>
                          Sin asignar
                        </span>
                      )}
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
            <Empty icon="msg" title={list.loading ? 'Cargando…' : 'Elige una conversación'}>
              {list.loading ? null : 'Selecciona una conversación de la lista para ver el hilo, responder o dejar notas internas.'}
            </Empty>
          </div>
        )}
      </section>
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
            onDeleteLead={s.isAdmin && selected.contact_id ? () => setToDelete([{ contactId: selected.contact_id as string, name: contactLabel(selected) }]) : undefined}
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
