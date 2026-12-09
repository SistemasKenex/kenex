// Solicitudes de almacén desde Odoo (0506, Gabriel 9-dic). Every 2 minutes the guardian reads the chatter (mail.message)
// written by the Odoo users in warehouse_settings.odoo_users on sale orders and dispatches, groups it by document and
// turns it into a warehouse request. Odoo only lets admins read the tracking values (what changed), so we read the
// document as it is now and compare it with the last snapshot we stored: the request carries «before → after».
// Read only, always (OdooReadOnlyClient).
import { type OdooReadOnlyClient, odooUtcIso, SALE_STATE_ES } from "./odoo.ts";
import { rpc, serviceClient } from "./supa.ts";

type M2O = [number, string] | false;
const name = (v: unknown) => (Array.isArray(v) ? String(v[1]) : v === false || v == null ? "" : String(v));
const stripHtml = (s: string) => s.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/[ \t]+/g, " ").replace(/\n\s+/g, "\n").trim();

interface Msg {
  id: number; date: string; model: string; res_id: number; record_name: string | false; message_type: string;
  subtype_id: M2O; author_id: M2O; body: string | false;
}
type Snap = Record<string, string>;

const ORDER_LABELS: Record<string, string> = {
  state: "Estado", partner: "Cliente", client_ref: "Referencia del cliente", cashea: "Orden Cashea", amount: "Monto total",
  shipping: "Dirección de envío (contacto)", lines: "Productos",
};
const DISPATCH_LABELS: Record<string, string> = {
  order: "Pedido", agency: "Agencia", category: "Tipo de envío", tracking: "Guía", status: "Seguimiento", shipped: "Salida",
  paid: "Pagado", address: "Dirección de entrega", phone: "Teléfono", customer: "Cliente", vat: "Cédula / RIF", note: "Observaciones",
  packaging: "Instrucciones de embalaje", priority: "Prioridad", urgent: "Urgente", trip: "Movimiento", followup: "Motivo de retiro/reenvío",
  change: "Vuelto", local: "Entrega local", brand: "Marca",
};
const yesNo = (v: unknown) => (v ? "Sí" : "No");

async function orderSnapshot(odoo: OdooReadOnlyClient, id: number): Promise<{ snap: Snap; ref: string; brand: string | null } | null> {
  const [o] = await odoo.read<Record<string, any>>("sale.order", [id], [
    "name", "state", "partner_id", "client_order_ref", "csh_order_id", "amount_total", "partner_shipping_id", "order_line",
  ]);
  if (!o) return null;
  let lines = "";
  const lineIds = (o.order_line ?? []).slice(0, 50) as number[];
  if (lineIds.length) {
    const ls = await odoo.read<Record<string, any>>("sale.order.line", lineIds, ["product_id", "product_uom_qty", "display_type"]);
    lines = ls.filter((l) => !l.display_type && l.product_id).map((l) => `${name(l.product_id)} × ${Number(l.product_uom_qty)}`).sort().join("\n");
  }
  return {
    ref: String(o.name),
    brand: null,
    snap: {
      state: SALE_STATE_ES[o.state] ?? String(o.state ?? ""), partner: name(o.partner_id), client_ref: o.client_order_ref || "",
      cashea: o.csh_order_id ? String(o.csh_order_id) : "", amount: o.amount_total != null ? Number(o.amount_total).toFixed(2) : "",
      shipping: name(o.partner_shipping_id), lines,
    },
  };
}

async function dispatchSnapshot(odoo: OdooReadOnlyClient, id: number): Promise<{ snap: Snap; ref: string; orderRef: string | null; orderId: number | null; brand: string | null } | null> {
  const [d] = await odoo.read<Record<string, any>>("logistics.dispatch", [id], [
    "name", "sale_order_id", "agency_id", "category_id", "tracking_code", "tracking_status_id", "shipped", "paid", "delivery_address", "phone",
    "customer_name", "customer_vat", "note", "packaging_instructions", "priority_note", "urgent", "trip_type", "followup_reason_id", "change_note",
    "is_local", "brand",
  ]);
  if (!d) return null;
  return {
    ref: String(d.name || id), orderRef: Array.isArray(d.sale_order_id) ? String(d.sale_order_id[1]) : null,
    orderId: Array.isArray(d.sale_order_id) ? Number(d.sale_order_id[0]) : null, brand: d.brand ? String(d.brand).toLowerCase() : null,
    snap: {
      order: name(d.sale_order_id), agency: name(d.agency_id), category: name(d.category_id), tracking: d.tracking_code || "",
      status: name(d.tracking_status_id), shipped: yesNo(d.shipped), paid: yesNo(d.paid), address: d.delivery_address || "", phone: d.phone || "",
      customer: d.customer_name || "", vat: d.customer_vat || "", note: d.note || "", packaging: d.packaging_instructions || "",
      priority: d.priority_note || "", urgent: yesNo(d.urgent), trip: d.trip_type ? String(d.trip_type) : "", followup: name(d.followup_reason_id),
      change: d.change_note || "", local: yesNo(d.is_local), brand: d.brand ? String(d.brand) : "",
    },
  };
}

function diff(before: Snap | null, after: Snap, labels: Record<string, string>) {
  const out: { field: string; label: string; before: string | null; after: string }[] = [];
  for (const k of Object.keys(labels)) {
    const a = after[k] ?? "";
    if (!before) continue;
    const b = before[k] ?? "";
    if (a !== b) out.push({ field: k, label: labels[k], before: b, after: a });
  }
  return out;
}

