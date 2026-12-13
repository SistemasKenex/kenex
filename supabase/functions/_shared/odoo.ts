// Odoo 17 JSON-RPC client — READ ONLY, always.
//
// Guards (enforced here, before any network call):
//   - method allowlist: search_read, read, search_count, fields_get. Anything else throws OdooForbidden.
//   - model allowlist: only the models the customer-service agent needs.
//   - search_read requires explicit `fields` and 1 <= limit <= 50; read requires fields and <= 50 ids.
//   - timeouts + bounded retries (network / 5xx only; an Odoo application error is never retried).
// Domain functions return minimal, masked data: never full address, email, phone or document number.
// Reference: investigacion/06-odoo-exploracion.md (§5 dispatch, §6 invoices via PdV, §7 phones, §11 query map).

import { Limiter, sleep, TtlCache } from "./cache.ts";
import { docLast4Matches, maskName } from "./mask.ts";
import { normalizePhoneVE } from "./phone.ts";

export const ODOO_READ_METHODS = new Set(["search_read", "read", "search_count", "fields_get"]);
export const ODOO_ALLOWED_MODELS = new Set([
  "res.partner",
  "sale.order",
  "sale.order.line",
  "logistics.dispatch",
  "logistics.tracking.status",
  "logistics.agency",
  "stock.picking",
  "stock.warehouse",
  "pos.order",
  "pos.order.line",
  "account.move",
  "mail.message", // 0506: chatter of orders/dispatches (who did what), never tracking values (admin only)
  "product.product", // 0519: stock of the products in pending orders (qty_available / free_qty)
]);
export const ODOO_MAX_LIMIT = 50;

export interface OdooConfig {
  url: string;
  db: string;
  user: string;
  apiKey: string;
  timeoutMs?: number;
  maxRetries?: number;
  maxConcurrent?: number;
  fetchImpl?: typeof fetch;
}

export class OdooForbidden extends Error {
  constructor(msg: string) {
    super(`odoo read-only guard: ${msg}`);
    this.name = "OdooForbidden";
  }
}

export class OdooError extends Error {
  constructor(public kind: "timeout" | "http" | "rpc" | "auth", msg: string) {
    super(`odoo ${kind}: ${msg}`);
    this.name = "OdooError";
  }
}

type Kwargs = Record<string, unknown>;

/** Validates a call against the read-only rules. Exported for tests. */
export function guardOdooCall(model: string, method: string, args: unknown[], kwargs: Kwargs): void {
  if (!ODOO_READ_METHODS.has(method)) throw new OdooForbidden(`method ${method} is not allowed`);
  if (!ODOO_ALLOWED_MODELS.has(model)) throw new OdooForbidden(`model ${model} is not allowed`);
  if (method === "search_read") {
    const limit = kwargs.limit;
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > ODOO_MAX_LIMIT) {
      throw new OdooForbidden(`search_read needs 1 <= limit <= ${ODOO_MAX_LIMIT}`);
    }
    const fields = kwargs.fields;
    if (!Array.isArray(fields) || fields.length === 0) throw new OdooForbidden("search_read needs explicit fields");
  }
  if (method === "read") {
    const ids = args[0];
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > ODOO_MAX_LIMIT) {
      throw new OdooForbidden(`read needs 1..${ODOO_MAX_LIMIT} ids`);
    }
    const fields = (args[1] as unknown) ?? kwargs.fields;
    if (!Array.isArray(fields) || fields.length === 0) throw new OdooForbidden("read needs explicit fields");
  }
}

export class OdooReadOnlyClient {
  private uid: number | null = null;
  private seq = 0;
  private limiter: Limiter;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;
  /** Number of RPC calls made (for tool latency/cost accounting). */
  calls = 0;

  constructor(private cfg: OdooConfig) {
    this.timeoutMs = cfg.timeoutMs ?? 8000;
    this.maxRetries = cfg.maxRetries ?? 2;
    this.limiter = new Limiter(cfg.maxConcurrent ?? 3);
    this.fetchImpl = cfg.fetchImpl ?? fetch;
  }

  toString(): string {
    return `OdooReadOnlyClient(${this.cfg.url}, db=${this.cfg.db})`; // never the key
  }

