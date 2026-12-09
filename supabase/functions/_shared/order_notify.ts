// Shipping notice with the MRW guide (0492). Gabriel, 9-dic-2026: when an order ships by MRW, send the approved template of its
// brand with the MRW tracking number read from the label photo (not Cashea's CS- code), and leave the conversation in the
// Información funnel already closed; a reply reopens it (meta.ts → motor_notice_conversation).
// Runs from guardian {action:"order_notify", dry_run?, limit?}; the cron only calls it while the switch is on.
import { DispatchLabels } from "./dispatch_label.ts";
import type { OdooCommerce } from "./odoo.ts";
import { rpc, serviceClient } from "./supa.ts";
import { render, sendTemplate, TPL_SELECT, type Tpl } from "./campaigns.ts";

type Cand = {
  key: string; country: string; brand: string; odoo_id: number | null; odoo_name: string | null; channel: string | null;
  cashea_order_id: number | null; client_ref: string | null; dispatch_id: number; label_at: string; phone_e164: string | null;
  customer_name: string | null; agency: string | null; tracking_code: string | null; template_id: string; attempts: number; first_try_at: string | null;
};

const MRW_NUMBER = /^\d{8,20}$/;
const RETRY_MIN = 20;
const GIVE_UP_H = 48;

/** What the customer knows the order by: Cashea number for Cashea orders, SCU/SCA for the online store, S… otherwise. */
export function orderNumber(c: Pick<Cand, "channel" | "cashea_order_id" | "client_ref" | "odoo_name">): string {
  if ((c.channel ?? "").startsWith("cashea") && c.cashea_order_id) return String(c.cashea_order_id);
  return c.client_ref || c.odoo_name || "";
}

/** MRW number: the one read from the label photo; the Odoo «Guía» field only when it is an MRW number (never CS-…). */
export function guideNumber(ocr: string | null, trackingCode: string | null): string | null {
  const t = String(trackingCode ?? "").replace(/\s/g, "");
  const odooMrw = MRW_NUMBER.test(t) ? t : null;
  if (ocr && MRW_NUMBER.test(ocr)) return !odooMrw || odooMrw === ocr ? ocr : null; // photo and Odoo disagree: hold it
  return odooMrw;
}

async function ensureConversation(c: Cand, accountId: string, inbox: { id: string; country: string; brand: string }, waId: string) {
  const db = serviceClient();
  let contactId: string;
  const { data: ident } = await db.from("contact_identities").select("contact_id").eq("channel_account_id", accountId).eq("external_id", waId).maybeSingle();
  if (ident) contactId = ident.contact_id;
  else {
    const { data: same } = await db.from("contacts").select("id").eq("country", inbox.country).eq("phone_e164", c.phone_e164).is("merged_into", null)
      .order("created_at", { ascending: true }).limit(1).maybeSingle();
    if (same) contactId = same.id;
    else {
      const { data: ct, error } = await db.from("contacts").insert({ country: inbox.country, name: c.customer_name, phone_e164: c.phone_e164, attrs: { source: "order_notice" } })
        .select("id").single();
      if (error) throw new Error(`contact: ${error.message}`);
      contactId = ct.id;
    }
    const { error: e2 } = await db.from("contact_identities").insert({ contact_id: contactId, channel_account_id: accountId, external_id: waId, verified_level: 1 });
    if (e2 && !/duplicate/.test(e2.message)) throw new Error(`identity: ${e2.message}`);
  }
  // an open conversation of the customer: the notice goes there and it stays as it is
  const { data: open } = await db.from("conversations").select("id").eq("contact_id", contactId).eq("inbox_id", inbox.id).neq("status", "resolved")
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (open) return { contactId, conversationId: open.id as string, created: false };
  const { data: stage } = await db.from("pipeline_stages").select("id, pipeline:pipelines!inner(country,vertical)").eq("key", "answered")
    .eq("pipeline.country", inbox.country).eq("pipeline.vertical", "info").limit(1).maybeSingle();
  const now = new Date().toISOString();
  const { data: conv, error } = await db.from("conversations").insert({
    country: inbox.country, brand: inbox.brand, inbox_id: inbox.id, contact_id: contactId, channel_kind: "whatsapp", handled_by: "ai",
    vertical: "info", stage_id: stage?.id ?? null, stage_entered_at: now, stage_actor: "rule", status: "resolved", resolved_at: now,
    summary: `Aviso de envío por MRW del pedido ${c.odoo_name ?? ""}`.trim(), labels: c.key.startsWith("test:") ? ["test"] : [],
  }).select("id").single();
  if (error) throw new Error(`conversation: ${error.message}`);
  return { contactId, conversationId: conv.id as string, created: true };
}

