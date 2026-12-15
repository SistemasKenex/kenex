// Order queue (0473): online orders of Odoo (warehouse (0114) ONLINE) and their dispatch, copied into public.order_queue
// by write_date, plus the Cashea online orders that have not reached Odoo yet (SQL). Odoo is read only (search_read of
// sale.order, res.partner and logistics.dispatch, 50 per call). Called by the guardian every minute (action orders_sync).
import type { OdooReadOnlyClient } from "./odoo.ts";
import { ONLINE_WAREHOUSE_ID, odooUtcIso } from "./odoo.ts";
import { normalizePhoneVE } from "./phone.ts";
import { serviceClient } from "./supa.ts";
import { STORES } from "./shopify.ts";
import { shopifyFor } from "./agent/ports_db.ts";

export { ONLINE_WAREHOUSE_ID }; // (0114) ONLINE, defined with the Odoo client
const PAGE = 50;

type M2O = [number, string] | false | null | undefined;
const m2oId = (v: M2O) => (Array.isArray(v) ? v[0] : null);
const m2oName = (v: M2O) => (Array.isArray(v) ? v[1] : null);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

interface Cursor {
  at: string; // Odoo write_date, "YYYY-MM-DD HH:MM:SS" (UTC)
  id: number;
}
interface SyncCursor {
  so?: Cursor;
  dp?: Cursor;
  shop?: Record<string, string>; // store prefix → last updatedAt (ISO)
}

const SHOP_ORDERS_QUERY = `query QueueOrders($q: String!, $after: String) {
  orders(first: 50, sortKey: UPDATED_AT, query: $q, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { name note createdAt updatedAt cancelledAt displayFinancialStatus paymentGatewayNames }
  }
}`;

/** Cashea number the checkout app writes in the Shopify note ("cashea_order_id: 255963589, …"). */
export function casheaIdFromNote(note: string | null | undefined): number | null {
  const m = /cashea_(?:store_)?order_id:\s*(\d{8,10})(?!\d)/i.exec(note ?? "");
  return m ? Number(m[1]) : null;
}

/** Odoo's utm.source name → the queue's channel. Cashea orders are refined with the Cashea mirror (app, web or link). */
export function channelOf(source: string | null, clientRef: string | null): string {
  const s = (source ?? "").toUpperCase();
  if (/CASHEA\s*LINK/.test(s)) return "cashea_link";
  if (/CASHEA/.test(s)) return "cashea_app";
  if (/SHOPIFY/.test(s) || /^SC[UA]\d/i.test(clientRef ?? "")) return "shopify";
  if (/WHATSAPP/.test(s)) return "whatsapp";
  if (/MERCADO\s*LIBRE|MERCADOLIBRE/.test(s)) return "mercadolibre";
  if (/CORPORATIV/.test(s)) return "corporativo";
  return "otro";
}

export function brandOf(source: string | null, clientRef: string | null): string | null {
  const s = `${source ?? ""} ${clientRef ?? ""}`.toUpperCase();
  if (/CUBITT|^SCU|\sSCU\d/.test(s)) return "cubitt";
  if (/CASIO|^SCA|\sSCA\d/.test(s)) return "casio";
  return null;
}

const CASHEA_CHANNEL: Record<string, string> = { IN_APP: "cashea_app", WEB_CHECKOUT: "cashea_web", REMOTE: "cashea_link" };

/** "YYYY-MM-DD HH:MM:SS" + n seconds, in Odoo's format (UTC). */
export function addSecond(at: string, n = 1): string {
  return new Date(Date.parse(at.replace(" ", "T") + "Z") + n * 1000).toISOString().slice(0, 19).replace("T", " ");
}

/**
 * Next page of records changed since the cursor. Odoo returns write_date truncated to the second but compares it with
 * microseconds, so «write_date = at» never matches and a bulk write of more than 50 records in one second would repeat
 * the same page forever (8-dic, first backfill). So: while a second has records left, page through that second by id;
 * when it is exhausted, read the next page by write_date and then go over the last second again by id (an upsert seen
 * twice is harmless).
 */
