// Parity check before switching Odoo users: for a sample of real orders, everything Nova and the contact card read
// with the NEW user + current code must equal what the OLD user gets (invoices compared against the old path through
// sale.order.pos_order_line_ids). Read only. Never prints keys.
//   deno run --allow-net --allow-read scripts/odoo_paridad_usuario_nuevo.ts .env.local [muestra=12]
import { OdooCommerce, OdooReadOnlyClient } from "../supabase/functions/_shared/odoo.ts";

const envText = await Deno.readTextFile(Deno.args[0] ?? ".env.local");
const env = Object.fromEntries(envText.split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "")]));
const N = Number(Deno.args[1] ?? 12);
const mk = (user: string, key: string) => new OdooReadOnlyClient({ url: env.ODOO_URL, db: env.ODOO_DB, user, apiKey: key, timeoutMs: 20000 });
// Since 6-dic ODOO_* is the read-only API user and ODOO_OLD_* the previous one (kept only to compare and roll back).
const rawOld = mk(env.ODOO_OLD_USER, env.ODOO_OLD_API_KEY);
const oldC = new OdooCommerce(rawOld);
const newC = new OdooCommerce(mk(env.ODOO_USER, env.ODOO_API_KEY));

type M2O = [number, string] | false;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
let checks = 0, fails = 0;
const counts: Record<string, number> = {};
function check(label: string, a: unknown, b: unknown) {
  checks++;
  counts[label] = (counts[label] ?? 0) + 1;
  if (!same(a, b)) {
    fails++;
    console.log(`FAIL ${label}\n  usuario actual: ${JSON.stringify(a).slice(0, 300)}\n  usuario nuevo:  ${JSON.stringify(b).slice(0, 300)}`);
  }
}

/** Invoices the way the code did it before (old user only can read sale.order.pos_order_line_ids). */
async function oldPathInvoices(orderId: number): Promise<string[]> {
  const [so] = await rawOld.read<{ pos_order_line_ids: number[]; invoice_ids: number[] }>("sale.order", [orderId], ["pos_order_line_ids", "invoice_ids"]);
  const moves = new Set<number>(so.invoice_ids);
  if (so.pos_order_line_ids.length) {
    const lines = await rawOld.read<{ order_id: M2O }>("pos.order.line", so.pos_order_line_ids.slice(0, 20), ["order_id"]);
    const posIds = [...new Set(lines.map((l) => (l.order_id ? l.order_id[0] : 0)).filter(Boolean))];
    if (posIds.length) for (const p of await rawOld.read<{ account_move: M2O }>("pos.order", posIds.slice(0, 10), ["account_move"])) if (p.account_move) moves.add(p.account_move[0]);
  }
  if (!moves.size) return [];
  const rows = await rawOld.read<Record<string, unknown>>("account.move", [...moves].slice(0, 10), ["name", "state", "move_type"]);
  return rows.filter((m) => m.state === "posted" && m.move_type === "out_invoice").map((m) => String(m.name)).sort();
}

