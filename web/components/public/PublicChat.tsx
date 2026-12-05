'use client';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon';
import { clearSession, loadSession, saveSession, webchat, WebchatError, type StoredSession } from '@/lib/webchat/adapter';
import { clockTime, usd, uuid } from '@/lib/format';
import { AGENT_PERSONA, cardEchoesTitle, storeName } from '@/lib/labels';
import type { ProductCardPayload, WebchatMessage } from '@/lib/types';

type Local = WebchatMessage & { local?: 'sending' | 'failed' };

const POLL_VISIBLE_MS = 1700;
const POLL_HIDDEN_MS = 12000;
const POLL_MAX_BACKOFF_MS = 15000;
const MAX_LEN = 2000;

function brandFrom(slug: string, b?: string | null): 'cubitt' | 'casio' {
  const v = (b ?? '').toLowerCase();
  if (v === 'casio' || v === 'cubitt') return v;
  return slug.toLowerCase().startsWith('casio') ? 'casio' : 'cubitt';
}
function cardsOf(payload: unknown): ProductCardPayload[] {
  if (!payload || typeof payload !== 'object') return [];
  const p = payload as { cards?: unknown };
  if (Array.isArray(p.cards)) return p.cards as ProductCardPayload[];
  if (Array.isArray(payload)) return payload as ProductCardPayload[];
  return [payload as ProductCardPayload];
}
function merge(prev: Local[], incoming: WebchatMessage[]): Local[] {
  if (!incoming.length) return prev;
  const out = [...prev];
  for (const m of incoming) {
    const i = out.findIndex((x) => x.id === m.id || (m.client_msg_id && x.client_msg_id === m.client_msg_id));
    if (i >= 0) out[i] = { ...m };
    else out.push(m);
  }
  return out.sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
}

