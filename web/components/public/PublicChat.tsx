'use client';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon';
import { clearSession, loadSession, saveSession, webchat, WebchatError, type StoredSession } from '@/lib/webchat/adapter';
import { clockTime, usd, uuid } from '@/lib/format';
import { AGENT_PERSONA, cardEchoesTitle, storeName } from '@/lib/labels';
import type { ProductCardPayload, WebchatMessage } from '@/lib/types';
import { bodyHasCheckoutLink, checkoutOf, isCartEvent } from '@/lib/cart';
import { CardCartActions, CartButton, CartSheet, CheckoutSummary, useWebchatCart, type CartCtl } from './Cart';
import { CsatForm } from './Csat';
import { AttachMenu, AudioBubble, ImageBubble, ImagePreviewSheet, Lightbox, mediaOf, prepareImage, RecordingBar, useVoiceRecorder, type Recording } from './Media';

type Local = WebchatMessage & { local?: 'sending' | 'failed' | 'uploading'; progress?: number };
/** Blob kept for retrying a failed upload (by client_msg_id). */
type Pending = { kind: 'audio' | 'image'; blob: Blob; mime: string; duration?: number; caption?: string };
const TRANSCRIPT_WAIT_MS = 3 * 60 * 1000;
const START_RETRY_MS = 4000;

const POLL_VISIBLE_MS = 1700;
const POLL_HIDDEN_MS = 12000;
const POLL_MAX_BACKOFF_MS = 15000;
const MAX_LEN = 2000;