export async function nextChangedPage(
  odoo: Pick<OdooReadOnlyClient, "searchRead">,
  model: string,
  base: unknown[],
  fields: string[],
  cursor: Cursor | undefined,
): Promise<{ rows: Record<string, unknown>[]; cursor: Cursor | undefined }> {
  if (cursor && cursor.at) {
    const inSecond = await odoo.searchRead<Record<string, unknown>>(
      model,
      [...base, ["write_date", ">=", cursor.at], ["write_date", "<", addSecond(cursor.at)], ["id", ">", cursor.id]],
      fields,
      PAGE,
      "id asc",
    );
    if (inSecond.length) return { rows: inSecond, cursor: { at: cursor.at, id: Number(inSecond[inSecond.length - 1].id) } };
  }
  const rows = await odoo.searchRead<Record<string, unknown>>(
    model,
    [...base, ...(cursor?.at ? [["write_date", ">=", addSecond(cursor.at)]] : [])],
    fields,
    PAGE,
    "write_date asc, id asc",
  );
  if (!rows.length) return { rows, cursor };
  const lastAt = String(rows[rows.length - 1].write_date).slice(0, 19);
  // the last second may have more records than this page brought: go over it again by id from the start
  // short page: that second is done (2147483647 = the largest id Postgres accepts)
  return { rows, cursor: rows.length < PAGE ? { at: lastAt, id: 2_147_483_647 } : { at: lastAt, id: 0 } };
}

const ORDER_FIELDS = ["name", "client_order_ref", "partner_id", "state", "date_order", "amount_total", "currency_id", "source_id", "csh_order_id", "write_date", "order_line", "it_estado_en_wms", "delivery_status"];
const DISPATCH_FIELDS = [
  "name", "sale_order_id", "tracking_status_id", "shipped", "paid", "agency_id", "tracking_code", "urgent", "delivery_address", "date",
  "label_image_date", "followup_count", "brand", "trip_type", "write_date",
];

/** 0514: the products of each order (Pedidos → «Productos»: quantities per product of the filter). */
async function syncLines(odoo: Pick<OdooReadOnlyClient, "read">, rows: Record<string, unknown>[]) {
  const byOrder = new Map<number, { p: string; q: number }[]>(rows.map((r) => [Number(r.id), []]));
  const ids = rows.flatMap((r) => (Array.isArray(r.order_line) ? (r.order_line as number[]).slice(0, 80) : []));
  if (!rows.some((r) => Array.isArray(r.order_line))) return;
  for (let i = 0; i < ids.length; i += PAGE) {
    for (const l of await odoo.read<Record<string, unknown>>("sale.order.line", ids.slice(i, i + PAGE), ["order_id", "product_id", "product_uom_qty", "display_type"])) {
      if (l.display_type || !l.product_id) continue;
      byOrder.get(m2oId(l.order_id as M2O) ?? 0)?.push({ p: m2oName(l.product_id as M2O) ?? "", q: Number(l.product_uom_qty ?? 0) });
    }
  }
  const { error } = await serviceClient().rpc("order_queue_set_lines", { p_rows: [...byOrder].map(([odoo_id, lines]) => ({ odoo_id, lines })) });
  if (error) console.warn("order_queue_set_lines", error.message);
}

/** Backfill of the lines of pending orders (guardian action order_lines_backfill). */
export async function backfillOrderLines(odoo: OdooReadOnlyClient, country = "VE", budgetMs = 60_000) {
  const t0 = Date.now();
  let done = 0;
  while (Date.now() - t0 < budgetMs) {
    const { data: ids, error } = await serviceClient().rpc("order_queue_lines_missing", { p_country: country, p_limit: PAGE });
    if (error) throw new Error(error.message);
    const want = (ids ?? []) as number[];
    if (!want.length) return { done, left: 0, ms: Date.now() - t0 };
    const rows = await odoo.read<Record<string, unknown>>("sale.order", want, ["order_line"]);
    // orders gone from Odoo get an empty list, so they are not asked again
    const seen = new Set(rows.map((r) => Number(r.id)));
    await syncLines(odoo, [...rows, ...want.filter((id) => !seen.has(id)).map((id) => ({ id, order_line: [] }))]);
    done += want.length;
  }
  return { done, left: null, ms: Date.now() - t0 };
}

