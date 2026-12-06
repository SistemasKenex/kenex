// Conversational cart (migration 0108). The cart lives in Kenex (conversation_cart_items); Shopify stays READ ONLY:
// the cart becomes a storefront permalink that lands on the store's cart page (bolívares or divisas checkout).
import type { CartLine, CartView } from "./agent/types.ts";
import { bsLabel } from "./agent/tools.ts";
import type { Brand } from "./catalog.ts";
import { bsCheckoutLink, cartLink, liveCheckVariant, STORES, usdCheckoutLink } from "./shopify.ts";
import { rpc } from "./supa.ts";

/** Payment choice on the cart page, same in both VE stores (verified by the KB team, 5-dic-2026). */
export const CART_PAYMENT_NOTE: Record<string, string> = {
  VE: "En el carrito eliges si pagas en bolívares (Pago Móvil, débito inmediato, tarjeta o Cashea) o en divisas.",
};

export const variantGidOf = (legacyId: string | number) => `gid://shopify/ProductVariant/${String(legacyId).replace(/\D/g, "")}`;

const round2 = (n: number) => Math.round(n * 100) / 100;

export interface CartChangeResult {
  ok?: boolean;
  error?: string;
  qty?: number;
  item?: { product_title: string; variant_title: string | null; price_usd: number } | null;
}

/** add: qty += n (max 10) · set: qty = n (0 removes). Validates that the variant belongs to the conversation's store. */
export async function cartChange(
  conversationId: string,
  variantGid: string,
  qty: number,
  mode: "add" | "set",
  addedBy: "contact" | "ai" | "user",
): Promise<CartChangeResult> {
  if (!/^gid:\/\/shopify\/ProductVariant\/\d+$/.test(variantGid)) return { error: "bad_variant" };
  const n = Math.trunc(Number(qty));
  if (!Number.isFinite(n) || n < 0 || n > 10 || (mode === "add" && n < 1)) return { error: "bad_qty" };
  return await rpc<CartChangeResult>("motor_cart_change", {
    p_conversation_id: conversationId, p_variant_gid: variantGid, p_qty: n, p_mode: mode, p_added_by: addedBy,
  });
}

async function fxNow(country: string): Promise<{ rate: number; valid_on: string } | null> {
  try {
    const fx: any = await rpc("motor_fx_rate", { p_country: country });
    if (!fx?.rate || !fx?.valid_on || Number(fx.days_old ?? 0) > 4) return null;
    return { rate: Number(fx.rate), valid_on: String(fx.valid_on).slice(0, 10) };
  } catch {
    return null;
  }
}

/**
 * Current cart. live = re-check stock and price in Shopify (read only) before giving totals or the checkout link;
 * sold-out items are excluded from the link and reported in `unavailable`.
 */
export async function cartView(
  conversationId: string,
  country: string,
  brand: Brand,
  opts: { live?: boolean } = {},
): Promise<CartView> {
  const rows: any[] = (await rpc<any[]>("motor_cart_items", { p_conversation_id: conversationId })) ?? [];
  const store = STORES[`${country}:${brand}`];
  let client: any = null;
  if (opts.live && store && rows.length) {
    const { shopifyFor } = await import("./agent/ports_db.ts");
    client = shopifyFor(store);
  }
  const items: CartLine[] = await Promise.all(rows.map(async (r) => {
    const live = client ? await liveCheckVariant(client, store!, r.variant_gid).catch(() => null) : null;
    return {
      variant_gid: r.variant_gid,
      legacy_id: Number(r.legacy_id),
      title: r.product_title,
      variant_title: r.variant_title ?? null,
      image_url: r.image_url ?? null,
      qty: Number(r.qty),
      price_usd: live ? live.priceUsd : (r.price_usd === null ? null : Number(r.price_usd)),
      available: live ? live.sellable : true,
      checked_live: !!live,
    };
  }));
  const ok = items.filter((i) => i.available && i.price_usd !== null);
  const subtotal = round2(ok.reduce((s, i) => s + (i.price_usd ?? 0) * i.qty, 0));
  const fx = ok.length ? await fxNow(country) : null;
  const linkItems = ok.map((i) => ({ legacyId: i.legacy_id, qty: i.qty }));
  return {
    items,
    subtotal_usd: subtotal,
    bs_label: fx && subtotal > 0 ? bsLabel(round2(subtotal * fx.rate), fx.valid_on) : null,
    checkout_url: store && ok.length ? cartLink(store, linkItems, conversationId) : null,
    bs_checkout_url: store && ok.length ? bsCheckoutLink(store, linkItems, conversationId) : null,
    usd_checkout: store && ok.length ? (c) => usdCheckoutLink(store, linkItems, conversationId, c) : null,
    unavailable: items.filter((i) => !i.available).map((i) => [i.title, i.variant_title].filter(Boolean).join(" · ")),
    payment_note: CART_PAYMENT_NOTE[country] ?? null,
  };
}

/** Customer-side cart change → a visible 'event' message that schedules an agent turn (normal debounce). */
export async function cartEvent(
  conversationId: string,
  source: string,
  externalKey: string,
  op: "add" | "set" | "remove",
  variantGid: string,
  qty: number,
  item: { product_title?: string; variant_title?: string | null } | null,
): Promise<{ duplicate: boolean }> {
  const name = [item?.product_title, item?.variant_title].filter(Boolean).join(" · ") || "producto";
  const body = op === "remove" ? `Quitó del carrito: ${name}` : op === "add" ? `Agregó al carrito: ${name} (cantidad ${qty})` : `Cambió la cantidad en el carrito: ${name} (cantidad ${qty})`;
  const r = await rpc<any>("motor_ingest", {
    p_conversation_id: conversationId, p_source: source, p_external_key: externalKey, p_kind: "event", p_body: body,
    p_payload: { cart: { op, variant_gid: variantGid, qty, title: item?.product_title ?? null, variant_title: item?.variant_title ?? null } },
    p_client_msg_id: null, p_external_id: null,
  });
  return { duplicate: !!r?.duplicate };
}
