// Contact card in the admin: Odoo orders (read only) of a contact. JWT of the user; RLS must let them see
// the contact. Body {contact_id, conversation_id?} → {orders: [...]}. Staff see amounts (they are logged in).
// «Asignar orden» (0453): {action:"search", conversation_id, q} → {results} and {action:"link", conversation_id, ref}
// → the order is looked up again in Odoo and saved with link_conversation_order (permission checked there).
// Order queue (0473): {action:"order_detail", key | ref+conversation_id} → Odoo + Shopify + Cashea of one order (order_detail.ts).
import { json, preflight } from "../_shared/http.ts";
import { odooFromEnv, type OdooCommerce, type OrderRecord, parseOrderRef } from "../_shared/odoo.ts";
import { DbCasheaPort, ShopifyWebOrdersPort } from "../_shared/agent/ports_db.ts";
import { CASHEA_DELIVERY_ES, CASHEA_STATUS_ES, casheaCancelledByEs, casheaChannelEs } from "../_shared/cashea.ts";
import { serviceClient, userClient } from "../_shared/supa.ts";
import { agencyFromLabel, DispatchLabels } from "../_shared/dispatch_label.ts";
import { orderDetail } from "./order_detail.ts";

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json(req, { error: "Método no permitido" }, 405);
  const db = userClient(req);
  if (!db) return json(req, { error: "Inicia sesión" }, 401);
  const { data: auth } = await db.auth.getUser();
  if (!auth?.user) return json(req, { error: "Sesión inválida" }, 401);
  const body = await req.json().catch(() => ({}));
  if (body.action === "search" || body.action === "link") return await orderLink(req, db, body);
  if (body.action === "order_detail") return await orderDetail(req, db, body);
  const { data: contact } = await db.from("contacts").select("id,country,phone_e164,odoo_partner_id").eq("id", String(body.contact_id ?? "")).maybeSingle();
  if (!contact) return json(req, { error: "No tienes acceso a este contacto" }, 403);
  if (contact.country !== "VE") return json(req, { orders: [], note: "Este país no tiene Odoo conectado." });

  let refs: string[] = [];
  const linked = new Map<string, { by: string | null; at: string; source: string; matched_by: string | null; case_number: number | null }>();
  if (body.conversation_id) {
    const convId = String(body.conversation_id);
    const { data: conv } = await db.from("conversations").select("order_refs").eq("id", convId).maybeSingle();
    refs = conv?.order_refs ?? [];
    // orders assigned by hand (0453) go first; who assigned them is shown on the card. 0563 (caso #6126): also the orders
    // of the contact's other conversations of the last 30 days (manual or detected), with their case number.
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const { data: others } = await db.from("conversations").select("id,number").eq("contact_id", contact.id).neq("id", convId).gte("created_at", since).limit(30);
    const numberOf = new Map((others ?? []).map((c: { id: string; number: number }) => [c.id, c.number]));
    const { data: lk } = await db.from("conversation_orders").select("ref,conversation_id,linked_by,linked_at,source,summary")
      .in("conversation_id", [convId, ...numberOf.keys()]).order("linked_at");
    const rows = (lk ?? []).filter((r) => r.conversation_id === convId || r.source !== "consulta")
      .sort((a, b) => Number(a.conversation_id !== convId) - Number(b.conversation_id !== convId));
    const ids = [...new Set(rows.map((r) => r.linked_by).filter(Boolean))];
    const { data: people } = ids.length ? await db.from("profiles").select("id,full_name").in("id", ids) : { data: [] };
    const nameOf = new Map((people ?? []).map((p: { id: string; full_name: string | null }) => [p.id, p.full_name]));
    // source: manual (an advisor), auto (detected by the customer's data, 0455/0563; matched_by telefono|correo|cedula|numero_de_orden),
    // consulta (the customer asked about it and Nova found it, 0456)
    for (const r of rows) {
      if (linked.has(r.ref)) continue;
      linked.set(r.ref, {
        by: r.linked_by ? nameOf.get(r.linked_by) ?? null : null,
        at: r.linked_at,
        source: String(r.source ?? "manual"),
        matched_by: (r.summary as { matched_by?: string } | null)?.matched_by ?? null,
        case_number: r.conversation_id === convId ? null : numberOf.get(r.conversation_id) ?? null,
      });
    }
    refs = [...linked.keys(), ...refs.filter((r: string) => !linked.has(r))];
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
    const linkedOf = new Map<string, { by: string | null; at: string; ref: string; source: string; matched_by: string | null; case_number: number | null }>();
    for (const r of refs.slice(0, linked.size + 5)) {
      const o = await odoo.findOrderByRef(r);
      if (!o) continue;
      orders.set(o.ref, o);
      const l = linked.get(r);
      if (l) linkedOf.set(o.ref, { ...l, ref: r });
    }
    const labels = new DispatchLabels(odoo, "VE");
    const cashea = new DbCasheaPort("VE", "cubitt");
    const out = [];
    // assigned orders first, then the newest
    const sorted = [...orders.values()].sort((a, b) => Number(linkedOf.has(b.ref)) - Number(linkedOf.has(a.ref)));
    for (const o of sorted.slice(0, 10)) {
      const [d, inv, ch] = await Promise.all([
        odoo.dispatchForOrder(o),
        odoo.invoiceStatus(o),
        o.casheaRef ? cashea.info(o.casheaRef).catch(() => null) : Promise.resolve(null),
      ]);
      // a cancelled duplicate of a Cashea order that has a live sale order in Odoo is not a mismatch (#1577)
      const live = o.casheaRef && o.state === "cancel" ? await odoo.findOrderByRef(o.casheaRef).catch(() => null) : null;
      const liveSibling = live && live.ref !== o.ref && live.state !== "cancel" ? live.ref : null;
      const dp = d.dispatches[0];
      // MRW CASHEA: Odoo keeps the Cashea code (CS-…); the MRW number is read from the label photo (0452, cached)
      const mrw = dp?.labelAtUtc && /^CS-/i.test(dp.trackingCode ?? "")
        ? await labels.trackingNumber({ id: dp.id, labelAtUtc: dp.labelAtUtc }).catch(() => null)
        : null;
      // PEN-15630: the carrier printed on the label, only when it names another agency than Odoo's (cached read)
      const labelCarrier = dp?.labelAtUtc ? await labels.carrier({ id: dp.id, labelAtUtc: dp.labelAtUtc }).catch(() => null) : null;
      const fromLabel = dp ? agencyFromLabel(dp.agency, labelCarrier) : null;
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
        dispatch: dp ? { agency: dp.agency, label_agency: fromLabel?.fromLabel ? fromLabel.agency : null, tracking: mrw ?? dp.trackingCode, status: dp.status, date: dp.labelAt ?? dp.date } : (d.pickings[0] ? { agency: null, tracking: null, status: pickingStatusEs(d.pickings[0].state, o.state), date: d.pickings[0].doneDate ?? d.pickings[0].scheduledDate } : null),
        url: null,
        linked: linkedOf.get(o.ref) ?? null,
        // the same order in Cashea (Gabriel, msg 5069): status, who cancelled, data age and a mismatch flag
        cashea: o.casheaRef ? casheaView(o, ch, liveSibling) : null,
      });
    }
    // Etapas cards read Cashea through this cross-reference (0467); best effort
    const map = sorted.slice(0, 10).filter((o) => o.kind !== "pos").map((o) => ({
      ref: o.ref.toUpperCase(),
      cashea_order_id: o.casheaRef ? Number(o.casheaRef) || null : null,
      odoo_state: o.state,
      checked_at: new Date().toISOString(),
    }));
    if (map.length) await serviceClient().from("order_cashea_map").upsert(map, { onConflict: "ref" }).then(() => null, () => null);
    return json(req, { orders: out, matched_by: contact.odoo_partner_id ? "odoo_partner_id" : partnerIds.length ? "phone" : refs.length ? "order_refs" : "none" });
  } catch (e) {
    return json(req, { error: `No se pudo consultar Odoo: ${String((e as Error).message).slice(0, 200)}` }, 502);
  }
});