async function orderRows(odoo: OdooReadOnlyClient, rows: Record<string, unknown>[]) {
  await syncLines(odoo, rows);
  const partnerIds = [...new Set(rows.map((r) => m2oId(r.partner_id as M2O)).filter((x): x is number => !!x))];
  const partners = new Map<number, Record<string, unknown>>();
  for (let i = 0; i < partnerIds.length; i += PAGE) {
    for (const p of await odoo.read<Record<string, unknown>>("res.partner", partnerIds.slice(i, i + PAGE), ["name", "vat", "phone", "mobile", "email"])) {
      partners.set(Number(p.id), p);
    }
  }
  const casheaIds = rows.map((r) => Number(String(r.csh_order_id || "").split("-")[0].replace(/\D/g, "")) || null).filter((x): x is number => !!x);
  const cashea = new Map<number, { channel: string | null; store: string | null }>();
  if (casheaIds.length) {
    const { data } = await serviceClient().from("cashea_orders").select("order_id,channel,store").in("order_id", casheaIds);
    for (const c of data ?? []) cashea.set(Number(c.order_id), { channel: c.channel, store: c.store });
  }
  return rows.map((r) => {
    const p = partners.get(m2oId(r.partner_id as M2O) ?? 0);
    const phone = str(p?.mobile) ?? str(p?.phone);
    const source = m2oName(r.source_id as M2O);
    const clientRef = str(r.client_order_ref);
    const cashRef = str(r.csh_order_id);
    const cashId = cashRef ? Number(cashRef.split("-")[0].replace(/\D/g, "")) || null : null;
    const cm = cashId ? cashea.get(cashId) : undefined;
    let channel = channelOf(source, clientRef);
    if (cm?.channel && CASHEA_CHANNEL[cm.channel] && channel !== "shopify") channel = CASHEA_CHANNEL[cm.channel];
    return {
      odoo_id: r.id,
      odoo_name: str(r.name),
      client_ref: clientRef,
      cashea_order_id: cashId,
      cashea_ref: cashRef,
      brand: brandOf(source, clientRef) ?? brandOf(cm?.store ?? null, null),
      channel,
      source: source ?? cm?.store ?? null,
      customer_name: str(p?.name) ?? m2oName(r.partner_id as M2O),
      customer_vat: str(p?.vat),
      phone,
      phone_e164: normalizePhoneVE(phone)?.e164 ?? null,
      email: str(p?.email),
      amount: Number(r.amount_total ?? 0),
      currency: m2oName(r.currency_id as M2O),
      ordered_at: odooUtcIso(r.date_order as string),
      odoo_state: str(r.state),
      odoo_write_at: odooUtcIso(r.write_date as string),
      // 0515: «Estado en WMS» (Preparación, Listo para Despachar…) decides En preparación / Sin despacho
      wms_state: m2oName(r.it_estado_en_wms as M2O),
      // 0516: the WMS only counts while the order's delivery is still open
      odoo_delivery: str(r.delivery_status),
    };
  });
}

function dispatchRow(r: Record<string, unknown>) {
  return {
    odoo_id: m2oId(r.sale_order_id as M2O),
    dispatch_id: r.id,
    dispatch_name: str(r.name),
    tracking_status: m2oName(r.tracking_status_id as M2O),
    shipped: Boolean(r.shipped),
    paid: Boolean(r.paid),
    agency: m2oName(r.agency_id as M2O),
    tracking_code: str(r.tracking_code),
    urgent: Boolean(r.urgent),
    delivery_address: str(r.delivery_address),
    dispatch_date: str(r.date),
    label_at: odooUtcIso(r.label_image_date as string),
    followups: Number(r.followup_count ?? 0),
    brand: str(r.brand),
    trip_type: str(r.trip_type),
    write_at: odooUtcIso(r.write_date as string),
  };
}

