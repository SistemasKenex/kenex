// Order queue detail (0473): {action:"order_detail", key} → everything about one order from the three platforms, read live.
// Permission: public.order_queue_get with the user's JWT (every staff role of the country sees the whole queue).
// Odoo, Shopify and Cashea are read only.
import { json } from "../_shared/http.ts";
import { odooFromEnv, type OrderRecord } from "../_shared/odoo.ts";
import { CASHEA_DELIVERY_ES, CASHEA_STATUS_ES, cancellationOf, casheaCancelledByEs, casheaChannelEs } from "../_shared/cashea.ts";
import { STORES } from "../_shared/shopify.ts";
import { shopifyFor } from "../_shared/agent/ports_db.ts";
import { agencyFromLabel, DispatchLabels } from "../_shared/dispatch_label.ts";
import { serviceClient, type userClient } from "../_shared/supa.ts";

type Db = NonNullable<ReturnType<typeof userClient>>;
type M2O = [number, string] | false | null | undefined;
const m2oName = (v: M2O) => (Array.isArray(v) ? v[1] : null);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

const SHOP_ORDER_QUERY = `query QueueOrderDetail($q: String!) {
  orders(first: 1, query: $q) {
    nodes {
      name createdAt displayFinancialStatus displayFulfillmentStatus paymentGatewayNames note
      totalPriceSet { shopMoney { amount currencyCode } }
      shippingAddress { name address1 address2 city province phone }
      shippingLines(first: 3) { nodes { title } }
      lineItems(first: 30) { nodes { name sku quantity } }
    }
  }
}`;

/** "clave: valor, clave: valor" of the checkout app's note → pairs (empty values dropped). */
export function noteFields(note: string | null | undefined): Array<{ key: string; value: string }> {
  if (!note) return [];
  const out: Array<{ key: string; value: string }> = [];
  const seen = new Set<string>();
  for (const part of note.split(/,\s*(?=[\p{L}_/ ]{2,40}:\s)/u)) {
    const i = part.indexOf(":");
    if (i < 1) continue;
    const key = part.slice(0, i).trim();
    const value = part.slice(i + 1).trim();
    if (!value || seen.has(key.toLowerCase())) continue;
    seen.add(key.toLowerCase());
    out.push({ key, value });
  }
  return out;
}

