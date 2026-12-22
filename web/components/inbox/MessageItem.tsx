'use client';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Icon } from '../Icon';
import { Lightbox } from '../Lightbox';
import { Avatar } from '../ui';
import { clockTime, fmt, usd } from '@/lib/format';
import { fetchToolCalls } from '@/lib/data/admin';
import { cardEchoesTitle } from '@/lib/labels';
import { deliveryErrorText, type DeliveryError } from '@/lib/whatsappErrors';
import { bodyHasCheckoutLink, cartEventText, checkoutOf, isCartEvent } from '@/lib/cart';
import { supabase } from '@/lib/supabase/client';
import type { CartCheckoutPayload, Json, Media, Message, ProductCardPayload, ToolCall } from '@/lib/types';

function asObj(j: Json | undefined): Record<string, Json | undefined> {
  return j && typeof j === 'object' && !Array.isArray(j) ? (j as Record<string, Json | undefined>) : {};
}
/** product_card payload: a single card or { cards: [...] }. */
export function productCards(payload: Json | undefined): ProductCardPayload[] {
  const o = asObj(payload);
  if (Array.isArray(o.cards)) return o.cards.map((c) => asObj(c) as unknown as ProductCardPayload);
  if (o.title || o.url || o.image_url) return [o as unknown as ProductCardPayload];
  return [];
}

export function ProductCard({ p }: { p: ProductCardPayload }) {
  const stock = p.available === false ? ['bad', 'Agotado'] : p.low_stock ? ['warn', 'Pocas unidades'] : p.available ? ['ok', 'Disponible'] : null;
  return (
    <article className="pcard" aria-label={p.title ?? 'Producto'}>
      <div className="img">
        {p.image_url ? (
          // eslint-disable-next-line @next/next/no-img-element -- Shopify CDN images, no optimizer needed
          <img src={p.image_url} alt={p.title ?? ''} loading="lazy" />
        ) : (
          <Icon name="bag" size="lg" className="noimg" />
        )}
        {stock ? (
          <span className={`pill ${stock[0]} stk`}>
            <span className="d" />
            {stock[1]}
          </span>
        ) : null}
      </div>
      <div className="bd">
        <div className="pn">{p.title ?? 'Producto'}</div>
        {p.color || p.subtitle ? <div className="pd">{[p.color, p.subtitle].filter(Boolean).join(' · ')}</div> : null}
        <div className="between">
          <span className="pr">{usd(p.price_usd ?? null)}</span>
          {p.compare_at_usd ? <span className="bs" style={{ textDecoration: 'line-through' }}>{usd(p.compare_at_usd)}</span> : null}
        </div>
        {p.bs_label ? <div className="pbs">{p.bs_label}</div> : null}
        {p.url ? (
          <div className="cta" style={{ marginTop: 8 }}>
            <a className="btn pri sm" href={p.url} target="_blank" rel="noreferrer">
              <Icon name="bag" size="sm" />
              Ver en la tienda
            </a>
          </div>
        ) : null}
      </div>
    </article>
  );
}

function CheckoutCard({ c }: { c: CartCheckoutPayload }) {
  return (
    <article className="cocard" aria-label="Carrito enviado al cliente">
      <div className="hd">
        <Icon name={c.stage === 'cart' ? 'bag' : 'receipt'} size="sm" />
        <b>{c.stage === 'cart' ? 'Carrito · link para verlo' : 'Carrito · link de pago'}</b>
      </div>
      {c.items.map((i, k) => (
        <div className="li" key={k}>
          <span className="tnum">{i.qty}×</span>
          <span className="ell">
            {i.title ?? i.product_title ?? 'Producto'}
            {i.variant_title ? ` · ${i.variant_title}` : ''}
          </span>
          <span className="tnum">{i.price_usd != null ? usd(Number(i.price_usd) * (Number(i.qty) || 1)) : ''}</span>
        </div>
      ))}
      {c.subtotal_usd != null ? (
        <div className="li tot">
          <span />
          <span>Subtotal</span>
          <b className="tnum">{usd(c.subtotal_usd)}</b>
        </div>
      ) : null}
      {c.bs_label ? <div className="bs">{c.bs_label}</div> : null}
      <a className="btn pri sm" href={c.url} target="_blank" rel="noreferrer" style={{ marginTop: 8, width: '100%', justifyContent: 'center' }}>
        <Icon name="ext" size="sm" />
        {c.stage === 'cart' ? 'Abrir carrito' : 'Abrir checkout'}
      </a>
    </article>
  );
}

