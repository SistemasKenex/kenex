// Contact card in the admin: Odoo orders (read only) of a contact. JWT of the user; RLS must let them see
// the contact. Body {contact_id, conversation_id?} → {orders: [...]}. Staff see amounts (they are logged in).
import { json, preflight } from "../_shared/http.ts";
import { odooFromEnv, type OrderRecord } from "../_shared/odoo.ts";
import { userClient } from "../_shared/supa.ts";
import { DispatchLabels } from "../_shared/dispatch_label.ts";

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json(req, { error: "Método no permitido" }, 405);
  const db = userClient(req);
  if (!db) return json(req, { error: "Inicia sesión" }, 401);
  const { data: auth } = await db.auth.getUser();
  if (!auth?.user) return json(req, { error: "Sesión inválida" }, 401);
  const body = await req.json().catch(() => ({}));
  const { data: contact } = await db.from("contacts").select("id,country,phone_e164,odoo_partner_id").eq("id", String(body.contact_id ?? "")).maybeSingle();
  if (!contact) return json(req, { error: "No tienes acceso a este contacto" }, 403);
  if (contact.country !== "VE") return json(req, { orders: [], note: "Este país no tiene Odoo conectado." });

  let refs: string[] = [];
  if (body.conversation_id) {
    const { data: conv } = await db.from("conversations").select("order_refs").eq("id", String(body.conversation_id)).maybeSingle();
    refs = conv?.order_refs ?? [];
  }
  try {
    const odoo = odooFromEnv();
    const partnerIds: number[] = [];
    if (contact.odoo_partner_id) partnerIds.push(contact.odoo_partner_id);
    else if (contact.phone_e164) {
      const id = await odoo.identifyByPhone(contact.phone_e164);
      if (id.status === "unique" && id.partnerId) partnerIds.push(id.partnerId);
    }
    const orders = new Map<string, OrderRecord>();
    if (partnerIds.length) for (const o of await odoo.ordersForPartners(partnerIds, 8)) orders.set(o.ref, o);
    for (const r of refs.slice(0, 5)) {
      const o = await odoo.findOrderByRef(r);
      if (o) orders.set(o.ref, o);
    }
    const labels = new DispatchLabels(odoo, "VE");
    const out = [];
    for (const o of [...orders.values()].slice(0, 10)) {
      const [d, inv] = await Promise.all([odoo.dispatchForOrder(o), odoo.invoiceStatus(o)]);
      const dp = d.dispatches[0];
      // MRW CASHEA: Odoo keeps the Cashea code (CS-…); the MRW number is read from the label photo (0452, cached)
      const mrw = dp?.labelAtUtc && /^CS-/i.test(dp.trackingCode ?? "")
        ? await labels.trackingNumber({ id: dp.id, labelAtUtc: dp.labelAtUtc }).catch(() => null)
        : null;
      out.push({
        source: "odoo",
        ref: o.ref,
        date: o.date,
        status: o.stateEs,
        total: o.amountTotal,
        currency: o.currency,
        items: [],
        invoice_status: inv.statusEs,
        invoices: inv.invoices.map((i) => ({ number: i.number, date: i.date, payment: i.paymentStateEs })),
        dispatch: dp ? { agency: dp.agency, tracking: mrw ?? dp.trackingCode, status: dp.status, date: dp.labelAt ?? dp.date } : (d.pickings[0] ? { agency: null, tracking: null, status: d.pickings[0].state === "done" ? "despachado del almacén" : "en preparación", date: d.pickings[0].doneDate ?? d.pickings[0].scheduledDate } : null),
        url: null,
      });
    }
    return json(req, { orders: out, matched_by: contact.odoo_partner_id ? "odoo_partner_id" : partnerIds.length ? "phone" : refs.length ? "order_refs" : "none" });
  } catch (e) {
    return json(req, { error: `No se pudo consultar Odoo: ${String((e as Error).message).slice(0, 200)}` }, 502);
  }
});