type Db = NonNullable<ReturnType<typeof userClient>>;

/** «Asignar orden» in the card (0453): search Odoo (read only) and save the chosen order. */
async function orderLink(req: Request, db: Db, body: Record<string, unknown>): Promise<Response> {
  const convId = String(body.conversation_id ?? "");
  const { data: conv } = await db.from("conversations").select("id,country,brand").eq("id", convId).maybeSingle();
  if (!conv) return json(req, { error: "No tienes acceso a esta conversación" }, 403);
  if (conv.country !== "VE") return json(req, { error: "Este país no tiene Odoo conectado." }, 400);
  const view = (o: OrderRecord) => ({
    ref: o.ref,
    odoo_id: o.id,
    kind: o.kind,
    cashea: o.casheaRef ?? null,
    date: o.date,
    status: o.stateEs,
    total: o.amountTotal,
    currency: o.currency,
    customer: o.partnerName ?? null,
  });
  try {
    const odoo = odooFromEnv();
    if (body.action === "search") {
      const q = String(body.q ?? "").slice(0, 80);
      const found = await odoo.searchOrders(q, 8);
      // A Cashea number that is not in Odoo: a web purchase (Shopify note → SCU/SCA) or, failing that, the order in Cashea
      // itself so the advisor at least sees it exists (Gabriel, 7-dic).
      const parsed = parseOrderRef(q);
      let cashea: Record<string, unknown> | null = null;
      if (!found.length && parsed?.kind === "cashea") {
        const web = await webOrderByCashea(odoo, conv.country, conv.brand, parsed.ref);
        if (web) found.push(web);
        else {
          const c = await new DbCasheaPort(conv.country, conv.brand === "casio" ? "casio" : "cubitt").find(parsed.ref).catch(() => null);
          if (c?.found) {
            cashea = {
              order: parsed.ref,
              status: CASHEA_STATUS_ES[c.status ?? ""] ?? c.status ?? null,
              delivery: CASHEA_DELIVERY_ES[c.deliveryStatus ?? ""] ?? c.deliveryStatus ?? null,
              channel: casheaChannelEs(c.channel)?.replace(/^./, (x) => x.toUpperCase()) ?? null,
              store: c.store ?? null,
              brand: c.brand ?? null,
              date: c.createdAt ?? null,
              products: (c.products ?? []).map((p) => `${p.qty > 1 ? `${p.qty} × ` : ""}${p.name}`),
              // who cancelled and why (Gabriel, msg 5042): the store or cashier Cashea names, never the buyer
              ...(c.cancellation
                ? {
                  cancelled: {
                    who: casheaCancelledByEs(c.cancellation),
                    by: c.cancellation.by && c.cancellation.by !== "unknown" ? c.cancellation.by : null,
                    reason: c.cancellation.reason,
                    at: c.cancellation.at,
                  },
                }
                : {}),
            };
          }
        }
      }
      return json(req, { results: found.map(view), cashea });
    }
    // link: the ref must resolve to a real order in Odoo now (never trust the client's summary)
    const ref = String(body.ref ?? "").slice(0, 40);
    const pr = parseOrderRef(ref);
    const o = (await odoo.findOrderByRef(ref)) ?? (pr?.kind === "cashea" ? await webOrderByCashea(odoo, conv.country, conv.brand, pr.ref) : null);
    if (!o) return json(req, { error: "No se encontró esa orden en Odoo." }, 404);
    const v = view(o);
    const { data, error } = await db.rpc("link_conversation_order", {
      p_conversation_id: convId,
      p_ref: o.ref,
      p_odoo_order_id: o.kind === "pos" ? null : o.id,
      p_summary: { date: v.date, status: v.status, total: v.total, currency: v.currency, customer: v.customer, kind: v.kind, cashea: v.cashea },
    });
    if (error) return json(req, { error: error.message }, error.code === "42501" ? 403 : 400);
    return json(req, { ok: true, order: v, new: (data as { new?: boolean })?.new ?? true });
  } catch (e) {
    return json(req, { error: `No se pudo consultar Odoo: ${String((e as Error).message).slice(0, 200)}` }, 502);
  }
}

