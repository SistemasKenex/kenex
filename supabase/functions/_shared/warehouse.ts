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
  state: "Estado", wms_state: "Estado en WMS", partner: "Cliente", client_ref: "Referencia del cliente", cashea: "Orden Cashea", amount: "Monto total",
  shipping: "Dirección de envío (contacto)", lines: "Productos",
};
const DISPATCH_LABELS: Record<string, string> = {
  order: "Pedido", agency: "Agencia", category: "Tipo de envío", tracking: "Guía", status: "Seguimiento", shipped: "Salida",
  paid: "Pagado", address: "Dirección de entrega", phone: "Teléfono", customer: "Cliente", vat: "Cédula / RIF", note: "Observaciones",
  packaging: "Instrucciones de embalaje", priority: "Prioridad", urgent: "Urgente", trip: "Movimiento", followup: "Motivo de retiro/reenvío",
  change: "Vuelto", local: "Entrega local", brand: "Marca",
  // 0524 (Gabriel, 9-dic: «mapea todos los campos del despacho»): every editable field of logistics.dispatch
  date: "Fecha", email: "Correo", contact: "Contacto", picking: "Transferencia", origin: "Despacho original", maps: "Google Maps",
  location: "Ubicación (lat, long)", agency_check: "Agencia por validar", archived: "Archivado", department: "Departamento",
  seller: "Vendedor / Envía", label_at: "Térmica cargada el",
};
const yesNo = (v: unknown) => (v ? "Sí" : "No");

const ORDER_FIELDS = ["name", "state", "it_estado_en_wms", "partner_id", "client_order_ref", "csh_order_id", "amount_total", "partner_shipping_id", "order_line"];
const DISPATCH_FIELDS = [
  "name", "sale_order_id", "agency_id", "category_id", "tracking_code", "tracking_status_id", "shipped", "paid", "delivery_address", "phone",
  "customer_name", "customer_vat", "note", "packaging_instructions", "priority_note", "urgent", "trip_type", "followup_reason_id", "change_note",
  "is_local", "brand",
  "date", "email", "partner_id", "picking_id", "origin_dispatch_id", "maps_url", "latitude", "longitude", "agency_autofilled", "active",
  "department", "user_id", "label_image_date",
];
const coord = (v: unknown) => (typeof v === "number" && v !== 0 ? v.toFixed(5) : "");

// line text per line id, reading in chunks of 50 (the read-only client's cap)
async function readLines(odoo: OdooReadOnlyClient, ids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  for (let i = 0; i < ids.length; i += 50) {
    const ls = await odoo.read<Record<string, any>>("sale.order.line", ids.slice(i, i + 50), ["product_id", "product_uom_qty", "display_type"]);
    for (const l of ls) if (!l.display_type && l.product_id) out.set(Number(l.id), `${name(l.product_id)} × ${Number(l.product_uom_qty)}`);
  }
  return out;
}
function orderSnap(o: Record<string, any>, lineText: Map<number, string>): { snap: Snap; ref: string; brand: string | null } {
  const lines = ((o.order_line ?? []) as number[]).slice(0, 50).map((id) => lineText.get(id)).filter(Boolean).sort().join("\n");
  return {
    ref: String(o.name),
    brand: null,
    snap: {
      state: SALE_STATE_ES[o.state] ?? String(o.state ?? ""), wms_state: name(o.it_estado_en_wms), partner: name(o.partner_id), client_ref: o.client_order_ref || "",
      cashea: o.csh_order_id ? String(o.csh_order_id) : "", amount: o.amount_total != null ? Number(o.amount_total).toFixed(2) : "",
      shipping: name(o.partner_shipping_id), lines,
    },
  };
}
function dispatchSnap(d: Record<string, any>, id: number): { snap: Snap; ref: string; orderRef: string | null; orderId: number | null; brand: string | null } {
  return {
    ref: String(d.name || id), orderRef: Array.isArray(d.sale_order_id) ? String(d.sale_order_id[1]) : null,
    orderId: Array.isArray(d.sale_order_id) ? Number(d.sale_order_id[0]) : null, brand: d.brand ? String(d.brand).toLowerCase() : null,
    snap: {
      order: name(d.sale_order_id), agency: name(d.agency_id), category: name(d.category_id), tracking: d.tracking_code || "",
      status: name(d.tracking_status_id), shipped: yesNo(d.shipped), paid: yesNo(d.paid), address: d.delivery_address || "", phone: d.phone || "",
      customer: d.customer_name || "", vat: d.customer_vat || "", note: d.note || "", packaging: d.packaging_instructions || "",
      priority: d.priority_note || "", urgent: yesNo(d.urgent), trip: d.trip_type ? String(d.trip_type) : "", followup: name(d.followup_reason_id),
      change: d.change_note || "", local: yesNo(d.is_local), brand: d.brand ? String(d.brand) : "",
      date: d.date || "", email: d.email || "", contact: name(d.partner_id), picking: name(d.picking_id), origin: name(d.origin_dispatch_id),
      maps: d.maps_url || "", location: coord(d.latitude) || coord(d.longitude) ? `${coord(d.latitude)}, ${coord(d.longitude)}` : "",
      agency_check: yesNo(d.agency_autofilled), archived: d.active === false ? "Sí" : "No", department: d.department ? String(d.department) : "",
      seller: name(d.user_id), label_at: d.label_image_date ? odooUtcIso(String(d.label_image_date)) ?? String(d.label_image_date) : "",
    },
  };
}
async function orderSnapshot(odoo: OdooReadOnlyClient, id: number) {
  const [o] = await odoo.read<Record<string, any>>("sale.order", [id], ORDER_FIELDS);
  if (!o) return null;
  return orderSnap(o, await readLines(odoo, ((o.order_line ?? []) as number[]).slice(0, 50)));
}
async function dispatchSnapshot(odoo: OdooReadOnlyClient, id: number) {
  const [d] = await odoo.read<Record<string, any>>("logistics.dispatch", [id], DISPATCH_FIELDS);
  return d ? dispatchSnap(d, id) : null;
}