async function shopifyDetail(ref: string) {
  const store = /^SCA/i.test(ref) ? STORES["VE:casio"] : STORES["VE:cubitt"];
  const client = store ? shopifyFor(store) : null;
  if (!client) return null;
  const data: any = await client.query(SHOP_ORDER_QUERY, { q: `name:${ref}` });
  const n = data?.orders?.nodes?.[0];
  if (!n) return null;
  const a = n.shippingAddress;
  return {
    name: String(n.name).replace(/^#/, ""),
    store: store.publicUrl,
    created_at: n.createdAt,
    financial_status: n.displayFinancialStatus ?? null,
    fulfillment_status: n.displayFulfillmentStatus ?? null,
    gateways: (n.paymentGatewayNames ?? []).filter(Boolean),
    total: n.totalPriceSet?.shopMoney ? { amount: Number(n.totalPriceSet.shopMoney.amount), currency: n.totalPriceSet.shopMoney.currencyCode } : null,
    shipping: (n.shippingLines?.nodes ?? []).map((x: any) => x.title).filter(Boolean),
    address: a ? [a.name, a.address1, a.address2, a.city, a.province, a.phone].filter(Boolean).join(" · ") : null,
    items: (n.lineItems?.nodes ?? []).map((l: any) => ({ name: l.name, sku: l.sku ?? null, qty: l.quantity })),
    note: noteFields(n.note),
  };
}

async function casheaDetail(id: number) {
  const { data } = await serviceClient().from("cashea_orders")
    .select("order_id,brand,created_at,status,delivery_status,delivery_type,channel,store,amount,products,synced_at,cancelled_by,cancellation_reason,cancelled_at,cancellation_origin")
    .eq("order_id", id).maybeSingle();
  if (!data) return null;
  const c = data.status === "CANCELLED" ? cancellationOf(data) : null;
  return {
    order_id: data.order_id,
    brand: data.brand,
    created_at: data.created_at,
    channel: casheaChannelEs(data.channel) ?? data.channel,
    store: data.store,
    status: CASHEA_STATUS_ES[data.status] ?? data.status,
    delivery_status: data.delivery_status ? CASHEA_DELIVERY_ES[data.delivery_status] ?? data.delivery_status : null,
    delivery_type: data.delivery_type,
    amount: data.amount,
    products: data.products,
    synced_at: data.synced_at,
    cancelled: c ? { by: casheaCancelledByEs(c), reason: c.reason ?? null, at: c.at ?? null } : null,
  };
}

// 9-dic (Gabriel): «que se vean todos los campos que tiene Odoo en el pedido» — the useful standard fields plus every custom
// one (it_*, csh_*, x_*: Estado en WMS, Despacho WMS…), with Odoo's own labels; empty values are left out.
const CORE_FIELDS = [
  "it_estado_en_wms", "it_fill_wms_status", "it_wms_ready_for_pos", "state", "date_order", "commitment_date", "delivery_status", "invoice_status",
  "user_id", "team_id", "warehouse_id", "source_id", "client_order_ref", "partner_id", "partner_shipping_id", "pricelist_id", "payment_term_id",
  "amount_untaxed", "amount_tax", "amount_total", "currency_id", "write_date", "write_uid", "create_uid",
];
const SHOW_NO = new Set(["it_wms_ready_for_pos", "it_paid", "it_dispatch_shipped", "it_dispatch_urgent"]);
const SCALAR = new Set(["char", "text", "selection", "many2one", "boolean", "date", "datetime", "float", "integer", "monetary"]);
let fieldsCache: Record<string, { string: string; type: string; selection?: [string, string][] }> | null = null;
async function orderFields(odoo: ReturnType<typeof odooFromEnv>, id: number): Promise<{ label: string; value: string }[]> {
  fieldsCache ??= await odoo.client.call<Record<string, { string: string; type: string; selection?: [string, string][] }>>(
    "sale.order", "fields_get", [], { attributes: ["string", "type", "selection"] });
  const meta = fieldsCache;
  const custom = Object.keys(meta).filter((k) => /^(it_|csh_|x_)/.test(k) && SCALAR.has(meta[k].type));
  const names = [...new Set([...CORE_FIELDS.filter((k) => meta[k]), ...custom])];
  const [r] = await odoo.client.read<Record<string, unknown>>("sale.order", [id], names);
  if (!r) return [];
  const out: { label: string; value: string }[] = [];
  for (const k of names) {
    const f = meta[k], v = r[k];
    let txt: string | null = null;
    if (f.type === "boolean") txt = v ? "Sí" : (SHOW_NO.has(k) ? "No" : null);
    else if (v === false || v == null || v === "") txt = null;
    else if (f.type === "many2one") txt = Array.isArray(v) ? String(v[1]) : null;
    else if (f.type === "selection") txt = (f.selection ?? []).find(([key]) => key === v)?.[1] ?? String(v);
    else if (f.type === "text") txt = String(v).trim().slice(0, 600);
    else txt = String(v);
    if (txt) out.push({ label: f.string, value: txt });
  }
  return out;
}

async function odooDetail(name: string) {
  const odoo = odooFromEnv();
  const o: OrderRecord | null = await odoo.findOrderByRef(name);
  if (!o) return null;
  const [lines, d, inv, fields] = await Promise.all([odoo.orderLines(o), odoo.dispatchForOrder(o), odoo.invoiceStatus(o), orderFields(odoo, o.id).catch(() => [])]);
  const labels = new DispatchLabels(odoo, "VE");
  const ids = d.dispatches.map((x) => x.id);
  const extra = new Map<number, Record<string, unknown>>();
  if (ids.length) {
    for (const r of await odoo.client.read<Record<string, unknown>>("logistics.dispatch", ids, [
      "note", "packaging_instructions", "priority_note", "change_note", "maps_url", "delivery_address", "customer_name", "phone", "customer_vat",
      "user_id", "trip_type", "followup_reason_id", "urgent", "paid", "is_local",
    ])) extra.set(Number(r.id), r);
  }
  const dispatches = await Promise.all(d.dispatches.map(async (x) => {
    const e = extra.get(x.id) ?? {};
    const label = x.labelAtUtc ? { id: x.id, labelAtUtc: x.labelAtUtc } : null;
    const [mrw, url, carrier] = await Promise.all([
      label && /^CS-/i.test(x.trackingCode ?? "") ? labels.trackingNumber(label).catch(() => null) : Promise.resolve(null),
      label ? labels.signedUrl(label).catch(() => null) : Promise.resolve(null),
      label ? labels.carrier(label).catch(() => null) : Promise.resolve(null), // PEN-15630
    ]);
    const fromLabel = agencyFromLabel(x.agency, carrier);
    return {
      name: x.dispatch,
      date: x.date,
      left_at: x.labelAt,
      agency: x.agency,
      label_agency: fromLabel.fromLabel ? fromLabel.agency : null,
      category: x.category,
      tracking_code: x.trackingCode,
      mrw_number: mrw,
      status: x.status,
      shipped: x.shipped,
      label_url: url,
      trip_type: str(e.trip_type),
      followup_reason: m2oName(e.followup_reason_id as M2O),
      urgent: Boolean(e.urgent),
      paid: Boolean(e.paid),
      local: Boolean(e.is_local),
      sender: m2oName(e.user_id as M2O),
      customer: str(e.customer_name),
      phone: str(e.phone),
      vat: str(e.customer_vat),
      address: str(e.delivery_address),
      maps_url: str(e.maps_url),
      note: str(e.note),
      packaging: str(e.packaging_instructions),
      priority: str(e.priority_note),
      change: str(e.change_note),
    };
  }));
  return {
    name: o.odooName,
    ref: o.ref,
    state: o.stateEs,
    date: o.date,
    customer: o.partnerName,
    total: o.amountTotal,
    currency: o.currency,
    invoice: { status: inv.statusEs, invoices: inv.invoices.map((i) => ({ number: i.number, date: i.date, payment: i.paymentStateEs })) },
    lines,
    dispatches,
    pickings: d.pickings,
    fields,
  };
}

/**
 * {action:"order_detail", key} from the queue, or {action:"order_detail", ref, conversation_id, cashea?} from the inbox card
 * (8-dic, Gabriel: the order in the lead's card opens the same detail as /pedidos). A ref found in the queue answers with the
 * queue row; an order outside the queue (older, store, other warehouse) is read live after checking that the user can see
 * that conversation (RLS on conversations with the user's JWT).
 */
export async function orderDetail(req: Request, db: Db, body: Record<string, unknown>): Promise<Response> {
  const ref = str(body.ref);
  const { data: row, error } = ref
    ? await db.rpc("order_queue_find", { p_ref: ref })
    : await db.rpc("order_queue_get", { p_key: String(body.key ?? "") });
  if (error) return json(req, { error: error.code === "42501" ? "No tienes acceso a la cola de pedidos" : error.message }, error.code === "42501" ? 403 : 400);
  if (!row && !ref) return json(req, { error: "Ese pedido ya no está en la cola" }, 404);
  if (!row) {
    const cid = str(body.conversation_id);
    const { data: conv } = cid ? await db.from("conversations").select("id").eq("id", cid).maybeSingle() : { data: null };
    if (!conv) return json(req, { error: "No tienes acceso a esa conversación" }, 403);
  }
  const r = (row ?? null) as Record<string, unknown> | null;
  const errors: string[] = [];
  const safe = <T>(label: string, p: Promise<T>) => p.catch((e) => { errors.push(`${label}: ${String((e as Error).message).slice(0, 160)}`); return null; });
  const isShopRef = (v: unknown) => !!str(v) && /^SC[UA]\d/i.test(String(v));
  const odooName = r ? str(r.odoo_name) : ref;
  const casheaId = r ? Number(r.cashea_order_id) || null : Number(String(body.cashea ?? "").replace(/\D/g, "")) || null;
  const odooP = odooName ? safe("Odoo", odooDetail(odooName)) : Promise.resolve(null);
  // outside the queue the Shopify number may only be known once Odoo answers (its client_order_ref)
  const shopRef = r ? (isShopRef(r.client_ref) ? String(r.client_ref) : null) : isShopRef(ref) ? ref : null;
  const [odoo, cashea] = await Promise.all([odooP, casheaId ? safe("Cashea", casheaDetail(casheaId)) : Promise.resolve(null)]);
  const shopName = shopRef ?? (!r && isShopRef(odoo?.ref) ? String(odoo!.ref) : null);
  const shopify = shopName ? await safe("Shopify", shopifyDetail(shopName)) : null;
  return json(req, { order: r, odoo, shopify, cashea, errors });
}