export function PublicChat() {
  const { slug: raw } = useParams<{ slug: string }>();
  const slug = decodeURIComponent(raw ?? '').toLowerCase();
  const [sess, setSess] = useState<StoredSession | null>(null);
  const [ready, setReady] = useState(false);
  const [msgs, setMsgs] = useState<Local[]>([]);
  const [typing, setTyping] = useState(false);
  const [awaiting, setAwaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [starting, setStarting] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const afterRef = useRef<string | null>(null);
  const brand = brandFrom(slug, sess?.brand);
  const title = sess?.title ?? `${brand === 'casio' ? 'Casio' : 'Cubitt'} Venezuela`;

  // Restore a previous session for this link (localStorage).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read browser storage once on mount
    setSess(loadSession(slug));
    setReady(true);
  }, [slug]);

  useEffect(() => {
    document.title = `${title} · Chat`;
  }, [title]);

  const scrollDown = useCallback(() => {
    requestAnimationFrame(() => bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight, behavior: 'smooth' }));
  }, []);

  // Polling with backoff when the tab is hidden or the function fails.
  useEffect(() => {
    if (!sess) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let fails = 0;
    const tick = async () => {
      if (!alive) return;
      try {
        const r = await webchat.poll(sess.token, afterRef.current);
        if (!alive) return;
        fails = 0;
        setError(null);
        const fresh = r.messages ?? [];
        if (fresh.length) {
          const last = fresh[fresh.length - 1].created_at;
          if (!afterRef.current || last > afterRef.current) afterRef.current = last;
          setMsgs((p) => merge(p, fresh));
          if (fresh.some((m) => m.direction === 'out')) setAwaiting(false);
          scrollDown();
        }
        setTyping(Boolean(r.typing));
      } catch (e) {
        if (!alive) return;
        if (e instanceof WebchatError && (e.status === 401 || e.status === 410)) {
          clearSession(slug);
          setSess(null);
          setMsgs([]);
          afterRef.current = null;
          setError('Tu sesión de chat venció. Escríbenos de nuevo para continuar.');
          return;
        }
        fails++;
        if (fails >= 3) setError(e instanceof Error ? e.message : 'No pudimos actualizar el chat.');
      }
      const base = document.hidden ? POLL_HIDDEN_MS : POLL_VISIBLE_MS;
      const wait = Math.min(POLL_MAX_BACKOFF_MS, base * 2 ** Math.min(fails, 4));
      timer = setTimeout(tick, wait);
    };
    tick();
    const onVis = () => {
      if (!document.hidden && timer) {
        clearTimeout(timer);
        timer = setTimeout(tick, 50);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [sess, slug, scrollDown]);

  // Typing fallback: show dots while waiting for the first reply after sending (max 30 s).
  useEffect(() => {
    if (!awaiting) return;
    const t = setTimeout(() => setAwaiting(false), 30000);
    return () => clearTimeout(t);
  }, [awaiting]);

  const start = async (withData: boolean) => {
    setStarting(true);
    setError(null);
    try {
      const r = await webchat.start({ slug, name: withData ? name.trim() : undefined, phone: withData ? phone.trim() : undefined });
      const s: StoredSession = { token: r.session_token, conversationId: r.conversation_id, brand: r.brand ?? null, title: r.title ?? null, mock: webchat.mock };
      saveSession(slug, s);
      afterRef.current = null;
      if (r.welcome) setMsgs([{ id: `welcome-${r.conversation_id}`, direction: 'out', author_type: 'ai', kind: 'text', body: r.welcome, created_at: new Date(0).toISOString() }]);
      setSess(s);
      return s;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No pudimos iniciar el chat.');
      return null;
    } finally {
      setStarting(false);
    }
  };

  const send = async (retry?: Local) => {
    const body = (retry?.body ?? text).trim().slice(0, MAX_LEN);
    if (!body) return;
    const s = sess ?? (await start(false));
    if (!s) return;
    const id = retry?.client_msg_id ?? uuid();
    const local: Local = { id: retry?.id ?? `local-${id}`, client_msg_id: id, direction: 'in', author_type: 'contact', kind: 'text', body, created_at: retry?.created_at ?? new Date().toISOString(), local: 'sending' };
    setMsgs((p) => (retry ? p.map((m) => (m.id === retry.id ? local : m)) : [...p, local]));
    if (!retry) setText('');
    scrollDown();
    try {
      const r = await webchat.send(s.token, id, body);
      setMsgs((p) => p.map((m) => (m.client_msg_id === id ? { ...(r.message ?? m), local: undefined } : m)));
      setAwaiting(true);
    } catch (e) {
      setMsgs((p) => p.map((m) => (m.client_msg_id === id ? { ...m, local: 'failed' } : m)));
      setError(e instanceof Error ? e.message : 'No se pudo enviar.');
    }
  };

  const showPrechat = ready && !sess && !msgs.length;

  return (
    <div className={`pub ${brand === 'casio' ? 'casio' : ''}`}>
      <div className="pub-app">
        {webchat.mock ? <span className="pub-mockbadge">Simulado</span> : null}
        <header className="pub-h">
          <span className="lg" style={{ background: 'var(--brand)' }}>
            C
          </span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="t">{title}</div>
            <div className="s">
              <span className="pulse" style={{ width: 6, height: 6, boxShadow: 'none' }} />
              Responde al instante · IA + equipo
            </div>
          </div>
        </header>
        <div className="pub-body" ref={bodyRef} aria-live="polite">
          {!ready ? null : (
            <>
              {showPrechat ? (
                <>
                  <div className="pub-b in">¡Hola! Soy {AGENT_PERSONA}, asistente virtual de {storeName(brand)}. Te ayudo con modelos, precios, pedidos y garantías.</div>
                  <form
                    className="pub-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      start(true);
                    }}
                  >
                    <div style={{ fontSize: 12.5, fontWeight: 600 }}>Para seguirte por WhatsApp (opcional)</div>
                    <div className="row" style={{ gap: 6, marginTop: 0 }}>
                      <div style={{ flex: 1 }}>
                        <label htmlFor="pf-n">Nombre</label>
                        <input id="pf-n" value={name} onChange={(e) => setName(e.target.value)} autoComplete="given-name" maxLength={80} />
                      </div>
                      <div style={{ flex: 1.3 }}>
                        <label htmlFor="pf-p">WhatsApp</label>
                        <input id="pf-p" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" autoComplete="tel" placeholder="0414 123 4567" maxLength={24} />
                      </div>
                    </div>
                    <div className="row">
                      <button className="btn sm" type="submit" disabled={starting} style={{ flex: 1, justifyContent: 'center', borderRadius: 99, background: 'var(--brand)', borderColor: 'var(--brand)', color: '#fff' }}>
                        {starting ? 'Conectando…' : 'Empezar chat'}
                      </button>
                      <button className="btn sm ghost" type="button" disabled={starting} style={{ color: '#52525B' }} onClick={() => start(false)}>
                        Seguir sin datos
                      </button>
                    </div>
                  </form>
                </>
              ) : null}
              {msgs.map((m) => (
                <Bubble key={m.id} m={m} onRetry={() => send(m)} />
              ))}
              {typing || awaiting ? (
                <div className="pub-typing" aria-label="Escribiendo…">
                  <i />
                  <i />
                  <i />
                </div>
              ) : null}
              {error ? (
                <div className="pub-err" role="alert">
                  <Icon name="alert" size="sm" />
                  <span>{error}</span>
                </div>
              ) : null}
            </>
          )}
        </div>
        <form
          className="pub-in"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Escribe tu mensaje…" aria-label="Mensaje" maxLength={MAX_LEN} disabled={starting} />
          <button type="submit" aria-label="Enviar" disabled={!text.trim() || starting}>
            <Icon name="send" />
          </button>
        </form>
        <div className="pub-legal">Atendido por IA con apoyo de nuestro equipo · Aviso de privacidad</div>
      </div>
    </div>
  );
}