/** Web purchase paid with Cashea: the Cashea number only lives in the Shopify order note (conv 1251, 6-dic). Read only. */
async function webOrderByCashea(odoo: OdooCommerce, country: string, brand: string, casheaRef: string): Promise<OrderRecord | null> {
  const name = await new ShopifyWebOrdersPort(country, brand === "casio" ? "casio" : "cubitt").nameByCasheaId(casheaRef).catch(() => null);
  const o = name ? await odoo.findOrderByRef(name) : null;
  return o ? { ...o, casheaRef } : null;
}

/** Odoo outgoing picking state for the order card. A cancelled picking (or a cancelled order) is not «en preparación»:
 * S72409 (7-dic) showed «cancelado» with the exit «en preparación» because every state but done fell through. */
function pickingStatusEs(state: string, orderState?: string): string {
  if (state === "done") return "despachado del almacén";
  if (state === "cancel" || orderState === "cancel") return "salida anulada";
  return "en preparación";
}

/** Cashea card under an Odoo order. Mismatch: one side cancelled and the other not (S72409, 7-dic); a copy older than 3 h is
 * shown with its age and not flagged, the mirror may simply be behind. */
function casheaView(o: OrderRecord, c: Awaited<ReturnType<DbCasheaPort["info"]>>, liveSibling: string | null) {
  if (!c) return { order: o.casheaRef, found: false };
  const ageMin = c.syncedAt ? Math.round((Date.now() - Date.parse(c.syncedAt)) / 60_000) : null;
  const fresh = ageMin != null && ageMin <= 180;
  const odooCancelled = o.state === "cancel";
  const casheaCancelled = c.status === "CANCELLED";
  return {
    order: o.casheaRef,
    found: true,
    status: CASHEA_STATUS_ES[c.status ?? ""] ?? c.status ?? null,
    delivery: CASHEA_DELIVERY_ES[c.deliveryStatus ?? ""] ?? c.deliveryStatus ?? null,
    channel: casheaChannelEs(c.channel),
    date: c.createdAt,
    synced_min: ageMin,
    cancelled_who: casheaCancelled ? casheaCancelledByEs(c.cancellation) : null,
    duplicate_of: liveSibling,
    mismatch: liveSibling
      ? `Pedido duplicado en Odoo: el vivo para esta orden de Cashea es ${liveSibling}`
      : fresh && odooCancelled !== casheaCancelled
      ? (odooCancelled ? "Cancelado en Odoo pero activo en Cashea: hay que anularlo en el portal de Cashea" : "Anulado en Cashea pero activo en Odoo")
      : null,
  };
}
