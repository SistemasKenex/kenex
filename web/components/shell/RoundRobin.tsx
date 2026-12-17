'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Icon } from '../Icon';
import { LabelChip, useLabelDefs } from '../LabelChip';
import { Avatar, ErrorState, Loading, Modal, Toggle, useToast } from '../ui';
import {
  assignQueued,
  clearIdleMark,
  countUnassigned,
  fetchRoundRobin,
  fetchRoundRobinQueues,
  fetchTeamBreakdown,
  releaseUser,
  setPresenceOf,
  setRoundRobin,
  type RoundRobinQueue,
  type RoundRobinRow,
  type TeamBreakdown,
} from '@/lib/data/admin';
import type { LabelDef } from '@/lib/data/roles';
import { errMsg, fmt, minutesSince, shortTime, waitTxt } from '@/lib/format';
import { brandLabel, ROLE_LABEL, shortPersonName, VERTICAL_SHORT } from '@/lib/labels';
import { presenceAction, presenceResultText } from '@/lib/presenceControl';
import { useSession } from '@/lib/session';
import type { Role, Vertical } from '@/lib/types';
import { LoadBreakdown } from './LoadBreakdown';

const firstName = (r: RoundRobinRow) => (r.full_name || r.email || '—').split(' ')[0];

type StatusFilter = 'all' | 'active' | 'paused' | 'alerts' | 'inactive';

function presenceOf(r: RoundRobinRow): 'online' | 'away' | 'away_offline' | 'offline' {
  if (r.presence_status) return r.presence_status;
  return r.online ? 'online' : 'offline';
}

function presenceDotClass(st: 'online' | 'away' | 'away_offline' | 'offline'): 'online' | 'away' | 'offline' {
  if (st === 'online') return 'online';
  if (st === 'away' || st === 'away_offline') return 'away';
  return 'offline';
}

function reasonKind(r: RoundRobinRow): 'ok' | 'warn' | 'bad' | 'muted' {
  if (r.eligible) return 'ok';
  if (!r.rr_active) return 'muted';
  if (r.idle_out || r.reason === 'Fuera por inactividad') return 'bad';
  if (r.open_count >= (r.max_concurrent ?? 0) && r.online) return 'bad';
  const st = presenceOf(r);
  if (st === 'away' || !r.in_shift || r.absent) return 'warn';
  if (st === 'away_offline') return 'warn';
  return 'muted';
}

function barClass(open: number, max: number | null): '' | 'med' | 'high' | 'full' {
  if (!max || max <= 0) return 'full';
  const ratio = open / max;
  if (ratio >= 1) return 'full';
  if (ratio >= 0.7) return 'high';
  if (ratio >= 0.4) return 'med';
  return '';
}

function matchesBrand(r: RoundRobinRow, brand: string): boolean {
  if (brand === 'all') return true;
  if (!r.brands || !r.brands.length) return true;
  return r.brands.includes(brand);
}

/** Exact match with kenex_meta.user_scope_ok (0486/0500): null labels = all channels; 'sin' = any label with sees_unlabeled. */
function matchesChannel(r: RoundRobinRow, channel: string, defs: LabelDef[]): boolean {
  if (channel === 'all') return true;
  if (!r.labels || !r.labels.length) return true;
  if (channel === 'sin') {
    const fallback = new Set(defs.filter((d) => d.active && d.sees_unlabeled).map((d) => d.key));
    return r.labels.some((k) => fallback.has(k));
  }
  return r.labels.includes(channel);
}

function coversQueueScope(r: RoundRobinRow, q: RoundRobinQueue): boolean {
  if (q.brand && r.brands?.length && !r.brands.includes(q.brand)) return false;
  if (q.vertical && r.verticals?.length && !r.verticals.includes(q.vertical)) return false;
  return true;
}

function lastAssignedFor(r: RoundRobinRow, queueId: string): string | null {
  if (queueId !== 'all' && queueId !== 'none' && r.queue_last_assigned) {
    return r.queue_last_assigned[queueId] ?? null;
  }
  return r.last_assigned_at;
}

function compareTurn(a: RoundRobinRow, b: RoundRobinRow, queueId: string): number {
  const la = lastAssignedFor(a, queueId);
  const lb = lastAssignedFor(b, queueId);
  if (!la && lb) return -1;
  if (la && !lb) return 1;
  if (la && lb && la !== lb) return la < lb ? -1 : 1;
  if (a.open_count !== b.open_count) return a.open_count - b.open_count;
  return a.user_id.localeCompare(b.user_id);
}

function agoShort(iso: string | null): string {
  if (!iso) return 'sin historial';
  const m = minutesSince(iso);
  if (m < 1) return 'recién';
  return `hace ${waitTxt(m)}`;
}

