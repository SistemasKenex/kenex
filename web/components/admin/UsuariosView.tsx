'use client';
import { useMemo, useState } from 'react';
import { Icon } from '../Icon';
import { Avatar, Empty, ErrorState, Modal, SkeletonRows, Toggle, useToast } from '../ui';
import { useSession } from '@/lib/session';
import { useAsync, useNow } from '@/lib/hooks';
import { fetchQueues, fetchTeam, ROLE_ORDER, setQueueMember, updateMembership, type TeamMember } from '@/lib/data/admin';
import { errMsg, fmt } from '@/lib/format';
import { ROLE_LABEL, ROLE_PILL } from '@/lib/labels';
import type { Membership, Role } from '@/lib/types';
import { PRESENCE_LABEL, PRESENCE_PILL, presenceOf } from './EquipoView';

export function UsuariosView() {
  const s = useSession();
  const toast = useToast();
  const now = useNow(60000);
  const team = useAsync(() => fetchTeam(s.country), [s.country], []);
  const queues = useAsync(() => fetchQueues(s.country), [s.country], []);
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<TeamMember | null>(null);
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (team.data ?? []).filter((m) => !t || `${m.profile.full_name ?? ''} ${m.profile.email ?? ''}`.toLowerCase().includes(t));
  }, [team.data, q]);

  return (
    <div className="page">
      <div className="ph-title">
        <div>
          <h2>Usuarios</h2>
          <p>Rol por país, tope de conversaciones simultáneas y colas de cada persona.</p>
        </div>
        <button className="btn pri" disabled title="Invitar crea usuarios en Auth: requiere la Edge Function admin-users (service role en el servidor, nunca en el navegador)">
          <Icon name="plus" size="sm" />
          Invitar
        </button>
      </div>
      <section className="card">
        <div className="card-h">
          <input className="inp" style={{ maxWidth: 320 }} placeholder="Buscar por nombre o correo…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar usuarios" />
          <span className="faint" style={{ marginLeft: 'auto', fontSize: 12 }}>
            {fmt(list.length)} personas · invitar llega con la función admin-users
          </span>
        </div>
        {team.error ? <ErrorState error={`No se pudieron cargar los usuarios: ${team.error}`} onRetry={team.reload} /> : null}
        {team.loading && !team.data ? <SkeletonRows n={4} h={52} /> : null}
        {!team.loading && !team.error && !list.length ? <Empty icon="users" title={q ? 'Nadie coincide con la búsqueda' : 'Sin usuarios en este país'} /> : null}
        {list.length ? (
          <div className="tbl-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>Persona</th>
                  <th>Rol</th>
                  <th>País</th>
                  <th style={{ textAlign: 'right' }}>Tope</th>
                  <th>Colas</th>
                  <th>Estado</th>
                  <th aria-label="Acciones" />
                </tr>
              </thead>
              <tbody>
                {list.map((m) => {
                  const ms = m.memberships.slice().sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role));
                  const st = presenceOf(m, now);
                  return (
                    <tr key={m.profile.id}>
                      <td>
                        <div className="row" style={{ gap: 8 }}>
                          <Avatar name={m.profile.full_name ?? m.profile.email} size="sm" />
                          <div>
                            <b style={{ fontSize: 13 }}>{m.profile.full_name ?? '—'}</b>
                            <div className="faint" style={{ fontSize: 12 }}>
                              {m.profile.email}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td>
                        {ms.map((x) => (
                          <span key={x.id} className={`pill ${ROLE_PILL[x.role]}`} style={{ marginRight: 4 }}>
                            {ROLE_LABEL[x.role]}
                          </span>
                        ))}
                        {m.profile.is_platform_admin ? <span className="pill line">Plataforma</span> : null}
                      </td>
                      <td style={{ fontSize: 12.5 }}>{ms.map((x) => x.country ?? 'Todos').join(', ')}</td>
                      <td style={{ textAlign: 'right' }}>{fmt(Math.max(0, ...ms.map((x) => x.max_concurrent ?? 0)))}</td>
                      <td style={{ fontSize: 12.5 }}>{fmt(m.queues.filter((x) => x.active).length)}</td>
                      <td>
                        <span className={`pill ${PRESENCE_PILL[st]}`}>{PRESENCE_LABEL[st]}</span>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <button className="btn xs" onClick={() => setEdit(m)} disabled={!s.canSupervise}>
                          <Icon name="edit" size="xs" />
                          Editar
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>
      {edit ? (
        <EditUser
          member={edit}
          queues={queues.data ?? []}
          onClose={() => setEdit(null)}
          onSaved={() => {
            team.reload();
            toast('Cambios guardados');
          }}
        />
      ) : null}
    </div>
  );
}

function EditUser({ member, queues, onClose, onSaved }: { member: TeamMember; queues: { id: string; name: string }[]; onClose: () => void; onSaved: () => void }) {
  const s = useSession();
  const toast = useToast();
  const isSelf = member.profile.id === s.userId;
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<Membership[]>(member.memberships);
  const [qm, setQm] = useState(member.queues);

  const patch = (id: string, p: Partial<Membership>) => setRows((xs) => xs.map((x) => (x.id === id ? { ...x, ...p } : x)));
  const saveMemberships = async () => {
    setBusy(true);
    try {
      for (const r of rows) {
        const orig = member.memberships.find((x) => x.id === r.id);
        if (!orig) continue;
        if (orig.role !== r.role || orig.max_concurrent !== r.max_concurrent || orig.active !== r.active) {
          await updateMembership(r.id, { role: r.role, max_concurrent: r.max_concurrent, active: r.active });
        }
      }
      onSaved();
      onClose();
    } catch (e) {
      toast(`No se pudo guardar: ${errMsg(e)}`, 'err');
    } finally {
      setBusy(false);
    }
  };
  const toggleQueue = async (queueId: string, active: boolean) => {
    const existing = qm.find((x) => x.queue_id === queueId);
    try {
      await setQueueMember(queueId, member.profile.id, existing, active);
      setQm((xs) => (existing ? xs.map((x) => (x.queue_id === queueId ? { ...x, active } : x)) : [...xs, { id: `tmp-${queueId}`, queue_id: queueId, user_id: member.profile.id, active, last_assigned_at: null }]));
      onSaved();
    } catch (e) {
      toast(`No se pudo cambiar la cola: ${errMsg(e)}`, 'err');
    }
  };

  return (
    <Modal title={member.profile.full_name ?? member.profile.email ?? 'Usuario'} onClose={onClose} width={560}>
      <h4 style={{ margin: '0 0 8px' }}>Rol y tope</h4>
      {rows.map((r) => (
        <div key={r.id} className="row wrap" style={{ gap: 8, marginBottom: 10 }}>
          <span className="tag">{r.country ?? 'Todos los países'}</span>
          <select className="sel" style={{ width: 150 }} value={r.role} disabled={!s.isAdmin || isSelf} onChange={(e) => patch(r.id, { role: e.target.value as Role })} aria-label="Rol">
            {ROLE_ORDER.map((x) => (
              <option key={x} value={x} disabled={x === 'admin' && !s.profile?.is_platform_admin}>
                {ROLE_LABEL[x]}
              </option>
            ))}
          </select>
          <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
            Tope
            <input
              className="inp"
              type="number"
              min={0}
              max={50}
              style={{ width: 72 }}
              value={r.max_concurrent}
              disabled={!s.canSupervise}
              onChange={(e) => patch(r.id, { max_concurrent: Math.max(0, Math.min(50, Number(e.target.value) || 0)) })}
            />
          </label>
          <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
            <Toggle checked={r.active} onChange={(v) => patch(r.id, { active: v })} label="Membresía activa" disabled={!s.isAdmin || isSelf} />
            Activa
          </label>
        </div>
      ))}
      {isSelf ? <p className="faint" style={{ fontSize: 12 }}>No puedes cambiar tu propio rol ni desactivarte.</p> : null}
      <h4 style={{ margin: '14px 0 8px' }}>Colas</h4>
      {!queues.length ? <p className="faint">Sin colas en este país.</p> : null}
      <div style={{ display: 'grid', gap: 6, marginBottom: 14 }}>
        {queues.map((q) => {
          const on = qm.some((x) => x.queue_id === q.id && x.active);
          return (
            <label key={q.id} className="between" style={{ fontSize: 13 }}>
              <span>{q.name}</span>
              <Toggle checked={on} onChange={(v) => toggleQueue(q.id, v)} label={`Cola ${q.name}`} disabled={!s.canSupervise} />
            </label>
          );
        })}
      </div>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn" onClick={onClose}>
          Cerrar
        </button>
        <button className="btn pri" onClick={saveMemberships} disabled={busy || !s.canSupervise}>
          {busy ? 'Guardando…' : 'Guardar rol y tope'}
        </button>
      </div>
    </Modal>
  );
}