export async function runWarehouseOdoo(odoo: OdooReadOnlyClient, opts: { country?: string; budgetMs?: number; dryRun?: boolean } = {}) {
  const t0 = Date.now();
  const country = opts.country ?? "VE";
  const db = serviceClient();
  const { data: st } = await db.from("warehouse_settings").select("*").eq("country", country).maybeSingle();
  if (!st) return { error: "sin configuración" };
  const users = (st.odoo_users ?? []) as { partner_id: number; name: string }[];
  const partners = users.map((u) => u.partner_id);
  if (!partners.length) return { error: "sin usuarios de Odoo" };
  const models: string[] = st.odoo_models ?? ["sale.order", "logistics.dispatch"];

  // first run: start from now (no backlog)
  if (st.last_message_id == null) {
    const [last] = await odoo.searchRead<{ id: number }>("mail.message", [["author_id", "in", partners]], ["id"], 1, "id desc");
    if (!opts.dryRun) await rpc("motor_warehouse_cursor", { p_country: country, p_last: last?.id ?? 0 });
    return { started_at: last?.id ?? 0 };
  }

  const msgs = await odoo.searchRead<Msg>("mail.message",
    [["id", ">", Number(st.last_message_id)], ["author_id", "in", partners], ["model", "in", models]],
    ["id", "date", "model", "res_id", "record_name", "message_type", "subtype_id", "author_id", "body"], 50, "id asc");
  const groups = new Map<string, Msg[]>();
  for (const m of msgs) {
    if (!m.res_id) continue;
    const k = `${m.model}:${m.res_id}`;
    groups.set(k, [...(groups.get(k) ?? []), m]);
  }
  let created = 0, merged = 0, lastDone = Number(st.last_message_id);
  const preview: unknown[] = [];
  let broke = false;
  for (const [k, ms] of groups) {
    if (Date.now() - t0 > (opts.budgetMs ?? 60_000)) { broke = true; break; }
    const [model, rid] = k.split(":");
    const resId = Number(rid);
    const author = [...new Set(ms.map((m) => name(m.author_id)))].join(", ");
    const texts = ms.map((m) => ({ at: odooUtcIso(m.date), author: name(m.author_id), text: stripHtml(String(m.body || "")) })).filter((n) => n.text);
    const createdHint = texts.some((n) => /\b(cread[oa]|created)\b/i.test(n.text));
    const before = await rpc<Snap | null>("motor_warehouse_snapshot", { p_model: model, p_res_id: resId });
    let snap: Snap, labels: Record<string, string>, docLabel: string, orderRef: string | null, orderId: number | null, brand: string | null;
    if (model === "sale.order") {
      const o = await orderSnapshot(odoo, resId);
      if (!o) continue;
      snap = o.snap; labels = ORDER_LABELS; docLabel = `Pedido ${o.ref}`; orderRef = o.ref; orderId = resId; brand = o.brand;
    } else if (model === "logistics.dispatch") {
      const d = await dispatchSnapshot(odoo, resId);
      if (!d) continue;
      snap = d.snap; labels = DISPATCH_LABELS; docLabel = `Despacho ${d.ref}${d.orderRef ? ` (${d.orderRef})` : ""}`; orderRef = d.orderRef; orderId = d.orderId; brand = d.brand;
    } else continue;
    if (!brand && orderId) {
      const { data: q } = await db.from("order_queue").select("brand").eq("odoo_id", orderId).limit(1).maybeSingle();
      brand = q?.brand ?? null;
    }
    const changes = diff(before, snap, labels);
    let kind = "odoo_cambio", what: string;
    if (!before && createdHint) {
      kind = "odoo_creado";
      what = model === "sale.order" ? "pedido creado" : "despacho creado";
    } else if (changes.some((c) => c.field === "state" && /cancel/i.test(c.after))) {
      kind = "cancelacion";
      what = "pedido cancelado";
    } else if (changes.length) {
      what = `cambió ${changes.map((c) => c.label.toLowerCase()).slice(0, 4).join(", ")}${changes.length > 4 ? "…" : ""}`;
    } else if (!before) {
      what = "movimiento (sin foto previa para comparar)";
    } else {
      what = texts.length ? "nota o movimiento" : "movimiento sin cambios visibles";
    }
    // no «before»: show the document as it is now, so almacén has the full picture
    const shown = changes.length ? changes : before ? [] : Object.keys(labels).filter((f) => snap[f]).map((f) => ({ field: f, label: labels[f], before: null, after: snap[f] }));
    const p = {
      country, model, res_id: resId, title: `${docLabel} · ${what}`, kind, brand, order_ref: orderRef, odoo_order_id: orderId, author,
      message_ids: ms.map((m) => m.id), changes: shown, notes: texts, snapshot: snap,
    };
    if (opts.dryRun) preview.push(p);
    else {
      const r = await rpc<{ created: boolean }>("motor_warehouse_odoo_upsert", { p });
      if (r.created) created++; else merged++;
    }
    lastDone = Math.max(lastDone, ...ms.map((m) => m.id));
  }
  // a full pass (documents that no longer exist included) moves the cursor past everything read
  if (!broke && msgs.length) lastDone = Math.max(lastDone, ...msgs.map((m) => m.id));
  if (!opts.dryRun && lastDone > Number(st.last_message_id)) await rpc("motor_warehouse_cursor", { p_country: country, p_last: lastDone });
  return { messages: msgs.length, documents: groups.size, created, merged, cursor: lastDone, ms: Date.now() - t0, ...(opts.dryRun ? { preview } : {}) };
}
