'use client';
import { useCallback, useEffect, useState } from 'react';
import { Icon } from '../Icon';
import { Avatar, ErrorState, Loading, Modal, Toggle, useToast } from '../ui';
import { assignQueued, clearIdleMark, countUnassigned, fetchRoundRobin, releaseUser, setRoundRobin, type RoundRobinRow } from '@/lib/data/admin';
import { errMsg, fmt, shortTime } from '@/lib/format';
import { ROLE_LABEL } from '@/lib/labels';
import { useSession } from '@/lib/session';
import type { Role } from '@/lib/types';

const firstName = (r: RoundRobinRow) => (r.full_name || r.email || '—').split(' ')[0];

/** Top-bar widget: who gets the next conversation; click → advisors with on/off, order and why someone is skipped (0437). */
export function RoundRobinWidget() {
  const s = useSession();
  const enabled = s.status === 'ready' && s.canSupervise;
  const [rows, setRows] = useState<RoundRobinRow[] | null>(null);
  const [open, setOpen] = useState(false);
  const load = useCallback(() => {
    if (!enabled) return;
    fetchRoundRobin(s.country).then(setRows, () => setRows((r) => r));
  }, [enabled, s.country]);
  useEffect(() => {
    load();
    const t = window.setInterval(load, 60_000);
    return () => window.clearInterval(t);
  }, [load]);
  if (!enabled) return null;
  const next = rows?.find((r) => r.next_pos === 1) ?? null;
  const nOn = rows?.filter((r) => r.eligible).length ?? 0;
  return (
    <>
      <button
        className={`fxbtn rrbtn ${rows && !next ? 'warn' : ''}`}
        onClick={() => setOpen(true)}
        data-testid="round-robin"
        title={next ? `Reparto: le toca a ${next.full_name}` : 'Reparto: nadie disponible, las conversaciones quedan sin asignar'}
        aria-label="Reparto de conversaciones"
      >
        <Icon name={rows && !next ? 'alert' : 'users'} size="xs" />
        <span className="k">Reparto</span>
        <span className="v">{rows ? (next ? firstName(next) : 'Nadie') : '…'}</span>
        {rows ? <span className="d">· {fmt(nOn)} disponibles</span> : null}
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
  const [confirm, setConfirm] = useState<string | null>(null);
  const load = useCallback(() => {
    fetchRoundRobin(s.country).then(
      (r) => (setRows(r), setErr('')),
      (e) => setErr(errMsg(e)),
    );
    countUnassigned(s.country).then(setUnassigned, () => setUnassigned(null));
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

  const next = rows?.find((r) => r.next_pos === 1);
  return (
    <Modal title="Reparto de conversaciones" onClose={onClose} width={560}>
      {err ? <ErrorState compact error={err} onRetry={load} /> : null}
      {!rows && !err ? <Loading inline /> : null}
      {rows ? (
        <>
          <div className={`rr-next ${next ? '' : 'none'}`}>
            <Icon name={next ? 'users' : 'alert'} size="sm" />
            {next ? (
              <span>
                La próxima conversación le toca a <b>{next.full_name ?? next.email}</b>
              </span>
            ) : (
              <span>Nadie está disponible: las conversaciones que la IA pase a una persona quedan sin asignar.</span>
            )}
          </div>
          <ul className="rr-list">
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
            <span className="tnum">
              Sin asignar ahora: <b>{unassigned == null ? '…' : fmt(unassigned)}</b>
            </span>
            <button type="button" className="btn sm pri" onClick={distribute} disabled={busy !== null || !next || !unassigned}>
              {busy === 'assign' ? 'Repartiendo…' : 'Repartir pendientes'}
            </button>
          </div>
        </>
      ) : null}
    </Modal>
  );
}
