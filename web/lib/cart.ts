// Conversational cart helpers shared by the public chat and the inbox (no Supabase imports: safe for the public bundle).
import type { CartCheckoutPayload, CartItem, CartState, Json, ProductCardPayload } from './types';

/** Shopify variant GID of a product card (payload.variant_gid, or built from variant_id/legacy_id). */
export function variantGidOf(c: ProductCardPayload): string | null {
  if (c.variant_gid) return String(c.variant_gid);
  const id = c.legacy_id ?? c.variant_id;
  return id != null && String(id).match(/^\d+$/) ? `gid://shopify/ProductVariant/${id}` : null;
}

export const cartCount = (c: CartState | null | undefined) => (c?.items ?? []).reduce((n, i) => n + (i.qty || 0), 0);
export const cartSubtotal = (items: CartItem[]) => Math.round(items.reduce((n, i) => n + (i.price_usd ?? 0) * (i.qty || 0), 0) * 100) / 100;

function obj(j: unknown): Record<string, unknown> | null {
  return j && typeof j === 'object' && !Array.isArray(j) ? (j as Record<string, unknown>) : null;
}

/** Normalizes any cart response ({items,…} or {cart:{items,…}}) into CartState, or null if it has none. */
export function asCartState(r: unknown): CartState | null {
  const o = obj(r);
  if (!o) return null;
  const c = Array.isArray(o.items) ? o : obj(o.cart);
  if (!c || !Array.isArray(c.items)) return null;
  const items: CartItem[] = (c.items as unknown[])
    .map((x) => obj(x))
    .filter((x): x is Record<string, unknown> => !!x && typeof x.variant_gid === 'string')
    .map((x) => ({
      variant_gid: String(x.variant_gid),
      title: String(x.title ?? x.product_title ?? 'Producto'),
      variant_title: (x.variant_title as string | null) ?? null,
      image_url: (x.image_url as string | null) ?? null,
      qty: Number(x.qty ?? 1),
      price_usd: x.price_usd == null ? null : Number(x.price_usd),
      available: x.available == null ? null : Boolean(x.available),
    }))
    .filter((x) => x.qty > 0);
  return {
    items,
    subtotal_usd: c.subtotal_usd == null ? cartSubtotal(items) : Number(c.subtotal_usd),
    bs_label: (c.bs_label as string | null) ?? null,
    checkout_url: (c.checkout_url as string | null) ?? null,
    unavailable: Array.isArray(c.unavailable) ? (c.unavailable as unknown[]).map(String) : [],
    payment_note: (c.payment_note as string | null) ?? null,
  };
}

/** payload.cart_checkout of a message, if present and usable. */
export function checkoutOf(payload: Json | unknown): CartCheckoutPayload | null {
  const p = obj(payload);
  const c = p ? obj(p.cart_checkout) : null;
  if (!c || typeof c.url !== 'string' || !/^https:\/\//.test(c.url)) return null;
  return {
    url: c.url,
    items: Array.isArray(c.items) ? (c.items as CartCheckoutPayload['items']) : [],
    subtotal_usd: c.subtotal_usd == null ? null : Number(c.subtotal_usd),
    bs_label: (c.bs_label as string | null) ?? null,
    unavailable: Array.isArray(c.unavailable) ? (c.unavailable as unknown[]).map(String) : [],
    payment_note: (c.payment_note as string | null) ?? null,
    stage: c.stage === 'cart' ? 'cart' : 'checkout',
  };
}

/** Text for a cart event message (payload.cart {op:'add'|'set'|'remove', title, variant_title, qty}) when the body is empty. */
export function cartEventText(payload: Json | unknown): string | null {
  const p = obj(payload);
  const e = p ? obj(p.cart) ?? obj(p.cart_event) : null;
  if (!e) return null;
  const name = [e.title ?? e.product_title, e.variant_title].filter(Boolean).join(' · ');
  const who = e.by === 'ai' || e.added_by === 'ai' ? 'La IA agregó' : 'Agregó';
  switch (e.op ?? e.action) {
    case 'add':
      return `${who} ${name || 'un producto'} al carrito${Number(e.qty) > 1 ? ` (×${e.qty})` : ''}`;
    case 'remove':
      return `Quitó ${name || 'un producto'} del carrito`;
    case 'set':
    case 'set_qty':
      return Number(e.qty) === 0 ? `Quitó ${name || 'un producto'} del carrito` : `Cambió ${name || 'un producto'} a ${e.qty} en el carrito`;
    case 'checkout':
      return 'Se envió el link de pago del carrito';
    default:
      return 'Actualizó el carrito';
  }
}
export const isCartEvent = (payload: Json | unknown) => {
  const p = obj(payload);
  return !!p && (!!obj(p.cart) || !!obj(p.cart_event));
};

/**
 * Store cart permalink, same shape as the motor's checkout_url (contrato Carrito): storefront=true lands on the store's CART page
 * (customer picks "Pago en bolívares" or "Pago en divisas"). Used by the inbox only when the agent has not sent a link yet.
 */
export function cartPermalink(domain: string | null | undefined, items: { legacy_id: string | number | null; variant_gid: string; qty: number }[], conversationId?: string): string | null {
  if (!domain || !items.length) return null;
  const parts = items.map((i) => {
    const id = i.legacy_id ?? i.variant_gid.split('/').pop();
    return id && /^\d+$/.test(String(id)) ? `${id}:${i.qty}` : null;
  });
  if (parts.some((x) => !x)) return null;
  const q = `storefront=true&utm_source=kenex&utm_medium=chat${conversationId ? `&utm_content=${conversationId}` : ''}`;
  return `https://${domain.replace(/^https?:\/\//, '').replace(/\/$/, '')}/cart/${parts.join(',')}?${q}`;
}

/** True when a message body only carries the checkout link (same /cart/… path, any query string). */
export const bodyHasCheckoutLink = (body: string | null | undefined, url: string) => !!body && body.includes(url.split('?')[0]);
