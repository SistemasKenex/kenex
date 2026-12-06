'use client';
// Satisfaction survey form (0448, Gabriel 6-dic-2026: B2 = 0 to 10 + optional comment). Used inside the public chat
// (the survey message carries its token) and on the /s/<token> page linked from WhatsApp and Instagram.
import { useEffect, useState } from 'react';
import { csatGet, csatSubmit, WebchatError, type CsatState } from '@/lib/webchat/adapter';

const SCORES = Array.from({ length: 11 }, (_, i) => i);

export function CsatForm({ token, intro, compact = false }: { token: string; intro?: string | null; compact?: boolean }) {
  const [state, setState] = useState<CsatState | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [score, setScore] = useState<number | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    let alive = true;
    csatGet(token)
      .then((s) => {
        if (!alive) return;
        setState(s);
        if (s.score != null) setScore(s.score);
        if (s.comment) setComment(s.comment);
        if (s.status === 'answered') setDone(true);
      })
      .catch((e) => alive && setLoadErr(e instanceof WebchatError ? e.message : 'No se pudo cargar la encuesta.'));
    return () => {
      alive = false;
    };
  }, [token]);

  const submit = async () => {
    if (score == null) return;
    setBusy(true);
    setErr(null);
    try {
      await csatSubmit(token, score, comment.trim());
      setDone(true);
    } catch (e) {
      setErr(e instanceof WebchatError ? e.message : 'No se pudo enviar. Intenta de nuevo.');
    } finally {
      setBusy(false);
    }
  };

  if (loadErr) return <div className={`csat ${compact ? 'compact' : ''}`}><p className="csat-q">{loadErr === 'Este chat no está disponible en este momento.' ? 'Esta encuesta no está disponible.' : loadErr}</p></div>;
  if (!state) return <div className={`csat ${compact ? 'compact' : ''}`}><p className="csat-q">Cargando encuesta…</p></div>;
  if (state.expired && state.status !== 'answered') return <div className={`csat ${compact ? 'compact' : ''}`}><p className="csat-q">Esta encuesta ya venció. ¡Gracias por escribirnos!</p></div>;

  if (done) {
    return (
      <div className={`csat ${compact ? 'compact' : ''}`} role="status">
        <p className="csat-q">
          <b>¡Gracias por tu respuesta!</b> Tu opinión se toma en cuenta para mejorar cada vez más el servicio.
        </p>
        <p className="csat-mine">
          Tu calificación: <b>{score}/10</b>
          {comment.trim() ? ` · «${comment.trim()}»` : ''}
        </p>
        {state.editable ? (
          <button type="button" className="csat-link" onClick={() => setDone(false)}>
            Cambiar mi respuesta
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div className={`csat ${compact ? 'compact' : ''}`}>
      {intro ? <p className="csat-intro">{intro}</p> : null}
      <p className="csat-q" id={`csat-q-${token}`}>
        ¿Qué tan probable es que recomiendes <b>{state.brand_name}</b> a un amigo o familiar?
      </p>
      <div className="csat-scale" role="radiogroup" aria-labelledby={`csat-q-${token}`}>
        {SCORES.map((n) => (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={score === n}
            aria-label={`${n} de 10`}
            className={`csat-n ${score === n ? 'on' : ''} ${n <= 6 ? 'lo' : n <= 8 ? 'mid' : 'hi'}`}
            onClick={() => setScore(n)}
            disabled={busy}
          >
            {n}
          </button>
        ))}
      </div>
      <div className="csat-ends" aria-hidden="true">
        <span>Nada probable</span>
        <span>Muy probable</span>
      </div>
      {score != null ? (
        <>
          <label className="csat-label" htmlFor={`csat-c-${token}`}>
            {score <= 6 ? '¿Qué podemos mejorar?' : score <= 8 ? '¿Qué nos faltó para un 10?' : '¿Qué fue lo que más te gustó?'} <span>(opcional)</span>
          </label>
          <textarea id={`csat-c-${token}`} className="csat-c" rows={compact ? 2 : 3} maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} disabled={busy} placeholder="Escribe tu comentario…" />
          <button type="button" className="csat-send" onClick={submit} disabled={busy}>
            {busy ? 'Enviando…' : 'Enviar respuesta'}
          </button>
        </>
      ) : null}
      {err ? <p className="csat-err" role="alert">{err}</p> : null}
      <p className="csat-foot">Tu opinión se toma en cuenta para mejorar cada vez más el servicio y es muy importante para nosotros.</p>
    </div>
  );
}
