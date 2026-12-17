'use client';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { Icon } from '../Icon';
import { Avatar, BrandTag, Empty, ErrorState, Loading, Ratio, SkeletonRows, SortTh, Vert, useToast } from '../ui';
import { useSession } from '@/lib/session';
import { useAsync, useNow } from '@/lib/hooks';
import { LoadBreakdown } from '../shell/LoadBreakdown';
import { useRealtime } from '@/lib/realtime';
import { capOf, fetchAssignmentEvents, fetchNextEligible, fetchQueues, fetchSettings, fetchTeam, fetchTeamBreakdown, fetchRebalancePreview, setPresenceOf, setRebalance, setTeamMinutes, queueNamesOf, type Rebalance, type TeamMember } from '@/lib/data/admin';
import { useNames } from '@/lib/data/profiles';
import { errMsg, fmt, minutesSince, shortTime, waitTxt } from '@/lib/format';
import { ROLE_LABEL, ROLE_PILL } from '@/lib/labels';
import { presenceAction, presenceResultText } from '@/lib/presenceControl';
import type { AssignmentEvent, Queue, Vertical } from '@/lib/types';

const REASON_LABEL: Record<string, string> = {
  ai_handoff: 'Traspaso de la IA',
  new: 'Nueva',
  returning: 'Cliente que vuelve',
  reassign_idle: 'Reasignada por inactividad',
  manual: 'Asignación manual',
  shift_end: 'Fin de turno',
  take: 'La tomó el asesor',
  rebalance: 'Reordenamiento de carga',
};
const RESULT_PILL: Record<string, string> = { assigned: 'ok', queued: 'warn', failed: 'bad' };
const RESULT_LABEL: Record<string, string> = { assigned: 'Asignada', queued: 'En cola', failed: 'Falló' };

export function presenceOf(m: TeamMember, now: number): 'online' | 'away' | 'offline' {
  const p = m.presence;
  if (!p || !p.last_seen_at) return 'offline';
  if (now && minutesSince(p.last_seen_at, now) > 3) return 'offline';
  return p.status;
}
export const PRESENCE_LABEL = { online: 'En línea', away: 'Ausente', offline: 'Desconectado' } as const;
export const PRESENCE_PILL = { online: 'ok', away: 'warn', offline: '' } as const;

type SortKey = 'name' | 'status' | 'load' | 'queues';
const PRESENCE_RANK = { online: 2, away: 1, offline: 0 } as const;
const ROLE_ORDER = ['admin', 'supervisor', 'agent', 'campaigns'];

