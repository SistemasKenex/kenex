// Internal (x-kenex-secret, pg_cron): the conversation vigilante's AI audit and the local copy of Cashea orders (0459).
//   {action:"order_notify", dry_run?, limit?} → shipping notice with the MRW guide (0492; cron only while the switch is on)
//   {action:"order_received", dry_run?, limit?, test_phone?} → «pedido recibido» template for new orders without conversation (0504)
//   {action:"campaigns", budget_ms?} → campaign runner (0488): sends queued recipients of campaigns that are sending
//   {action:"templates_sync", country?} → WhatsApp templates of every number from Meta into wa_templates
//   {action:"audit", limit?}        → conversations with risk signals, 3 min after their last message (watchdog_audit_candidates)
//   {action:"cashea_sync", pages?, days?, budget_ms?} → newest Cashea orders of each brand into cashea_orders (default 3 pages = 300
//                                     per brand); with days, every order of the last `days` days (hourly deep job: 15)
//   {action:"cashea_map", limit?}  → Odoo refs (S…) of recent conversations → their Cashea order number into order_cashea_map
//                                     (0467, Etapas cards). Odoo read only.
//   {action:"orders_sync", budget_ms?} → order queue (0473): online orders and dispatches of Odoo changed since the cursor,
//                                     plus Cashea online orders not yet in Odoo. Odoo read only.
// The mechanical checks (no answer, blocked turn, closed without answering) run in SQL: public.watchdog_sweep().
import { asyncIfAsked } from "../_shared/async_call.ts";
import Anthropic from "npm:@anthropic-ai/sdk@1.17.0";
import { runCampaigns, syncTemplates } from "../_shared/campaigns.ts";
import { runOrderNotify } from "../_shared/order_notify.ts";
import { runOrderReceived } from "../_shared/order_received.ts";
import { runFollowups } from "../_shared/followups.ts";
import { backfillWhatsAppMedia } from "../_shared/meta.ts";
import { runWarehouseOdoo, seedWarehouseSnapshots } from "../_shared/warehouse.ts";
import { hasInternalSecret, json } from "../_shared/http.ts";
import { rpc, serviceClient } from "../_shared/supa.ts";
import { auditConversation } from "../_shared/watchdog_audit.ts";
import { casheaConfigured, fetchCasheaPage } from "../_shared/cashea.ts";
import { odooFromEnv } from "../_shared/odoo.ts";
import { backfillOrderLines, syncOrderQueue, syncProductStock } from "../_shared/orders_sync.ts";
import { syncPrintJobs } from "../_shared/print_jobs.ts";

async function casheaMap(limit: number) {
  const db = serviceClient();
  const { data, error } = await db.rpc("cashea_map_pending", { p_limit: limit });
  if (error) throw new Error(error.message);
  const refs = (data ?? []) as string[];
  if (!refs.length) return { pending: 0 };
  const found = await odooFromEnv().casheaRefsByNames(refs);
  const by = new Map(found.map((r) => [r.name, r]));
  const now = new Date().toISOString();
  const rows = refs.map((ref) => {
    const r = by.get(ref);
    return { ref, cashea_order_id: r?.casheaRef ?? null, odoo_state: r?.state ?? null, checked_at: now };
  });
  const { error: e2 } = await db.from("order_cashea_map").upsert(rows, { onConflict: "ref" });
  if (e2) throw new Error(e2.message);
  return { pending: refs.length, cashea: rows.filter((r) => r.cashea_order_id).length, not_found: refs.length - found.length };
}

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

/**
 * Newest Cashea orders of each brand into cashea_orders. `pages` fresh pages (100 each, ~0,5 s per page); with `days`,
 * it keeps paging back until orders older than that many days, so the whole window is refreshed, not only the newest
 * 2.500 (7-dic: with the Black Friday volume the hourly 25 pages only reached ~2 days back and Cubitt orders from
 * 27-nov to 4-dic stayed 8 h stale). 15 days of Cubitt ≈ 290 pages ≈ 3 min, more than one call can last (the gateway
 * cuts at 150 s): each run is bounded by `budgetMs` and the next one resumes at its offset (settings.cashea_sync_cursor,
 * saved every 10 pages so a cut run does not lose its progress).
 */
