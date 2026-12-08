// Cashea merchant API — READ ONLY (investigacion/11 §2). Only GET {CASHEA_API_HOST}/orders/merchant/{Cubitt|Casio}.
// There is no "order by id" endpoint: the list comes newest first, so we page back a few pages looking for the number.
// Useful only for very recent orders that are not in Odoo yet. Returns no buyer data and no amounts.
// The docs mention an IP allowlist: a 401/403 means the Edge Function's IP is not accepted (tool disabled, pending).

export interface CasheaOrderStatus {
  found: boolean;
  scanned: number;
  status?: string; // OPEN | IN_PROGRESS | CANCELLED
  deliveryStatus?: string; // TO_DELIVER | DELIVERED
  channel?: string; // IN_STORE | IN_APP | WEB_CHECKOUT
  store?: string;
  createdAt?: string;
  products?: Array<{ name: string; qty: number }>;
  brand?: string;
  /** Who and why, when Cashea cancelled it (team only; Nova says only who, in plain words). */
  cancellation?: CasheaCancellation | null;
  error?: "not_configured" | "auth" | "http" | "timeout";
  httpStatus?: number;
}

const MERCHANT: Record<string, string> = { cubitt: "Cubitt", casio: "Casio" };

/** Where the Cashea order was placed, in Spanish (REMOTE = remote sale through Cashea, e.g. «Cubitt Marketplace»). */
export function casheaChannelEs(channel: string | null | undefined): string | null {
  if (!channel) return null;
  return ({ IN_STORE: "tienda física", IN_APP: "app de Cashea", WEB_CHECKOUT: "tienda en línea", REMOTE: "venta a distancia por Cashea" } as Record<string, string>)[channel] ?? channel;
}

function keyFor(country: string, brand: string): string | null {
  if (country !== "VE") return null;
  return Deno.env.get(brand === "cubitt" ? "CASHEA_API_KEY_CUBITT_VE" : "CASHEA_API_KEY_CASIO_VE") ?? null;
}

export function casheaConfigured(country: string, brand: string): boolean {
  return Deno.env.get("CASHEA_TOOL_DISABLED") !== "true" && !!Deno.env.get("CASHEA_API_HOST") && !!keyFor(country, brand) && !!MERCHANT[brand];
}

