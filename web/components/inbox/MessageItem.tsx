'use client';
import { useEffect, useState } from 'react';
import { Icon } from '../Icon';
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
  useEffect(() => {
    if (!zoom) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setZoom(false);
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [zoom]);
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
        {m.body ? <div style={{ marginTop: 6, whiteSpace: 'pre-wrap' }}>{m.body}</div> : null}
        {zoom && url ? (
          <div className="lightbox" role="dialog" aria-modal="true" aria-label="Imagen ampliada" onClick={() => setZoom(false)}>
            {/* eslint-disable-next-line @next/next/no-img-element -- signed URL */}
            <img src={url} alt={m.body ?? 'Imagen del cliente'} />
            <div className="lb-bar" onClick={(e) => e.stopPropagation()}>
              <a className="btn sm" href={url} target="_blank" rel="noreferrer">
                <Icon name="ext" size="sm" />
                Abrir original
              </a>
              <button type="button" className="btn sm" onClick={() => setZoom(false)} autoFocus>
                <Icon name="x" size="sm" />
                Cerrar
              </button>
            </div>
          </div>
        ) : null}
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
        {m.body ? <div style={{ marginTop: 6, whiteSpace: 'pre-wrap' }}>{m.body}</div> : null}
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
      {caption ? <div style={{ marginTop: 6, whiteSpace: 'pre-wrap' }}>{caption}</div> : null}
    </div>
  );
}

export function MessageItem({ m, media, authorName }: { m: Message; media?: Media; authorName?: string | null }) {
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
        <span style={{ whiteSpace: 'pre-wrap' }}>{m.body}</span>
      </div>
    );
  }
  const inbound = m.direction === 'in';
  const ai = m.author_type === 'ai';
  const cards = m.kind === 'product_card' ? productCards(m.payload) : [];
  const failReason = m.delivery_status === 'failed' ? deliveryErrorText(asObj(m.payload).delivery_error as DeliveryError | undefined) : null;
  const isMedia = ['image', 'audio', 'video', 'document'].includes(m.kind);
  const bubble = isMedia ? <MediaBlock m={m} media={media} /> : <span style={{ whiteSpace: 'pre-wrap' }}>{m.body}</span>;
  if (inbound)
    return (
      <div className="m in">
        <div className="bw">
          <div className="b">{bubble}</div>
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
    <div className={`m out ${ai ? 'ai' : 'human'}`}>
      {ai ? <Avatar ai size="sm" /> : <Avatar name={authorName ?? 'Equipo'} size="sm" />}
      <div className="bw">
        {(m.body && !(cards.length && cardEchoesTitle(m.body, cards)) && !(checkout && bodyHasCheckoutLink(m.body, checkout.url))) || isMedia ? <div className="b">{bubble}</div> : null}
        {checkout ? <CheckoutCard c={checkout} /> : null}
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