function Bubble({ m, onRetry }: { m: Local; onRetry: () => void }) {
  if (m.kind === 'event' || m.author_type === 'system') return <div className="pub-ev">{m.body}</div>;
  if (m.kind === 'note') return null;
  const mine = m.direction === 'in';
  if (m.kind === 'product_card') {
    return (
      <>
        {m.body && !cardEchoesTitle(m.body, cardsOf(m.payload)) ? <div className="pub-b in ai">{m.body}</div> : null}
        {cardsOf(m.payload).map((c, i) => (
          <ProductCard key={i} c={c} />
        ))}
      </>
    );
  }
  return (
    <>
      <div className={`pub-b ${mine ? 'out' : 'in ai'}`}>{m.body}</div>
      <div className={`pub-meta ${mine ? 'r' : ''}`}>
        {m.local === 'sending' ? 'Enviando…' : m.local === 'failed' ? (
          <button type="button" onClick={onRetry} style={{ border: 0, background: 'none', color: '#c62828', fontWeight: 600, fontSize: 'inherit', padding: 0 }}>
            No se envió · Reintentar
          </button>
        ) : (
          <>
            {!mine && m.author_type === 'user' ? 'Equipo · ' : ''}
            {clockTime(m.created_at)}
          </>
        )}
      </div>
    </>
  );
}

function ProductCard({ c }: { c: ProductCardPayload }) {
  const avail = c.available === false ? { cls: 'no', txt: 'Agotado' } : c.low_stock ? { cls: 'low', txt: 'Últimas unidades' } : { cls: '', txt: 'Disponible' };
  return (
    <div className="pub-prod">
      <span className="im">
        {c.image_url ? (
          // eslint-disable-next-line @next/next/no-img-element -- remote Shopify CDN images of any host
          <img src={c.image_url} alt={c.title ?? 'Producto'} loading="lazy" />
        ) : (
          <Icon name="bag" size="lg" />
        )}
      </span>
      <div style={{ minWidth: 0 }}>
        <b>{c.title ?? 'Producto'}</b>
        {c.subtitle || c.color ? <div style={{ fontSize: 12, color: '#52525B' }}>{[c.color, c.subtitle].filter(Boolean).join(' · ')}</div> : null}
        {c.price_usd != null ? (
          <div className="pr">
            {usd(c.price_usd)}
            {c.compare_at_usd && c.compare_at_usd > c.price_usd ? <span className="cmp">{usd(c.compare_at_usd)}</span> : null}
          </div>
        ) : null}
        {c.bs_label ? <div className="bsl">{c.bs_label}</div> : null}
        <div className={`av ${avail.cls}`}>{avail.txt}</div>
        {c.url && c.available !== false ? (
          <a className="buy" href={c.url} target="_blank" rel="noopener noreferrer">
            <Icon name="bag" size="xs" />
            Comprar
          </a>
        ) : null}
      </div>
    </div>
  );
}