async function casheaSync(pages: number, days = 0, budgetMs = 110_000) {
  const db = serviceClient();
  const report: Record<string, unknown> = {};
  const t0 = Date.now();
  const cutoff = days > 0 ? Date.now() - days * 86_400_000 : null;
  const cur = cutoff ? ((await db.from("settings").select("value").eq("key", "cashea_sync_cursor").maybeSingle()).data?.value ?? {}) as Record<string, number> : {};
  const next: Record<string, number> = { ...cur };
  const saveCursor = () => db.from("settings").upsert({ key: "cashea_sync_cursor", value: next, updated_at: new Date().toISOString() });
  const brands = ["cubitt", "casio"];
  for (const [i, brand] of brands.entries()) {
    if (!casheaConfigured("VE", brand)) {
      report[brand] = "sin configurar";
      continue;
    }
    // each brand gets until its share of the budget (Casio needs far fewer pages than Cubitt)
    const deadline = t0 + budgetMs * (i === 0 ? 0.8 : 1);
    let n = 0;
    const upsert = async (rows: Awaited<ReturnType<typeof fetchCasheaPage>>["rows"]) => {
      const { error } = await db.from("cashea_orders").upsert(rows.map((r) => ({ ...r, synced_at: new Date().toISOString() })), { onConflict: "brand,order_id" });
      if (error) throw new Error(error.message);
      n += rows.length;
    };
    try {
      let page = 0;
      for (; page < pages; page++) {
        const { rows, fetched } = await fetchCasheaPage("VE", brand, page * 100, 100);
        if (!fetched) break;
        await upsert(rows);
        // the API sometimes sends 99 on a full page: only an empty page is the end
      }
      if (cutoff) {
        let offset = Math.max(page * 100, Number(cur[brand] ?? 0));
        let done = false;
        while (Date.now() < deadline) {
          const { rows, fetched } = await fetchCasheaPage("VE", brand, offset, 100);
          if (!fetched) {
            done = true;
            break;
          }
          await upsert(rows);
          offset += 100;
          if ((offset / 100) % 10 === 0) {
            next[brand] = offset;
            await saveCursor();
          }
          if (rows.length && rows.every((r) => Date.parse(r.created_at) < cutoff)) {
            done = true;
            break;
          }
        }
        next[brand] = done ? 0 : offset;
        report[`${brand}_hasta`] = done ? "completo" : `offset ${offset}`;
      }
      report[brand] = n;
    } catch (e) {
      report[brand] = `error tras ${n}: ${(e as Error).message}`;
    }
  }
  if (cutoff) await saveCursor();
  return report;
}

// 0526: calls from the database answer at once and run in the background (see _shared/async_call.ts)
const serve = (h: (req: Request) => Promise<Response>) =>
  Deno.serve(async (req) => (await asyncIfAsked(req, h, (b) => `guardian:${String(b.action ?? "")}`, 400)) ?? h(req));

