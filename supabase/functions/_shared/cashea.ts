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
  error?: "not_configured" | "auth" | "http" | "timeout";
  httpStatus?: number;
}

const MERCHANT: Record<string, string> = { cubitt: "Cubitt", casio: "Casio" };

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
    if (hit) {
      return {
        found: true,
        scanned,
        status: hit.status?.name ?? undefined,
        deliveryStatus: hit.deliveryStatus ?? undefined,
        channel: hit.channel ?? undefined,
        store: hit.store?.name ?? undefined,
        createdAt: hit.createdAt ?? undefined,
      };
    }
    if (rows.length < pageSize) break;
  }
  return { found: false, scanned };
}

export const CASHEA_STATUS_ES: Record<string, string> = { OPEN: "abierta", IN_PROGRESS: "en proceso", CANCELLED: "cancelada" };
export const CASHEA_DELIVERY_ES: Record<string, string> = { TO_DELIVER: "por entregar", DELIVERED: "entregada" };
