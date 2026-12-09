// «Pedido recibido» (0504). Gabriel, 9-dic-2026: every new Cashea or web-store order gets the approved template of its brand
// and its WhatsApp conversation is created (closed in Información, like the MRW notice; a reply reopens it). Only orders
// without a conversation. A: Cashea pickup/agree with store · B: Cashea shipment · C: web store · D (Odoo by an advisor): nothing.
// Runs from guardian {action:"order_received", dry_run?, limit?, test_phone?}; the cron only calls it while the switch is on.
import { rpc, serviceClient } from "./supa.ts";
import { render, sendTemplate, TPL_SELECT, type Tpl } from "./campaigns.ts";
import { ensureWaConversation } from "./wa_conversation.ts";

type Cand = {
  key: string; order_key: string; country: string; brand: string; odoo_id: number | null; odoo_name: string | null; channel: string;
  cashea_order_id: number | null; client_ref: string | null; phone_e164: string | null; customer_name: string | null;
  variant: "retiro" | "envio" | "web"; delivery_type: string | null; template_id: string; attempts: number;
};

const MODALITY = "envío"; // {{2}} of pedido_recibido_con_envio: «Recibimos tu pedido Cashea 123 con modalidad envío»

export function receivedVars(c: Pick<Cand, "variant" | "cashea_order_id">): Record<string, string> | null {
  if (c.variant === "web") return {};
  if (!c.cashea_order_id) return null;
  return c.variant === "envio" ? { "1": String(c.cashea_order_id), "2": MODALITY } : { "1": String(c.cashea_order_id) };
}

export async function runOrderReceived(opts: { dryRun?: boolean; limit?: number; budgetMs?: number; testPhone?: string } = {}) {
  const t0 = Date.now();
  const budget = opts.budgetMs ?? 70_000;
  const db = serviceClient();
  const test = opts.testPhone ? `+${opts.testPhone.replace(/\D/g, "")}` : null;
  const cands = await rpc<Cand[]>("motor_order_received_candidates", { p_limit: test ? 200 : opts.limit ?? 30, p_dry: !!opts.dryRun || !!test });
  const tpls = new Map<string, { t: Tpl; account: any; inbox: any }>();
  const out = { candidates: cands?.length ?? 0, sent: 0, skipped: 0, failed: 0, preview: [] as Record<string, unknown>[], by_variant: {} as Record<string, number> };

  const testedVariants = new Set<string>();
  for (const c0 of cands ?? []) {
    if (Date.now() - t0 > budget) break;
    // test: one real order of each variant (A, B, C) to the test phone, recorded as test:<key>
    if (test) {
      if (testedVariants.has(`${c0.brand}:${c0.variant}`) || testedVariants.size >= 3 || !receivedVars(c0)) continue;
      testedVariants.add(`${c0.brand}:${c0.variant}`);
    }
    const c = test ? { ...c0, key: `test:${c0.key}`, phone_e164: test, customer_name: "Prueba pedido recibido" } : c0;
    const vars = receivedVars(c);
    const number = c.cashea_order_id ? String(c.cashea_order_id) : (c.client_ref || c.odoo_name || "");
    out.by_variant[c.variant] = (out.by_variant[c.variant] ?? 0) + 1;
    const base = { key: c.key, kind: "order_received", country: c.country, brand: c.brand, odoo_name: c.odoo_name, phone_e164: c.phone_e164, template_id: c.template_id, order_number: number };
    if (opts.dryRun && !test) {
      out.preview.push({ pedido: c.odoo_name ?? c.client_ref, cashea: c.cashea_order_id, marca: c.brand, canal: c.channel, tipo: c.variant, telefono: c.phone_e164 ? `${c.phone_e164.slice(0, 7)}…` : null });
      continue;
    }
    if (!c.phone_e164 || (!test && !/^\+58\d{10}$/.test(c.phone_e164))) {
      await rpc("motor_order_notify_record", { p: { ...base, variables: vars ?? {}, status: "skipped", skip_reason: "sin_telefono" } });
      out.skipped++;
      continue;
    }
    if (!vars) {
      await rpc("motor_order_notify_record", { p: { ...base, variables: {}, status: "skipped", skip_reason: "sin_numero_cashea" } });
      out.skipped++;
      continue;
    }
    // 0505: reserve it (another run may be on the same order); test sends are recorded under their own key
    if (!(await rpc<boolean>("motor_order_notify_claim", { p_key: c.key, p_kind: "order_received", p_country: c.country, p_brand: c.brand }))) continue;
    try {
      let entry = tpls.get(c.template_id);
      if (!entry) {
        const { data: t } = await db.from("wa_templates").select(`${TPL_SELECT},status,header_text`).eq("id", c.template_id).single();
        if (!t || t.status !== "approved") throw new Error("La plantilla de pedido recibido no está aprobada en Meta");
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
      let conv: { contactId: string; conversationId: string } | null = null;
      let messageId: string | null = null;
      const ref = c.odoo_name || c.client_ref || (c.cashea_order_id ? String(c.cashea_order_id) : null);
      try {
        conv = await ensureWaConversation(entry.account.id, entry.inbox, waId, {
          closed: true, contactName: c.customer_name, summary: `Pedido recibido ${ref ?? ""}`.trim(), labels: c.key.startsWith("test:") ? ["test"] : [],
        });
        const body = [entry.t.header_text ? `*${render(entry.t.header_text, vars)}*` : null, render(entry.t.body_text, vars).replace(/\r\n/g, "\n")].filter(Boolean).join("\n");
        const { data: msg } = await db.from("messages").insert({
          conversation_id: conv.conversationId, country: c.country, direction: "out", author_type: "system", kind: "template", body,
          payload: { template: entry.t.name, template_id: entry.t.id, variables: vars, notice: "order_received", order: ref }, external_id: wamid, delivery_status: "sent",
        }).select("id").single();
        messageId = msg?.id ?? null;
        // Nova and the advisor see the order when the customer answers
        if (ref && !test) await rpc("motor_link_order_auto", { p_conversation_id: conv.conversationId, p_ref: ref, p_odoo_order_id: c.odoo_id, p_summary: { notice: "order_received" } }).catch(() => {});
      } catch (e) {
        console.error("order_received conversation:", c.key, (e as Error).message);
      }
      await rpc("motor_order_notify_record", { p: { ...base, variables: vars, status: "sent", wamid, contact_id: conv?.contactId ?? null, conversation_id: conv?.conversationId ?? null, message_id: messageId } });
      out.sent++;
    } catch (e) {
      const err = e as Error & { code?: number };
      const retry = [130429, 131056, 80007].includes(err.code ?? 0) && c.attempts < 5;
      await rpc("motor_order_notify_record", { p: { ...base, variables: vars, status: retry ? "pending" : "failed", error_code: err.code ?? null, error: err.message,
        next_attempt_at: retry ? new Date(Date.now() + 5 * 60_000).toISOString() : null } });
      out.failed++;
    }
  }
  return { ...out, ms: Date.now() - t0 };
}
