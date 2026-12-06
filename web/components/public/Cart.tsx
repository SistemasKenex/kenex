'use client';
// Conversational cart of the public web chat: state hook (optimistic, talks only to the webchat function),
// bottom sheet "Tu carrito" and the order summary of the agent's closing message (payload.cart_checkout).
import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon';
import { webchat, WebchatError } from '@/lib/webchat/adapter';
import { cartCount, cartSubtotal, variantGidOf } from '@/lib/cart';
import { usd, uuid } from '@/lib/format';
import type { CartCheckoutPayload, CartItem, CartState, ProductCardPayload } from '@/lib/types';

const MAX_QTY = 10;

export interface CartCtl {
  /** null = unknown yet, false = the server does not support the cart (old function): cards fall back to "Comprar". */
  supported: boolean | null;
  cart: CartState | null;
  count: number;
  qtyOf: (gid: string) => number;
  pending: (gid: string) => boolean;
  add: (card: ProductCardPayload) => void;
  setQty: (gid: string, qty: number) => void;
  refresh: () => void;
  notice: { id: number; text: string; error?: boolean } | null;
}

function optimisticAdd(c: CartState | null, gid: string, card: ProductCardPayload): CartState {
  const items = [...(c?.items ?? [])];
  const i = items.findIndex((x) => x.variant_gid === gid);
  if (i >= 0) items[i] = { ...items[i], qty: Math.min(MAX_QTY, items[i].qty + 1) };
  else items.push({ variant_gid: gid, title: card.title ?? 'Producto', variant_title: card.variant_title ?? null, image_url: card.image_url ?? null, qty: 1, price_usd: card.price_usd ?? null, available: card.available ?? true });
  return { ...(c ?? { checkout_url: null }), items, subtotal_usd: cartSubtotal(items), bs_label: null, checkout_url: null };
}
function optimisticSet(c: CartState | null, gid: string, qty: number): CartState {
  const items = (c?.items ?? []).map((x) => (x.variant_gid === gid ? { ...x, qty } : x)).filter((x) => x.qty > 0);
  return { ...(c ?? { checkout_url: null }), items, subtotal_usd: cartSubtotal(items), bs_label: null, checkout_url: null };
}
/** Only cart_get answering 400 ("Acción no válida") means the deployed function has no cart yet. */
const unsupported = (e: unknown) => e instanceof WebchatError && e.status === 400;

export function useWebchatCart(token: string | null): CartCtl {
  const [cart, setCart] = useState<CartState | null>(null);
  const [supported, setSupported] = useState<boolean | null>(null);
  const [pendingSet, setPendingSet] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<CartCtl['notice']>(null);
  const seq = useRef(0); // only the latest operation may write the server state
  const inflight = useRef(0);
  const confirmed = useRef<CartState | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve()); // cart operations run one after another, in click order

  const say = useCallback((text: string, error = false) => setNotice({ id: Date.now(), text, error }), []);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), notice.error ? 5000 : 2600);
    return () => clearTimeout(t);
  }, [notice]);

  const refresh = useCallback(() => {
    if (!token || inflight.current) return;
    const my = ++seq.current;
    webchat.cartGet(token).then(
      (c) => {
        setSupported(true);
        confirmed.current = c;
        if (my === seq.current) setCart(c);
      },
      (e) => {
        if (unsupported(e)) setSupported(false);
      },
    );
  }, [token]);

  useEffect(() => {
    confirmed.current = null;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- new session: forget the previous cart
    setCart(null);
    setSupported(token ? null : false);
    if (token) refresh();
  }, [token, refresh]);

  const run = useCallback(
    (gid: string, optimistic: (c: CartState | null) => CartState, call: () => Promise<CartState>, ok?: string) => {
      const my = ++seq.current;
      inflight.current++;
      setCart((c) => optimistic(c));
      setPendingSet((p) => new Set(p).add(gid));
      if (ok) say(ok);
      const p = queue.current.then(call, call);
      queue.current = p.catch(() => undefined);
      p
        .then(
          (c) => {
            confirmed.current = c;
            if (my === seq.current) setCart(c);
          },
          (e) => {
            if (my === seq.current) setCart(confirmed.current);
            say(e instanceof Error ? `No se pudo actualizar el carrito: ${e.message}` : 'No se pudo actualizar el carrito.', true);
          },
        )
        .finally(() => {
          inflight.current--;
          setPendingSet((p) => {
            const n = new Set(p);
            n.delete(gid);
            return n;
          });
        });
    },
    [say],
  );

  const add = useCallback(
    (card: ProductCardPayload) => {
      const gid = variantGidOf(card);
      if (!token || !gid) return;
      run(
        gid,
        (c) => optimisticAdd(c, gid, card),
        () => webchat.cartAdd(token, gid, 1, { title: card.title, variant_title: card.variant_title ?? null, image_url: card.image_url ?? null, price_usd: card.price_usd ?? null }, uuid()),
        `Agregaste ${card.title ?? 'el producto'} al carrito`,
      );
    },
    [token, run],
  );
  const setQty = useCallback(
    (gid: string, qty: number) => {
      if (!token) return;
      const q = Math.max(0, Math.min(MAX_QTY, qty));
      run(gid, (c) => optimisticSet(c, gid, q), () => webchat.cartSetQty(token, gid, q, uuid()), q === 0 ? 'Quitaste el producto del carrito' : undefined);
    },
    [token, run],
  );

  return {
    supported,
    cart,
    count: cartCount(cart),
    qtyOf: (gid) => cart?.items.find((i) => i.variant_gid === gid)?.qty ?? 0,
    pending: (gid) => pendingSet.has(gid),
    add,
    setQty,
    refresh,
    notice,
  };
}