function brandFrom(slug: string, b?: string | null): 'cubitt' | 'casio' {
  const v = (b ?? '').toLowerCase();
  if (v === 'casio' || v === 'cubitt') return v;
  return slug.toLowerCase().startsWith('casio') ? 'casio' : 'cubitt';
}
/** Satisfaction survey message (0448): its payload carries the survey token. */
function csatTokenOf(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as { type?: unknown; token?: unknown };
  return p.type === 'csat' && typeof p.token === 'string' && /^[0-9a-f]{36}$/.test(p.token) ? p.token : null;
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
    if (i >= 0) {
      // Keep the local preview while the server copy has no signed URL yet.
      const keepUrl = mediaOf(out[i].payload).url && !mediaOf(m.payload).url;
      out[i] = keepUrl ? { ...m, payload: { ...((m.payload as object) ?? {}), media_url: mediaOf(out[i].payload).url } } : { ...m };
    } else out.push(m);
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
  const msgsRef = useRef<Local[]>([]);
  useEffect(() => {
    msgsRef.current = msgs;
  }, [msgs]);
  const pendingRef = useRef(new Map<string, Pending>());
  const [preview, setPreview] = useState<{ blob: Blob; url: string } | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [zoom, setZoom] = useState<{ url: string; alt: string } | null>(null);
  const cart = useWebchatCart(sess?.token ?? null);
  const [cartOpen, setCartOpen] = useState(false);
  const cartRefresh = useRef(cart.refresh);
  useEffect(() => {
    cartRefresh.current = cart.refresh;
  });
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
        // Voice notes get their transcript after being stored: re-read from the oldest one still waiting.
        const waiting = msgsRef.current.filter(
          (m) => m.kind === 'audio' && m.direction === 'in' && !m.local && !mediaOf(m.payload).transcript && Date.now() - new Date(m.created_at).getTime() < TRANSCRIPT_WAIT_MS,
        );
        let after = afterRef.current;
        if (waiting.length && after) {
          const t = new Date(new Date(waiting[0].created_at).getTime() - 1).toISOString();
          if (t < after) after = t;
        }
        const r = await webchat.poll(sess.token, after);
        if (!alive) return;
        fails = 0;
        setError(null);
        const fresh = r.messages ?? [];
        if (fresh.length) {
          const last = fresh[fresh.length - 1].created_at;
          if (!afterRef.current || last > afterRef.current) afterRef.current = last;
          setMsgs((p) => merge(p, fresh));
          if (fresh.some((m) => m.direction === 'out')) {
            setAwaiting(false);
            // The agent may have changed the cart (it registers what the customer wants): re-read it.
            cartRefresh.current();
          }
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

  // Starts the session. A failed start keeps whatever the visitor typed (the composer is only cleared after
  // a session exists) and retries once by itself a few seconds later when the error looks transient.
  const start = async (withData: boolean) => {
    setStarting(true);
    setError(null);
    const input = { slug, name: withData ? name.trim() : undefined, phone: withData ? phone.trim() : undefined };
    try {
      let r: Awaited<ReturnType<typeof webchat.start>>;
      try {
        r = await webchat.start(input);
      } catch (e) {
        const status = e instanceof WebchatError ? e.status : 0;
        if (status !== 0 && status !== 429 && status < 500) throw e;
        setError(`${e instanceof Error ? e.message : 'No pudimos iniciar el chat.'} Reintentamos en unos segundos…`);
        await new Promise((res) => setTimeout(res, START_RETRY_MS));
        setError(null);
        r = await webchat.start(input);
      }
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

  const patchLocal = (cid: string, patch: Partial<Local>) => setMsgs((p) => p.map((m) => (m.client_msg_id === cid ? { ...m, ...patch } : m)));
  const sendMedia = async (pending: Pending, retryCid?: string) => {
    const cid = retryCid ?? uuid();
    pendingRef.current.set(cid, pending);
    if (!retryCid) {
      const local: Local = {
        id: `local-${cid}`,
        client_msg_id: cid,
        direction: 'in',
        author_type: 'contact',
        kind: pending.kind,
        body: pending.caption || null,
        created_at: new Date().toISOString(),
        payload: { media_url: URL.createObjectURL(pending.blob), mime: pending.mime, duration_s: pending.duration ?? null },
        local: 'uploading',
        progress: 0,
      };
      setMsgs((p) => [...p, local]);
      scrollDown();
    } else patchLocal(cid, { local: 'uploading', progress: 0 });
    const s = sess ?? (await start(false));
    if (!s) {
      patchLocal(cid, { local: 'failed' });
      return;
    }
    try {
      const u = await webchat.uploadUrl(s.token, pending.kind, pending.mime, pending.blob.size);
      await webchat.uploadFile(u.upload_url, pending.blob, pending.mime, (f) => patchLocal(cid, { progress: f }));
      patchLocal(cid, { local: 'sending', progress: 1 });
      const r = await webchat.sendMedia(s.token, cid, { kind: pending.kind, storage_path: u.storage_path, text: pending.caption || undefined, duration_s: pending.duration });
      pendingRef.current.delete(cid);
      setMsgs((p) => (r.message ? merge(p, [r.message]).map((m) => (m.client_msg_id === cid ? { ...m, local: undefined } : m)) : p.map((m) => (m.client_msg_id === cid ? { ...m, local: undefined } : m))));
      setAwaiting(true);
    } catch (e) {
      patchLocal(cid, { local: 'failed' });
      setError(e instanceof Error ? e.message : 'No se pudo enviar el archivo.');
    }
  };
  const retryMedia = (m: Local) => {
    const p = m.client_msg_id ? pendingRef.current.get(m.client_msg_id) : null;
    if (p && m.client_msg_id) sendMedia(p, m.client_msg_id);
  };
  const recorder = useVoiceRecorder((r: Recording) => sendMedia({ kind: 'audio', blob: r.blob, mime: r.mime, duration: r.duration }));
  const onPickImage = async (f: File) => {
    setError(null);
    setPreparing(true);
    try {
      const blob = await prepareImage(f);
      setPreview({ blob, url: URL.createObjectURL(blob) });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No pudimos preparar la imagen.');
    } finally {
      setPreparing(false);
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
          {sess && cart.supported ? <CartButton count={cart.count} open={cartOpen} onClick={() => setCartOpen(true)} /> : null}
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
                <Bubble
                  key={m.id}
                  m={m}
                  onRetry={() => (m.kind === 'audio' || m.kind === 'image' ? retryMedia(m) : send(m))}
                  cart={cart}
                  onOpenCart={() => setCartOpen(true)}
                  onZoom={(url, alt) => setZoom({ url, alt })}
                />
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
        {recorder.error ? (
          <div className="pub-micerr" role="alert">
            <Icon name="mic" size="sm" />
            <span>{recorder.error}</span>
            <button type="button" onClick={recorder.clearError} aria-label="Cerrar aviso">
              <Icon name="x" size="xs" />
            </button>
          </div>
        ) : null}
        {recorder.state === 'recording' ? (
          <div className="pub-in rec">
            <RecordingBar ctl={recorder} />
          </div>
        ) : (
          <form
            className="pub-in"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <AttachMenu onPick={onPickImage} disabled={starting || preparing} />
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder={preparing ? 'Preparando imagen…' : 'Escribe tu mensaje…'} aria-label="Mensaje" maxLength={MAX_LEN} disabled={starting} />
            {text.trim() ? (
              <button type="submit" aria-label="Enviar" disabled={starting}>
                <Icon name="send" />
              </button>
            ) : (
              <button type="button" className="mic" aria-label="Grabar nota de voz" onClick={recorder.start} disabled={starting || recorder.state === 'starting'}>
                <Icon name="mic" />
              </button>
            )}
          </form>
        )}
        <div className="pub-legal">Atendido por IA con apoyo de nuestro equipo · Aviso de privacidad</div>
        <div className="pub-toast-wrap" aria-live="polite" role="status">
          {cart.notice ? (
            <div key={cart.notice.id} className={`pub-toast ${cart.notice.error ? 'err' : ''}`}>
              <span>{cart.notice.text}</span>
              {!cart.notice.error && cart.count ? (
                <button type="button" onClick={() => setCartOpen(true)}>
                  Ver carrito
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
        {cartOpen ? <CartSheet ctl={cart} onClose={() => setCartOpen(false)} /> : null}
        {preview ? (
          <ImagePreviewSheet
            url={preview.url}
            busy={false}
            onCancel={() => {
              URL.revokeObjectURL(preview.url);
              setPreview(null);
            }}
            onSend={(caption) => {
              const b = preview.blob;
              URL.revokeObjectURL(preview.url);
              setPreview(null);
              sendMedia({ kind: 'image', blob: b, mime: 'image/jpeg', caption });
            }}
          />
        ) : null}
        {zoom ? <Lightbox url={zoom.url} alt={zoom.alt} onClose={() => setZoom(null)} /> : null}
      </div>
    </div>
  );
}

function Bubble({ m, onRetry, cart, onOpenCart, onZoom }: { m: Local; onRetry: () => void; cart: CartCtl; onOpenCart: () => void; onZoom: (url: string, alt: string) => void }) {
  if (isCartEvent(m.payload)) return null; // the customer already got instant feedback; events are for the team
  const checkout = checkoutOf(m.payload);
  if (checkout) {
    return (
      <>
        {m.body && !bodyHasCheckoutLink(m.body, checkout.url) ? <div className="pub-b in ai">{m.body}</div> : null}
        <CheckoutSummary c={checkout} />
      </>
    );
  }
  const csat = csatTokenOf(m.payload);
  if (csat) return <CsatForm token={csat} intro="¡Gracias por escribirnos!" compact />;
  if (m.kind === 'event' || m.author_type === 'system') return <div className="pub-ev">{m.body}</div>;
  if (m.kind === 'note') return null;
  const mine = m.direction === 'in';
  if (m.kind === 'product_card') {
    return (
      <>
        {m.body && !cardEchoesTitle(m.body, cardsOf(m.payload)) ? <div className="pub-b in ai">{m.body}</div> : null}
        {cardsOf(m.payload).map((c, i) => (
          <ProductCard key={i} c={c} cart={cart} onOpenCart={onOpenCart} />
        ))}
      </>
    );
  }
  const media = m.kind === 'audio' || m.kind === 'image' ? mediaOf(m.payload) : null;
  return (
    <>
      {media ? (
        <div className={`pub-b media ${mine ? 'out' : 'in ai'} ${m.kind}`}>
          {m.kind === 'audio' ? (
            <AudioBubble url={media.url} duration={media.duration} transcript={media.transcript} mine={mine} />
          ) : (
            <ImageBubble url={media.url} alt={m.body || 'Imagen enviada'} onOpen={() => media.url && onZoom(media.url, m.body || 'Imagen enviada')} />
          )}
          {m.kind === 'image' && m.body ? <div className="cap">{m.body}</div> : null}
          {m.local === 'uploading' || m.local === 'sending' ? (
            <div className="up" role="progressbar" aria-label="Subiendo" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((m.progress ?? 0) * 100)}>
              <i style={{ width: `${Math.round((m.progress ?? 0) * 100)}%` }} />
            </div>
          ) : null}
        </div>
      ) : (
        <div className={`pub-b ${mine ? 'out' : 'in ai'}`}>{m.body}</div>
      )}
      <div className={`pub-meta ${mine ? 'r' : ''}`}>
        {m.local === 'uploading' ? `Subiendo… ${Math.round((m.progress ?? 0) * 100)} %` : m.local === 'sending' ? 'Enviando…' : m.local === 'failed' ? (
          <button type="button" onClick={onRetry} style={{ border: 0, background: 'none', color: '#c62828', fontWeight: 600, fontSize: 'inherit', padding: 0 }}>
            No se envió · Reintentar
          </button>
        ) : m.id.startsWith('welcome-') ? null : (
          <>
            {!mine && m.author_type === 'user' ? 'Equipo · ' : ''}
            {clockTime(m.created_at)}
          </>
        )}
      </div>
    </>
  );
}

function ProductCard({ c, cart, onOpenCart }: { c: ProductCardPayload; cart: CartCtl; onOpenCart: () => void }) {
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
        {cart.supported ? (
          <>
            <CardCartActions c={c} ctl={cart} onOpen={onOpenCart} />
            {c.url ? (
              <a className="pub-store" href={c.url} target="_blank" rel="noopener noreferrer">
                Ver en la tienda
              </a>
            ) : null}
          </>
        ) : c.url && c.available !== false ? (
          <a className="buy" href={c.url} target="_blank" rel="noopener noreferrer">
            <Icon name="bag" size="xs" />
            Comprar
          </a>
        ) : null}
      </div>
    </div>
  );
}