export async function casheaOrderStatus(
  orderId: string, country: string, brand: string,
  opts: { pageSize?: number; maxPages?: number; budgetMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<CasheaOrderStatus> {
  const host = (Deno.env.get("CASHEA_API_HOST") ?? "").replace(/\/+$/, "");
  const key = keyFor(country, brand);
  const merchant = MERCHANT[brand];
  if (!casheaConfigured(country, brand) || !host || !key || !merchant) return { found: false, scanned: 0, error: "not_configured" };
  const id = String(orderId).replace(/\D/g, "").slice(0, 12);
  const f = opts.fetchImpl ?? fetch;
  const pageSize = opts.pageSize ?? 100;
  const deadline = Date.now() + (opts.budgetMs ?? 6000);
  let scanned = 0;
  for (let page = 0; page < (opts.maxPages ?? 5) && Date.now() < deadline; page++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Math.max(1000, deadline - Date.now()));
    let res: Response;
    try {
      res = await f(`${host}/orders/merchant/${merchant}?limit=${pageSize}&offset=${page * pageSize}`, {
        method: "GET",
        headers: { Authorization: `ApiKey ${key}`, Accept: "application/json" },
        signal: ctrl.signal,
      });
    } catch {
      return { found: false, scanned, error: "timeout" };
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 401 || res.status === 403) {
      await res.body?.cancel();
      return { found: false, scanned, error: "auth", httpStatus: res.status };
    }
    if (!res.ok) {
      await res.body?.cancel();
      return { found: false, scanned, error: "http", httpStatus: res.status };
    }
    const body = await res.json().catch(() => null);
    const rows: any[] = Array.isArray(body) && Array.isArray(body[0]) ? body[0] : Array.isArray(body) ? body : [];
    scanned += rows.length;
    const hit = rows.find((o) => String(o?.identifierNumber ?? "") === id);
    const row = hit ? casheaRowFromApi(hit, brand, country) : null;
    if (row) return statusFromRow(row, scanned);
    if (rows.length < pageSize) break;
  }
  return { found: false, scanned };
}

// ── Local copy (0459) ──────────────────────────────────────────────────────────────────────────────────────────────
// Cubitt has ~1.000 Cashea orders a day: scanning the newest 500 covered less than a day (conv 1251, 7-dic). The guardian
// function copies the orders into cashea_orders every 5 min; lookups read the copy first.

/** Row of public.cashea_orders. No buyer data (the API sends name and cédula: they are not kept). */
export interface CasheaOrderRow {
  brand: string;
  order_id: number;
  country: string;
  created_at: string;
  status: string | null;
  delivery_status: string | null;
  channel: string | null;
  store: string | null;
  amount: number | null;
  products: Array<{ name: string; qty: number }>;
  delivery_type: string | null;
  cancelled_by?: string | null;
  cancellation_reason?: string | null;
  cancelled_at?: string | null;
  cancellation_origin?: string | null;
  synced_at?: string;
}

export interface CasheaCancellation {
  by: string | null; // as Cashea sends it: a store, a cashier, «unknown»
  reason: string | null;
  at: string | null;
  origin: string | null; // originCancellation
}

export function casheaRowFromApi(o: any, brand: string, country = "VE"): CasheaOrderRow | null {
  const id = Number(o?.identifierNumber);
  if (!Number.isFinite(id) || !o?.createdAt) return null;
  const fromOrder = (o.orderProducts ?? []).map((p: any) => ({ name: String(p?.product?.name ?? "").slice(0, 160), qty: Number(p?.quantity ?? 1) }));
  const fromMeta = (o.data?.metadata?.products ?? []).map((p: any) => ({ name: String(p?.product?.name ?? p?.product ?? "").slice(0, 160), qty: Number(p?.quantity ?? 1) }));
  return {
    brand,
    order_id: id,
    country,
    created_at: String(o.createdAt),
    status: o.status?.name ?? null,
    delivery_status: o.deliveryStatus ?? null,
    channel: o.channel ?? null,
    store: o.store?.name ?? null,
    amount: typeof o.amount === "number" ? o.amount : null,
    products: (fromOrder.length ? fromOrder : fromMeta).filter((p: { name: string }) => p.name).slice(0, 10),
    delivery_type: o.data?.metadata?.deliveryType ?? null,
    // who cancelled and why (Gabriel, 7-dic). cancelledBy is the store or cashier only when the merchant cancelled
    // (originCancellation MERCHANT_WEB); when the buyer did (USER) it is the buyer's full name: not kept.
    cancelled_by: /^MERCHANT/i.test(String(o.data?.originCancellation ?? "")) ? cleanText(o.data?.cancelledBy) : null,
    cancellation_reason: cleanText(o.data?.cancellationReason),
    cancelled_at: Number.isFinite(Number(o.data?.canceledAtMilliseconds)) && Number(o.data?.canceledAtMilliseconds) > 0
      ? new Date(Number(o.data.canceledAtMilliseconds)).toISOString()
      : null,
    cancellation_origin: cleanText(o.data?.originCancellation),
  };
}

/** One page of a merchant's orders, newest first. */
export async function fetchCasheaPage(
  country: string, brand: string, offset: number, limit = 100, fetchImpl: typeof fetch = fetch,
): Promise<{ rows: CasheaOrderRow[]; fetched: number }> {
  const host = (Deno.env.get("CASHEA_API_HOST") ?? "").replace(/\/+$/, "");
  const key = keyFor(country, brand);
  const merchant = MERCHANT[brand];
  if (!host || !key || !merchant) throw new Error("cashea not configured");
  const res = await fetchImpl(`${host}/orders/merchant/${merchant}?limit=${limit}&offset=${offset}`, {
    method: "GET",
    headers: { Authorization: `ApiKey ${key}`, Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`cashea HTTP ${res.status}`);
  }
  const body = await res.json();
  const rows: any[] = Array.isArray(body) && Array.isArray(body[0]) ? body[0] : Array.isArray(body) ? body : [];
  // fetched = what the API sent (a row that does not parse must not look like the last page)
  return { rows: rows.map((o) => casheaRowFromApi(o, brand, country)).filter((r): r is CasheaOrderRow => !!r), fetched: rows.length };
}

export function statusFromRow(r: CasheaOrderRow, scanned = 0): CasheaOrderStatus {
  return {
    found: true,
    scanned,
    status: r.status ?? undefined,
    deliveryStatus: r.delivery_status ?? undefined,
    channel: r.channel ?? undefined,
    store: r.store ?? undefined,
    createdAt: r.created_at,
    products: r.products,
    brand: r.brand,
    cancellation: r.status === "CANCELLED" ? cancellationOf(r) : null,
  };
}

export function cancellationOf(r: Pick<CasheaOrderRow, "cancelled_by" | "cancellation_reason" | "cancelled_at" | "cancellation_origin">): CasheaCancellation {
  return { by: r.cancelled_by ?? null, reason: r.cancellation_reason ?? null, at: r.cancelled_at ?? null, origin: r.cancellation_origin ?? null };
}

const cleanText = (v: unknown): string | null => {
  const t = typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, 200) : "";
  return t ? t : null;
};

/**
 * Who cancelled, in plain words for the customer: «el cliente», «Cashea» or «la tienda»; null when it is not clear.
 * originCancellation first; else cancelledBy naming one of our stores («Cubitt Sambil Barquisimeto», «Admin Caja Cubitt…»).
 */
export function casheaCancelledByEs(c: CasheaCancellation | null | undefined): "el cliente" | "Cashea" | "la tienda" | null {
  if (!c) return null;
  const o = (c.origin ?? "").toLowerCase();
  if (/client|customer|user|buyer|comprador|usuario/.test(o)) return "el cliente";
  if (/merchant|store|commerce|comercio|aliado|tienda|pos\b/.test(o)) return "la tienda";
  if (/cashea|admin|platform|system|internal|backoffice|risk/.test(o)) return "Cashea";
  const by = (c.by ?? "").toLowerCase();
  if (/\b(cubitt|casio|rower|kenex)\b/.test(by)) return "la tienda";
  return null;
}

export const CASHEA_STATUS_ES: Record<string, string> = { OPEN: "abierta", IN_PROGRESS: "en proceso", CANCELLED: "cancelada", CLOSED: "cerrada (completada)" };
export const CASHEA_DELIVERY_ES: Record<string, string> = { TO_DELIVER: "por entregar", DELIVERED: "entregada" };