function Stepper({ item, ctl }: { item: CartItem; ctl: CartCtl }) {
  const name = [item.title, item.variant_title].filter(Boolean).join(' ');
  return (
    <div className="cart-step" role="group" aria-label={`Cantidad de ${name}`}>
      <button type="button" onClick={() => ctl.setQty(item.variant_gid, item.qty - 1)} aria-label={item.qty === 1 ? `Quitar ${name}` : `Restar uno de ${name}`}>
        {item.qty === 1 ? <Icon name="trash" size="xs" /> : '−'}
      </button>
      <span aria-live="polite">{item.qty}</span>
      <button type="button" onClick={() => ctl.setQty(item.variant_gid, item.qty + 1)} disabled={item.qty >= MAX_QTY} aria-label={`Sumar uno de ${name}`}>
        +
      </button>
    </div>
  );
}

/** Product card actions: "Agregar al carrito" (primary) → quantity stepper; "Ver en la tienda" as secondary link. */
export function CardCartActions({ c, ctl, onOpen }: { c: ProductCardPayload; ctl: CartCtl; onOpen: () => void }) {
  const gid = variantGidOf(c);
  if (!gid || c.available === false) return null;
  const qty = ctl.qtyOf(gid);
  const item = ctl.cart?.items.find((i) => i.variant_gid === gid);
  return (
    <div className="cart-act">
      {qty > 0 && item ? (
        <>
          <Stepper item={item} ctl={ctl} />
          <button type="button" className="cart-see" onClick={onOpen}>
            Ver carrito
          </button>
        </>
      ) : (
        <button type="button" className="buy" onClick={() => ctl.add(c)} disabled={ctl.pending(gid)}>
          <Icon name="bag" size="xs" />
          Agregar al carrito
        </button>
      )}
    </div>
  );
}

export function CartButton({ count, onClick, open }: { count: number; onClick: () => void; open: boolean }) {
  return (
    <button type="button" className="pub-cartbtn" onClick={onClick} aria-haspopup="dialog" aria-expanded={open} aria-label={count ? `Tu carrito: ${count} ${count === 1 ? 'producto' : 'productos'}` : 'Tu carrito (vacío)'}>
      <Icon name="bag" />
      {count ? <span className="n">{count > 99 ? '99+' : count}</span> : null}
    </button>
  );
}