export function EquipoView() {
  const s = useSession();
  const now = useNow(30000);
  const queues = useAsync(() => fetchQueues(s.country), [s.country], []);
  const team = useAsync(() => fetchTeam(s.country), [s.country], []);
  // 0508: alert / channel / funnel per advisor (refreshes with the team)
  const breakdown = useAsync(() => fetchTeamBreakdown(s.country), [s.country, team.data], {});
  // click on someone in «Equipo en vivo» → only their assignments
  const [who, setWho] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'load', dir: 'desc' });
  const onSort = (k: SortKey) => setSort((x) => (x.key === k ? { key: k, dir: x.dir === 'asc' ? 'desc' : 'asc' } : { key: k, dir: k === 'name' ? 'asc' : 'desc' }));
  const events = useAsync(() => fetchAssignmentEvents(s.country, who ? 60 : 40, who), [s.country, who], []);
  const rt = useRealtime<AssignmentEvent & Record<string, unknown>>('equipo-events', [{ table: 'assignment_events', event: 'INSERT', filter: `country=eq.${s.country}` }], (p) => {
    const row = p.new as AssignmentEvent;
    if (row?.id && (!who || row.user_id === who)) events.setData((xs) => [row, ...(xs ?? []).filter((x) => x.id !== row.id)].slice(0, 60));
    team.reload();
  });
  const names = useNames((events.data ?? []).flatMap((e) => [e.user_id, e.actor_id]), s.country);
  const queueName = useMemo(() => new Map((queues.data ?? []).map((q) => [q.id, q.name])), [queues.data]);
  const people = (team.data ?? []).filter((m) => m.memberships.some((x) => x.role !== 'campaigns'));
  const online = people.filter((m) => presenceOf(m, now) === 'online').length;
  const qNames = (m: TeamMember) => queueNamesOf(m, queues.data ?? []);
  const sorted = [...people].sort((a, b) => {
    const nameA = (a.profile.full_name ?? a.profile.email ?? '').toLocaleLowerCase('es');
    const nameB = (b.profile.full_name ?? b.profile.email ?? '').toLocaleLowerCase('es');
    let d = 0;
    if (sort.key === 'name') d = nameA.localeCompare(nameB, 'es');
    else if (sort.key === 'status') d = PRESENCE_RANK[presenceOf(a, now)] - PRESENCE_RANK[presenceOf(b, now)] || (a.presence?.last_seen_at ?? '').localeCompare(b.presence?.last_seen_at ?? '');
    else if (sort.key === 'load') d = (a.load ?? 0) - (b.load ?? 0);
    else d = qNames(a).length - qNames(b).length || qNames(a).join(', ').localeCompare(qNames(b).join(', '), 'es');
    return (sort.dir === 'asc' ? d : -d) || nameA.localeCompare(nameB, 'es');
  });
  // 0585 (PEN-15800): administrators connect / disconnect advisors (the database checks equipo.presence)
  const canPresence = s.can('equipo', 'presence');
  const toast = useToast();
  const [presenceBusy, setPresenceBusy] = useState<string | null>(null);
  async function changePresence(m: TeamMember) {
    const act = presenceAction(m.presence?.status);
    setPresenceBusy(m.profile.id);
    try {
      const res = await setPresenceOf(s.country, m.profile.id, act.to);
      toast(presenceResultText((m.profile.full_name ?? m.profile.email ?? 'Asesor').split(' ')[0], res));
      team.reload();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setPresenceBusy(null);
    }
  }
  const whoName = who ? (people.find((m) => m.profile.id === who)?.profile.full_name ?? names(who) ?? 'Asesor') : null;

  return (
    <div className="page" style={{ maxWidth: 'none' }}>
      <div className="ph-title">
        <div>
          <h2>Reparto</h2>
          <p>A quién le toca la próxima conversación de cada cola (round robin), quién está conectado y cada asignación en vivo.</p>
        </div>
        <span className={`pill ${rt === 'live' ? 'live' : ''}`}>
          {rt === 'live' ? <span className="d" /> : null}
          {rt === 'live' ? 'En vivo' : rt === 'error' ? 'Sin tiempo real' : 'Conectando…'}
        </span>
      </div>
      <InactivityCard />
      <RebalanceCard />
      <h3 style={{ fontSize: 14, margin: '0 0 8px' }}>Le toca · por cola</h3>
      {queues.error ? <ErrorState error={`No se pudieron cargar las colas: ${queues.error}`} onRetry={queues.reload} /> : null}
      {queues.loading ? <Loading inline /> : null}
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 12, marginBottom: 20 }}>
        {(queues.data ?? []).map((q) => (
          <QueueCard key={q.id} q={q} version={(events.data ?? []).length} />
        ))}
      </div>
      <div className="grid split-m" style={{ gridTemplateColumns: 'minmax(0,1.5fr) minmax(0,1fr)', gap: 16, alignItems: 'start' }}>
        <section className="card">
          <div className="card-h">
            <h3 style={{ flex: 1 }}>Equipo en vivo</h3>
            <span className="faint" style={{ fontSize: 12 }}>
              {fmt(online)} de {fmt(people.length)} en línea
            </span>
          </div>
          {team.error ? <ErrorState error={`No se pudo cargar el equipo: ${team.error}`} onRetry={team.reload} /> : null}
          {team.loading && !team.data ? <SkeletonRows n={4} h={48} /> : null}
          {!team.loading && !team.error && !people.length ? <Empty icon="users" title="Sin personas con rol en este país" /> : null}
          {people.length ? (
            <div className="tbl-wrap">
              <table className="t mcards">
                <thead>
                  <tr>
                    <SortTh k="name" label="Persona" sort={sort} onSort={onSort} />
                    <SortTh k="status" label="Estado" sort={sort} onSort={onSort} />
                    <SortTh k="load" label="Carga" sort={sort} onSort={onSort} right />
                    <SortTh k="queues" label="Colas" sort={sort} onSort={onSort} />
                  </tr>
                </thead>
                <tbody>
                  {sorted.map((m) => {
                    const st = presenceOf(m, now);
                    const role = m.memberships.map((x) => x.role).sort((a, b) => ROLE_ORDER.indexOf(a) - ROLE_ORDER.indexOf(b))[0];
                    const qs = qNames(m);
                    const on = who === m.profile.id;
                    return (
                      <tr
                        key={m.profile.id}
                        className={`eq-row ${on ? 'on' : ''}`}
                        aria-selected={on}
                        tabIndex={0}
                        title={on ? 'Quitar el filtro de asignaciones' : 'Ver solo las asignaciones de esta persona'}
                        onClick={() => setWho(on ? null : m.profile.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setWho(on ? null : m.profile.id);
                          }
                        }}
                      >
                        <td>
                          <div className="row" style={{ gap: 8 }}>
                            <Avatar name={m.profile.full_name ?? m.profile.email} size="sm" />
                            <div>
                              <b style={{ fontSize: 13 }}>{m.profile.full_name ?? m.profile.email}</b>
                              <div>{role ? <span className={`pill ${ROLE_PILL[role]}`}>{ROLE_LABEL[role]}</span> : null}</div>
                            </div>
                          </div>
                        </td>
                        <td data-label="Estado">
                          <span className={`pill ${PRESENCE_PILL[st]}`}>{PRESENCE_LABEL[st]}</span>
                          {m.presence?.last_seen_at && st !== 'online' ? <div className="faint" style={{ fontSize: 11 }}>visto {shortTime(m.presence.last_seen_at)}</div> : null}
                          {canPresence && m.profile.id !== s.userId ? (
                            <button
                              type="button"
                              className={`btn sm ${presenceAction(m.presence?.status).to === 'away' ? 'ghost' : ''}`}
                              style={{ marginTop: 4 }}
                              disabled={presenceBusy !== null}
                              data-testid="eq-presence"
                              title={presenceAction(m.presence?.status).to === 'away' ? 'Deja de recibir conversaciones nuevas hasta que lo vuelvan a conectar' : 'Vuelve a recibir conversaciones'}
                              onClick={(e) => {
                                e.stopPropagation();
                                void changePresence(m);
                              }}
                              onKeyDown={(e) => e.stopPropagation()}
                            >
                              {presenceBusy === m.profile.id ? 'Guardando…' : presenceAction(m.presence?.status).label}
                            </button>
                          ) : null}
                        </td>
                        <td data-label="Carga" style={{ textAlign: 'right' }}>
                          <Ratio n={m.load} of={capOf(m)} />
                          <div style={{ textAlign: 'left' }}>
                            <LoadBreakdown b={breakdown.data?.[m.profile.id]} compact />
                          </div>
                        </td>
                        <td data-label="Colas" style={{ fontSize: 12 }}>{qs.length ? qs.join(', ') : <span className="faint">Ninguna</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
          <p className="faint" style={{ fontSize: 12, padding: '0 16px 12px', margin: 0 }}>
            Para recibir conversaciones hace falta estar en línea, dentro de un turno cargado y por debajo del tope. Sin turnos cargados nadie es elegible.
          </p>
        </section>
        <section className="card">
          <div className="card-h">
            <h3 style={{ flex: 1 }}>Asignaciones</h3>
            {who ? (
              <span className="pill info eq-who">
                de {whoName}
                <button type="button" className="iconbtn" onClick={() => setWho(null)} aria-label="Ver las de todo el equipo">
                  <Icon name="x" size="xs" />
                </button>
              </span>
            ) : (
              <span className="faint" style={{ fontSize: 12 }}>
                Todo el equipo · toca a alguien para filtrar
              </span>
            )}
          </div>
          {events.error ? <ErrorState error={`No se pudieron cargar las asignaciones: ${events.error}`} onRetry={events.reload} /> : null}
          {events.loading && !events.data ? <SkeletonRows n={5} h={40} /> : null}
          {!events.loading && !events.error && !(events.data ?? []).length ? <Empty icon="swap" title={who ? `${whoName} no tiene asignaciones registradas` : 'Sin asignaciones todavía'} /> : null}
          <div style={{ padding: '0 12px 12px' }}>
            {(events.data ?? []).map((e) => (
              <div key={e.id} style={{ padding: '8px 4px', borderTop: '1px solid var(--line-2)', fontSize: 12.5 }}>
                <div className="between">
                  <span>
                    <span className={`pill ${RESULT_PILL[e.result] ?? ''}`}>{RESULT_LABEL[e.result] ?? e.result}</span> <b>{e.user_id ? (names(e.user_id) ?? 'Asesor') : 'Sin asignar'}</b>
                  </span>
                  <span className="faint">{shortTime(e.created_at)}</span>
                </div>
                <div className="faint" style={{ marginTop: 2 }}>
                  {REASON_LABEL[e.reason] ?? e.reason} · {e.queue_id ? (queueName.get(e.queue_id) ?? 'cola') : 'sin cola'}
                  {e.eligible_count != null ? ` · ${fmt(e.eligible_count)} elegibles` : ''} ·{' '}
                  <Link href={`/inbox?c=${e.conversation_id}`} style={{ color: 'inherit' }}>
                    ver conversación
                  </Link>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}

function QueueCard({ q, version }: { q: Queue; version: number }) {
  const next = useAsync(() => fetchNextEligible(q.id, 3), [q.id, version], []);
  const now = useNow(60000);
  return (
    <section className="card" style={{ padding: 12 }}>
      <div className="between" style={{ marginBottom: 8, gap: 6 }}>
        <b style={{ fontSize: 13 }}>{q.name}</b>
        <span className="row" style={{ gap: 4 }}>
          {q.brand ? <BrandTag brand={q.brand} /> : null}
          {q.vertical ? <Vert v={q.vertical as Vertical} dotOnly /> : null}
        </span>
      </div>
      {next.error ? <ErrorState compact error={next.error} onRetry={next.reload} /> : null}
      {next.loading && !next.data ? <Loading inline /> : null}
      {!next.loading && !next.error && !(next.data ?? []).length ? (
        <p className="faint" style={{ fontSize: 12, margin: 0 }}>
          <Icon name="alert" size="xs" /> Nadie elegible ahora: las nuevas quedan en cola.
        </p>
      ) : null}
      {(next.data ?? []).map((r) => (
        <div key={r.user_id} className="row" style={{ gap: 8, padding: '4px 0' }}>
          <span className="pill" style={{ minWidth: 22, justifyContent: 'center' }}>
            {r.pos}
          </span>
          <Avatar name={r.full_name} size="xs" />
          <span style={{ flex: 1, fontSize: 12.5, fontWeight: r.pos === 1 ? 700 : 500 }}>{r.full_name ?? 'Asesor'}</span>
          <span className="faint" style={{ fontSize: 11.5 }}>
            {fmt(r.open_count)}/{fmt(r.max_concurrent)} · {r.last_assigned_at && now ? `hace ${waitTxt(minutesSince(r.last_assigned_at, now))}` : 'sin asignaciones'}
          </span>
        </div>
      ))}
    </section>
  );
}

/**
 * Inactividad (0463, Gabriel 7-dic): minutos sin escribir en ningún chat (en horario) para que las conversaciones de
 * un usuario vuelvan al reparto, y minutos para el aviso emergente «asesor sin responder» (0462).
 */
function InactivityCard() {
  const s = useSession();
  const toast = useToast();
  const st = useAsync(() => fetchSettings(['advisor_inactive_release_minutes', 'advisor_idle_minutes']), [], []);
  const val = (k: string, d: number) => {
    const v = (st.data ?? []).find((x) => x.key === k)?.value;
    return typeof v === 'number' ? v : Number(v ?? d);
  };
  const [release, setRelease] = useState('');
  const [popup, setPopup] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!st.data) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load the stored values into the inputs
    setRelease(String(val('advisor_inactive_release_minutes', 60)));
    setPopup(String(val('advisor_idle_minutes', 30)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st.data]);
  const save = async () => {
    setSaving(true);
    try {
      await setTeamMinutes('advisor_inactive_release_minutes', Number(release));
      await setTeamMinutes('advisor_idle_minutes', Number(popup));
      toast('Minutos guardados');
      st.reload();
    } catch (e) {
      toast(`No se pudo guardar: ${errMsg(e)}`, 'err');
    } finally {
      setSaving(false);
    }
  };
  const changed = st.data && (Number(release) !== val('advisor_inactive_release_minutes', 60) || Number(popup) !== val('advisor_idle_minutes', 30));
  return (
    <section className="card inact" data-testid="inactividad">
      <div className="card-h">
        <h3 style={{ flex: 1 }}>Inactividad</h3>
        {s.can('equipo', 'edit') ? (
          <button type="button" className="btn pri" onClick={save} disabled={saving || !changed}>
            {saving ? 'Guardando…' : 'Guardar'}
          </button>
        ) : null}
      </div>
      {st.error ? <ErrorState compact error={st.error} onRetry={st.reload} /> : null}
      <div className="inact-grid">
        <label className="fld">
          <span>Aviso a todo el equipo cuando un asesor no responde en</span>
          <span className="inact-in">
            <input className="inp" type="number" min={5} max={480} value={popup} onChange={(e) => setPopup(e.target.value)} disabled={!s.can('equipo', 'edit')} />
            min
          </span>
          <small className="faint">Sale un aviso emergente con el asesor y la conversación, para reasignarla.</small>
        </label>
        <label className="fld">
          <span>Devolver al reparto las conversaciones de quien no escribe en ningún chat en</span>
          <span className="inact-in">
            <input className="inp" type="number" min={0} max={480} value={release} onChange={(e) => setRelease(e.target.value)} disabled={!s.can('equipo', 'edit')} />
            min
          </span>
          <small className="faint">
            {Number(release) === 0
              ? 'Apagado.'
              : 'Esa persona sale del reparto hasta que escriba en un chat o pulse «Volver al reparto». Solo cuenta dentro del horario de atención.'}
          </small>
        </label>
      </div>
    </section>
  );
}

/**
 * Reordenamiento de carga (0522, Gabriel 9-dic): cada 30 min, en horario, quien tiene más de «high» abiertas cede las
 * que no ha respondido a quien tiene menos de «low» (misma cola, conectado, en turno), hasta que llegue a «fill».
 */
function RebalanceCard() {
  const s = useSession();
  const toast = useToast();
  const st = useAsync(() => fetchSettings(['rebalance']), [], []);
  const stored = (st.data ?? []).find((x) => x.key === 'rebalance')?.value as Partial<Rebalance> | undefined;
  const [f, setF] = useState<Rebalance | null>(null);
  const [saving, setSaving] = useState(false);
  const preview = useAsync(() => fetchRebalancePreview(), [], null);
  useEffect(() => {
    if (!st.data) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load the stored values into the inputs
    setF({ enabled: stored?.enabled ?? false, low: Number(stored?.low ?? 5), high: Number(stored?.high ?? 35), fill: Number(stored?.fill ?? 15) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st.data]);
  const canEdit = s.can('equipo', 'edit');
  const changed = f && stored && (f.enabled !== stored.enabled || f.low !== Number(stored.low) || f.high !== Number(stored.high) || f.fill !== Number(stored.fill));
  const save = async () => {
    if (!f) return;
    setSaving(true);
    try {
      await setRebalance(f);
      toast('Reordenamiento guardado');
      st.reload();
      preview.reload();
    } catch (e) {
      toast(`No se pudo guardar: ${errMsg(e)}`, 'err');
    } finally {
      setSaving(false);
    }
  };
  const num = (k: 'low' | 'high' | 'fill', label: string, hint: string) => (
    <label className="fld">
      <span>{label}</span>
      <span className="inact-in">
        <input className="inp" type="number" min={1} max={200} value={f?.[k] ?? ''} onChange={(e) => f && setF({ ...f, [k]: Number(e.target.value) })} disabled={!canEdit} />
        abiertas
      </span>
      <small className="faint">{hint}</small>
    </label>
  );
  return (
    <section className="card inact" data-testid="reordenamiento">
      <div className="card-h">
        <h3 style={{ flex: 1 }}>Reordenamiento de carga (cada 30 min)</h3>
        <label className="row" style={{ gap: 6 }}>
          <input type="checkbox" checked={!!f?.enabled} onChange={(e) => f && setF({ ...f, enabled: e.target.checked })} disabled={!canEdit} />
          {f?.enabled ? 'Encendido' : 'Apagado'}
        </label>
        {canEdit ? (
          <button type="button" className="btn pri" onClick={save} disabled={saving || !changed}>
            {saving ? 'Guardando…' : 'Guardar'}
          </button>
        ) : null}
      </div>
      {st.error ? <ErrorState compact error={st.error} onRetry={st.reload} /> : null}
      <div className="inact-grid">
        {num('high', 'Cede quien tiene más de', 'Entrega las que no ha respondido, la que más espera primero, sin bajar de este número.')}
        {num('low', 'Recibe quien tiene menos de', 'Solo si está en la misma cola, conectado, en turno y con alcance sobre esa conversación.')}
        {num('fill', 'Le llegan hasta', 'Tope por ronda para quien recibe.')}
      </div>
      {preview.data ? (
        <p className="faint" style={{ fontSize: 12.5, margin: '4px 16px 12px' }}>
          Si corriera ahora: {preview.data.moved ? `${fmt(preview.data.moved)} conversaciones (${preview.data.pairs.map((p) => `${p.from} → ${p.to}: ${p.n}`).join(' · ')})` : 'nada que mover (nadie con poca carga conectado en las colas de quienes están llenos)'}.
        </p>
      ) : null}
    </section>
  );
}
