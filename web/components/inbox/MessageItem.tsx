'use client';
import { useState } from 'react';
import { Icon } from '../Icon';
import { Avatar } from '../ui';
import { clockTime, fmt, usd } from '@/lib/format';
import { fetchToolCalls } from '@/lib/data/admin';
import { cardEchoesTitle } from '@/lib/labels';
import { supabase } from '@/lib/supabase/client';
import type { Json, Media, Message, ProductCardPayload, ToolCall } from '@/lib/types';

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
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const open = async () => {
    if (!media?.storage_path || busy) return;
    setBusy(true);
    const { data } = await supabase().storage.from('media').createSignedUrl(media.storage_path, 600);
    setBusy(false);
    if (data?.signedUrl) setUrl(data.signedUrl);
  };
  if (m.kind === 'audio')
    return (
      <div>
        <div className="audio">
          {url ? (
            <audio src={url} controls autoPlay style={{ height: 32, flex: 1 }} />
          ) : (
            <>
              <button className="play" onClick={open} aria-label="Reproducir nota de voz" disabled={!media?.storage_path}>
                <Icon name="play" />
              </button>
              <span className="faint" style={{ fontSize: 12 }}>
                {media?.storage_path ? 'Nota de voz' : 'Audio no disponible (vencido o en proceso)'}
              </span>
            </>
          )}
          {media?.duration_s ? <span className="dur">{Math.floor(media.duration_s / 60)}:{String(Math.round(media.duration_s % 60)).padStart(2, '0')}</span> : null}
        </div>
        {media?.transcript ? (
          <div className="transcript">
            <div className="th">
              <Icon name="mic" size="xs" />
              Transcripción{media.stt_model ? ` · ${media.stt_model}` : ''}
            </div>
            {media.transcript}
          </div>
        ) : media?.stt_status ? (
          <div className="transcript faint">Transcripción: {media.stt_status}</div>
        ) : null}
      </div>
    );
  const label = m.kind === 'image' ? 'Imagen' : m.kind === 'video' ? 'Video' : 'Documento';
  return (
    <div>
      {url && m.kind === 'image' ? (
        // eslint-disable-next-line @next/next/no-img-element -- signed URL from private bucket
        <img src={url} alt={m.body ?? 'Imagen'} style={{ maxWidth: 260, borderRadius: 10, display: 'block' }} />
      ) : url && m.kind === 'video' ? (
        <video src={url} controls style={{ maxWidth: 280, borderRadius: 10 }} />
      ) : (
        <button className="btn sm" onClick={open} disabled={!media?.storage_path || busy}>
          <Icon name={m.kind === 'image' ? 'image' : m.kind === 'video' ? 'video' : 'file'} size="sm" />
          {busy ? 'Abriendo…' : url ? 'Abrir' : `Ver ${label.toLowerCase()}`}
        </button>
      )}
      {url && m.kind === 'document' ? (
        <a href={url} target="_blank" rel="noreferrer" className="lnk" style={{ marginLeft: 8 }}>
          Abrir documento
        </a>
      ) : null}
      {m.body ? <div style={{ marginTop: 6 }}>{m.body}</div> : null}
    </div>
  );
}

export function MessageItem({ m, media, authorName }: { m: Message; media?: Media; authorName?: string | null }) {
  const time = clockTime(m.created_at);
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
        {(m.body && !(cards.length && cardEchoesTitle(m.body, cards))) || isMedia ? <div className="b">{bubble}</div> : null}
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
      </div>
    </div>
  );
}