export function CartSheet({ ctl, onClose }: { ctl: CartCtl; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const items = ctl.cart?.items ?? [];
  const busy = items.some((i) => ctl.pending(i.variant_gid));
  const url = !busy ? ctl.cart?.checkout_url : null;
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('h2')?.focus();
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'Tab' && ref.current) {
        const f = [...ref.current.querySelectorAll<HTMLElement>('button:not([disabled]),a[href]')];
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) {
          e.preventDefault();
          f[f.length - 1].focus();
        } else if (!e.shiftKey && document.activeElement === f[f.length - 1]) {
          e.preventDefault();
          f[0].focus();
        }
      }
    };
    document.addEventListener('keydown', k);
    return () => {
      document.removeEventListener('keydown', k);
      prev?.focus?.();
    };
  }, [onClose]);
  useEffect(() => {
    ctl.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refresh once when the sheet opens
  }, []);
  return (
    <div className="pub-sheet-wrap" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="pub-sheet" role="dialog" aria-modal="true" aria-labelledby="cart-h" ref={ref}>
        <div className="grab" aria-hidden="true" />
        <div className="hd">
          <h2 id="cart-h" tabIndex={-1}>
            Tu carrito
          </h2>
          <button type="button" className="x" onClick={onClose} aria-label="Cerrar carrito">
            <Icon name="x" />
          </button>
        </div>
        {!items.length ? (
          <div className="empty">
            <Icon name="bag" size="lg" />
            <p>Tu carrito está vacío. Toca «Agregar al carrito» en un producto o pídele a la asistente que te lo agregue.</p>
          </div>
        ) : (
          <ul className="items">
            {items.map((i) => (
              <li key={i.variant_gid}>
                <span className="im">
                  {i.image_url ? (
                    // eslint-disable-next-line @next/next/no-img-element -- Shopify CDN
                    <img src={i.image_url} alt="" loading="lazy" />
                  ) : (
                    <Icon name="bag" />
                  )}
                </span>
                <div className="tx">
                  <b>{i.title}</b>
                  {i.variant_title ? <span>{i.variant_title}</span> : null}
                  {i.available === false ? <span className="no">Ya no está disponible</span> : null}
                  <span className="pr">{i.price_usd != null ? usd(i.price_usd * i.qty) : '—'}</span>
                </div>
                <Stepper item={i} ctl={ctl} />
              </li>
            ))}
          </ul>
        )}
        {items.length ? (
          <div className="tot">
            <div className="row1">
              <span>Subtotal</span>
              <b>{usd(ctl.cart?.subtotal_usd ?? 0)}</b>
            </div>
            {ctl.cart?.bs_label ? <div className="bs">{ctl.cart.bs_label}</div> : busy ? <div className="bs">Actualizando…</div> : null}
            {ctl.cart?.unavailable?.length ? (
              <div className="unav" role="note">
                No entra en el link porque se agotó: {ctl.cart.unavailable.join(', ')}.
              </div>
            ) : null}
            <div className="note">{ctl.cart?.payment_note ?? 'En la tienda eliges cómo pagar y completas el envío.'}</div>
          </div>
        ) : null}
        <div className="ft">
          {items.length ? (
            url ? (
              <a className="pay" href={url} target="_blank" rel="noopener noreferrer">
                Ir a pagar
                <Icon name="ext" size="xs" />
              </a>
            ) : (
              <button type="button" className="pay" disabled>
                {busy ? 'Actualizando…' : 'Ir a pagar'}
              </button>
            )
          ) : null}
          <button type="button" className="more" onClick={onClose}>
            Seguir comprando
          </button>
        </div>
      </div>
    </div>
  );
}

/** Closing message of the agent: order summary + "Ir a pagar". */
export function CheckoutSummary({ c }: { c: CartCheckoutPayload }) {
  const n = c.items.reduce((s, i) => s + (Number(i.qty) || 0), 0);
  const cart = c.stage === 'cart';
  return (
    <section className={`pub-order${cart ? ' cart' : ''}`} aria-label={cart ? 'Tu carrito' : 'Resumen de tu pedido'}>
      <div className="hd">
        <Icon name={cart ? 'bag' : 'receipt'} size="sm" />
        <b>{cart ? 'Tu carrito' : 'Tu pedido'}</b>
        <span>
          {n} {n === 1 ? 'producto' : 'productos'}
        </span>
      </div>
      <ul>
        {c.items.map((i, k) => (
          <li key={k}>
            <span className="q">{i.qty}×</span>
            <span className="t">
              {i.title ?? i.product_title ?? 'Producto'}
              {i.variant_title ? <small> · {i.variant_title}</small> : null}
            </span>
            <span className="p">{i.price_usd != null ? usd(Number(i.price_usd) * (Number(i.qty) || 1)) : ''}</span>
          </li>
        ))}
      </ul>
      {c.subtotal_usd != null ? (
        <div className="tot">
          <span>Subtotal</span>
          <b>{usd(c.subtotal_usd)}</b>
        </div>
      ) : null}
      {c.bs_label ? <div className="bs">{c.bs_label}</div> : null}
      {c.unavailable?.length ? <div className="unav">Agotado, no incluido: {c.unavailable.join(', ')}.</div> : null}
      {c.payment_note ? <div className="note">{c.payment_note}</div> : null}
      <a className="pay" href={c.url} target="_blank" rel="noopener noreferrer">
        {cart ? 'Ver carrito' : 'Ir a pagar'}
        <Icon name="ext" size="xs" />
      </a>
    </section>
  );
}