// Sample: Shopify Cubitt, Shopify Casio, Odoo S…, Cashea, web orders invoiced through the PdV, store tickets.
const pick = (domain: unknown[], fields: string[]) => rawOld.searchRead<Record<string, unknown>>("sale.order", domain, fields, N, "id desc");
const samples: Array<{ kind: string; ref: string; id?: number }> = [];
for (const r of await pick([["client_order_ref", "=like", "SCU%"]], ["client_order_ref"])) samples.push({ kind: "SCU", ref: String(r.client_order_ref), id: r.id as number });
for (const r of await pick([["client_order_ref", "=like", "SCA%"]], ["client_order_ref"])) samples.push({ kind: "SCA", ref: String(r.client_order_ref), id: r.id as number });
for (const r of await pick([["client_order_ref", "=", false], ["csh_order_id", "=", false]], ["name"])) samples.push({ kind: "S", ref: String(r.name), id: r.id as number });
for (const r of await pick([["csh_order_id", "!=", false]], ["csh_order_id"])) samples.push({ kind: "Cashea", ref: String(r.csh_order_id).split("-")[0], id: r.id as number });
for (const r of await pick([["pos_order_line_ids", "!=", false]], ["name", "client_order_ref"])) samples.push({ kind: "facturado por PdV", ref: String(r.client_order_ref || r.name), id: r.id as number });
for (const r of await pick([["invoice_ids", "!=", false]], ["name", "client_order_ref"])) samples.push({ kind: "facturado directo", ref: String(r.client_order_ref || r.name), id: r.id as number });
for (const r of await rawOld.searchRead<Record<string, unknown>>("pos.order", [["pos_reference", "!=", false]], ["pos_reference"], Math.min(N, 8), "id desc")) samples.push({ kind: "ticket PdV", ref: String(r.pos_reference) });
console.log(`muestra: ${samples.length} pedidos`);

let invoicesSeen = 0, pdvInvoices = 0, directInvoices = 0;
const partners = new Set<number>();
for (const s of samples) {
  const a = await oldC.findOrderByRef(s.ref);
  const b = await newC.findOrderByRef(s.ref);
  check(`pedido por número (${s.kind})`, a, b);
  if (!a || !b) continue;
  if (a.partnerId) partners.add(a.partnerId);
  check("despacho y salidas de almacén", await oldC.dispatchForOrder(a), await newC.dispatchForOrder(b));
  const ia = await oldC.invoiceStatus(a);
  const ib = await newC.invoiceStatus(b);
  check("estado de factura (mismo código, ambos usuarios)", ia, ib);
  if (a.kind !== "pos") {
    const before = await oldPathInvoices(a.id);
    check("facturas: camino viejo vs camino nuevo", before, ib.invoices.map((i) => i.number).sort());
    invoicesSeen += before.length;
    if (s.kind === "facturado por PdV") pdvInvoices += before.length;
    if (s.kind === "facturado directo") directInvoices += before.length;
  }
  if (a.partnerId) {
    const [p] = await rawOld.read<{ vat: string | false }>("res.partner", [a.partnerId], ["vat"]);
    const last4 = String(p?.vat || "").replace(/\D/g, "").slice(-4);
    if (last4.length === 4) check("verificar cédula (últimos 4)", await oldC.verifyDocLast4(a, last4), await newC.verifyDocLast4(b, last4));
  }
  const d = (await oldC.dispatchForOrder(a)).dispatches.find((x) => x.labelAt);
  if (d) {
    const la = await oldC.dispatchLabelImage(d.id);
    const lb = await newC.dispatchLabelImage(d.id);
    check("foto de la guía", la?.length ?? 0, lb?.length ?? 0);
  }
}
const pids = [...partners].slice(0, 15);
for (const pid of pids) {
  check("pedidos recientes del cliente", await oldC.ordersForPartners([pid], 8), await newC.ordersForPartners([pid], 8));
  check("garantías del cliente", await oldC.warrantyMoves([pid]), await newC.warrantyMoves([pid]));
  const [p] = await rawOld.read<{ phone_sanitized: string | false; name: string }>("res.partner", [pid], ["phone_sanitized", "name"]);
  if (p?.phone_sanitized) check("identificar por teléfono", await oldC.identifyByPhone(p.phone_sanitized), await newC.identifyByPhone(p.phone_sanitized));
}
for (const q of samples.slice(0, 6).map((s) => s.ref)) check("buscador de la ficha", await oldC.searchOrders(q), await newC.searchOrders(q));

console.log("\nverificaciones por tipo:", counts);
console.log(`facturas comparadas: ${invoicesSeen} (por el PdV: ${pdvInvoices}; directas: ${directInvoices})`);
console.log(`\nRESULTADO: ${checks - fails}/${checks} iguales${fails ? ` · ${fails} diferencias` : " · TODO IGUAL"}`);
