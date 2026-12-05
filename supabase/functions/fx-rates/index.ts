// fx-rates · official BCV USD→Bs rate into public.fx_rates (docs/FX.md).
// Deployed with --no-verify-jwt; every call must carry header x-kenex-cron = FX_CRON_SECRET
// (pg_cron sends it from Vault through public.fx_refresh()).
// Body (all optional): {force?: boolean, dry_run?: boolean, backfill_days?: number}
//   force          store even if the rate moves more than ±15 % against the last stored one
//   dry_run        fetch and validate only, write nothing (no incidents either)
//   backfill_days  also fill missing fecha valor dates of the last N days (max 60) from DolarApi history
import { serviceClient } from "../_shared/supa.ts";
import { addDays, fetchBcv, fetchDolarApi, fetchDolarApiHistory, type Rate, todayIn } from "./sources.ts";

const COUNTRY = "VE";
const TZ = "America/Caracas";
const MAX_JUMP = 0.15; // ±15 % against the last stored rate
const MISMATCH_WARN = 0.005; // 0.5 % between BCV and the fallback on the same fecha valor
const VALID_ON_WINDOW_DAYS = 10;

function reply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function hasCronSecret(req: Request): boolean {
  const expected = Deno.env.get("FX_CRON_SECRET") ?? "";
  const got = req.headers.get("x-kenex-cron") ?? "";
  if (!expected || got.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

async function rpc<T = any>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await serviceClient().rpc(fn, args);
  if (error) throw new Error(`rpc ${fn}: ${error.message}`);
  return data as T;
}

async function incident(kind: string, severity: "info" | "warning" | "error", detail: Record<string, unknown>) {
  try {
    await rpc("fx_incident", { p_country: COUNTRY, p_kind: kind, p_severity: severity, p_detail: detail });
  } catch (e) {
    console.error("fx incident failed:", errMsg(e));
  }
}

/** Latest stored rate with valid_on <= the given date (any source; bcv first on ties). */
async function referenceRate(validOn: string): Promise<{ rate: number; valid_on: string; source: string } | null> {
  const { data, error } = await serviceClient().from("fx_rates").select("rate,valid_on,source")
    .eq("country", COUNTRY).lte("valid_on", validOn)
    .order("valid_on", { ascending: false }).order("fetched_at", { ascending: false }).limit(5);
  if (error) throw new Error(`fx_rates: ${error.message}`);
  if (!data?.length) return null;
  const top = data.filter((r) => r.valid_on === data[0].valid_on);
  const pick = top.find((r) => r.source === "bcv") ?? top[0];
  return { rate: Number(pick.rate), valid_on: pick.valid_on, source: pick.source };
}

function checkWindow(r: Rate, today: string): void {
  if (r.valid_on < addDays(today, -VALID_ON_WINDOW_DAYS) || r.valid_on > addDays(today, VALID_ON_WINDOW_DAYS)) {
    throw new Error(`${r.source}: fecha valor fuera de rango (${r.valid_on}, hoy ${today})`);
  }
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return reply({ error: "method_not_allowed" }, 405);
  if (!hasCronSecret(req)) return reply({ error: "unauthorized" }, 401);

  let body: any = {};
  try {
    const text = await req.text();
    body = text ? JSON.parse(text) : {};
  } catch {
    return reply({ error: "invalid_json" }, 400);
  }
  const force = body.force === true;
  const dryRun = body.dry_run === true;
  const backfillDays = Math.min(Math.max(Number(body.backfill_days) || 0, 0), 60);
  const today = todayIn(TZ);
  const out: Record<string, unknown> = { country: COUNTRY, today, dry_run: dryRun };

  try {
    // 1 · primary source, then fallback
    let candidate: Rate | null = null;
    let primaryError: string | null = null;
    try {
      candidate = await fetchBcv();
      checkWindow(candidate, today);
    } catch (e) {
      primaryError = errMsg(e);
      candidate = null;
    }
    out.primary = primaryError ? { ok: false, error: primaryError } : { ok: true, ...candidate };

    let fallback: Rate | null = null;
    let fallbackError: string | null = null;
    try {
      fallback = await fetchDolarApi();
      checkWindow(fallback, today);
    } catch (e) {
      fallbackError = errMsg(e);
      fallback = null;
    }
    out.fallback = fallbackError ? { ok: false, error: fallbackError } : { ok: true, ...fallback };

    if (!candidate) {
      if (!fallback) {
        if (!dryRun) await incident("fx_fetch_failed", "error", { bcv_error: primaryError, fallback_error: fallbackError });
        return reply({ ...out, ok: false, error: "no se pudo obtener la tasa de ninguna fuente" }, 502);
      }
      candidate = fallback;
      if (!dryRun) await incident("fx_source_fallback", "warning", { bcv_error: primaryError, used: fallback });
    }

    // 2 · sanity range against the last stored rate
    const ref = await referenceRate(candidate.valid_on);
    const jump = ref ? candidate.rate / ref.rate - 1 : 0;
    out.reference = ref ? { ...ref, change_pct: Number((jump * 100).toFixed(3)) } : null;
    if (ref && Math.abs(jump) > MAX_JUMP && !force) {
      if (!dryRun) await incident("fx_out_of_range", "error", { candidate, reference: ref, change_pct: jump * 100 });
      return reply({ ...out, ok: false, error: `la tasa varía ${(jump * 100).toFixed(1)} % contra la última guardada; no se guardó (usar force tras revisar)` }, 422);
    }

    // 3 · store (idempotent)
    if (!dryRun) {
      if (candidate.source !== "bcv") {
        // keep the table clean: a fallback row is not needed when the BCV already gave that fecha valor
        const { data: bcvRow } = await serviceClient().from("fx_rates").select("id")
          .eq("country", COUNTRY).eq("source", "bcv").eq("valid_on", candidate.valid_on).maybeSingle();
        out.stored = bcvRow ? "skipped_bcv_exists" : await rpc<string>("fx_store_rate", {
          p_country: COUNTRY, p_source: candidate.source, p_rate: candidate.rate, p_valid_on: candidate.valid_on,
        });
      } else {
        out.stored = await rpc<string>("fx_store_rate", {
          p_country: COUNTRY, p_source: "bcv", p_rate: candidate.rate, p_valid_on: candidate.valid_on,
        });
        out.resolved_incidents = await rpc<number>("fx_resolve_incidents", {
          p_country: COUNTRY, p_kinds: ["fx_source_fallback", "fx_fetch_failed"],
        });
      }
    }

    // 4 · cross-check BCV vs fallback on the same fecha valor (the fallback lags one business day)
    if (fallback) {
      const { data: bcvSame } = await serviceClient().from("fx_rates").select("rate")
        .eq("country", COUNTRY).eq("source", "bcv").eq("valid_on", fallback.valid_on).maybeSingle();
      const bcvRate = candidate.source === "bcv" && candidate.valid_on === fallback.valid_on
        ? candidate.rate
        : (bcvSame ? Number(bcvSame.rate) : null);
      if (bcvRate) {
        const diff = fallback.rate / bcvRate - 1;
        out.cross_check = { valid_on: fallback.valid_on, bcv: bcvRate, fallback: fallback.rate, diff_pct: Number((diff * 100).toFixed(4)) };
        if (Math.abs(diff) > MISMATCH_WARN && !dryRun) {
          await incident("fx_source_mismatch", "warning", out.cross_check as Record<string, unknown>);
        }
      } else {
        out.cross_check = { valid_on: fallback.valid_on, note: "sin tasa BCV guardada para esa fecha valor" };
      }
    }

    // 5 · optional backfill of missing fecha valor dates
    if (backfillDays > 0 && !dryRun) {
      const since = addDays(today, -backfillDays);
      const hist = await fetchDolarApiHistory(since);
      const { data: have } = await serviceClient().from("fx_rates").select("valid_on")
        .eq("country", COUNTRY).gte("valid_on", since);
      const seen = new Set((have ?? []).map((r) => r.valid_on));
      const filled: string[] = [];
      for (const r of hist) {
        if (seen.has(r.valid_on)) continue;
        await rpc("fx_store_rate", { p_country: COUNTRY, p_source: r.source, p_rate: r.rate, p_valid_on: r.valid_on });
        filled.push(r.valid_on);
      }
      out.backfilled = filled;
    }

    out.current = await rpc("current_fx_rate", { p_country: COUNTRY });
    return reply({ ...out, ok: true, source_used: candidate.source, rate: candidate.rate, valid_on: candidate.valid_on });
  } catch (e) {
    console.error("fx-rates failed:", errMsg(e));
    if (!dryRun) await incident("fx_fetch_failed", "error", { error: errMsg(e) });
    return reply({ ...out, ok: false, error: errMsg(e) }, 500);
  }
});