  private async rpc(service: "common" | "object", method: string, args: unknown[]): Promise<unknown> {
    const url = `${this.cfg.url.replace(/\/$/, "")}/jsonrpc`;
    const body = JSON.stringify({ jsonrpc: "2.0", method: "call", params: { service, method, args }, id: ++this.seq });
    let lastErr: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
      try {
        this.calls++;
        const res = await this.limiter.run(() =>
          this.fetchImpl(url, {
            method: "POST",
            headers: { "Content-Type": "application/json", "User-Agent": "kenex-cs/1.0 (read-only)" },
            body,
            signal: ctrl.signal,
          })
        );
        if (res.status >= 500 || res.status === 429) {
          lastErr = new OdooError("http", `status ${res.status}`);
          await res.body?.cancel();
          await sleep(300 * 2 ** attempt);
          continue;
        }
        if (!res.ok) {
          await res.body?.cancel();
          throw new OdooError("http", `status ${res.status}`);
        }
        const json = await res.json() as { result?: unknown; error?: { message?: string; data?: { name?: string; message?: string } } };
        if (json.error) {
          const name = json.error.data?.name ?? "";
          const msg = (json.error.data?.message ?? json.error.message ?? "error").slice(0, 300);
          throw new OdooError(/AccessDenied|authenticat/i.test(name + msg) ? "auth" : "rpc", msg);
        }
        return json.result;
      } catch (e) {
        if (e instanceof OdooError) throw e;
        lastErr = (e as Error).name === "AbortError" ? new OdooError("timeout", `>${this.timeoutMs}ms`) : e;
        if (attempt < this.maxRetries) await sleep(300 * 2 ** attempt);
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastErr instanceof Error ? lastErr : new OdooError("http", String(lastErr));
  }

  async authenticate(): Promise<number> {
    if (this.uid) return this.uid;
    const uid = await this.rpc("common", "authenticate", [this.cfg.db, this.cfg.user, this.cfg.apiKey, {}]);
    if (typeof uid !== "number" || uid <= 0) throw new OdooError("auth", "authenticate returned no uid");
    this.uid = uid;
    return uid;
  }

  /** The only door to `execute_kw`. */
  async call<T = unknown>(model: string, method: string, args: unknown[] = [], kwargs: Kwargs = {}): Promise<T> {
    guardOdooCall(model, method, args, kwargs);
    const uid = await this.authenticate();
    return await this.rpc("object", "execute_kw", [this.cfg.db, uid, this.cfg.apiKey, model, method, args, kwargs]) as T;
  }

  searchRead<T = Record<string, unknown>>(model: string, domain: unknown[], fields: string[], limit: number, order?: string) {
    return this.call<T[]>(model, "search_read", [domain], { fields, limit, ...(order ? { order } : {}) });
  }

  read<T = Record<string, unknown>>(model: string, ids: number[], fields: string[]) {
    return this.call<T[]>(model, "read", [ids, fields]);
  }

  searchCount(model: string, domain: unknown[]) {
    return this.call<number>(model, "search_count", [domain]);
  }
}

// ───────────────────────────── domain layer ─────────────────────────────

type M2O = [number, string] | false;
const m2oId = (v: M2O | undefined) => (Array.isArray(v) ? v[0] : null);
const m2oName = (v: M2O | undefined) => (Array.isArray(v) ? v[1] : null);

/** Odoo stores datetimes in UTC ("2026-12-04 15:23:11"). Customer-facing dates are Caracas (UTC-4, no DST). */
export function odooDateToLocal(value: string | false | null | undefined): string | null {
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const d = new Date(value.replace(" ", "T") + "Z");
  if (isNaN(d.getTime())) return null;
  return new Date(d.getTime() - 4 * 3600_000).toISOString().slice(0, 10);
}

/** Odoo datetime (UTC, "YYYY-MM-DD HH:MM:SS") → ISO UTC. */
export function odooUtcIso(value: string | false | null | undefined): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(value)) return null;
  const d = new Date(value.replace(" ", "T") + (/[zZ]|[+-]\d{2}:?\d{2}$/.test(value) ? "" : "Z"));
  return isNaN(d.getTime()) ? null : d.toISOString();
}