serve(async (req) => {
  if (req.method !== "POST") return json(req, { error: "method not allowed" }, 405);
  if (!hasInternalSecret(req)) return json(req, { error: "unauthorized" }, 401);
  const body = await req.json().catch(() => ({}));
  const t0 = performance.now();
  try {
    if (body.action === "audit") return json(req, { ...(await audit(Math.min(Number(body.limit ?? 15), 30))), ms: Math.round(performance.now() - t0) });
    if (body.action === "cashea_map") return json(req, { ...(await casheaMap(Math.min(Number(body.limit ?? 40), 50))), ms: Math.round(performance.now() - t0) });
    if (body.action === "cashea_sync") {
      const days = Math.min(Math.max(Number(body.days ?? 0), 0), 30);
      const budget = Math.min(Math.max(Number(body.budget_ms ?? 110_000), 10_000), 120_000);
      return json(req, { synced: await casheaSync(Math.min(Number(body.pages ?? 3), 40), days, budget), ms: Math.round(performance.now() - t0) });
    }
    if (body.action === "order_notify") {
      return json(req, await runOrderNotify(odooFromEnv(), { dryRun: !!body.dry_run, limit: Math.min(Math.max(Number(body.limit ?? 30), 1), 200), budgetMs: Math.min(Number(body.budget_ms ?? 70_000), 110_000), testPhone: typeof body.test_phone === "string" ? body.test_phone : undefined }));
    }
    if (body.action === "order_received") {
      return json(req, await runOrderReceived({ dryRun: !!body.dry_run, limit: Math.min(Math.max(Number(body.limit ?? 30), 1), 200), budgetMs: Math.min(Number(body.budget_ms ?? 70_000), 110_000), testPhone: typeof body.test_phone === "string" ? body.test_phone : undefined }));
    }
    if (body.action === "followups") return json(req, await runFollowups({ limit: Math.min(Math.max(Number(body.limit ?? 30), 1), 100) }));
    if (body.action === "warehouse_odoo") {
      return json(req, await runWarehouseOdoo(odooFromEnv().client, { dryRun: !!body.dry_run, budgetMs: Math.min(Number(body.budget_ms ?? 60_000), 100_000) }));
    }
    if (body.action === "print_jobs") return json(req, await syncPrintJobs(odooFromEnv().client, "VE", Math.min(Number(body.budget_ms ?? 60_000), 100_000)));
    if (body.action === "product_stock") return json(req, await syncProductStock(odooFromEnv().client, "VE"));
    if (body.action === "order_lines_backfill") {
      return json(req, await backfillOrderLines(odooFromEnv().client, "VE", Math.min(Number(body.budget_ms ?? 60_000), 100_000)));
    }
    if (body.action === "warehouse_seed") {
      return json(req, await seedWarehouseSnapshots(odooFromEnv().client, {
        model: body.model === "logistics.dispatch" ? "logistics.dispatch" : "sale.order", days: Math.min(Math.max(Number(body.days ?? 15), 1), 30),
        after: Number(body.after ?? 0), budgetMs: Math.min(Number(body.budget_ms ?? 90_000), 110_000),
      }));
    }
    if (body.action === "media_backfill") {
      return json(req, await backfillWhatsAppMedia(Math.min(Math.max(Number(body.days ?? 25), 1), 30), Math.min(Math.max(Number(body.limit ?? 40), 1), 100),
        Array.isArray(body.message_ids) ? body.message_ids.map(String).slice(0, 100) : []));
    }
    if (body.action === "campaigns") return json(req, { ...(await runCampaigns(Math.min(Math.max(Number(body.budget_ms ?? 50_000), 5_000), 60_000))), ms: Math.round(performance.now() - t0) });
    if (body.action === "templates_sync") return json(req, { synced: await syncTemplates(body.country ?? null), ms: Math.round(performance.now() - t0) });
    if (body.action === "orders_sync") {
      const budget = Math.min(Math.max(Number(body.budget_ms ?? 45_000), 10_000), 100_000);
      return json(req, await syncOrderQueue(odooFromEnv().client, "VE", budget));
    }
    return json(req, { error: "acción desconocida" }, 400);
  } catch (e) {
    console.error("guardian:", body.action, (e as Error).message);
    if (body.action === "orders_sync") {
      await serviceClient().from("order_queue_meta").update({ last_error: (e as Error).message.slice(0, 300) }).eq("country", "VE").then(() => null, () => null);
    }
    return json(req, { error: (e as Error).message.slice(0, 300) }, 500);
  }
});
