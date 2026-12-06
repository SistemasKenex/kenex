'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon';
import { ErrorState, Loading, useToast } from '../ui';
import { CART_EVENT } from '@/lib/realtime';
import { fetchConversationCart, type InboxCart } from '@/lib/data/cart';
import { errMsg, shortTime, usd } from '@/lib/format';
import type { ConversationListItem } from '@/lib/types';

/** Side panel block "Carrito": items the customer (or the agent) registered, subtotal and checkout link. Live via Broadcast cart.update. */
export function CartBlock({ conv }: { conv: ConversationListItem }) {
  const toast = useToast();
  const [data, setData] = useState<InboxCart | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);

  const load = useCallback((silent: boolean) => {
    const my = ++seq.current;
    if (!silent) setLoading(true);
    fetchConversationCart({ id: conv.id, country: conv.country, brand: conv.brand })
      .then((d) => {
        if (my !== seq.current) return;
        setData(d);
        setError(null);
      })
      .catch((e) => my === seq.current && setError(errMsg(e)))
      .finally(() => my === seq.current && setLoading(false));
  }, [conv.id, conv.country, conv.brand]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- start of an async load
    load(false);
  }, [load]);

  // Live: Broadcast cart.update on conversation:<id> (re-emitted by useMessageBroadcast), plus the conversation's own updates as fallback.
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null;
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ topic: string; payload?: { conversation_id?: string } }>).detail;
      if (d?.topic === `conversation:${conv.id}` || d?.payload?.conversation_id === conv.id) {
        if (t) clearTimeout(t);
        t = setTimeout(() => load(true), 250);
      }
    };
    window.addEventListener(CART_EVENT, on);
    return () => {
      window.removeEventListener(CART_EVENT, on);
      if (t) clearTimeout(t);
    };
  }, [conv.id, load]);
  const stamp = `${conv.last_message_at}|${conv.updated_at}`;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    load(true);
  }, [stamp, load]);

  if (data && !data.available) return null; // backend not deployed yet: no empty block
  const items = data?.items ?? [];
  const copy = async () => {
    if (!data?.checkoutUrl) return;
    try {
      await navigator.clipboard.writeText(data.checkoutUrl);
      toast('Link de pago copiado');
    } catch {
      toast('No se pudo copiar el link', 'err');
    }
  };
  return (
    <div className="sb" data-testid="cart-block">
      <div className="sb-h">
        <span className="eyebrow">Carrito</span>
        {items.length ? <span className="pill">{items.reduce((n, i) => n + i.qty, 0)} u.</span> : null}
      </div>
      {loading && !data ? <Loading inline label="Cargando carrito…" /> : null}
      {error ? <ErrorState compact error={`No se pudo leer el carrito: ${error}`} onRetry={() => load(false)} /> : null}
      {data && !items.length ? (
        <div className="faint" style={{ fontSize: 12.5 }}>
          {data.lastCheckout ? `Carrito cerrado: link de pago enviado ${shortTime(data.lastCheckout.sent_at)}.` : 'Sin productos en el carrito.'}
        </div>
      ) : null}
      {items.map((i) => (
        <div className="cart-row" key={i.variant_gid}>
          <span className="im">
            {i.image_url ? (
              // eslint-disable-next-line @next/next/no-img-element -- Shopify CDN
              <img src={i.image_url} alt="" loading="lazy" />
            ) : (
              <Icon name="bag" size="sm" />
            )}
          </span>
          <span className="tx">
            <b className="ell">{i.product_title ?? 'Producto'}</b>
            <span className="faint ell">
              {[i.variant_title, i.added_by === 'ai' ? 'agregó la IA' : null].filter(Boolean).join(' · ') || ' '}
            </span>
          </span>
          <span className="q tnum">×{i.qty}</span>
          <span className="p tnum">{i.price_usd != null ? usd(Number(i.price_usd) * i.qty) : '—'}</span>
        </div>
      ))}
      {items.length ? (
        <div className="cart-tot">
          <span>Subtotal</span>
          <b className="tnum">{usd(data?.subtotal_usd ?? 0)}</b>
        </div>
      ) : null}
      {data?.checkoutUrl ? (
        <div className="cart-link">
          <a href={data.checkoutUrl} target="_blank" rel="noreferrer" className="lnk ell" title={data.checkoutUrl}>
            {data.checkoutUrl.replace(/^https:\/\//, '')}
          </a>
          <button type="button" className="btn sm" onClick={copy} aria-label="Copiar link de pago">
            <Icon name="copy" size="sm" />
            Copiar
          </button>
        </div>
      ) : null}
      {data?.checkoutUrl ? (
        <div className="faint" style={{ fontSize: 11.5, marginTop: 4 }}>
          {data.checkoutIsSent ? `Link enviado al cliente ${shortTime(data.lastCheckout!.sent_at)}.` : 'Link armado con el carrito actual (aún no enviado).'}
        </div>
      ) : null}
    </div>
  );
}
