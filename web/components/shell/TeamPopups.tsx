'use client';
// Aviso emergente para todo el equipo (0462, Gabriel 7-dic-2026: «después de 30 minutos… una alerta a todos, que el
// asesor tal no ha dado respuesta, para reasignar»). Cada minuto pregunta a team_popups() por asesores que tienen una
// conversación asignada, esperando, sin escribir en 30 min de horario. Cada caso sale una vez por navegador; la alerta
// se cierra sola en la base al reasignar, cerrar o cuando ese asesor escribe.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Modal } from '../ui';
import { fetchTeamPopups, type TeamPopup } from '@/lib/data/analytics';
import { clearIdleMark, fetchMyIdleMark, type IdleMark } from '@/lib/data/admin';
import { brandLabel } from '@/lib/labels';
import { useSession } from '@/lib/session';

const SEEN_KEY = 'kenex.teamPopups.seen';
const minutes = (iso: string) => Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
const ago = (iso: string) => {
  const m = minutes(iso);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

function readSeen(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}

export function TeamPopups() {
  const s = useSession();
  const router = useRouter();
  const enabled = s.status === 'ready';
  const [show, setShow] = useState<TeamPopup[]>([]);
  const seen = useRef<Set<string> | null>(null);
  const [mark, setMark] = useState<IdleMark>(null);

  const load = useCallback(() => {
    if (!enabled) return;
    fetchMyIdleMark().then(setMark, () => undefined);
    fetchTeamPopups(s.country).then(
      (rows) => {
        if (!seen.current) seen.current = readSeen();
        const open = new Set(rows.map((r) => r.event_id));
        const fresh = rows.filter((r) => !seen.current!.has(r.event_id));
        if (fresh.length) {
          setShow((cur) => [...cur.filter((c) => open.has(c.event_id)), ...fresh.filter((f) => !cur.some((c) => c.event_id === f.event_id))]);
          fresh.forEach((f) => seen.current!.add(f.event_id));
          // keep only the ids still open, so the list does not grow forever
          localStorage.setItem(SEEN_KEY, JSON.stringify([...seen.current].filter((id) => open.has(id))));
        } else {
          setShow((cur) => cur.filter((c) => open.has(c.event_id)));
        }
      },
      () => undefined,
    );
  }, [enabled, s.country]);

  useEffect(() => {
    if (!enabled) return;
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [enabled, load]);

  const banner = mark ? (
    <div className="idle-banner" role="alert" data-testid="idle-banner">
      <span>
        {mark.minutes ? (
          <>
            <b>Saliste del reparto por inactividad</b>: {mark.minutes} min sin escribir en ningún chat.
          </>
        ) : (
          <b>Supervisión te sacó del reparto y reasignó tus conversaciones.</b>
        )}
        {mark.released ? ` Tus ${mark.released} conversaciones pasaron a otras personas.` : ''}
      </span>
      <button
        type="button"
        className="btn pri"
        onClick={() => clearIdleMark().then(() => setMark(null), () => undefined)}
      >
        Volver al reparto
      </button>
    </div>
  ) : null;
  if (!show.length) return banner;
  const close = () => setShow([]);
  return (
    <>
    {banner}
    <Modal title={show.length > 1 ? `${show.length} conversaciones sin respuesta del asesor` : 'Conversación sin respuesta del asesor'} onClose={close} width={520}>
      <div className="tpop" data-testid="team-popups">
        <p className="faint" style={{ margin: '0 0 10px', fontSize: 13 }}>
          Hay que reasignarlas: el cliente espera y el asesor no ha escrito.
        </p>
        <ul className="tpop-list">
          {show.map((p) => (
            <li key={p.event_id}>
              <div className="tpop-t">
                <b>{p.asesor ?? 'Un asesor'}</b> no ha respondido <b>#{p.number}</b> · {p.contact} · {brandLabel(p.brand)}
                <div className="faint">Asignada hace {ago(p.assigned_at)}</div>
              </div>
              <button
                type="button"
                className="btn pri"
                onClick={() => {
                  close();
                  router.push(`/inbox?c=${p.conversation_id}`);
                }}
              >
                Abrir
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
    </>
  );
}