export async function runOrderNotify(odoo: OdooCommerce, opts: { dryRun?: boolean; limit?: number; budgetMs?: number; testPhone?: string } = {}) {
  const t0 = Date.now();
  const budget = opts.budgetMs ?? 70_000;
  const db = serviceClient();
  const test = opts.testPhone ? `+${opts.testPhone.replace(/\D/g, "")}` : null;
  const cands = await rpc<Cand[]>("motor_order_notify_candidates", { p_limit: test ? 1 : opts.limit ?? 30, p_dry: !!opts.dryRun || !!test });
  const labels = new DispatchLabels(odoo, "VE");
  const tpls = new Map<string, { t: Tpl; account: any; inbox: any }>();
  const out = { candidates: cands?.length ?? 0, sent: 0, waiting: 0, skipped: 0, failed: 0, preview: [] as Record<string, unknown>[] };

  for (const c0 of cands ?? []) {
    if (Date.now() - t0 > budget) break;
    // test: a real order's notice to the test phone, recorded as test:<key> (the reply-reopens path works the same)
    const c = test ? { ...c0, key: `test:${c0.key}`, phone_e164: test, customer_name: "Prueba aviso MRW" } : c0;
    const base = { key: c.key, country: c.country, brand: c.brand, odoo_name: c.odoo_name, dispatch_id: c.dispatch_id, phone_e164: c.phone_e164, template_id: c.template_id };
    let ocr: string | null = null;
    try {
      ocr = await labels.trackingNumber({ id: c.dispatch_id, labelAtUtc: c.label_at });
    } catch (e) {
      console.error("order_notify label:", c.key, (e as Error).message);
    }
    const guide = guideNumber(ocr, c.tracking_code);
    const number = orderNumber(c);
    const vars = { "1": number, "2": "MRW", "3": guide ?? "" };
    if (opts.dryRun && !test) {
      out.preview.push({ pedido: c.odoo_name, marca: c.brand, agencia: c.agency, orden: number, guia_foto: ocr, guia_odoo: c.tracking_code, guia: guide, telefono: c.phone_e164 ? `${c.phone_e164.slice(0, 7)}…` : null });
      continue;
    }
    if (!c.phone_e164 || (!test && !/^\+58\d{10}$/.test(c.phone_e164))) {
      await rpc("motor_order_notify_record", { p: { ...base, variables: vars, status: "skipped", skip_reason: "sin_telefono", order_number: number } });
      out.skipped++;
      continue;
    }
    if (!guide || !number) {
      const firstTry = c.first_try_at ? Date.parse(c.first_try_at) : Date.now();
      const giveUp = Date.now() - firstTry > GIVE_UP_H * 3600_000;
      await rpc("motor_order_notify_record", { p: {
        ...base, variables: vars, order_number: number, status: giveUp ? "skipped" : "pending", skip_reason: giveUp ? (guide ? "sin_numero_de_orden" : "sin_guia_mrw") : null,
        next_attempt_at: giveUp ? null : new Date(Date.now() + RETRY_MIN * 60_000).toISOString(),
      } });
      giveUp ? out.skipped++ : out.waiting++;
      continue;
    }
    try {
      let entry = tpls.get(c.template_id);
      if (!entry) {
        const { data: t } = await db.from("wa_templates").select(`${TPL_SELECT},status,header_text`).eq("id", c.template_id).single();
        if (!t || t.status !== "approved") throw new Error("La plantilla del aviso no está aprobada en Meta");
        const [{ data: account }, { data: inbox }] = await Promise.all([
          db.from("channel_accounts").select("id,external_id,token_secret_name,status").eq("id", t.channel_account_id).single(),
          db.from("inboxes").select("id,country,brand").eq("channel_account_id", t.channel_account_id).eq("active", true).limit(1).single(),
        ]);
        entry = { t: t as Tpl, account, inbox };
        tpls.set(c.template_id, entry);
      }
      if (entry.account.status !== "active") throw new Error("El número de WhatsApp no está activo");
      const waId = c.phone_e164.replace(/\D/g, "");
      const wamid = await sendTemplate(entry.account, waId, entry.t, vars);
      // conversation and message after the send (a failed send leaves nothing behind)
      let conv: { contactId: string; conversationId: string } | null = null;
      let messageId: string | null = null;
      try {
        conv = await ensureConversation(c, entry.account.id, entry.inbox, waId);
        const body = [entry.t.header_text ? `*${render(entry.t.header_text, vars)}*` : null, render(entry.t.body_text, vars).replace(/\r\n/g, "\n")].filter(Boolean).join("\n");
        const { data: msg } = await db.from("messages").insert({
          conversation_id: conv.conversationId, country: c.country, direction: "out", author_type: "system", kind: "template", body,
          payload: { template: entry.t.name, template_id: entry.t.id, variables: vars, notice: "shipped_mrw", order: c.odoo_name }, external_id: wamid, delivery_status: "sent",
        }).select("id").single();
        messageId = msg?.id ?? null;
        if (c.odoo_name) await rpc("motor_link_order_auto", { p_conversation_id: conv.conversationId, p_ref: c.odoo_name, p_odoo_order_id: c.odoo_id, p_summary: { notice: "shipped_mrw" } }).catch(() => {});
      } catch (e) {
        console.error("order_notify conversation:", c.key, (e as Error).message);
      }
      await rpc("motor_order_notify_record", { p: {
        ...base, variables: vars, order_number: number, status: "sent", wamid, contact_id: conv?.contactId ?? null, conversation_id: conv?.conversationId ?? null, message_id: messageId,
      } });
      out.sent++;
    } catch (e) {
      const err = e as Error & { code?: number };
      // throughput limits: try again later; anything else is final (never two notices for one order)
      const retry = [130429, 131056, 80007].includes(err.code ?? 0) && c.attempts < 5;
      await rpc("motor_order_notify_record", { p: {
        ...base, variables: vars, order_number: number, status: retry ? "pending" : "failed", error_code: err.code ?? null, error: err.message,
        next_attempt_at: retry ? new Date(Date.now() + 5 * 60_000).toISOString() : null,
      } });
      out.failed++;
    }
  }
  return { ...out, ms: Date.now() - t0 };
}
