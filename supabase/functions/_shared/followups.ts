// «Posponer» with automatic follow-ups (0530). guardian {action:"followups"} sends the due ones (the template and the
// interval the advisor chose) to the conversation's WhatsApp, recorded in the thread as a system template. The cron only
// calls it when something is due; replies, «Reactivar» and closing cancel the pending ones in the database.
import { rpc, serviceClient } from "./supa.ts";
import { approvedTemplateSender, sendTemplate, templateText, type TemplateSender } from "./campaigns.ts";

type Due = {
  id: string; conversation_id: string; country: string; step: number; total: number; template_id: string;
  variables: Record<string, string>; channel_account_id: string; wa_id: string | null; attempts: number;
};

const RETRY_CODES = [130429, 131056, 80007]; // Meta rate limits: try again in 5 minutes
const MAX_ATTEMPTS = 5;

export async function runFollowups(opts: { limit?: number; budgetMs?: number } = {}) {
  const t0 = Date.now();
  const db = serviceClient();
  const due = await rpc<Due[]>("motor_followups_claim", { p_limit: opts.limit ?? 30 });
  const senders = new Map<string, TemplateSender>();
  const out = { due: due?.length ?? 0, sent: 0, failed: 0, retry: 0 };
  for (const f of due ?? []) {
    if (Date.now() - t0 > (opts.budgetMs ?? 50_000)) {
      await rpc("motor_followup_record", { p_id: f.id, p_status: "pending" }); // back to the queue for the next run
      continue;
    }
    try {
      if (!f.wa_id) throw new Error("El cliente no tiene WhatsApp en este número");
      let s = senders.get(f.template_id);
      if (!s) {
        s = await approvedTemplateSender(db, f.template_id, "La plantilla de seguimiento ya no está aprobada en Meta");
        senders.set(f.template_id, s);
      }
      if (s.account.status !== "active") throw new Error("El número de WhatsApp no está activo");
      if (s.t.channel_account_id !== f.channel_account_id) throw new Error("La plantilla es de otro número de WhatsApp");
      if (s.t.category === "marketing") {
        // fail closed: a marketing follow-up only goes out once we know the customer did not opt out
        const { data: c, error: ce } = await db.from("conversations").select("contact_id").eq("id", f.conversation_id).single();
        if (ce || !c?.contact_id) throw new Error("No se pudo comprobar si el cliente se dio de baja de las promociones");
        const { data: optout, error: oe } = await db.from("consents").select("status").eq("contact_id", c.contact_id).eq("purpose", "marketing")
          .order("created_at", { ascending: false }).limit(1).maybeSingle();
        if (oe) throw new Error("No se pudo comprobar si el cliente se dio de baja de las promociones");
        if (optout?.status === "opted_out") throw new Error("El cliente se dio de baja de las promociones");
      }
      const vars = f.variables ?? {};
      const wamid = await sendTemplate(s.account, f.wa_id, s.t, vars);
      const { data: msg, error } = await db.from("messages").insert({
        conversation_id: f.conversation_id, country: f.country, direction: "out", author_type: "system", kind: "template",
        body: templateText(s.t, vars), external_id: wamid, delivery_status: "sent",
        payload: { template: s.t.name, language: s.t.language, template_id: s.t.id, variables: vars, followup: { step: f.step, of: f.total } },
      }).select("id").single();
      if (error) console.error("followup message:", f.id, error.message);
      await rpc("motor_followup_record", { p_id: f.id, p_status: "sent", p_wamid: wamid, p_message_id: msg?.id ?? null });
      out.sent++;
    } catch (e) {
      const err = e as Error & { code?: number };
      const retry = RETRY_CODES.includes(err.code ?? 0) && f.attempts < MAX_ATTEMPTS;
      await rpc("motor_followup_record", {
        p_id: f.id, p_status: retry ? "pending" : "failed", p_error: err.message,
        p_retry_at: retry ? new Date(Date.now() + 5 * 60_000).toISOString() : null,
      });
      if (retry) out.retry++;
      else out.failed++;
    }
  }
  return { ...out, ms: Date.now() - t0 };
}
