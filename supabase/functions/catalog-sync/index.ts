// Full mirror of the Shopify catalogs (read only) into catalog_products / catalog_variants.
// Auth: internal secret (nightly cron) or a user JWT with admin/supervisor role in the connection's country.
// Body: {connection_id} | {all: true}.
import { hasInternalSecret, json, preflight } from "../_shared/http.ts";
import { itemToRow } from "../_shared/catalog_db.ts";
import { fetchCatalog, ShopifyReadOnlyClient, shopifyCredentialsFromEnv, STORES } from "../_shared/shopify.ts";
import { rpc, serviceClient, userClient } from "../_shared/supa.ts";

async function allowedCountries(req: Request): Promise<Set<string> | "all" | null> {
  if (hasInternalSecret(req)) return "all";
  const uc = userClient(req);
  if (!uc) return null;
  const { data: auth } = await uc.auth.getUser();
  if (!auth?.user) return null;
  const svc = serviceClient();
  const { data: prof } = await svc.from("profiles").select("is_platform_admin").eq("id", auth.user.id).maybeSingle();
  if (prof?.is_platform_admin) return "all";
  const { data: ms } = await svc.from("memberships").select("country,role").eq("user_id", auth.user.id).eq("active", true).in("role", ["admin", "supervisor"]);
  if (ms?.some((m) => m.country === null && m.role === "admin")) return "all";
  return new Set((ms ?? []).map((m) => m.country).filter(Boolean));
}

async function syncConnection(conn: any) {
  const store = STORES[`${conn.country}:${conn.brand}`];
  if (!store) throw new Error(`sin configuración de tienda para ${conn.country}:${conn.brand}`);
  const client = new ShopifyReadOnlyClient(shopifyCredentialsFromEnv(conn.secret_prefix ?? store.envPrefix));
  const seen: string[] = [];
  let pending: any[] = [];
  const flush = async () => {
    if (!pending.length) return;
    const batch = pending;
    pending = [];
    await rpc("motor_catalog_upsert", { p_connection_id: conn.id, p_items: batch });
  };
  const t0 = performance.now();
  // onPage keeps memory low: rows are written page by page
  const writes: Promise<void>[] = [];
  await fetchCatalog(client, store, {
    onPage: (items) => {
      for (const it of items) {
        seen.push(it.productGid);
        pending.push(itemToRow(it));
      }
      if (pending.length >= 50) writes.push(flush());
    },
  });
  await Promise.all(writes);
  await flush();
  const fin = await rpc<any>("motor_catalog_finish", { p_connection_id: conn.id, p_seen: seen });
  return { connection_id: conn.id, brand: conn.brand, country: conn.country, fetched: seen.length, shopify_calls: client.calls, ms: Math.round(performance.now() - t0), ...fin };
}

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json(req, { error: "Método no permitido" }, 405);
  const scope = await allowedCountries(req);
  if (!scope) return json(req, { error: "No autorizado" }, 401);
  const body = await req.json().catch(() => ({}));
  const svc = serviceClient();
  let q = svc.from("commerce_connections").select("id,country,brand,secret_prefix,status").eq("kind", "shopify").eq("status", "active");
  if (body.connection_id) q = q.eq("id", body.connection_id);
  const { data: conns, error } = await q;
  if (error) return json(req, { error: error.message }, 500);
  const targets = (conns ?? []).filter((c) => scope === "all" || scope.has(c.country));
  if (!targets.length) return json(req, { error: "Conexión no encontrada o sin permiso" }, 404);
  const results = [];
  for (const c of targets) {
    try {
      results.push(await syncConnection(c));
    } catch (e) {
      results.push({ connection_id: c.id, brand: c.brand, error: String((e as Error).message).slice(0, 300) });
    }
  }
  const failed = results.some((r: any) => r.error);
  return json(req, { results }, failed ? 207 : 200);
});
