'use client';
// Aviso para todo el equipo (0462, Gabriel 7-dic-2026: «después de 30 minutos… una alerta a todos, que el asesor tal no
// ha dado respuesta, para reasignar»). Cada minuto pregunta a team_popups() por asesores que tienen una conversación
// asignada, esperando, sin escribir en 30 min de horario; la alerta se cierra sola en la base al reasignar, cerrar o
// cuando ese asesor escribe. 9-dic-2026 (cliente: «que salga cada 20 min… en la esquina inferior derecha como una
// notificación más discreta»): aviso en la esquina (Notice), como máximo una vez cada TEAM_POPUP_EVERY_MIN por usuario,
// compartido entre pestañas; mientras está abierto la lista se actualiza sola.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Notice } from '../ui';
import { fetchTeamPopups, type TeamPopup } from '@/lib/data/analytics';
import { clearIdleMark, fetchMyIdleMark, type IdleMark } from '@/lib/data/admin';
import { brandLabel } from '@/lib/labels';
import { useSession } from '@/lib/session';

/** Minimum minutes between two appearances of the notice for the same user. */
const TEAM_POPUP_EVERY_MIN = 20;
const POLL_MS = 60_000;
const lastShownKey = (userId: string) => `kenex.teamPopups.lastShown:${userId}`;
const minutes = (iso: string) => Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
const ago = (iso: string) => {
  const m = minutes(iso);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

function dueToShow(userId: string): boolean {
  const last = Number(localStorage.getItem(lastShownKey(userId)) ?? 0);
  return Date.now() - last >= TEAM_POPUP_EVERY_MIN * 60_000;
}

export function TeamPopups() {
  const s = useSession();
  const router = useRouter();
  const userId = s.status === 'ready' ? s.userId : null;
  const [show, setShow] = useState<TeamPopup[]>([]);
  const [mark, setMark] = useState<IdleMark>(null);
  const open = useRef(false);

  const load = useCallback(() => {
    if (!userId) return;
    fetchMyIdleMark().then(setMark, () => undefined);
    fetchTeamPopups(s.country).then(
      (rows) => {
        // while open it stays current (resolved cases leave, new ones join); closed, it waits for its turn
        if (!open.current) {
          if (!rows.length || !dueToShow(userId)) return;
          localStorage.setItem(lastShownKey(userId), String(Date.now()));
        }
        open.current = rows.length > 0;
        setShow(rows);
      },
      () => undefined,
    );
  }, [userId, s.country]);

  useEffect(() => {
    if (!userId) return;
    load();
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [userId, load]);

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
  const close = () => {
    open.current = false;
    setShow([]);
  };
  return (
    <>
    {banner}
    <Notice
      title={show.length > 1 ? `${show.length} conversaciones sin respuesta del asesor` : 'Conversación sin respuesta del asesor'}
      onClose={close}
      testId="team-popups"
    >
      <p className="faint" style={{ margin: '0 0 8px', fontSize: 12.5 }}>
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
              className="btn pri sm"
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
    </Notice>
    </>
  );
}