function ToolsDetails({ m }: { m: Message }) {
  const [calls, setCalls] = useState<ToolCall[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (!m.ai_run_id) return null;
  return (
    <details
      className="tools"
      onToggle={(e) => {
        if ((e.target as HTMLDetailsElement).open && !calls)
          fetchToolCalls({ id: m.ai_run_id!, created_at: m.created_at })
            .then(setCalls)
            .catch((x) => setErr(String(x?.message ?? x)));
      }}
    >
      <summary>
        <Icon name="spark" size="sm" />
        Qué consultó la IA
        <Icon name="down" size="sm" className="chev" />
      </summary>
      <div className="tl">
        {err ? <div className="faint">No se pudo cargar: {err}</div> : null}
        {!calls && !err ? <div className="faint">Cargando…</div> : null}
        {calls && !calls.length ? <div className="faint">Este turno no usó herramientas.</div> : null}
        {calls?.map((t) => {
          const src = t.tool.split(/[._]/)[0];
          return (
            <div className="tcall" key={t.id}>
              <span className={`src ${['shopify', 'odoo', 'kb', 'catalog'].includes(src) ? (src === 'catalog' ? 'shopify' : src) : 'kenex'}`}>{src}</span>
              <span className="fn">{t.tool}</span>
              <span className="lat">{t.latency_ms != null ? `${fmt(t.latency_ms)} ms` : ''}</span>
              <span className="args">{JSON.stringify(t.args)}</span>
              <span className="res">
                <Icon name={t.ok ? 'check' : 'alert'} size="xs" />
                {t.result_summary ?? (t.ok ? 'OK' : 'Falló')}
              </span>
            </div>
          );
        })}
      </div>
    </details>
  );
}

function MediaBlock({ m, media }: { m: Message; media: Media | undefined }) {
  const p = asObj(m.payload);
  const path = media?.storage_path ?? (typeof p.storage_path === 'string' ? p.storage_path : null);
  const transcript = media?.transcript ?? (typeof p.transcript === 'string' ? p.transcript : null);
  const duration = media?.duration_s ?? (typeof p.duration_s === 'number' ? p.duration_s : null);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const [zoom, setZoom] = useState(false);
  // The media row lands a moment after the message: while it is fresh, a missing path means "still loading".
  // After 45 s without path, stop showing "Cargando…" forever and offer retry (PEN-15622).
  const [recent, setRecent] = useState(() => Date.now() - new Date(m.created_at).getTime() < 45_000);
  useEffect(() => {
    if (!recent || path) return;
    const left = Math.max(0, 45_000 - (Date.now() - new Date(m.created_at).getTime()));
    const t = setTimeout(() => setRecent(false), left);
    return () => clearTimeout(t);
  }, [recent, path, m.created_at]);
  // Private bucket: sign on mount (1 h). Retries once automatically if Storage is still committing.
  useEffect(() => {
    if (!path || !['image', 'audio', 'video'].includes(m.kind)) return;
    let live = true;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset error state when path or manual retry changes
    setFailed(false);
    const sign = (attempt: number) => {
      supabase()
        .storage.from('media')
        .createSignedUrl(path, 3600)
        .then(({ data, error }) => {
          if (!live) return;
          if (data?.signedUrl) {
            setUrl(data.signedUrl);
            setFailed(false);
          } else if (attempt === 0) {
            retryTimer = setTimeout(() => live && sign(1), 1500);
          } else {
            if (error || !data?.signedUrl) setFailed(true);
          }
        })
        .catch(() => {
          if (!live) return;
          if (attempt === 0) retryTimer = setTimeout(() => live && sign(1), 1500);
          else setFailed(true);
        });
    };
    sign(0);
    return () => {
      live = false;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [path, m.kind, retryTick]);
  const closeZoom = useCallback(() => setZoom(false), []);
  const openDoc = async () => {
    if (!path) return;
    const { data } = await supabase().storage.from('media').createSignedUrl(path, 600);
    if (data?.signedUrl) window.open(data.signedUrl, '_blank', 'noopener');
  };
  if (m.kind === 'audio')
    return (
      <div className="mblk">
        <div className="audio">
          {url ? (
            <audio src={url} controls preload="metadata" style={{ height: 34, flex: 1, minWidth: 200 }} aria-label="Nota de voz" />
          ) : (
            <span className="faint" style={{ fontSize: 12 }}>
              <Icon name="mic" size="xs" /> {!path || failed ? 'Audio no disponible (vencido o en proceso)' : 'Cargando nota de voz…'}
            </span>
          )}
          {duration ? <span className="dur">{Math.floor(duration / 60)}:{String(Math.round(duration % 60)).padStart(2, '0')}</span> : null}
        </div>
        {transcript ? (
          <div className="transcript">
            <div className="th">
              <Icon name="mic" size="xs" />
              Transcripción{media?.stt_model ? ` · ${media.stt_model}` : ''}
            </div>
            {transcript}
          </div>
        ) : media?.stt_status && media.stt_status !== 'done' ? (
          <div className="transcript faint">Transcripción: {media.stt_status === 'failed' ? 'no se pudo transcribir' : 'en proceso…'}</div>
        ) : null}
      </div>
    );
  if (m.kind === 'image')
    return (
      <div className="mblk">
        {url && !failed ? (
          <button type="button" className="mthumb" onClick={() => setZoom(true)} aria-label="Ver imagen ampliada">
            {/* eslint-disable-next-line @next/next/no-img-element -- signed URL from private bucket */}
            <img src={url} alt={m.body ?? 'Imagen del cliente'} loading="lazy" onError={() => setFailed(true)} />
          </button>
        ) : (
          <div className="mthumb ph">
            <Icon name="image" size="lg" />
            <span>{failed || (!path && !recent) ? 'Imagen no disponible' : 'Cargando…'}</span>
            {path && failed ? (
              <button type="button" className="btn xs" style={{ marginTop: 4 }} onClick={() => setRetryTick((n) => n + 1)}>
                <Icon name="refresh" size="xs" />
                Reintentar
              </button>
            ) : null}
          </div>
        )}
        {m.body ? <div style={{ marginTop: 6, whiteSpace: 'pre-wrap' }}><LinkifiedText text={m.body} /></div> : null}
        {zoom && url ? <Lightbox url={url} alt={m.body ?? 'Imagen del cliente'} onClose={closeZoom} /> : null}
      </div>
    );
  if (m.kind === 'video')
    return (
      <div className="mblk">
        {url ? (
          <video src={url} controls preload="metadata" playsInline style={{ maxWidth: 'min(320px, 100%)', maxHeight: 360, borderRadius: 8, display: 'block', background: '#000' }} onError={() => setFailed(true)} aria-label="Video" />
        ) : (
          <div className="mthumb ph">
            <Icon name="video" size="lg" />
            <span>{failed || (!path && !recent) ? 'Video no disponible' : 'Cargando…'}</span>
          </div>
        )}
        {url ? (
          <a className="lnk" href={url} target="_blank" rel="noreferrer" style={{ fontSize: 12, display: 'inline-block', marginTop: 4 }}>
            Abrir en otra pestaña
          </a>
        ) : null}
        {m.body ? <div style={{ marginTop: 6, whiteSpace: 'pre-wrap' }}><LinkifiedText text={m.body} /></div> : null}
      </div>
    );
  const fileName = typeof p.filename === 'string' ? p.filename : null;
  // a document's caption arrives as the body; WhatsApp without caption leaves the body empty
  const caption = m.body && m.body !== fileName ? m.body : null;
  return (
    <div className="mblk">
      <button className="btn sm" onClick={openDoc} disabled={!path} title={fileName ?? undefined}>
        <Icon name="file" size="sm" />
        {path ? (fileName ? `Abrir ${fileName.length > 40 ? `${fileName.slice(0, 37)}…` : fileName}` : 'Abrir documento') : recent ? 'Cargando documento…' : 'Documento no disponible'}
      </button>
      {caption ? <div style={{ marginTop: 6, whiteSpace: 'pre-wrap' }}><LinkifiedText text={caption} /></div> : null}
    </div>
  );
}

// 0548: WhatsApp replies and reactions. payload.reply_to is a snapshot of the quoted message; reactions.customer the
// customer's emoji on this one.
interface ReplyRef {
  id?: string;
  author?: string;
  name?: string | null;
  kind?: string;
  text?: string;
}
const KIND_LABEL: Record<string, { icon: 'image' | 'mic' | 'video' | 'file' | 'bag'; label: string }> = {
  image: { icon: 'image', label: 'Foto' },
  audio: { icon: 'mic', label: 'Nota de voz' },
  video: { icon: 'video', label: 'Video' },
  document: { icon: 'file', label: 'Documento' },
  product_card: { icon: 'bag', label: 'Ficha de producto' },
};
export function replyRefOf(payload: Json | undefined): ReplyRef | null {
  const r = asObj(payload).reply_to;
  return r && typeof r === 'object' && !Array.isArray(r) ? (r as ReplyRef) : null;
}
/** Who wrote the quoted message, in the words of the team. */
export function replyAuthor(r: ReplyRef): string {
  if (r.author === 'customer') return r.name || 'Cliente';
  if (r.author === 'ai') return 'IA';
  if (r.author === 'user') return r.name || 'Asesor';
  if (r.author === 'system') return 'Sistema';
  return 'Mensaje anterior';
}
/** The reply_to snapshot carries no media, so the thumbnail comes from the quoted message when it is loaded in the thread. */
export interface QuotedSource {
  m: Message;
  media?: Media;
}
/** Small preview URL of the quoted message: product card image as is; image signed like MediaBlock (private bucket, 1 h). */
function useQuoteThumb(src: QuotedSource | undefined): string | null {
  const m = src?.m;
  const kind = m?.kind;
  const payload = m?.payload;
  const media = src?.media;
  const cardUrl = kind === 'product_card' ? (productCards(payload)[0]?.image_url ?? null) : null;
  const p = asObj(payload);
  const path = kind === 'image' ? (media?.storage_path ?? (typeof p.storage_path === 'string' ? p.storage_path : null)) : null;
  const [signed, setSigned] = useState<{ path: string; url: string } | null>(null);
  useEffect(() => {
    if (!path) return;
    let live = true;
    supabase()
      .storage.from('media')
      .createSignedUrl(path, 3600)
      .then(({ data }) => {
        if (live && data?.signedUrl) setSigned({ path, url: data.signedUrl });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [path]);
  if (cardUrl) return cardUrl;
  return path && signed?.path === path ? signed.url : null;
}
/** Scrolls to a message of the thread and highlights it; false when it is not loaded. */
export function showMessage(id: string): boolean {
  const el = document.querySelector<HTMLElement>(`[data-msg="${CSS.escape(id)}"]`);
  if (!el) return false;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.classList.remove('flash');
  void el.offsetWidth; // restart the highlight
  el.classList.add('flash');
  return true;
}
/** Quoted message (WhatsApp style): click takes you to it; the thread loads it first when it is further up. */
export function ReplyQuote({ r, onClose, onGoTo, source }: { r: ReplyRef; onClose?: () => void; onGoTo?: (id: string) => void; source?: QuotedSource }) {
  const k = r.kind ? KIND_LABEL[r.kind] : undefined;
  const thumb = useQuoteThumb(source);
  const text = r.text?.trim() || k?.label || (r.author ? 'Mensaje' : 'Un mensaje que ya no está cargado');
  const textBlock = (
    <>
      <b>{replyAuthor(r)}</b>
      <span className="qt">
        {k ? <Icon name={k.icon} size="xs" /> : null}
        {text}
      </span>
    </>
  );
  const body = thumb ? (
    <>
      <span className="rq-tx">{textBlock}</span>
      <span className="rq-th">
        {/* eslint-disable-next-line @next/next/no-img-element -- signed URL from private bucket / Shopify CDN */}
        <img src={thumb} alt="Foto citada" loading="lazy" />
      </span>
    </>
  ) : (
    textBlock
  );
  return (
    <div className={`rq ${r.author === 'customer' ? 'c' : r.author === 'ai' ? 'ai' : 'h'}`}>
      {onClose ? (
        <div className={`rq-in${thumb ? ' th' : ''}`}>{body}</div>
      ) : (
        <button type="button" className={`rq-in${thumb ? ' th' : ''}`} onClick={() => r.id && onGoTo?.(r.id)} title={r.id ? 'Ir al mensaje citado' : undefined}>
          {body}
        </button>
      )}
      {onClose ? (
        <button type="button" className="iconbtn" onClick={onClose} aria-label="No responder a este mensaje" title="Quitar cita">
          <Icon name="x" size="sm" />
        </button>
      ) : null}
    </div>
  );
}
function Reaction({ payload }: { payload: Json | undefined }) {
  const r = asObj(asObj(payload).reactions).customer;
  return typeof r === 'string' && r ? (
    <span className="rx" title="Reacción del cliente" aria-label={`El cliente reaccionó con ${r}`}>
      {r}
    </span>
  ) : null;
}
function ReplyAction({ onReply }: { onReply?: () => void }) {
  return onReply ? (
    <button type="button" className="mact" onClick={onReply} aria-label="Responder a este mensaje" title="Responder a este mensaje">
      <Icon name="reply" size="sm" />
    </button>
  ) : null;
}

// Linkify URLs inside chat messages (Gabriel, 15-dic-2026): detects https://, http://, www., and bare domains
// (avoiding email addresses), trims trailing punctuation, and opens safely in a new tab.
const URL_RE = /(?<![A-Za-z0-9@._-])((?:https?:\/\/|www\.)[^\s<>()"']+|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com(?:\.[a-z]{2})?|ve|net|org|io|app|gl|ly|me|co|shop|store|link|digital|gov|edu)(?:\/[^\s<>()"']*)?)/gi;

function LinkifiedText({ text }: { text: string | null | undefined }) {
  if (!text) return null;
  const re = new RegExp(URL_RE.source, 'gi');
  const parts: ReactNode[] = [];
  let last = 0;
  let k = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const start = m.index;
    let raw = m[0];
    // Trim trailing sentence punctuation not belonging to the URL (keep balanced parens)
    while (/[.,;:!?'"»\]}>]$/.test(raw) || (raw.endsWith(')') && (raw.match(/\(/g)?.length ?? 0) < (raw.match(/\)/g)?.length ?? 0))) {
      raw = raw.slice(0, -1);
    }
    if (!raw) continue;
    const href = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    if (start > last) parts.push(text.slice(last, start));
    parts.push(
      <a
        key={k++}
        className="msg-link"
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => e.stopPropagation()}
      >
        {raw}
      </a>,
    );
    last = start + raw.length;
    re.lastIndex = last;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

export function MessageItem({ m, media, authorName, onReply, onGoTo, quoted }: { m: Message; media?: Media; authorName?: string | null; onReply?: (m: Message) => void; onGoTo?: (id: string) => void; quoted?: QuotedSource }) {
  const time = clockTime(m.created_at);
  const checkout = checkoutOf(m.payload);
  if (isCartEvent(m.payload)) {
    return (
      <div className="ev cart">
        <span>
          <Icon name="bag" size="sm" />
          {m.body || cartEventText(m.payload)} · {time}
        </span>
      </div>
    );
  }
  if (m.kind === 'event' || m.author_type === 'system') {
    const p = asObj(m.payload);
    const cls = p.type === 'handoff' ? 'warn' : p.type === 'assignment' ? 'rr' : p.type === 'ai' ? 'ai' : '';
    return (
      <div className={`ev ${cls}`}>
        <span>
          <Icon name={p.type === 'stage' ? 'steps' : p.type === 'handoff' ? 'hand' : p.type === 'assignment' ? 'users' : 'info'} size="sm" />
          {m.body ?? 'Evento'} · {time}
        </span>
      </div>
    );
  }
  if (m.kind === 'note' || m.is_private) {
    return (
      <div className="inote" role="note">
        <div className="nh">
          <Icon name="note" size="xs" />
          Nota interna · {authorName ?? 'Equipo'} · {time} · solo visible para el equipo
        </div>
        <span style={{ whiteSpace: 'pre-wrap' }}><LinkifiedText text={m.body} /></span>
      </div>
    );
  }
  const inbound = m.direction === 'in';
  const ai = m.author_type === 'ai';
  const cards = m.kind === 'product_card' ? productCards(m.payload) : [];
  const failReason = m.delivery_status === 'failed' ? deliveryErrorText(asObj(m.payload).delivery_error as DeliveryError | undefined) : null;
  const isMedia = ['image', 'audio', 'video', 'document'].includes(m.kind);
  const quote = replyRefOf(m.payload);
  const reply = onReply ? () => onReply(m) : undefined;
  // 15-dic: the customer unsent it on Instagram: its text and file were deleted, only the mark stays
  const unsent = asObj(m.payload).unsent === true;
  const bubble = unsent ? (
    <span className="unsent" style={{ fontStyle: 'italic', opacity: 0.7 }}>El cliente anuló este mensaje</span>
  ) : (
    <>
      {quote ? <ReplyQuote r={quote} source={quoted} onGoTo={onGoTo} /> : null}
      {isMedia ? <MediaBlock m={m} media={media} /> : <span style={{ whiteSpace: 'pre-wrap' }}><LinkifiedText text={m.body} /></span>}
    </>
  );
  if (inbound)
    return (
      <div className="m in" data-msg={m.id}>
        <div className="bw">
          <div className="bline">
            <div className="b">
              {bubble}
              <Reaction payload={m.payload} />
            </div>
            <ReplyAction onReply={reply} />
          </div>
          <div className="meta">
            {m.kind === 'audio' ? (
              <>
                <Icon name="mic" size="xs" />
                Nota de voz ·{' '}
              </>
            ) : null}
            {time}
          </div>
        </div>
      </div>
    );
  return (
    <div className={`m out ${ai ? 'ai' : 'human'}`} data-msg={m.id}>
      {ai ? <Avatar ai size="sm" /> : <Avatar name={authorName ?? 'Equipo'} size="sm" />}
      <div className="bw">
        {(m.body && !(cards.length && cardEchoesTitle(m.body, cards)) && !(checkout && bodyHasCheckoutLink(m.body, checkout.url))) || isMedia ? (
          <div className="bline">
            <div className="b">
              {bubble}
              <Reaction payload={m.payload} />
            </div>
            <ReplyAction onReply={reply} />
          </div>
        ) : null}
        {checkout ? <CheckoutCard c={checkout} /> : null}
        {cards.length && !(m.body && !cardEchoesTitle(m.body, cards)) ? <Reaction payload={m.payload} /> : null}
        {cards.length ? (
          <div className="pcards">
            {cards.map((p, i) => (
              <ProductCard key={i} p={p} />
            ))}
          </div>
        ) : null}
        {ai ? <ToolsDetails m={m} /> : null}
        <div className="meta">
          {ai ? (
            <span className="aitag">
              <Icon name="spark" />
              IA
            </span>
          ) : (
            <span>{authorName ?? 'Equipo'} ·</span>
          )}
          {m.kind === 'template' ? <span className="pill" style={{ height: 18 }}>Plantilla</span> : null}
          {time}
          {m.delivery_status ? (
            <span className={m.delivery_status === 'failed' ? '' : 'tick'} style={m.delivery_status === 'failed' ? { color: 'var(--bad)' } : undefined} title={m.delivery_status}>
              {m.delivery_status === 'read' ? '✓✓' : m.delivery_status === 'delivered' ? '✓✓' : m.delivery_status === 'sent' ? '✓' : m.delivery_status === 'failed' ? 'No entregado' : '…'}
            </span>
          ) : null}
        </div>
        {failReason ? (
          <div className="fail-reason" role="note">
            <Icon name="alert" size="xs" />
            <span>{failReason}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}
