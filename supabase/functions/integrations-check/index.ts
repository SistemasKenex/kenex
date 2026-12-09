// Configuración → Conexiones (0476): live test of every connection of a country, for admins only.
// {country} → {checks: [{id, ok, ms, detail?, error?, data?}]}. Permission: integrations_overview with the user's JWT.
// Everything is read only: Meta (number status and webhook subscriptions), Odoo (one search_count), Shopify (shop name)
// and Cashea (one order). Tokens stay in the function secrets; nothing secret goes back to the browser.
import { json, preflight } from "../_shared/http.ts";
import { odooFromEnv } from "../_shared/odoo.ts";
import { STORES } from "../_shared/shopify.ts";
import { shopifyFor } from "../_shared/agent/ports_db.ts";
import { casheaConfigured, fetchCasheaPage } from "../_shared/cashea.ts";
import { userClient } from "../_shared/supa.ts";

const GRAPH = "https://graph.facebook.com/v23.0";
type Check = { id: string; ok: boolean; ms: number; detail?: string; error?: string; data?: Record<string, unknown> };

async function timed(id: string, fn: () => Promise<{ detail?: string; data?: Record<string, unknown> }>, timeoutMs = 15_000): Promise<Check> {
  const t0 = performance.now();
  try {
    const r = await Promise.race([fn(), new Promise<never>((_, rej) => setTimeout(() => rej(new Error("sin respuesta en 15 s")), timeoutMs))]);
    return { id, ok: true, ms: Math.round(performance.now() - t0), ...r };
  } catch (e) {
    return { id, ok: false, ms: Math.round(performance.now() - t0), error: String((e as Error).message ?? e).slice(0, 240) };
  }
}

async function graph(path: string, token: string, fields?: string) {
  const res = await fetch(`${GRAPH}/${path}${fields ? `?fields=${fields}` : ""}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(12_000) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Meta ${res.status}: ${j?.error?.message ?? "error"}`);
  return j;
}

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json(req, { error: "Método no permitido" }, 405);
  const db = userClient(req);
  if (!db) return json(req, { error: "Inicia sesión" }, 401);
  const body = await req.json().catch(() => ({}));
  const country = String(body.country ?? "VE");
  const { data: ov, error } = await db.rpc("integrations_overview", { p_country: country });
  if (error) return json(req, { error: error.code === "42501" ? "Solo los administradores ven las conexiones" : error.message }, error.code === "42501" ? 403 : 400);
  const o = ov as any;
  const jobs: Promise<Check>[] = [];

  for (const ch of o.channels ?? []) {
    if (ch.kind !== "whatsapp" || !ch.external_id) continue;
    jobs.push(timed(`wa:${ch.id}`, async () => {
      const token = Deno.env.get("META_SYSTEM_USER_TOKEN");
      if (!token) throw new Error("Falta el token de Meta en los secretos");
      const [ph, subs] = await Promise.all([
        graph(ch.external_id, token, "display_phone_number,verified_name,status,quality_rating,name_status,messaging_limit_tier,throughput,code_verification_status"),
        ch.waba_id ? graph(`${ch.waba_id}/subscribed_apps`, token) : Promise.resolve({ data: [] }),
      ]);
      const apps = (subs.data ?? []).map((x: any) => x.whatsapp_business_api_data?.name).filter(Boolean);
      return {
        detail: `${ph.verified_name ?? ""} · ${ph.status ?? ""}`,
        data: {
          verified_name: ph.verified_name ?? null, status: ph.status ?? null, quality: ph.quality_rating ?? null, name_status: ph.name_status ?? null,
          tier: ph.messaging_limit_tier ?? null, throughput: ph.throughput?.level ?? null, apps,
        },
      };
    }));
  }
  for (const cc of o.commerce ?? []) {
    if (cc.kind === "odoo") {
      jobs.push(timed(`cc:${cc.id}`, async () => {
        const odoo = odooFromEnv();
        const n = await odoo.client.searchCount("sale.order", [["warehouse_id", "=", 35], ["create_date", ">=", new Date(Date.now() - 86400_000).toISOString().slice(0, 19).replace("T", " ")]]);
        return { detail: `${n} pedidos en línea creados en las últimas 24 h`, data: { online_orders_24h: n } };
      }));
    } else if (cc.kind === "shopify") {
      const store = STORES[`${country}:${cc.brand}`];
      jobs.push(timed(`cc:${cc.id}`, async () => {
        const client = store ? shopifyFor(store) : null;
        if (!client) throw new Error("Faltan las credenciales de la tienda en los secretos");
        const d: any = await client.query(`query KenexPing { shop { name currencyCode } }`, {});
        return { detail: `${d?.shop?.name ?? "tienda"} · ${d?.shop?.currencyCode ?? ""}`, data: { shop: d?.shop?.name ?? null } };
      }));
    }
  }
  for (const brand of ["cubitt", "casio"]) {
    if (!casheaConfigured(country, brand)) continue;
    jobs.push(timed(`cashea:${brand}`, async () => {
      const r = await fetchCasheaPage(country, brand, 0, 1);
      return { detail: r.fetched ? "La API respondió con el último pedido" : "La API respondió sin pedidos", data: { fetched: r.fetched } };
    }));
  }
  return json(req, { checks: await Promise.all(jobs), at: new Date().toISOString() });
});