/** Top-bar widget: who gets the next conversation; click → live round robin by queue, channel and status (0437/0541). */
export function RoundRobinWidget() {
  const s = useSession();
  const enabled = s.status === 'ready' && s.can('equipo');
  const [rows, setRows] = useState<RoundRobinRow[] | null>(null);
  const [queued, setQueued] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const load = useCallback(() => {
    if (!enabled) return;
    fetchRoundRobin(s.country).then(setRows, () => setRows((r) => r));
    countUnassigned(s.country).then(setQueued, () => setQueued((q) => q));
  }, [enabled, s.country]);
  useEffect(() => {
    load();
    const t = window.setInterval(load, 60_000);
    return () => window.clearInterval(t);
  }, [load]);
  if (!enabled) return null;
  const next = rows?.find((r) => r.next_pos === 1) ?? null;
  const nOn = rows?.filter((r) => r.eligible).length ?? 0;
  const stuck = !!rows && !next && !!queued;
  const title =
    (next ? `Reparto: le toca a ${next.full_name}` : 'Reparto: nadie disponible, las conversaciones quedan sin asignar') +
    (queued ? ` · ${fmt(queued)} en cola sin asignar` : '');
  return (
    <>
      <button
        className={`fxbtn rrbtn ${rows && !next ? 'warn' : ''} ${stuck ? 'stuck' : ''}`}
        onClick={() => setOpen(true)}
        data-testid="round-robin"
        title={title}
        aria-label={`Reparto de conversaciones${queued ? `, ${queued} en cola sin asignar` : ''}`}
      >
        <Icon name={rows && !next ? 'alert' : 'users'} size="xs" />
        <span className="k">Reparto</span>
        <span className="v">{rows ? (next ? firstName(next) : 'Nadie') : '…'}</span>
        {rows ? <span className="d">· {fmt(nOn)} disponibles</span> : null}
        {queued ? <span className="rr-q tnum">{fmt(queued)} en cola</span> : null}
      </button>
      {open ? (
        <RoundRobinDialog
          onClose={() => {
            setOpen(false);
            load();
          }}
        />
      ) : null}
    </>
  );
}

