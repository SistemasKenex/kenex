'use client';
import { useCallback, useEffect, useState } from 'react';
import { Icon } from '../Icon';
import { Avatar, ErrorState, Loading, Modal, Toggle, useToast } from '../ui';
import {
  assignQueued,
  clearIdleMark,
  countUnassigned,
  fetchRoundRobin,
  fetchRoundRobinQueues,
  fetchTeamBreakdown,
  type TeamBreakdown,
  releaseUser,
  setRoundRobin,
  type RoundRobinQueue,
  type RoundRobinRow,
} from '@/lib/data/admin';
import { errMsg, fmt, minutesSince, shortTime, waitTxt } from '@/lib/format';
import { ROLE_LABEL } from '@/lib/labels';
import { useSession } from '@/lib/session';
import { LoadBreakdown } from './LoadBreakdown';
import type { Role } from '@/lib/types';

const firstName = (r: RoundRobinRow) => (r.full_name || r.email || '—').split(' ')[0];

/** Top-bar widget: who gets the next conversation; click → advisors with on/off, order and why someone is skipped (0437). */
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
  const [rows, setRows] = useState<RoundRobinRow[] | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [unassigned, setUnassigned] = useState<number | null>(null);
  const [queues, setQueues] = useState<RoundRobinQueue[] | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [bd, setBd] = useState<Record<string, TeamBreakdown>>({});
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
      toast(`${r.full_name ?? r.email} ${on ? 'entra al reparto' : 'sale del reparto'}`);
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

  const order = (rows ?? []).filter((r) => r.next_pos).sort((a, b) => (a.next_pos ?? 0) - (b.next_pos ?? 0));
  const next = order[0];
  const after = order.slice(1, 3);
  const freeSlots = order.reduce((n, r) => n + Math.max(0, (r.max_concurrent ?? 0) - r.open_count), 0);
  const oldest = (queues ?? []).reduce<string | null>((o, q) => (q.oldest_wait_at && (!o || q.oldest_wait_at < o) ? q.oldest_wait_at : o), null);
  const oldestMin = oldest ? minutesSince(oldest) : 0;
  const shownQueues = (queues ?? []).filter((q) => q.waiting > 0 || q.queue_id);
  const byId = new Map((rows ?? []).map((r) => [r.user_id, r]));
  return (
    <Modal title="Reparto de conversaciones" onClose={onClose} width={640}>
      {err ? <ErrorState compact error={err} onRetry={load} /> : null}
      {!rows && !err ? <Loading inline /> : null}
      {rows ? (
        <>
          <div className="rr-kpis">
            <div className={`rr-kpi ${unassigned && !next ? 'bad' : unassigned ? 'warn' : ''}`}>
              <b className="tnum">{unassigned == null ? '…' : fmt(unassigned)}</b>
              <span>En cola sin asignar</span>
            </div>
            <div className={`rr-kpi ${oldestMin >= 30 ? 'bad' : oldestMin >= 10 ? 'warn' : ''}`}>
              <b className="tnum">{oldest ? waitTxt(oldestMin) : '—'}</b>
              <span>Espera más larga</span>
            </div>
            <div className={`rr-kpi ${next ? '' : 'warn'}`}>
              <b className="tnum">{fmt(order.length)}</b>
              <span>Disponibles</span>
            </div>
            <div className="rr-kpi">
              <b className="tnum">{fmt(freeSlots)}</b>
              <span>Cupos libres</span>
            </div>
          </div>
          <div className={`rr-next ${next ? '' : unassigned ? 'none bad' : 'none'}`}>
            <Icon name={next ? 'users' : 'alert'} size="sm" />
            {next ? (
              <span>
                Le toca a <b>{next.full_name ?? next.email}</b>
                {after.length ? (
                  <>
                    {' '}
                    · después {after.map((r, i) => (
                      <span key={r.user_id}>
                        {i ? ', luego ' : ''}
                        <b>{firstName(r)}</b>
                      </span>
                    ))}
                  </>
                ) : (
                  ' · es la única persona disponible'
                )}
              </span>
            ) : unassigned ? (
              <span>
                <b>
                  {fmt(unassigned)} {unassigned === 1 ? 'conversación espera' : 'conversaciones esperan'}
                </b>{' '}
                y nadie puede recibirlas. Hace falta alguien conectado, dentro de su turno y por debajo de su tope.
              </span>
            ) : (
              <span>Nadie está disponible: las conversaciones que la IA pase a una persona quedan sin asignar.</span>
            )}
          </div>

          {shownQueues.length ? (
            <>
              <h4 className="rr-h">Por cola</h4>
              <ul className="rr-queues">
                {shownQueues.map((q) => {
                  const wait = q.oldest_wait_at ? minutesSince(q.oldest_wait_at) : 0;
                  const blocked = q.waiting > 0 && !q.eligible;
                  // who is online in this queue and why they can't take more (reason comes from the team list)
                  const onlineBlocked = (q.member_ids ?? [])
                    .map((id) => byId.get(id))
                    .filter((r): r is RoundRobinRow => !!r && r.online && !r.eligible)
                    .map((r) => `${firstName(r)}: ${(r.reason ?? 'no disponible').toLowerCase()}`);
                  const why = !q.queue_id
                    ? 'Ninguna cola las toma: revisa las reglas de colas'
                    : !q.members
                      ? 'Nadie asignado a esta cola'
                      : !q.members_online
                        ? 'Nadie de esta cola está conectado'
                        : q.members_out_of_scope === q.members_online
                          ? 'Los conectados de esta cola no atienden su marca o embudo: revisa su alcance en Usuarios'
                          : onlineBlocked.length
                            ? onlineBlocked.join(' · ')
                            : 'Nadie disponible';
                  return (
                    <li key={q.queue_id ?? 'none'} className={blocked ? 'bad' : q.waiting ? 'warn' : ''}>
                      <span className="rr-qn">
                        <b className="ell">{q.name}</b>
                        <span className="faint">
                          {q.queue_id ? `${fmt(q.members_online)}/${fmt(q.members)} conectados · ${fmt(q.free_slots)} cupos libres` : 'sin cola asignada'}
                        </span>
                      </span>
                      <span className="rr-qw">
                        {q.waiting ? (
                          <>
                            <b className="tnum">{fmt(q.waiting)} en cola</b>
                            <span className="faint">espera {waitTxt(wait)}</span>
                          </>
                        ) : (
                          <span className="faint">sin cola</span>
                        )}
                      </span>
                      <span className="rr-qx">
                        {q.next_names?.length ? (
                          <span>
                            Sigue <b>{q.next_names[0]}</b>
                            {q.next_names.length > 1 ? <span className="faint"> → {q.next_names.slice(1, 3).join(' → ')}</span> : null}
                          </span>
                        ) : (
                          <span className={blocked ? 'rr-why' : 'faint'}>{why}</span>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : null}

          <h4 className="rr-h">Equipo y orden del reparto</h4>
          <ul className="rr-list" style={{ marginTop: 4 }}>
            {rows.map((r) => (
              <li key={r.user_id} className={r.eligible ? 'ok' : ''}>
                <span className="rr-pos">{r.next_pos ? `${r.next_pos}.` : ''}</span>
                <Avatar name={r.full_name ?? r.email ?? '?'} size="sm" />
                <span className="rr-who">
                  <b className="ell">{r.full_name ?? r.email}</b>
                  <span className="faint">
                    {ROLE_LABEL[r.role as Role] ?? r.role} · {fmt(r.open_count)}/{fmt(r.max_concurrent ?? 0)} abiertas
                    {r.last_assigned_at ? ` · última ${shortTime(r.last_assigned_at)}` : ''}
                  </span>
                  <LoadBreakdown b={bd[r.user_id]} compact />
                </span>
                <span className={`pill ${r.eligible ? 'ok' : r.rr_active ? 'warn' : ''}`} style={{ height: 20, fontSize: 11 }}>
                  {r.eligible ? (r.next_pos === 1 ? 'Le toca' : 'Disponible') : r.reason}
                </span>
                <Toggle checked={r.rr_active} disabled={busy !== null} onChange={(v) => toggle(r, v)} label={`${r.full_name ?? r.email} en el reparto`} />
                {r.open_count > 0 || r.reason === 'Fuera por inactividad' ? (
                  <span className="rr-act">
                    {r.open_count > 0 ? (
                      <button
                        type="button"
                        className={`btn sm ${confirm === r.user_id ? 'danger' : 'ghost'}`}
                        disabled={busy !== null}
                        onClick={() => release(r)}
                        onBlur={() => setConfirm((c) => (c === r.user_id ? null : c))}
                        data-testid="rr-release"
                      >
                        {busy === r.user_id
                          ? 'Reasignando…'
                          : confirm === r.user_id
                            ? `¿Seguro? Quitarle sus ${fmt(r.open_count)} y repartirlas`
                            : `Reasignar sus ${fmt(r.open_count)}`}
                      </button>
                    ) : null}
                    {r.reason === 'Fuera por inactividad' ? (
                      <button type="button" className="btn sm ghost" disabled={busy !== null} onClick={() => readmit(r)}>
                        Devolver al reparto
                      </button>
                    ) : null}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
          <p className="faint" style={{ fontSize: 12, margin: '10px 0 0' }}>
            Reparte por turnos al que lleva más tiempo sin recibir (si el cliente ya habló con alguien en los últimos 60 días, vuelve con esa persona).
            Solo recibe quien está activo, conectado al admin, dentro de su turno si lo tiene y por debajo de su tope.
            «Reasignar» saca a la persona del reparto y reparte sus conversaciones abiertas entre los disponibles; vuelve cuando escribe en un chat o la devuelves.
          </p>
          <div className="rr-foot">
            <span className="faint" style={{ fontSize: 12 }}>
              {unassigned ? 'La cola se reparte sola cada minuto apenas alguien queda disponible.' : 'No hay conversaciones esperando asesor.'}
            </span>
            <button type="button" className="btn sm pri" onClick={distribute} disabled={busy !== null || !next || !unassigned}>
              {busy === 'assign' ? 'Repartiendo…' : unassigned ? `Repartir ${fmt(unassigned)} ahora` : 'Repartir pendientes'}
            </button>
          </div>
        </>
      ) : null}
    </Modal>
  );
}