/** Seed (Gabriel, 9-dic): store a snapshot of every order and dispatch touched in the last `days` days that we have no
 *  snapshot of yet, so the first change already shows «antes → después». Pages of 50 by id; resumable with `after`. */
export async function seedWarehouseSnapshots(odoo: OdooReadOnlyClient, opts: { model: "sale.order" | "logistics.dispatch"; days?: number; after?: number; budgetMs?: number }) {
  const t0 = Date.now();
  const since = new Date(Date.now() - (opts.days ?? 15) * 86400_000).toISOString().slice(0, 19).replace("T", " ");
  let after = opts.after ?? 0, read = 0, stored = 0, done = false;
  while (Date.now() - t0 < (opts.budgetMs ?? 90_000)) {
    const fields = opts.model === "sale.order" ? ORDER_FIELDS : DISPATCH_FIELDS;
    const recs = await odoo.searchRead<Record<string, any>>(opts.model, [["write_date", ">=", since], ["id", ">", after]], ["id", ...fields], 50, "id asc");
    if (!recs.length) { done = true; break; }
    after = Math.max(...recs.map((r) => Number(r.id)));
    read += recs.length;
    let rows: { model: string; res_id: number; data: Snap }[];
    if (opts.model === "sale.order") {
      const lt = await readLines(odoo, recs.flatMap((o) => ((o.order_line ?? []) as number[]).slice(0, 50)));
      rows = recs.map((o) => ({ model: opts.model, res_id: Number(o.id), data: orderSnap(o, lt).snap }));
    } else rows = recs.map((d) => ({ model: opts.model, res_id: Number(d.id), data: dispatchSnap(d, Number(d.id)).snap }));
    stored += Number(await rpc<number>("motor_warehouse_seed", { p_rows: rows }));
    if (recs.length < 50) { done = true; break; }
  }
  return { model: opts.model, read, stored, after, done, ms: Date.now() - t0 };
}