/**
 * One run: orders changed since the cursor, then dispatches changed since theirs, until `budgetMs`. The cursor is saved
 * after every page, so a run cut by the gateway loses nothing. The first runs load the window (backfill_until, 45 days).
 */
export async function syncOrderQueue(odoo: OdooReadOnlyClient, country = "VE", budgetMs = 45_000) {
  const db = serviceClient();
  const t0 = Date.now();
  // lease: a run still going (backfill pages) makes the next minute's run skip instead of reading the same pages
  const nowIso = new Date().toISOString();
  const { data: meta, error } = await db.from("order_queue_meta")
    .update({ running_until: new Date(Date.now() + budgetMs + 60_000).toISOString() })
    .eq("country", country).or(`running_until.is.null,running_until.lt.${nowIso}`)
    .select("cursor,backfill_until").maybeSingle();
  if (error) throw new Error(error.message);
  if (!meta) return { skipped: "otra corrida en curso" };
  try {
    return await run(db, odoo, country, budgetMs, t0, meta);
  } finally {
    await db.from("order_queue_meta").update({ running_until: null }).eq("country", country);
  }
}

async function run(
  db: ReturnType<typeof serviceClient>,
  odoo: OdooReadOnlyClient,
  country: string,
  budgetMs: number,
  t0: number,
  meta: { cursor: unknown; backfill_until: string },
) {
  const cursor = (meta.cursor ?? {}) as SyncCursor;
  const since = String(meta.backfill_until).replace("T", " ").slice(0, 19);
  let changed = 0, orderPages = 0, dispatchPages = 0;
  const save = async () => {
    const { error: e } = await db.from("order_queue_meta").update({ cursor }).eq("country", country);
    if (e) throw new Error(e.message);
  };
  const apply = async (orders: unknown[], dispatches: unknown[]) => {
    const { data, error: e } = await db.rpc("order_queue_apply", { p_orders: orders, p_dispatches: dispatches });
    if (e) throw new Error(e.message);
    return data as { orders: number; dispatches: number; missing: number[] };
  };

  // 1. orders
  while (Date.now() - t0 < budgetMs * 0.6) {
    const pg = await nextChangedPage(odoo, "sale.order", [["warehouse_id", "=", ONLINE_WAREHOUSE_ID], ["date_order", ">=", since]], ORDER_FIELDS, cursor.so);
    const rows = pg.rows;
    if (!rows.length) break;
    const r = await apply(await orderRows(odoo, rows), []);
    changed += r.orders;
    cursor.so = pg.cursor;
    orderPages++;
    await save();
  }

  // 2. dispatches (only after the orders are up to date, so their order is already in the queue)
  const ordersCaughtUp = orderPages === 0 || Date.now() - t0 < budgetMs * 0.6;
  while (ordersCaughtUp && Date.now() - t0 < budgetMs) {
    const pg = await nextChangedPage(
      odoo,
      "logistics.dispatch",
      [["sale_order_id.warehouse_id", "=", ONLINE_WAREHOUSE_ID], ["sale_order_id.date_order", ">=", since]],
      DISPATCH_FIELDS,
      cursor.dp,
    );
    const rows = pg.rows;
    if (!rows.length) break;
    const ds = rows.map(dispatchRow).filter((d) => d.odoo_id);
    let r = await apply([], ds);
    if (r.missing?.length) {
      // an order created and dispatched between two reads: bring it, then apply its dispatch again
      const orders = await odoo.searchRead<Record<string, unknown>>("sale.order", [["id", "in", r.missing.slice(0, PAGE)]], ORDER_FIELDS, PAGE);
      if (orders.length) {
        await apply(await orderRows(odoo, orders), []);
        r = await apply([], ds.filter((d) => r.missing.includes(Number(d.odoo_id))));
      }
    }
    changed += r.dispatches;
    cursor.dp = pg.cursor;
    dispatchPages++;
    await save();
  }

  // 2b. Odoo stamps write_date when the transaction starts: a long one that commits after the cursor passed its second
  // would be missed. Once caught up, re-read what changed in the last 10 minutes (a few rows; upserts are idempotent).
  if (ordersCaughtUp && Date.now() - t0 < budgetMs) {
    const recent = new Date(Date.now() - 10 * 60_000).toISOString().slice(0, 19).replace("T", " ");
    for (const [model, base, fields] of [
      ["sale.order", [["warehouse_id", "=", ONLINE_WAREHOUSE_ID], ["date_order", ">=", since]], ORDER_FIELDS],
      ["logistics.dispatch", [["sale_order_id.warehouse_id", "=", ONLINE_WAREHOUSE_ID], ["sale_order_id.date_order", ">=", since]], DISPATCH_FIELDS],
    ] as const) {
      let afterId = 0;
      for (let i = 0; i < 4; i++) {
        const rows = await odoo.searchRead<Record<string, unknown>>(model, [...base, ["write_date", ">=", recent], ["id", ">", afterId]], [...fields], PAGE, "id asc");
        if (!rows.length) break;
        if (model === "sale.order") await apply(await orderRows(odoo, rows), []);
        else await apply([], rows.map(dispatchRow).filter((d) => d.odoo_id));
        afterId = Number(rows[rows.length - 1].id);
        if (rows.length < PAGE) break;
      }
    }
  }

  // 3. Shopify orders updated since the store's cursor: Cashea number of web orders (only in the note) and payment status
  cursor.shop ??= {};
  let shopPages = 0;
  for (const store of Object.values(STORES).filter((x) => x.country === country)) {
    const client = shopifyFor(store);
    if (!client) continue;
    let after: string | null = null;
    const from = cursor.shop[store.envPrefix] ?? new Date(String(meta.backfill_until)).toISOString();
    for (let i = 0; i < 8 && Date.now() - t0 < budgetMs + 15_000; i++) {
      const data: any = await client.query(SHOP_ORDERS_QUERY, { q: `updated_at:>='${from}'`, after });
      const nodes = data?.orders?.nodes ?? [];
      if (nodes.length) {
        const rows = nodes.map((n: any) => ({
          name: String(n.name).replace(/^#/, ""),
          country,
          brand: store.brand,
          cashea_order_id: casheaIdFromNote(n.note),
          financial_status: n.displayFinancialStatus ?? null,
          gateways: n.paymentGatewayNames ?? [],
          created_at: n.createdAt,
          updated_at: n.updatedAt,
          cancelled_at: n.cancelledAt ?? null,
        }));
        const { error: es } = await db.rpc("order_queue_apply_shopify", { p_rows: rows });
        if (es) throw new Error(es.message);
        changed += rows.length;
        cursor.shop[store.envPrefix] = rows.map((r: { updated_at: string }) => r.updated_at).sort().at(-1)!;
        shopPages++;
      }
      if (!data?.orders?.pageInfo?.hasNextPage) break;
      after = data.orders.pageInfo.endCursor;
    }
    await save();
  }

  // 4. Cashea orders that have not reached Odoo
  const { data: missing, error: e3 } = await db.rpc("order_queue_sync_cashea", { p_country: country });
  if (e3) throw new Error(e3.message);
  // one row per country that the screen listens to: it changes only when something changed (or once per run when
  // the Cashea side moved), so every open screen refetches at most once a minute
  const { error: e4 } = await db.from("order_queue_meta").update({
    cursor,
    synced_at: new Date().toISOString(),
    ...(changed > 0 || Number(missing) > 0 ? { changed } : {}),
    last_error: null,
  }).eq("country", country);
  if (e4) throw new Error(e4.message);
  return { changed, order_pages: orderPages, dispatch_pages: dispatchPages, shop_pages: shopPages, cashea_missing_upserted: missing, ms: Date.now() - t0 };
}

/** 0519: Odoo stock of the products in pending orders: on hand / free / forecast in the ONLINE warehouse and on hand in
 *  the whole company. Read only; product names as they appear in the order lines. */
export async function syncProductStock(odoo: OdooReadOnlyClient, country = "VE") {
  const t0 = Date.now();
  const db = serviceClient();
  const { data: names, error } = await db.rpc("product_stock_wanted", { p_country: country });
  if (error) throw new Error(error.message);
  const want = (names ?? []) as string[];
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < want.length; i += PAGE) {
    const chunk = want.slice(i, i + PAGE);
    const fields = ["name", "qty_available", "free_qty", "virtual_available", "outgoing_qty", "type"]; // 0582: outgoing = «Saliente»
    const [online, all] = await Promise.all([
      odoo.call<Record<string, unknown>[]>("product.product", "search_read", [[["name", "in", chunk]]], { fields, limit: PAGE, context: { warehouse: ONLINE_WAREHOUSE_ID } }),
      odoo.call<Record<string, unknown>[]>("product.product", "search_read", [[["name", "in", chunk]]], { fields: ["name", "qty_available"], limit: PAGE }),
    ]);
    const total = new Map(all.map((p) => [String(p.name), Number(p.qty_available ?? 0)]));
    const seen = new Set<string>();
    for (const p of online) {
      const name = String(p.name);
      if (seen.has(name)) continue; // same name on two variants: keep the first
      seen.add(name);
      rows.push({ name, product_id: p.id, on_hand: Number(p.qty_available ?? 0), free: Number(p.free_qty ?? 0), forecast: Number(p.virtual_available ?? 0), outgoing: p.outgoing_qty == null ? null : Number(p.outgoing_qty), total: total.get(name) ?? null, ptype: p.type ? String(p.type) : null });
    }
  }
  const { data: n, error: e2 } = await db.rpc("product_stock_set", { p_rows: rows });
  if (e2) throw new Error(e2.message);
  // 0533: disponibilidad real por pedido desde stock.picking en Odoo (detecta «Yucas» con productos sin reservar)
  const { data: wantOrders, error: e3 } = await db.rpc("order_queue_stock_wanted", { p_country: country });
  if (e3) throw new Error(e3.message);
  const orderIds = ((wantOrders ?? []) as number[]).filter((x) => Number.isFinite(x));
  const blocked: { odoo_id: number; avail: string }[] = [];
  for (let i = 0; i < orderIds.length; i += 35) {
    const chunk = orderIds.slice(i, i + 35);
    const picks = await odoo.searchRead<Record<string, unknown>>(
      "stock.picking",
      [["sale_id", "in", chunk], ["picking_type_code", "=", "outgoing"], ["state", "not in", ["cancel", "done", "draft"]]],
      ["sale_id", "state", "show_check_availability", "products_availability"],
      PAGE,
    );
    for (const p of picks) {
      const sid = m2oId(p.sale_id as M2O);
      if (!sid) continue;
      const st = String(p.state ?? "");
      if (st === "confirmed" || st === "waiting" || Boolean(p.show_check_availability)) {
        blocked.push({ odoo_id: sid, avail: str(p.products_availability) ?? "Sin reserva" });
      }
    }
  }
  const { data: blk, error: e4 } = await db.rpc("order_queue_set_stock_block", {
    p_country: country,
    p_checked_ids: orderIds,
    p_blocked: blocked,
  });
  if (e4) throw new Error(e4.message);
  return { products: want.length, stored: n, picking_checked: orderIds.length, picking_blocked: blk, ms: Date.now() - t0 };
}