/** Odoo datetime (UTC) → Caracas local "YYYY-MM-DD HH:MM" (UTC-4, no DST). */
export function odooDateTimeToLocal(value: string | false | null | undefined): string | null {
  const iso = odooUtcIso(value);
  if (!iso) return null;
  return new Date(new Date(iso).getTime() - 4 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
}

/** cashea_guia = the long «CS-…» code Cashea gives the buyer, kept in the dispatch «Guía» (conv 1514, 7-dic). */
export type OrderRefKind = "shopify_cubitt" | "shopify_casio" | "odoo_sale" | "pos" | "cashea" | "cashea_guia";

export interface ParsedOrderRef {
  kind: OrderRefKind;
  ref: string;
}

/** Normalizes what a customer types: "scu 30123", "#SCA-9200", "s75151", "Orden 12806-018-0089". */
export function parseOrderRef(input: string | null | undefined): ParsedOrderRef | null {
  if (!input) return null;
  // "1️⃣SCU 29995" (conv 1244, 6-dic): keycap emojis carry a digit, so they go first; then any other symbol or emoji.
  const raw = input.replace(/[0-9#*]️?⃣/gu, " ").replace(/[^\p{L}\p{N}\s#\-_.,$]/gu, " ").trim().toUpperCase();
  const pos = raw.match(/(\d{5})\s*-\s*(\d{3})\s*-\s*(\d{4})/);
  if (pos) return { kind: "pos", ref: `Orden ${pos[1]}-${pos[2]}-${pos[3]}` };
  // «CS-001570611261204222736166840» (Cashea's shipping code, ~27 digits): Odoo has it in logistics.dispatch.tracking_code
  // of ~7.000 MRW CASHEA dispatches. Before the Cashea number: those 9 digits must not match inside it.
  const csg = raw.match(/(?<![A-Z0-9])CS\s*-?\s*(\d{18,32})(?!\d)/);
  if (csg) return { kind: "cashea_guia", ref: `CS-${csg[1]}` };
  const compact = raw.replace(/[\s#\-_.]/g, "");
  let m = compact.match(/^SCU(\d{3,6})$/);
  if (m) return { kind: "shopify_cubitt", ref: `SCU${m[1]}` };
  m = compact.match(/^SCA(\d{3,6})$/);
  if (m) return { kind: "shopify_casio", ref: `SCA${m[1]}` };
  m = compact.match(/^S(\d{4,6})$/);
  if (m) return { kind: "odoo_sale", ref: `S${m[1]}` };
  // Cashea order number (sale.order.csh_order_id): 8-10 digits, sometimes with a store suffix ("260182162-638"),
  // possibly with words around it ("la 249577173 de cashea"). 11+ digits (phones) and dotted amounts do not match.
  const cs = raw.match(/(?<![\d.,])(\d{8,10})(?:\s*-\s*\d{2,4})?(?![\d.,])/);
  if (cs && !/[\d.,]\s*(USD|BS|\$)/.test(raw)) return { kind: "cashea", ref: cs[1] };
  return null;
}

/** Finds every order reference inside free text (used by verifiers and to pre-fill tool args). */
export function findOrderRefs(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/\b(SC[UA])\s*[-#]?\s*(\d{3,6})\b/gi)) out.add(`${m[1].toUpperCase()}${m[2]}`);
  for (const m of text.matchAll(/\bS(\d{5,6})\b/g)) out.add(`S${m[1]}`);
  for (const m of text.matchAll(/(?<![\d.,])(\d{9})(?:-\d{3})?(?![\d.,])/g)) out.add(m[1]); // Cashea
  return [...out];
}

export const SALE_STATE_ES: Record<string, string> = {
  draft: "por confirmar",
  presale: "preventa",
  sent: "por confirmar",
  sale: "confirmado",
  done: "cerrado",
  cancel: "cancelado",
};
export const INVOICE_STATUS_ES: Record<string, string> = {
  invoiced: "facturado",
  "to invoice": "por facturar",
  no: "sin facturar",
  upselling: "facturado",
};
export const PAYMENT_STATE_ES: Record<string, string> = {
  paid: "pagada",
  in_payment: "en proceso de pago",
  not_paid: "pendiente de pago",
  partial: "pago parcial",
  reversed: "anulada",
  invoicing_legacy: "registrada",
};

export interface IdentifyResult {
  status: "unique" | "none" | "multiple" | "invalid_phone";
  partnerId?: number;
  nameMasked?: string | null;
  matches: number;
}

/** Internal order record: includes partner id for ownership checks. Never sent raw to the model. */
export interface OrderRecord {
  id: number;
  ref: string; // SCU…/SCA…/S…
  partnerId: number | null;
  state: string;
  stateEs: string;
  date: string | null;
  brand: string[];
  invoiceStatus: string;
  invoiceStatusEs: string;
  amountTotal: number;
  currency: string | null;
  dispatchIds: number[];
  invoiceIds: number[]; // store tickets only (pos.order.account_move); sale orders: see invoiceStatus
  /** Odoo document name (S…): the invoices' «documento origen». */
  odooName?: string;
  kind: OrderRefKind;
  /** Cashea order number the customer gave (sale.order.csh_order_id without the store suffix). */
  casheaRef?: string;
  /** Odoo contact name (staff screens only; never sent to the model). */
  partnerName?: string | null;
}

export interface DispatchInfo {
  id: number;
  dispatch: string;
  date: string | null; // the day the dispatch was registered (not when it left)
  /** When the thermal label was uploaded (label_image_date, Caracas time "YYYY-MM-DD HH:MM"): in practice, when it left. */
  labelAt: string | null;
  labelAtUtc: string | null; // same instant, ISO UTC (cache key for the label photo)
  agency: string | null;
  category: string | null; // Nacional | Delivery | Garantías
  trackingCode: string | null;
  status: string | null; // Pendiente | Enviado | En ruta | Entregado | Devuelto …
  shipped: boolean;
}

/** A product line of an order. `code` is the product's internal reference (= Shopify SKU), when Odoo shows one. */
export interface OrderLine {
  code: string | null;
  name: string;
  qty: number;
}

/** "[CT-PWANC4] Power Headphones" → code CT-PWANC4; "CT-PWANC4" (no name in Odoo) → the same text as code. */
export function lineCode(display: string): string | null {
  const t = display.trim();
  const m = /^\[([^\]]+)\]/.exec(t);
  if (m) return m[1].trim();
  return /^[A-Z0-9][A-Z0-9._/-]{2,40}$/i.test(t) && !/\s/.test(t) ? t : null;
}

/** Shipping lines are products too («[Delivery] DELIVERY», name «delivery_caracas»): not something the customer bought. */
function isShippingLine(display: string, name: string): boolean {
  return /\bdelivery\b|\benv[ií]o\b|\bflete\b/i.test(`${display} ${name}`.replace(/_/g, " "));
}

export interface PickingInfo {
  picking: string;
  state: string;
  scheduledDate: string | null;
  doneDate: string | null;
}

export interface InvoiceInfo {
  status: string;
  statusEs: string;
  invoices: Array<{ number: string; date: string | null; paymentState: string; paymentStateEs: string }>;
}

export interface WarrantyMove {
  type: "received" | "returned" | "dispatch";
  reference: string;
  state: string;
  date: string | null;
  agency?: string | null;
  trackingCode?: string | null;
}

/** Odoo contact data for exact identity matching (0563). */
export interface IdentityPartner {
  id: number;
  doc: string | null; // digits only, no leading zeros
  email: string | null;
  phones: string[]; // E.164
}

/** Filler emails Odoo and the stores use when the customer gives none (nocashea@email.com: 13.190 contacts). Same rule as
 *  kenex_meta.is_placeholder_email (0563). */
export function isPlaceholderEmail(e: string | null | undefined): boolean {
  const v = String(e ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(v)) return true;
  const [local, domain] = v.split("@");
  return /^(no|nocashea|sin.?correo|sincorreo|ninguno|noemail|notiene|na|n.a|correo|email|test|prueba|x+)$/.test(local) ||
    /^(email\.com|example\.com|no\.com|correo\.com|test\.com|mail\.com|nomail\.com)$/.test(domain);
}

/** Cédula/RIF digits without leading zeros: «V-21.097.567» → «21097567». */
export function docDigits(v: string | null | undefined): string {
  return String(v ?? "").replace(/\D/g, "").replace(/^0+/, "");
}

const ORDER_FIELDS = [
  "name",
  "client_order_ref",
  "partner_id",
  "state",
  "date_order",
  "invoice_status",
  "amount_total",
  "currency_id",
  "brand_ids",
  "it_dispatch_ids",
  "csh_order_id",
];

const WARRANTY_WAREHOUSE_HINTS = ["GARA", "TALLER"];

/** (0114) ONLINE: the warehouse of the web stores (Venezuela). */
export const ONLINE_WAREHOUSE_ID = 35;

export class OdooCommerce {
  private cache = new TtlCache<unknown>(1000);
  constructor(private odoo: OdooReadOnlyClient) {}

  /** The read-only client underneath (bulk reads such as the order queue sync). */
  get client(): OdooReadOnlyClient {
    return this.odoo;
  }

  private cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    return this.cache.getOrLoad(key, ttlMs, load) as Promise<T>;
  }

  /** Free stock (on hand minus reserved) in the ONLINE warehouse of each product, by product name = the store's SKU.
   *  Odoo is the source of truth of the stock (Gabriel, 13-dic-2026): Nova answers availability with it instead of
   *  telling the customer that an advisor will confirm it. Names Odoo does not know are absent from the map. */
  async freeQtyOnline(names: string[]): Promise<Map<string, number>> {
    const want = [...new Set(names.map((n) => n.trim()).filter(Boolean))].sort();
    const out = new Map<string, number>();
    for (let i = 0; i < want.length; i += 50) {
      const chunk = want.slice(i, i + 50);
      const rows = await this.cached(`free:${chunk.join("|")}`, 60_000, () =>
        this.odoo.call<Record<string, unknown>[]>("product.product", "search_read", [[["name", "in", chunk]]], {
          fields: ["name", "free_qty"],
          limit: 50,
          context: { warehouse: ONLINE_WAREHOUSE_ID },
        }));
      for (const r of rows) {
        const name = String(r.name ?? "");
        const qty = Number(r.free_qty ?? 0);
        out.set(name, Math.max(out.get(name) ?? 0, Number.isFinite(qty) ? qty : 0)); // same name on two variants: the larger
      }
    }
    return out;
  }

  /** Level-1 identity: WhatsApp number (verified by Meta) → exactly one Odoo contact. */
  identifyByPhone(phone: string): Promise<IdentifyResult> {
    const n = normalizePhoneVE(phone);
    if (!n) return Promise.resolve({ status: "invalid_phone", matches: 0 });
    return this.cached(`id:${n.e164}`, 300_000, async () => {
      let domain: unknown[] = [["phone_sanitized", "=", n.e164]];
      let count = await this.odoo.searchCount("res.partner", domain);
      if (count === 0) {
        domain = [["phone_mobile_search", "ilike", n.last10]];
        count = await this.odoo.searchCount("res.partner", domain);
      }
      if (count === 0) return { status: "none", matches: 0 } as IdentifyResult;
      if (count > 1) return { status: "multiple", matches: count } as IdentifyResult;
      const [p] = await this.odoo.searchRead<{ id: number; name: string }>("res.partner", domain, ["name"], 1);
      return { status: "unique", partnerId: p.id, nameMasked: maskName(p.name), matches: 1 } as IdentifyResult;
    });
  }

  private toOrder(r: Record<string, unknown>, kind?: OrderRefKind): OrderRecord {
    const name = String(r.name ?? "");
    const ref = (r.client_order_ref as string) || name;
    const parsed = parseOrderRef(ref) ?? parseOrderRef(name);
    return {
      id: r.id as number,
      ref: parsed?.ref ?? name,
      partnerId: m2oId(r.partner_id as M2O),
      partnerName: m2oName(r.partner_id as M2O),
      state: String(r.state ?? ""),
      stateEs: SALE_STATE_ES[String(r.state)] ?? String(r.state ?? ""),
      date: odooDateToLocal(r.date_order as string),
      brand: [],
      invoiceStatus: String(r.invoice_status ?? ""),
      invoiceStatusEs: INVOICE_STATUS_ES[String(r.invoice_status)] ?? String(r.invoice_status ?? ""),
      amountTotal: Number(r.amount_total ?? 0),
      currency: m2oName(r.currency_id as M2O),
      dispatchIds: (r.it_dispatch_ids as number[]) ?? [],
      invoiceIds: [],
      odooName: name,
      kind: kind ?? parsed?.kind ?? "odoo_sale",
      // Cashea number of the order («261350317-638» → 261350317), so an order looked up by its S/SCU number is also
      // checked against Cashea (channel, purchase date, status: 7-dic review)
      ...(r.csh_order_id ? { casheaRef: String(r.csh_order_id).split("-")[0].replace(/\D/g, "") || undefined } : {}),
    };
  }

  /** Most recent orders of the given partners (identity already checked by the caller). */
  ordersForPartners(partnerIds: number[], limit = 5): Promise<OrderRecord[]> {
    if (partnerIds.length === 0) return Promise.resolve([]);
    const ids = [...partnerIds].sort((a, b) => a - b);
    return this.cached(`orders:${ids.join(",")}:${limit}`, 60_000, async () => {
      const rows = await this.odoo.searchRead(
        "sale.order",
        [["partner_id", "in", ids], ["state", "!=", "cancel"]],
        ORDER_FIELDS,
        Math.min(limit, 10),
        "date_order desc",
      );
      return rows.map((r) => this.toOrder(r));
    });
  }

  /** Cashea cross-reference of sale orders by name (0467): state and Cashea order number (csh_order_id), up to 50. */
  async casheaRefsByNames(names: string[]): Promise<{ name: string; state: string; casheaRef: number | null }[]> {
    const list = [...new Set(names.map((n) => n.trim().toUpperCase()).filter(Boolean))].slice(0, 50);
    if (!list.length) return [];
    const rows = await this.odoo.searchRead<{ name: string; state: string; csh_order_id: string | false }>(
      "sale.order",
      [["name", "in", list]],
      ["name", "state", "csh_order_id"],
      50,
    );
    return rows.map((r) => {
      const n = Number(String(r.csh_order_id || "").split("-")[0].replace(/\D/g, ""));
      return { name: String(r.name).toUpperCase(), state: String(r.state), casheaRef: Number.isFinite(n) && n > 0 ? n : null };
    });
  }

  /** Order by customer-facing reference. Returns null when not found. */
  findOrderByRef(input: string): Promise<OrderRecord | null> {
    const parsed = parseOrderRef(input);
    if (!parsed) return Promise.resolve(null);
    return this.cached(`ref:${parsed.ref}`, 60_000, async () => {
      if (parsed.kind === "pos") {
        const rows = await this.odoo.searchRead<Record<string, unknown>>(
          "pos.order",
          [["pos_reference", "=", parsed.ref]],
          ["name", "pos_reference", "partner_id", "state", "date_order", "amount_total", "account_move"],
          1,
        );
        if (!rows.length) return null;
        const r = rows[0];
        return {
          id: r.id as number,
          ref: parsed.ref,
          partnerId: m2oId(r.partner_id as M2O),
          partnerName: m2oName(r.partner_id as M2O),
          state: String(r.state),
          stateEs: r.state === "cancel" ? "anulado" : "pagado en tienda",
          date: odooDateToLocal(r.date_order as string),
          brand: [],
          invoiceStatus: r.account_move ? "invoiced" : "no",
          invoiceStatusEs: r.account_move ? "facturado" : "sin facturar",
          amountTotal: Number(r.amount_total ?? 0),
          currency: "Bs.",
          dispatchIds: [],
          invoiceIds: m2oId(r.account_move as M2O) ? [m2oId(r.account_move as M2O)!] : [],
          kind: "pos",
        } as OrderRecord;
      }
      if (parsed.kind === "cashea_guia") {
        const ds = await this.odoo.searchRead<{ sale_order_id: M2O }>("logistics.dispatch", [["tracking_code", "=", parsed.ref]], ["sale_order_id"], 1, "id desc");
        const soId = ds.length ? m2oId(ds[0].sale_order_id) : null;
        if (!soId) return null;
        const rows = await this.odoo.searchRead("sale.order", [["id", "=", soId]], ORDER_FIELDS, 1);
        return rows.length ? this.toOrder(rows[0]) : null;
      }
      // Shopify refs: client_order_ref is the fast, exact path (investigacion/06 §11); name as fallback.
      // Cashea: csh_order_id = number, or number + store suffix (investigacion/11 §2).
      const domains: unknown[][] = parsed.kind === "odoo_sale"
        ? [[["name", "=", parsed.ref]]]
        : parsed.kind === "cashea"
        ? [["|", ["csh_order_id", "=", parsed.ref], ["csh_order_id", "=like", `${parsed.ref}-%`]]]
        : [[["client_order_ref", "=", parsed.ref]], [["name", "=", parsed.ref]]];
      for (const domain of domains) {
        // Cashea: 77 orders have 2+ sale orders in Odoo, 53 with one cancelled and one live (sweep 7-dic). The newest
        // was a cancelled duplicate in #1577 (S74582 vs S74579) and Nova said «cancelado»: prefer the live one.
        const rows = await this.odoo.searchRead<Record<string, unknown>>("sale.order", domain, ORDER_FIELDS, parsed.kind === "cashea" ? 5 : 1, "id desc");
        if (rows.length) {
          const best = rows.find((r) => r.state !== "cancel") ?? rows[0];
          const o = this.toOrder(best, parsed.kind === "cashea" ? undefined : parsed.kind);
          return parsed.kind === "cashea" ? { ...o, casheaRef: parsed.ref } : o;
        }
      }
      return null;
    });
  }

  /**
   * Staff search (ficha → «Asignar orden», 0453): order number (SCU/SCA/S, Cashea, store ticket) or the customer's
   * phone, cédula/RIF or name. Up to `limit` sale orders, newest first. Read only, like everything here.
   */
  async searchOrders(input: string, limit = 8): Promise<OrderRecord[]> {
    const q = input.trim().replace(/\s+/g, " ");
    if (q.length < 3) return [];
    const out = new Map<number | string, OrderRecord>();
    const byRef = parseOrderRef(q);
    if (byRef) {
      const o = await this.findOrderByRef(q);
      if (o) out.set(`${o.kind}:${o.id}`, o);
      if (byRef.kind !== "cashea") return [...out.values()]; // an explicit SCU/SCA/S/ticket number: that order or nothing
    }
    const digits = q.replace(/\D/g, "");
    const lettersOnly = q.replace(/[\d\s.\-]/g, "");
    let domain: unknown[] | null = null;
    const phone = digits.length >= 10 && /^[+\d\s().\-]+$/.test(q) ? normalizePhoneVE(q) : null;
    if (phone) domain = ["|", ["partner_id.phone_sanitized", "=", phone.e164], ["partner_id.phone_mobile_search", "ilike", phone.last10]];
    else if (/^[VEJGP]?\s*-?\s*[\d.]{6,12}$/i.test(q) && digits.length >= 6 && digits.length <= 10) domain = [["partner_id.vat", "ilike", digits]];
    else if (lettersOnly.length >= 3) domain = [["partner_id.name", "ilike", q]];
    if (domain) {
      const rows = await this.odoo.searchRead("sale.order", [...domain, ["state", "!=", "cancel"]], ORDER_FIELDS, Math.min(limit, 20), "date_order desc");
      for (const r of rows) {
        const o = this.toOrder(r);
        out.set(`${o.kind}:${o.id}`, o);
      }
    }
    return [...out.values()].slice(0, limit);
  }

  /**
   * Orders a customer placed in a time window, found by what they gave in the chat (analytics auto-attribution, 0455).
   * One query per kind of identifier so the caller knows what matched. Dates are UTC ISO strings. Read only.
   */
  async ordersByIdentity(
    ids: { phones: string[]; emails: string[]; vats: string[] },
    sinceUtc: string,
    untilUtc: string,
    limit = 5,
  ): Promise<Array<OrderRecord & { matchedBy: "telefono" | "correo" | "cedula" }>> {
    const odooTs = (iso: string) => iso.slice(0, 19).replace("T", " ");
    const window = [["date_order", ">=", odooTs(sinceUtc)], ["date_order", "<=", odooTs(untilUtc)], ["state", "!=", "cancel"]];
    const out = new Map<number, OrderRecord & { matchedBy: "telefono" | "correo" | "cedula" }>();
    const or = (conds: unknown[][]): unknown[] => [...Array(Math.max(0, conds.length - 1)).fill("|"), ...conds];
    const run = async (by: "telefono" | "correo" | "cedula", conds: unknown[][]) => {
      if (!conds.length) return;
      const rows = await this.odoo.searchRead("sale.order", [...or(conds), ...window], ORDER_FIELDS, limit, "date_order asc");
      for (const r of rows) {
        const o = this.toOrder(r);
        if (!out.has(o.id)) out.set(o.id, { ...o, matchedBy: by });
      }
    };
    const phones = [...new Set(ids.phones.map((p) => normalizePhoneVE(p)).filter((p): p is NonNullable<typeof p> => !!p))].slice(0, 3);
    // foreign numbers (e.g. +57…) only match exactly in E.164
    const intl = [...new Set(ids.phones.filter((p) => !normalizePhoneVE(p) && /^\+\d{8,15}$/.test(p.replace(/[\s().\-]/g, ""))).map((p) => p.replace(/[\s().\-]/g, "")))].slice(0, 2);
    await run("telefono", [
      ...phones.flatMap((p) => [["partner_id.phone_sanitized", "=", p.e164], ["partner_id.phone_mobile_search", "ilike", p.last10]]),
      ...intl.map((p) => ["partner_id.phone_sanitized", "=", p]),
    ]);
    const emails = [...new Set(ids.emails.map((e) => e.trim().toLowerCase()).filter((e) => /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(e)))].slice(0, 3);
    await run("correo", emails.map((e) => ["partner_id.email", "=ilike", e]));
    const vats = [...new Set(ids.vats.map((v) => v.replace(/\D/g, "")).filter((v) => v.length >= 6 && v.length <= 10))].slice(0, 2);
    await run("cedula", vats.map((v) => ["partner_id.vat", "ilike", v]));
    return [...out.values()].slice(0, limit);
  }

  /**
   * Batched identity search (0563, caso #6126): Odoo contacts whose cédula, email or phone is in the lists, and their sale
   * orders (as customer or as shipping contact) placed in the window. The caller decides the exact match per conversation
   * with the partner data returned here. Read only. Cédulas match their usual spellings exactly (21097567, V21097567,
   * V-21.097.567…), never by «contains»: 7921568 must not match 17921568.
   */
  async identityOrdersBatch(
    ids: { phones: string[]; emails: string[]; docs: string[]; fuzzyPhones?: string[] },
    sinceUtc: string,
    untilUtc: string,
  ): Promise<{ partners: IdentityPartner[]; orders: Array<OrderRecord & { shippingPartnerId: number | null; dateUtc: string | null }> }> {
    const odooTs = (iso: string) => iso.slice(0, 19).replace("T", " ");
    const phones = [...new Set(ids.phones.map((p) => normalizePhoneVE(p)?.e164).filter((p): p is string => !!p))];
    const fuzzy = [...new Set((ids.fuzzyPhones ?? []).map((p) => normalizePhoneVE(p)?.last10).filter((p): p is string => !!p))].slice(0, 40);
    const emails = [...new Set(ids.emails.map((e) => e.trim().toLowerCase()).filter((e) => !isPlaceholderEmail(e)))];
    const docs = [...new Set(ids.docs.map(docDigits).filter((d) => d.length >= 6 && d.length <= 10))];
    const vatVariants = docs.flatMap((d) => {
      const dotted = d.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
      return [d, dotted, ...["V", "E", "J", "G"].flatMap((l) => [`${l}${d}`, `${l}-${d}`, `${l}-${dotted}`, `${l}${dotted}`])];
    });
    // one query per kind (11-dic: a single OR with dozens of =ilike on email took more than 8 s over ~300k contacts)
    const fields = ["vat", "email", "phone_sanitized", "phone", "mobile"];
    const byId = new Map<number, Record<string, unknown>>();
    const take = async (domain: unknown[]) => {
      for (const r of await this.searchPaged("res.partner", domain, fields, 300, "id asc")) byId.set(Number(r.id), r);
    };
    if (phones.length) await take([["phone_sanitized", "in", phones]]);
    if (vatVariants.length) await take([["vat", "in", vatVariants]]);
    // emails: exact match on the usual spellings (lowercase, as typed) instead of =ilike
    const emailVariants = [...new Set(emails.flatMap((e) => [e, e.charAt(0).toUpperCase() + e.slice(1), e.toUpperCase()]))];
    for (let i = 0; i < emailVariants.length; i += 150) await take([["email", "in", emailVariants.slice(i, i + 150)]]);
    // other phones written in the chat, in any spelling Odoo kept («0424-313.24.57»): slow, so few and never fatal
    for (const p of fuzzy.slice(0, 12)) await take([["phone_mobile_search", "ilike", p]]).catch(() => null);
    if (!byId.size) return { partners: [], orders: [] };
    const rows = [...byId.values()];
    const all: IdentityPartner[] = rows.map((r) => ({
      id: Number(r.id),
      doc: docDigits(String(r.vat || "")) || null,
      email: r.email && !isPlaceholderEmail(String(r.email)) ? String(r.email).trim().toLowerCase() : null,
      phones: [r.phone_sanitized, r.phone, r.mobile].map((x) => (x ? normalizePhoneVE(String(x))?.e164 : null)).filter((x): x is string => !!x),
    }));
    // a value shared by more than 5 Odoo contacts is filler (a store phone, a generic email), not a customer's identity
    const uses = new Map<string, number>();
    const bump = (k: string) => uses.set(k, (uses.get(k) ?? 0) + 1);
    for (const p of all) {
      if (p.doc) bump(`d:${p.doc}`);
      if (p.email) bump(`e:${p.email}`);
      for (const ph of new Set(p.phones)) bump(`p:${ph}`);
    }
    const shared = (k: string) => (uses.get(k) ?? 0) > 5;
    const partners = all
      .map((p) => ({
        ...p,
        doc: p.doc && !shared(`d:${p.doc}`) ? p.doc : null,
        email: p.email && !shared(`e:${p.email}`) ? p.email : null,
        phones: p.phones.filter((ph) => !shared(`p:${ph}`)),
      }))
      .filter((p) => p.doc || p.email || p.phones.length);
    if (!partners.length) return { partners, orders: [] };
    const pids = partners.map((p) => p.id);
    const orders = await this.searchPaged(
      "sale.order",
      ["|", ["partner_id", "in", pids], ["partner_shipping_id", "in", pids], ["date_order", ">=", odooTs(sinceUtc)], ["date_order", "<=", odooTs(untilUtc)], ["state", "!=", "cancel"]],
      [...ORDER_FIELDS, "partner_shipping_id"],
      400,
      "id asc",
    );
    return { partners, orders: orders.map((r) => ({
      ...this.toOrder(r),
      shippingPartnerId: m2oId(r.partner_shipping_id as M2O),
      dateUtc: r.date_order ? `${String(r.date_order).replace(" ", "T")}Z` : null,
    })) };
  }

  /** search_read past the 50-row cap of the read-only client, page by page (offset), up to `max` rows. */
  private async searchPaged(model: string, domain: unknown[], fields: string[], max: number, order: string): Promise<Record<string, unknown>[]> {
    const out: Record<string, unknown>[] = [];
    while (out.length < max) {
      const page = await this.odoo.call<Record<string, unknown>[]>(model, "search_read", [domain], { fields, limit: ODOO_MAX_LIMIT, offset: out.length, order });
      out.push(...page);
      if (page.length < ODOO_MAX_LIMIT) break;
    }
    return out.slice(0, max);
  }

  /** Level-2 factor: last 4 digits of the cédula/RIF of the order's contact (or of the dispatch). Never returns the document. */
  async verifyDocLast4(order: OrderRecord, last4: string): Promise<boolean> {
    if (order.partnerId) {
      const [p] = await this.odoo.read<{ vat: string | false }>("res.partner", [order.partnerId], ["vat"]);
      if (p && docLast4Matches(p.vat || "", last4)) return true;
    }
    if (order.dispatchIds.length) {
      const rows = await this.odoo.read<{ customer_vat: string | false }>(
        "logistics.dispatch",
        order.dispatchIds.slice(0, 5),
        ["customer_vat"],
      );
      if (rows.some((r) => docLast4Matches(r.customer_vat || "", last4))) return true;
    }
    return false;
  }

  /**
   * What the customer bought: product lines of the order, without shipping lines (conv 1266: «¿de qué color son los
   * audífonos de mi pedido?» and Nova only had the status). Read only.
   */
  orderLines(order: OrderRecord): Promise<OrderLine[]> {
    return this.cached(`lines:${order.kind}:${order.id}`, 120_000, async () => {
      const rows = order.kind === "pos"
        ? (await this.odoo.searchRead<Record<string, unknown>>("pos.order.line", [["order_id", "=", order.id]], ["full_product_name", "product_id", "qty"], 30))
          .map((r) => ({ display: m2oName(r.product_id as M2O) ?? "", name: String(r.full_product_name ?? ""), qty: Number(r.qty ?? 0) }))
        : (await this.odoo.searchRead<Record<string, unknown>>("sale.order.line", [["order_id", "=", order.id], ["display_type", "=", false]], ["name", "product_id", "product_uom_qty"], 30))
          .map((r) => ({ display: m2oName(r.product_id as M2O) ?? "", name: String(r.name ?? ""), qty: Number(r.product_uom_qty ?? 0) }));
      return rows
        .filter((r) => r.qty > 0 && (r.display || r.name) && !isShippingLine(r.display, r.name))
        .map((r) => ({ code: lineCode(r.display) ?? lineCode(r.name), name: (r.name || r.display).split("\n")[0].trim(), qty: r.qty }));
    });
  }

  /** Shipping status from logistics.dispatch (exists since Nov-2026); falls back to outgoing pickings. */
  dispatchForOrder(order: OrderRecord): Promise<{ dispatches: DispatchInfo[]; pickings: PickingInfo[] }> {
    return this.cached(`dsp:${order.id}`, 60_000, async () => {
      const rows = await this.odoo.searchRead<Record<string, unknown>>(
        "logistics.dispatch",
        [["sale_order_id", "=", order.id]],
        ["name", "date", "agency_id", "category_id", "tracking_code", "tracking_status_id", "shipped", "label_image_date"],
        5,
        "date desc",
      );
      const dispatches: DispatchInfo[] = rows.map((r) => ({
        id: Number(r.id),
        dispatch: String(r.name),
        date: odooDateToLocal(r.date as string),
        labelAt: odooDateTimeToLocal(r.label_image_date as string),
        labelAtUtc: odooUtcIso(r.label_image_date as string),
        agency: m2oName(r.agency_id as M2O),
        category: m2oName(r.category_id as M2O),
        trackingCode: (r.tracking_code as string) || null,
        status: m2oName(r.tracking_status_id as M2O),
        shipped: Boolean(r.shipped),
      }));
      let pickings: PickingInfo[] = [];
      if (!dispatches.length && order.kind !== "pos") {
        const ps = await this.odoo.searchRead<Record<string, unknown>>(
          "stock.picking",
          [["sale_id", "=", order.id], ["picking_type_code", "=", "outgoing"]],
          ["name", "state", "scheduled_date", "date_done"],
          5,
          "id desc",
        );
        pickings = ps.map((p) => ({
          picking: String(p.name),
          state: String(p.state),
          scheduledDate: odooDateToLocal(p.scheduled_date as string),
          doneDate: odooDateToLocal(p.date_done as string),
        }));
      }
      return { dispatches, pickings };
    });
  }

  /** The thermal label (shipping guide) photo of a dispatch: PNG bytes, or null if Odoo has none. Not cached (≈200 KB). */
  async dispatchLabelImage(dispatchId: number): Promise<Uint8Array<ArrayBuffer> | null> {
    const [r] = await this.odoo.read<{ label_image: string | false }>("logistics.dispatch", [dispatchId], ["label_image"]);
    if (!r?.label_image) return null;
    const bin = atob(r.label_image);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /** Invoice status. Online orders are invoiced through the PdV: sale.order → pos.order.line → pos.order → account.move. */
  invoiceStatus(order: OrderRecord): Promise<InvoiceInfo> {
    return this.cached(`inv:${order.id}:${order.kind}`, 120_000, async () => {
      const moveIds = new Set<number>(order.invoiceIds);
      // sale.order.invoice_ids is computed through account.move.line, which the API user (read only) cannot read;
      // the invoice's «documento origen» (invoice_origin, "S74938" or "S1, S2") gives the same invoices (200/200, 6-dic).
      if (order.kind !== "pos" && order.odooName) {
        const name = order.odooName;
        const direct = await this.odoo.searchRead<{ id: number; invoice_origin: string | false }>(
          "account.move",
          [["invoice_origin", "ilike", name], ["move_type", "=", "out_invoice"]],
          ["invoice_origin"],
          20,
        );
        for (const m of direct) if (String(m.invoice_origin || "").split(",").map((x) => x.trim()).includes(name)) moveIds.add(m.id);
      }
      // sale.order.pos_order_line_ids is restricted to «Point of Sale / User» (write access in the PdV), so the API
      // user (read only) reaches the PdV lines from their side: pos.order.line.sale_order_origin_id (same relation).
      if (order.kind !== "pos") {
        const lines = await this.odoo.searchRead<{ order_id: M2O }>("pos.order.line", [["sale_order_origin_id", "=", order.id]], ["order_id"], 50);
        const posIds = [...new Set(lines.map((l) => m2oId(l.order_id)).filter((x): x is number => !!x))];
        if (posIds.length) {
          const pos = await this.odoo.read<{ account_move: M2O }>("pos.order", posIds.slice(0, 10), ["account_move"]);
          for (const p of pos) {
            const id = m2oId(p.account_move);
            if (id) moveIds.add(id);
          }
        }
      }
      let invoices: InvoiceInfo["invoices"] = [];
      if (moveIds.size) {
        const moves = await this.odoo.read<Record<string, unknown>>(
          "account.move",
          [...moveIds].slice(0, 10),
          ["name", "invoice_date", "payment_state", "state", "move_type"],
        );
        invoices = moves
          .filter((m) => m.state === "posted" && m.move_type === "out_invoice")
          .map((m) => ({
            number: String(m.name),
            date: odooDateToLocal(m.invoice_date as string),
            paymentState: String(m.payment_state),
            paymentStateEs: PAYMENT_STATE_ES[String(m.payment_state)] ?? String(m.payment_state),
          }));
      }
      return { status: order.invoiceStatus, statusEs: order.invoiceStatusEs, invoices };
    });
  }

  private warrantyLocations(): Promise<number[]> {
    return this.cached("warranty-locs", 3600_000, async () => {
      const domain = ["|", ["name", "ilike", WARRANTY_WAREHOUSE_HINTS[0]], ["name", "ilike", WARRANTY_WAREHOUSE_HINTS[1]]];
      const rows = await this.odoo.searchRead<{ view_location_id: M2O }>("stock.warehouse", domain, ["view_location_id"], 10);
      return rows.map((r) => m2oId(r.view_location_id)).filter((x): x is number => !!x);
    });
  }

  /** "Recibimos tu equipo el …" / "se te reenvió el … por …". No case number or diagnosis exists in Odoo. */
  warrantyMoves(partnerIds: number[]): Promise<WarrantyMove[]> {
    if (!partnerIds.length) return Promise.resolve([]);
    const ids = [...partnerIds].sort((a, b) => a - b);
    return this.cached(`war:${ids.join(",")}`, 120_000, async () => {
      const locs = await this.warrantyLocations();
      const out: WarrantyMove[] = [];
      if (locs.length) {
        const picks = await this.odoo.searchRead<Record<string, unknown>>(
          "stock.picking",
          [
            ["partner_id", "in", ids],
            "|",
            ["location_dest_id", "child_of", locs],
            ["location_id", "child_of", locs],
          ],
          ["name", "state", "date_done", "scheduled_date", "location_dest_id"],
          5,
          "id desc",
        );
        for (const p of picks) {
          const destId = m2oId(p.location_dest_id as M2O);
          out.push({
            type: destId && locs.includes(destId) ? "received" : "returned",
            reference: String(p.name),
            state: String(p.state),
            date: odooDateToLocal((p.date_done || p.scheduled_date) as string),
          });
        }
      }
      const dsp = await this.odoo.searchRead<Record<string, unknown>>(
        "logistics.dispatch",
        [["partner_id", "in", ids], ["department", "=", "support"]],
        ["name", "date", "agency_id", "tracking_code", "tracking_status_id"],
        5,
        "date desc",
      );
      for (const d of dsp) {
        out.push({
          type: "dispatch",
          reference: String(d.name),
          state: m2oName(d.tracking_status_id as M2O) ?? "",
          date: odooDateToLocal(d.date as string),
          agency: m2oName(d.agency_id as M2O),
          trackingCode: (d.tracking_code as string) || null,
        });
      }
      return out;
    });
  }
}

export function odooFromEnv(get: (k: string) => string | undefined = (k) => Deno.env.get(k)): OdooCommerce {
  const need = (k: string) => {
    const v = get(k);
    if (!v) throw new Error(`missing env ${k}`);
    return v;
  };
  return new OdooCommerce(
    new OdooReadOnlyClient({ url: need("ODOO_URL"), db: need("ODOO_DB"), user: need("ODOO_USER"), apiKey: need("ODOO_API_KEY") }),
  );
}