// 0535 / 0536 (Gabriel, 10-dic): solo cambios que afectan el despacho en pedidos confirmados / en WMS (en preparación o listo para despachar).
// Nada de cotizaciones canceladas, cambios de producto antes de WMS, monto solo, ni carga normal de guía/enviado.
const DISPATCH_OPS_FIELDS = new Set([
  "agency", "category", "address", "maps", "location", "local", "trip", "followup",
  "phone", "customer", "vat", "urgent", "priority", "packaging", "note", "change", "archived",
]);
const WMS_ACTIVE_RE = /recibido|preparaci|revisi|lista de empaque|listo para despachar/i;
const BAG_OR_SHIP_LINE_RE = /(?:^|\s|\]|\b)(?:ctbag[0-9a-z-]*|bolsags)\b|^\[?delivery|env[ií]o|flete/i;

function normalizeNonBagLines(raw: string | null | undefined): string {
  return String(raw ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !BAG_OR_SHIP_LINE_RE.test(l))
    .sort()
    .join("\n");
}

function hasRealProductDiff(before: string | null | undefined, after: string | null | undefined): boolean {
  return normalizeNonBagLines(before) !== normalizeNonBagLines(after);
}

function classifyOdooChanges(
  model: string,
  all: { field: string; label: string; before: string | null; after: string }[],
  before: Snap,
  snap: Snap,
  orderCtx?: { odooState: string | null; wmsState: string | null; stage?: string | null; shipped?: boolean | null },
): { kind: string; what: string; shown: { field: string; label: string; before: string | null; after: string }[] } | null {
  if (model === "sale.order") {
    const stateCh = all.find((c) => c.field === "state");
    // Cancelación: SOLO si estaba confirmado (sale) y pasó a cancelado (no cotizaciones por confirmar)
    const cancelledFromConfirmed = Boolean(
      stateCh && /cancel/i.test(stateCh.after) && /confirmad|sale|bloquead|done/i.test(String(before.state ?? stateCh.before ?? "")),
    );
    if (cancelledFromConfirmed) {
      return { kind: "cancelacion", what: "pedido confirmado cancelado — parar despacho", shown: [stateCh!] };
    }
    // Cambio de productos (0577 + 0578): SOLO si el pedido YA estaba confirmado y en WMS activo ANTES de esta edición,
    // tenía productos antes (no creación/carga inicial al confirmar), NO ha salido despachado,
    // y el cambio afecta un producto real (ignora cambios donde solo se agrega/quita bolsa CTBAG/BOLSAGS o delivery).
    const linesCh = all.find((c) => c.field === "lines");
    const wasConfirmedBefore = /confirmad|sale|bloquead|done/i.test(String(before.state ?? ""));
    const wasInWmsBefore = WMS_ACTIVE_RE.test(String(before.wms_state ?? ""));
    const isConfirmedNow = /confirmad|sale|bloquead|done/i.test(String(snap.state || orderCtx?.odooState || ""));
    const inWmsNow = WMS_ACTIVE_RE.test(String(snap.wms_state || orderCtx?.wmsState || ""));
    const hadLinesBefore = normalizeNonBagLines(linesCh?.before) !== "";
    const alreadyLeft = Boolean(orderCtx?.shipped) || /^(shipped|delivered|returned|cancelled)$/i.test(String(orderCtx?.stage ?? ""));
    if (
      linesCh &&
      wasConfirmedBefore &&
      wasInWmsBefore &&
      isConfirmedNow &&
      inWmsNow &&
      hadLinesBefore &&
      !alreadyLeft &&
      hasRealProductDiff(linesCh.before, linesCh.after)
    ) {
      return { kind: "cambio_producto", what: "cambió productos en bodega", shown: [linesCh] };
    }
    return null;
  }
  if (model === "logistics.dispatch") {
    // Si ya salió (shipped = Sí), es flujo normal de salida / seguimiento
    if (snap.shipped === "Sí") return null;
    // Verificar que el pedido asociado esté confirmado (y en WMS preparación/listo para despachar si hay dato)
    const oState = String(orderCtx?.odooState ?? "");
    const oWms = String(orderCtx?.wmsState ?? "");
    if (oState && !/^(sale|done|confirmad)/i.test(oState)) return null;
    if (oWms && !WMS_ACTIVE_RE.test(oWms)) return null;

    const archived = all.find((c) => c.field === "archived" && c.after === "Sí");
    if (archived) return { kind: "cancelacion", what: "despacho anulado — parar salida", shown: [archived] };

    const ops = all.filter((c) => DISPATCH_OPS_FIELDS.has(c.field));
    if (!ops.length) return null;
    // Unificado (Gabriel, 15-dic): agencia, dirección, observaciones, prioridad, urgente, embalaje y vuelto van en Direcciones y Agencias (cambio_envio)
    const kind = "cambio_envio";
    const what = `cambió ${ops.map((c) => c.label.toLowerCase()).slice(0, 3).join(", ")}${ops.length > 3 ? "…" : ""}`;
    return { kind, what, shown: ops };
  }
  return null;
}

function diff(before: Snap | null, after: Snap, labels: Record<string, string>) {
  const out: { field: string; label: string; before: string | null; after: string }[] = [];
  for (const k of Object.keys(labels)) {
    const a = after[k] ?? "";
    if (!before || !(k in before)) continue; // 0524: a field added after the snapshot was taken is not a change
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
  // 0524: Odoo only writes a chatter message for tracked fields; Prioridad, Observaciones, Vuelto… change silently. So
  // also read the dispatches those users wrote since the last pass (write_date), and diff them against the snapshot.
  const writers = new Map<string, string>();
  let writeCursor: string | null = st.last_dispatch_write ?? null;
  if (models.includes("logistics.dispatch")) {
    const since = writeCursor ? new Date(new Date(writeCursor).getTime() - 1000).toISOString().slice(0, 19).replace("T", " ")
      : new Date(Date.now() - 5 * 60_000).toISOString().slice(0, 19).replace("T", " ");
    const ds = await odoo.searchRead<{ id: number; write_date: string; write_uid: M2O }>("logistics.dispatch",
      [["write_date", ">=", since], ["write_uid.partner_id", "in", partners]], ["id", "write_date", "write_uid"], 50, "write_date asc");
    for (const d of ds) {
      const k = `logistics.dispatch:${d.id}`;
      if (!groups.has(k)) groups.set(k, []);
      writers.set(k, name(d.write_uid));
      const at = odooUtcIso(d.write_date);
      if (at && (!writeCursor || at > writeCursor)) writeCursor = at;
    }
  }
  let created = 0, merged = 0, skipped = 0, lastDone = Number(st.last_message_id);
  const preview: unknown[] = [];
  let broke = false;
  for (const [k, ms] of groups) {
    if (Date.now() - t0 > (opts.budgetMs ?? 60_000)) { broke = true; break; }
    const [model, rid] = k.split(":");
    const resId = Number(rid);
    const author = [...new Set(ms.map((m) => name(m.author_id)))].join(", ") || writers.get(k) || "";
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
    let orderCtx: { odooState: string | null; wmsState: string | null; stage: string | null; shipped: boolean | null } | undefined;
    if (orderId) {
      const { data: q } = await db.from("order_queue").select("brand, odoo_state, wms_state, stage, shipped").eq("odoo_id", orderId).limit(1).maybeSingle();
      if (!brand) brand = q?.brand ?? null;
      if (q) orderCtx = { odooState: q.odoo_state ?? null, wmsState: q.wms_state ?? null, stage: q.stage ?? null, shipped: q.shipped ?? null };
    }
    // 0535 / 0536 (Gabriel, 10-dic): solo cambios inherentes al despacho en pedidos confirmados / en WMS (preparación o listo para despachar).
    const all = diff(before, snap, labels);
    const classified = before ? classifyOdooChanges(model, all, before, snap, orderCtx) : null;
    if (!before || !classified) {
      if (!opts.dryRun) await rpc("motor_warehouse_snapshot_set", { p_model: model, p_res_id: resId, p_data: snap });
      skipped++;
      lastDone = Math.max(lastDone, 0, ...ms.map((m) => m.id));
      continue;
    }
    void createdHint;
    const { kind, what, shown } = classified;
    const p = {
      country, model, res_id: resId, title: `${docLabel} · ${what}`, kind, brand, order_ref: orderRef, odoo_order_id: orderId, author,
      message_ids: ms.map((m) => m.id), changes: shown, notes: texts, snapshot: snap,
    };
    if (opts.dryRun) preview.push(p);
    else {
      const r = await rpc<{ created: boolean }>("motor_warehouse_odoo_upsert", { p });
      if (r.created) created++; else merged++;
    }
    lastDone = Math.max(lastDone, 0, ...ms.map((m) => m.id));
  }
  if (!broke && !opts.dryRun && writeCursor && writeCursor !== (st.last_dispatch_write ?? null)) {
    await rpc("motor_warehouse_write_cursor", { p_country: country, p_at: writeCursor });
  }
  // a full pass (documents that no longer exist included) moves the cursor past everything read
  if (!broke && msgs.length) lastDone = Math.max(lastDone, ...msgs.map((m) => m.id));
  if (!opts.dryRun && lastDone > Number(st.last_message_id)) await rpc("motor_warehouse_cursor", { p_country: country, p_last: lastDone });
  return { messages: msgs.length, written: writers.size, documents: groups.size, created, merged, skipped, cursor: lastDone, ms: Date.now() - t0, ...(opts.dryRun ? { preview } : {}) };
}