function RoundRobinDialog({ onClose }: { onClose: () => void }) {
  const s = useSession();
  const toast = useToast();
  const canEdit = s.can('equipo', 'edit');
  const canPresence = s.can('equipo', 'presence');
  const { defs, byKey } = useLabelDefs();
  const activeDefs = useMemo(() => defs.filter((d) => d.active), [defs]);

  const [rows, setRows] = useState<RoundRobinRow[] | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [unassigned, setUnassigned] = useState<number | null>(null);
  const [queues, setQueues] = useState<RoundRobinQueue[] | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [bd, setBd] = useState<Record<string, TeamBreakdown>>({});

  // Interactive filters
  const [selectedQueue, setSelectedQueue] = useState<string>('all');
  const [selectedBrand, setSelectedBrand] = useState<string>('all');
  const [selectedChannel, setSelectedChannel] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [query, setQuery] = useState('');
  const [expandedRow, setExpandedRow] = useState<string | null>(null);
  const [inactiveOpen, setInactiveOpen] = useState<boolean | null>(null);

  const load = useCallback(() => {
    fetchTeamBreakdown(s.country).then(setBd, () => undefined);
    fetchRoundRobin(s.country).then(
      (r) => (setRows(r), setErr('')),
      (e) => setErr(errMsg(e)),
    );
    countUnassigned(s.country).then(setUnassigned, () => setUnassigned(null));
    fetchRoundRobinQueues(s.country).then(setQueues, () => setQueues((q) => q));
  }, [s.country]);

  useEffect(() => {
    load();
    const t = window.setInterval(load, 20_000);
    return () => window.clearInterval(t);
  }, [load]);

  async function toggle(r: RoundRobinRow, on: boolean) {
    setBusy(r.user_id);
    try {
      await setRoundRobin(s.country, r.user_id, on);
      toast(`${r.full_name ?? r.email} ${on ? 'entra al reparto (en las colas de su alcance)' : 'sale del reparto'}`);
      load();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(null);
    }
  }

  // 0585 (PEN-15800): an administrator connects / disconnects the advisor (the database checks equipo.presence)
  async function changePresence(r: RoundRobinRow) {
    setBusy(r.user_id);
    try {
      const res = await setPresenceOf(s.country, r.user_id, presenceAction(presenceOf(r)).to);
      toast(presenceResultText(firstName(r), res));
      load();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(null);
    }
  }

  // 0466: two clicks (no browser confirm): the first arms the button, the second releases
  async function release(r: RoundRobinRow) {
    if (confirm !== r.user_id) return setConfirm(r.user_id);
    setConfirm(null);
    setBusy(r.user_id);
    try {
      const x = await releaseUser(s.country, r.user_id);
      toast(
        `${firstName(r)} sale del reparto: ${fmt(x.liberadas)} reasignadas` +
          (x.en_cola ? ` (${fmt(x.asignadas)} ya tienen asesor, ${fmt(x.en_cola)} esperan a alguien disponible)` : ''),
      );
      load();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(null);
    }
  }

  async function readmit(r: RoundRobinRow) {
    setBusy(r.user_id);
    try {
      await clearIdleMark(r.user_id);
      toast(`${firstName(r)} vuelve al reparto`);
      load();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(null);
    }
  }

  async function distribute() {
    setBusy('assign');
    try {
      const n = await assignQueued(s.country);
      toast(n ? `${fmt(n)} ${n === 1 ? 'conversación asignada' : 'conversaciones asignadas'}` : 'Nadie disponible para recibirlas ahora', n ? 'ok' : 'err');
      load();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(null);
    }
  }

  const shownQueues = useMemo(() => (queues ?? []).filter((q) => q.waiting > 0 || q.queue_id), [queues]);
  const queueById = useMemo(() => new Map(shownQueues.filter((q) => q.queue_id).map((q) => [q.queue_id!, q])), [shownQueues]);
  const currentQueue = selectedQueue === 'all' ? null : selectedQueue === 'none' ? shownQueues.find((q) => !q.queue_id) ?? null : queueById.get(selectedQueue) ?? null;

  // Reset brand filter if user switches into a single-brand queue
  const effectiveBrand = currentQueue?.brand ? 'all' : selectedBrand;

  // Scope advisors to selected queue + brand + channel
  const scoped = useMemo(() => {
    const all = rows ?? [];
    if (selectedQueue === 'none') return [];
    return all.filter((r) => {
      if (currentQueue?.queue_id) {
        const inQueue = r.queue_ids?.includes(currentQueue.queue_id) ?? false;
        const canJoinQueue = !r.rr_active && coversQueueScope(r, currentQueue);
        if (!inQueue && !canJoinQueue) return false;
      }
      if (!matchesBrand(r, effectiveBrand)) return false;
      if (!matchesChannel(r, selectedChannel, activeDefs)) return false;
      return true;
    });
  }, [rows, selectedQueue, currentQueue, effectiveBrand, selectedChannel, activeDefs]);

  // Split into 3 clear groups: active (in turn order), paused (on in RR & connected/away but blocked), inactive (offline or RR off)
  const { activeList, pausedList, inactiveList } = useMemo(() => {
    const active: RoundRobinRow[] = [];
    const paused: RoundRobinRow[] = [];
    const inactive: RoundRobinRow[] = [];
    for (const r of scoped) {
      if (r.eligible) {
        active.push(r);
      } else {
        const st = presenceOf(r);
        if (r.rr_active && (st === 'online' || st === 'away')) paused.push(r);
        else inactive.push(r);
      }
    }
    active.sort((a, b) => compareTurn(a, b, selectedQueue));
    paused.sort((a, b) => (a.full_name ?? a.email ?? '').localeCompare(b.full_name ?? b.email ?? '', 'es'));
    inactive.sort((a, b) => Number(b.rr_active) - Number(a.rr_active) || (b.open_count - a.open_count) || (a.full_name ?? a.email ?? '').localeCompare(b.full_name ?? b.email ?? '', 'es'));
    return { activeList: active, pausedList: paused, inactiveList: inactive };
  }, [scoped, selectedQueue]);

  // Apply search + status filter pills
  const term = query.trim().toLowerCase();
  const matchesSearch = useCallback(
    (r: RoundRobinRow) => {
      if (statusFilter === 'alerts' && !(bd[r.user_id]?.alerta > 0)) return false;
      if (!term) return true;
      return `${r.full_name ?? ''} ${r.email ?? ''}`.toLowerCase().includes(term);
    },
    [statusFilter, bd, term],
  );

  const fActive = statusFilter === 'all' || statusFilter === 'active' || statusFilter === 'alerts' ? activeList.filter(matchesSearch) : [];
  const fPaused = statusFilter === 'all' || statusFilter === 'paused' || statusFilter === 'alerts' ? pausedList.filter(matchesSearch) : [];
  const fInactive = statusFilter === 'all' || statusFilter === 'inactive' || statusFilter === 'alerts' ? inactiveList.filter(matchesSearch) : [];

  const totalAlerts = useMemo(() => scoped.reduce((sum, r) => sum + (bd[r.user_id]?.alerta ?? 0), 0), [scoped, bd]);
  const advisorsWithAlerts = useMemo(() => scoped.filter((r) => (bd[r.user_id]?.alerta ?? 0) > 0).length, [scoped, bd]);
  const freeSlots = useMemo(() => activeList.reduce((n, r) => n + Math.max(0, (r.max_concurrent ?? 0) - r.open_count), 0), [activeList]);

  const globalEligibleCount = useMemo(() => (rows ?? []).filter((r) => r.eligible).length, [rows]);
  const queueWaiting = currentQueue ? currentQueue.waiting : (unassigned ?? 0);
  const oldestIso = currentQueue
    ? currentQueue.oldest_wait_at
    : shownQueues.reduce<string | null>((o, q) => (q.oldest_wait_at && (!o || q.oldest_wait_at < o) ? q.oldest_wait_at : o), null);
  const oldestMin = oldestIso ? minutesSince(oldestIso) : 0;

  const waitingQueues = useMemo(() => shownQueues.filter((q) => q.waiting > 0), [shownQueues]);
  const showInactive = inactiveOpen ?? (activeList.length === 0 && pausedList.length === 0);
  const forceShowInactive = showInactive || statusFilter === 'inactive' || statusFilter === 'alerts' || !!term;

  const offlineCount = inactiveList.filter((r) => r.rr_active && presenceOf(r) === 'offline').length;
  const awayOffCount = inactiveList.filter((r) => r.rr_active && presenceOf(r) === 'away_offline').length;
  const offRRCount = inactiveList.filter((r) => !r.rr_active).length;

  const scopeLabel = [
    currentQueue ? currentQueue.name : 'Todas las colas',
    effectiveBrand !== 'all' ? brandLabel(effectiveBrand) : null,
    selectedChannel !== 'all' ? (selectedChannel === 'sin' ? 'Sin canal' : (byKey.get(selectedChannel)?.name ?? selectedChannel)) : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const renderWaitingChannels = (wl: Record<string, number> | null | undefined) => {
    if (!wl) return null;
    const entries = Object.entries(wl).filter(([, n]) => n > 0);
    if (!entries.length) return null;
    return (
      <span className="rrd-wlbls">
        {entries.map(([k, n]) =>
          k === 'sin' ? (
            <span key={k} className="pill line" style={{ height: 18, fontSize: 10.5 }}>
              Sin canal {fmt(n)}
            </span>
          ) : (
            <span key={k} className="rrd-wlbl-item">
              <LabelChip def={byKey.get(k)} name={k} />
              <b className="tnum">{fmt(n)}</b>
            </span>
          ),
        )}
      </span>
    );
  };

  const renderAdvisorRow = (r: RoundRobinRow, turnPos: number | null) => {
    const st = presenceOf(r);
    const dot = presenceDotClass(st);
    const rk = reasonKind(r);
    const max = r.max_concurrent ?? 0;
    const pct = max > 0 ? Math.min(100, Math.round((r.open_count / max) * 100)) : 100;
    const isNext = turnPos === 1;
    const userBd = bd[r.user_id];
    const hasAlert = (userBd?.alerta ?? 0) > 0;
    const expanded = expandedRow === r.user_id;
    const lastIso = lastAssignedFor(r, selectedQueue);
    const isIdle = r.idle_out || r.reason === 'Fuera por inactividad';
    const queueTags = (r.queue_ids ?? [])
      .map((id) => queueById.get(id))
      .filter((q): q is RoundRobinQueue => !!q)
      .map((q) => (q.vertical ? VERTICAL_SHORT[q.vertical as Vertical] : q.name));
    const uniqueQueueTags = [...new Set(queueTags)];

    const presenceTitle =
      st === 'online'
        ? 'En línea ahora'
        : st === 'away'
          ? 'Ausente (manual, conectado)'
          : st === 'away_offline'
            ? `Ausente y desconectado${r.last_seen_at ? ` · visto ${shortTime(r.last_seen_at)}` : ''}`
            : `Desconectado${r.last_seen_at ? ` · visto ${shortTime(r.last_seen_at)}` : ''}`;

    return (
      <li key={r.user_id} className={`rrd-row ${isNext ? 'is-next' : ''} ${st === 'offline' && !r.eligible ? 'is-dim' : ''}`}>
        <div className="rrd-row-main">
          <div className="rrd-pos-col">
            {turnPos ? (
              <span className={`rrd-pos ${isNext ? 'first' : ''} tnum`} title={isNext ? 'Próximo turno en este filtro' : `Posición #${turnPos} en el turno`}>
                {turnPos}
              </span>
            ) : (
              <span className="rrd-dash">—</span>
            )}
          </div>

          <div className="rrd-av" title={presenceTitle}>
            <Avatar name={r.full_name ?? r.email ?? '?'} size="sm" />
            <span className={`rrd-dot ${dot}`} />
          </div>

          <div className="rrd-who">
            <div className="rrd-who-top">
              <b className="ell">{r.full_name ?? r.email}</b>
              <span className="rrd-role">{ROLE_LABEL[r.role as Role] ?? r.role}</span>
              {hasAlert ? (
                <span className="rrd-alert tnum" title={`${fmt(userBd.alerta)} conversaciones en alerta SLA`}>
                  {fmt(userBd.alerta)}⚠ alerta
                </span>
              ) : null}
            </div>
            <div className="rrd-scope">
              {/* Brand scope */}
              <span className="rrd-stag" title="Marcas que atiende">
                {r.brands?.length ? r.brands.map(brandLabel).join(' + ') : 'Ambas marcas'}
              </span>
              {/* Channel / label scope (Cashea, Shopify, Odoo, Al mayor) */}
              {r.labels?.length ? (
                r.labels.map((lk) => <LabelChip key={lk} def={byKey.get(lk)} name={lk} />)
              ) : (
                <span className="rrd-stag subtle" title="Atiende todos los canales y etiquetas">
                  Todos los canales
                </span>
              )}
              {/* Covered funnels / queues */}
              {uniqueQueueTags.length ? (
                <span className="rrd-qtxt" title={`Colas activas: ${(r.queue_ids ?? []).map((id) => queueById.get(id)?.name).filter(Boolean).join(', ')}`}>
                  · {uniqueQueueTags.join(', ')}
                </span>
              ) : r.verticals?.length ? (
                <span className="rrd-qtxt">· {r.verticals.map((v) => VERTICAL_SHORT[v as Vertical] ?? v).join(', ')}</span>
              ) : null}
              {!r.online && r.last_seen_at ? <span className="rrd-qtxt">· visto {shortTime(r.last_seen_at)}</span> : null}
            </div>
          </div>

          <div className="rrd-load">
            <div className="rrd-load-top tnum">
              <b>
                {fmt(r.open_count)} / {fmt(max)}
              </b>
              <span className="faint">{r.eligible ? agoShort(lastIso) : `${pct}% tope`}</span>
            </div>
            <div className="rrd-bar">
              <div className={`rrd-bar-fill ${barClass(r.open_count, max)}`} style={{ width: `${pct}%` }} />
            </div>
          </div>

          <div className="rrd-status">
            <span className={`pill ${rk === 'muted' ? '' : rk}`} style={{ height: 22, fontSize: 11 }}>
              {r.eligible ? (isNext ? 'Le toca' : 'Recibiendo') : r.reason}
            </span>
          </div>

          <div className="rrd-acts">
            {isIdle && canEdit ? (
              <button type="button" className="btn sm" disabled={busy !== null} onClick={() => readmit(r)}>
                Devolver
              </button>
            ) : null}
            {canPresence && r.user_id !== s.userId ? (
              <button
                type="button"
                className="btn sm ghost"
                disabled={busy !== null}
                onClick={() => changePresence(r)}
                data-testid="rr-presence"
                title={presenceAction(presenceOf(r)).to === 'away' ? 'Deja de recibir conversaciones nuevas hasta que lo vuelvan a conectar' : 'Vuelve a recibir conversaciones'}
              >
                {presenceAction(presenceOf(r)).label}
              </button>
            ) : null}
            {r.open_count > 0 && canEdit ? (
              <button
                type="button"
                className={`btn sm ${confirm === r.user_id ? 'danger' : 'ghost'}`}
                disabled={busy !== null}
                onClick={() => release(r)}
                onBlur={() => setConfirm((c) => (c === r.user_id ? null : c))}
                data-testid="rr-release"
                title={`Sacar del reparto y reasignar sus ${fmt(r.open_count)} conversaciones abiertas`}
              >
                {busy === r.user_id
                  ? 'Reasignando…'
                  : confirm === r.user_id
                    ? `¿Quitar ${fmt(r.open_count)}?`
                    : `Reasignar (${fmt(r.open_count)})`}
              </button>
            ) : null}
            {r.open_count > 0 ? (
              <button
                type="button"
                className="rrd-chev"
                onClick={() => setExpandedRow(expanded ? null : r.user_id)}
                aria-expanded={expanded}
                title={expanded ? 'Ocultar desglose de carga' : 'Ver desglose por canal y embudo'}
              >
                <Icon name={expanded ? 'up' : 'down'} size="xs" />
              </button>
            ) : (
              <span className="rrd-chev-sp" />
            )}
            <Toggle
              checked={r.rr_active}
              disabled={!canEdit || busy !== null}
              onChange={(v) => toggle(r, v)}
              label={`${r.full_name ?? r.email} en el reparto`}
            />
          </div>
        </div>

        {expanded && r.open_count > 0 ? (
          <div className="rrd-detail">
            <LoadBreakdown b={userBd} />
          </div>
        ) : null}
      </li>
    );
  };

  return (
    <Modal title={`Reparto de conversaciones · ${s.country}`} onClose={onClose} width={920}>
      <div className="rrd">
        {err ? <ErrorState compact error={err} onRetry={load} /> : null}
        {!rows && !err ? <Loading inline /> : null}

        {rows ? (
          <>
            {/* KPI Summary Bar */}
            <div className="rrd-kpis">
              <div className={`rrd-kpi ${queueWaiting > 0 && !activeList.length ? 'bad' : queueWaiting > 0 ? 'warn' : ''}`}>
                <div>
                  <b className="tnum">{unassigned == null && !currentQueue ? '…' : fmt(queueWaiting)}</b>
                  <span>Sin asignar {currentQueue ? '(esta cola)' : '(total)'}</span>
                </div>
                <small className="tnum">{queueWaiting > 0 && oldestIso ? `máx ${waitTxt(oldestMin)}` : 'al día'}</small>
              </div>
              <div className={`rrd-kpi ${activeList.length ? 'ok' : queueWaiting > 0 ? 'bad' : 'warn'}`}>
                <div>
                  <b className="tnum">
                    {fmt(activeList.length)}
                    <em className="faint"> / {fmt(scoped.length)}</em>
                  </b>
                  <span>Recibiendo ahora</span>
                </div>
                <small>{fmt(pausedList.length)} en pausa</small>
              </div>
              <div className="rrd-kpi">
                <div>
                  <b className="tnum">{fmt(freeSlots)}</b>
                  <span>Cupos libres</span>
                </div>
                <small>disponibles</small>
              </div>
              <div className={`rrd-kpi ${totalAlerts > 0 ? 'warn' : ''}`}>
                <div>
                  <b className="tnum">{fmt(totalAlerts)}</b>
                  <span>En alerta SLA</span>
                </div>
                <small>{fmt(advisorsWithAlerts)} asesores</small>
              </div>
            </div>

            {/* Queue Selector Pills */}
            {shownQueues.length ? (
              <div className="rrd-qbar" role="tablist" aria-label="Filtrar por cola">
                <button
                  type="button"
                  role="tab"
                  aria-selected={selectedQueue === 'all'}
                  className={`rrd-qtab ${selectedQueue === 'all' ? 'on' : ''}`}
                  onClick={() => setSelectedQueue('all')}
                >
                  <span>Todas las colas</span>
                  {unassigned ? <span className={`rrd-qcnt tnum ${!globalEligibleCount ? 'hot' : ''}`}>{fmt(unassigned)}</span> : null}
                </button>
                {shownQueues.map((q) => {
                  const key = q.queue_id ?? 'none';
                  const blocked = q.waiting > 0 && !q.eligible;
                  return (
                    <button
                      type="button"
                      role="tab"
                      key={key}
                      aria-selected={selectedQueue === key}
                      className={`rrd-qtab ${selectedQueue === key ? 'on' : ''} ${blocked ? 'blocked' : ''}`}
                      onClick={() => setSelectedQueue(key)}
                      title={q.queue_id ? `${fmt(q.eligible)} elegibles · ${fmt(q.free_slots)} cupos libres` : 'Sin cola asignada'}
                    >
                      <span>{q.name}</span>
                      {q.waiting > 0 ? (
                        <span className={`rrd-qcnt tnum ${blocked ? 'hot' : ''}`}>{fmt(q.waiting)} en cola</span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ) : null}

            {/* Channel & Brand Scope Filter Bar */}
            {selectedQueue !== 'none' ? (
              <div className="rrd-scopebar">
                <div className="rrd-scgrp" role="group" aria-label="Filtrar por canal de venta">
                  <span className="rrd-sclbl">Canal:</span>
                  <button
                    type="button"
                    className={`rrd-chip ${selectedChannel === 'all' ? 'on' : ''}`}
                    onClick={() => setSelectedChannel('all')}
                  >
                    Todos
                  </button>
                  {activeDefs.map((d) => (
                    <button
                      type="button"
                      key={d.key}
                      className={`rrd-chip ${selectedChannel === d.key ? 'on' : ''}`}
                      onClick={() => setSelectedChannel(selectedChannel === d.key ? 'all' : d.key)}
                      title={d.description ?? undefined}
                    >
                      <LabelChip def={d} />
                    </button>
                  ))}
                  <button
                    type="button"
                    className={`rrd-chip ${selectedChannel === 'sin' ? 'on' : ''}`}
                    onClick={() => setSelectedChannel(selectedChannel === 'sin' ? 'all' : 'sin')}
                    title="Conversaciones sin etiqueta de canal todavía (entran a quienes atienden canales con sin etiqueta)"
                  >
                    Sin canal
                  </button>
                </div>

                {!currentQueue?.brand ? (
                  <div className="rrd-scgrp" role="group" aria-label="Filtrar por marca">
                    <span className="rrd-sclbl">Marca:</span>
                    {(['all', 'cubitt', 'casio'] as const).map((b) => (
                      <button
                        type="button"
                        key={b}
                        className={`rrd-chip ${effectiveBrand === b ? 'on' : ''}`}
                        onClick={() => setSelectedBrand(b)}
                      >
                        {b === 'all' ? 'Ambas' : brandLabel(b)}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Visual Round Robin Track */}
            {activeList.length > 0 ? (
              <div className="rrd-track">
                <div className="rrd-track-h">
                  <span className="rrd-track-t">
                    <Icon name="swap" size="xs" /> Orden del Round Robin · {scopeLabel}
                  </span>
                  <span className="faint" style={{ fontSize: 11.5 }}>
                    {fmt(activeList.length)} elegibles · {fmt(freeSlots)} cupos libres
                  </span>
                </div>
                <div className="rrd-rail">
                  {activeList.map((r, idx) => {
                    const max = r.max_concurrent ?? 0;
                    const pct = max > 0 ? Math.min(100, Math.round((r.open_count / max) * 100)) : 100;
                    const lastIso = lastAssignedFor(r, selectedQueue);
                    return (
                      <div key={r.user_id} className="rrd-step">
                        {idx > 0 ? <span className="rrd-arrow" aria-hidden="true">→</span> : null}
                        <button
                          type="button"
                          className={`rrd-card ${idx === 0 ? 'next' : ''}`}
                          onClick={() => setExpandedRow((cur) => (cur === r.user_id ? null : r.user_id))}
                          title={`${r.full_name ?? r.email} · última ${agoShort(lastIso)} · ${fmt(r.open_count)}/${fmt(max)} abiertas`}
                        >
                          <div className="rrd-card-top">
                            <span className={`rrd-pos sm ${idx === 0 ? 'first' : ''} tnum`}>{idx + 1}</span>
                            <b className="ell">{shortPersonName(r.full_name ?? r.email)}</b>
                            {idx === 0 ? <span className="rrd-next-tag">Sigue</span> : null}
                          </div>
                          <div className="rrd-card-sub tnum">
                            <span>{agoShort(lastIso)}</span>
                            <b>
                              {fmt(r.open_count)}/{fmt(max)}
                            </b>
                          </div>
                          <div className="rrd-bar">
                            <div className={`rrd-bar-fill ${barClass(r.open_count, max)}`} style={{ width: `${pct}%` }} />
                          </div>
                        </button>
                      </div>
                    );
                  })}
                </div>
                {selectedQueue === 'all' && waitingQueues.length > 0 ? (
                  <div className="rrd-wstrip">
                    <span className="faint" style={{ fontSize: 11.5, fontWeight: 600 }}>
                      Con espera ahora:
                    </span>
                    {waitingQueues.map((q) => (
                      <button
                        type="button"
                        key={q.queue_id ?? 'none'}
                        className={`rrd-wpill ${!q.eligible ? 'bad' : 'warn'}`}
                        onClick={() => setSelectedQueue(q.queue_id ?? 'none')}
                      >
                        <b>{q.name}</b>
                        <span className="tnum">{fmt(q.waiting)}</span>
                        {renderWaitingChannels(q.waiting_labels)}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : (
              <div className={`rrd-track ${queueWaiting > 0 ? 'blocked' : 'idle'}`}>
                <div className="rrd-diag">
                  <Icon name="alert" size="sm" />
                  <div className="rrd-diag-b">
                    <b>
                      {scopeLabel}: nadie disponible para recibir
                      {queueWaiting > 0
                        ? ` (${fmt(queueWaiting)} ${queueWaiting === 1 ? 'esperando' : 'esperando'}${oldestIso ? ` · máx ${waitTxt(oldestMin)}` : ''})`
                        : ''}
                    </b>
                    {selectedQueue === 'none' ? (
                      <span className="faint">Ninguna regla de colas tomó estas conversaciones. Revisa las reglas de colas.</span>
                    ) : (
                      <>
                        {currentQueue?.waiting_labels && Object.keys(currentQueue.waiting_labels).length > 0 ? (
                          <div className="rrd-diag-line">
                            <span>En espera por canal:</span>
                            {renderWaitingChannels(currentQueue.waiting_labels)}
                          </div>
                        ) : null}
                        {pausedList.length > 0 ? (
                          <div className="rrd-diag-chips">
                            {pausedList.slice(0, 8).map((r) => (
                              <span key={r.user_id} className="rrd-dchip">
                                <b>{firstName(r)}:</b> {r.reason}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="faint">
                            {scoped.length
                              ? `Nadie de este alcance está en línea ahora (${fmt(scoped.length)} en equipo).`
                              : 'Ningún asesor tiene este alcance (marca, embudo y canal) configurado en Usuarios.'}
                          </span>
                        )}
                      </>
                    )}
                  </div>
                </div>
                {selectedQueue === 'all' && waitingQueues.length > 0 ? (
                  <div className="rrd-wstrip">
                    <span className="faint" style={{ fontSize: 11.5, fontWeight: 600 }}>
                      Colas con espera:
                    </span>
                    {waitingQueues.map((q) => (
                      <button
                        type="button"
                        key={q.queue_id ?? 'none'}
                        className={`rrd-wpill ${!q.eligible ? 'bad' : 'warn'}`}
                        onClick={() => setSelectedQueue(q.queue_id ?? 'none')}
                      >
                        <b>{q.name}</b>
                        <span className="tnum">{fmt(q.waiting)}</span>
                        {renderWaitingChannels(q.waiting_labels)}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            )}

            {/* Search & Quick Status Filters */}
            {selectedQueue !== 'none' ? (
              <div className="rrd-toolbar">
                <input
                  type="search"
                  className="rrd-search"
                  placeholder="Buscar asesor…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="Buscar asesor"
                />
                <div className="rrd-fpills" role="group" aria-label="Filtrar por estado">
                  <button type="button" className={`rrd-fpill ${statusFilter === 'all' ? 'on' : ''}`} onClick={() => setStatusFilter('all')}>
                    Todos ({fmt(scoped.length)})
                  </button>
                  <button type="button" className={`rrd-fpill ${statusFilter === 'active' ? 'on' : ''}`} onClick={() => setStatusFilter('active')}>
                    <i className="g" /> Recibiendo ({fmt(activeList.length)})
                  </button>
                  <button type="button" className={`rrd-fpill ${statusFilter === 'paused' ? 'on' : ''}`} onClick={() => setStatusFilter('paused')}>
                    <i className="y" /> En pausa ({fmt(pausedList.length)})
                  </button>
                  <button type="button" className={`rrd-fpill ${statusFilter === 'alerts' ? 'on' : ''}`} onClick={() => setStatusFilter('alerts')}>
                    <i className="r" /> Con alertas ({fmt(advisorsWithAlerts)})
                  </button>
                  <button
                    type="button"
                    className={`rrd-fpill ${statusFilter === 'inactive' ? 'on' : ''}`}
                    onClick={() => {
                      setStatusFilter('inactive');
                      setInactiveOpen(true);
                    }}
                  >
                    <i className="x" /> Inactivos ({fmt(inactiveList.length)})
                  </button>
                </div>
              </div>
            ) : null}

            {/* Grouped Team List (keeps .rr-list for selectors/tutorials) */}
            <div className="rr-list rrd-groups">
              {/* 1. Active in Round Robin */}
              {fActive.length > 0 ? (
                <section className="rrd-sec">
                  <div className="rrd-sec-h">
                    <span className="rrd-sec-l">
                      <i className="g" /> Recibiendo ahora · Orden de turno <b className="rrd-cnt tnum">{fmt(fActive.length)}</b>
                    </span>
                    <span className="rrd-sec-r">Toca ▾ para ver desglose por canal y embudo</span>
                  </div>
                  <ul className="rrd-ul">{fActive.map((r, i) => renderAdvisorRow(r, i + 1))}</ul>
                </section>
              ) : null}

              {/* 2. Paused / Blocked */}
              {fPaused.length > 0 ? (
                <section className="rrd-sec">
                  <div className="rrd-sec-h">
                    <span className="rrd-sec-l">
                      <i className="y" /> En pausa / No pueden recibir <b className="rrd-cnt tnum">{fmt(fPaused.length)}</b>
                    </span>
                    <span className="rrd-sec-r">Activos en reparto pero frenados por estado, tope o turno</span>
                  </div>
                  <ul className="rrd-ul">{fPaused.map((r) => renderAdvisorRow(r, null))}</ul>
                </section>
              ) : null}

              {/* 3. Offline / Disabled (collapsible) */}
              {fInactive.length > 0 ? (
                <section className="rrd-sec">
                  <button
                    type="button"
                    className="rrd-sec-h clickable"
                    onClick={() => setInactiveOpen(!forceShowInactive)}
                    aria-expanded={forceShowInactive}
                  >
                    <span className="rrd-sec-l">
                      <i className="x" /> Desconectados y fuera del reparto <b className="rrd-cnt tnum">{fmt(fInactive.length)}</b>
                    </span>
                    <span className="rrd-sec-r">
                      {[
                        offlineCount ? `${fmt(offlineCount)} desconectados` : null,
                        awayOffCount ? `${fmt(awayOffCount)} ausentes` : null,
                        offRRCount ? `${fmt(offRRCount)} desactivados` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}{' '}
                      <Icon name={forceShowInactive ? 'up' : 'down'} size="xs" />
                    </span>
                  </button>
                  {forceShowInactive ? <ul className="rrd-ul">{fInactive.map((r) => renderAdvisorRow(r, null))}</ul> : null}
                </section>
              ) : null}

              {!fActive.length && !fPaused.length && !fInactive.length && selectedQueue !== 'none' ? (
                <p className="faint" style={{ fontSize: 12.5, textAlign: 'center', margin: '12px 0' }}>
                  No hay asesores que coincidan con este filtro.
                </p>
              ) : null}
            </div>

            {/* Footer */}
            <div className="rr-foot">
              <span className="faint" style={{ fontSize: 12 }}>
                {unassigned
                  ? 'La cola se reparte sola cada minuto. Al activar el interruptor de alguien solo entra en las colas de su alcance.'
                  : 'No hay conversaciones esperando asesor. Si el cliente habló con alguien en los últimos 60 días, vuelve con esa persona.'}
              </span>
              <button
                type="button"
                className="btn sm pri"
                onClick={distribute}
                disabled={!canEdit || busy !== null || !globalEligibleCount || !unassigned}
              >
                {busy === 'assign' ? 'Repartiendo…' : unassigned ? `Repartir ${fmt(unassigned)} ahora` : 'Repartir pendientes'}
              </button>
            </div>
          </>
        ) : null}
      </div>
    </Modal>
  );
}
