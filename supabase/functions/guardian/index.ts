// Internal (x-kenex-secret, pg_cron): the conversation vigilante's AI audit and the local copy of Cashea orders (0459).
//   {action:"audit", limit?}        → conversations with risk signals, 3 min after their last message (watchdog_audit_candidates)
//   {action:"cashea_sync", pages?}  → newest Cashea orders of each brand into cashea_orders (default 3 pages = 300 per brand)
// The mechanical checks (no answer, blocked turn, closed without answering) run in SQL: public.watchdog_sweep().
import Anthropic from "npm:@anthropic-ai/sdk@1.17.0";
import { hasInternalSecret, json } from "../_shared/http.ts";
import { rpc, serviceClient } from "../_shared/supa.ts";
import { auditConversation } from "../_shared/watchdog_audit.ts";
import { casheaConfigured, fetchCasheaPage } from "../_shared/cashea.ts";

async function audit(limit: number) {
  const settings = await serviceClient().from("settings").select("value").eq("key", "watchdog_enabled").maybeSingle();
  if (settings.data?.value === false) return { enabled: false };
  const cands = await rpc<Array<{ conversation_id: string; last_at: string; signals: string[] }>>("watchdog_audit_candidates", { p_limit: limit });
  const client = new Anthropic({ apiKey: Deno.env.get("ANTHROPIC_API_KEY"), timeout: 60_000, maxRetries: 2 });
  const db = serviceClient();
  const out: Array<{ n: number | null; estado: string; cost: number }> = [];
  for (let i = 0; i < (cands ?? []).length; i += 5) {
    const batch = cands.slice(i, i + 5);
    const res = await Promise.all(batch.map((c) => auditConversation(db, client, c.conversation_id, c.signals)));
    res.forEach((r) => out.push({ n: r.number, estado: r.result?.estado ?? `error: ${r.error}`, cost: r.costUsd }));
  }
  return { audited: out.length, revisar: out.filter((x) => x.estado === "revisar").length, cost_usd: out.reduce((a, x) => a + x.cost, 0), items: out };
}

async function casheaSync(pages: number) {
  const db = serviceClient();
  const report: Record<string, unknown> = {};
  for (const brand of ["cubitt", "casio"]) {
    if (!casheaConfigured("VE", brand)) {
      report[brand] = "sin configurar";
      continue;
    }
    let n = 0;
    try {
      for (let page = 0; page < pages; page++) {
        const { rows, fetched } = await fetchCasheaPage("VE", brand, page * 100, 100);
        if (!fetched) break;
        const { error } = await db.from("cashea_orders").upsert(rows.map((r) => ({ ...r, synced_at: new Date().toISOString() })), { onConflict: "brand,order_id" });
        if (error) throw new Error(error.message);
        n += rows.length;
        // the API sometimes sends 99 on a full page: only an empty page is the end
      }
      report[brand] = n;
    } catch (e) {
      report[brand] = `error tras ${n}: ${(e as Error).message}`;
    }
  }
  return report;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(req, { error: "method not allowed" }, 405);
  if (!hasInternalSecret(req)) return json(req, { error: "unauthorized" }, 401);
  const body = await req.json().catch(() => ({}));
  const t0 = performance.now();
  try {
    if (body.action === "audit") return json(req, { ...(await audit(Math.min(Number(body.limit ?? 15), 30))), ms: Math.round(performance.now() - t0) });
    if (body.action === "cashea_sync") return json(req, { synced: await casheaSync(Math.min(Number(body.pages ?? 3), 40)), ms: Math.round(performance.now() - t0) });
    return json(req, { error: "acción desconocida" }, 400);
  } catch (e) {
    console.error("guardian:", body.action, (e as Error).message);
    return json(req, { error: (e as Error).message.slice(0, 300) }, 500);
  }
});
