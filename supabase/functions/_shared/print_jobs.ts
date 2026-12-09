// Almacén → «Impresión» (0521, Gabriel 9-dic): orders with the IMPRESION service and what to print on each product.
// Shopify orders (SCU/SCA) carry the personalization as line-item properties (text, font, preview); Odoo-only orders,
// in the order note, the packaging instructions and the line descriptions. Read only, everywhere.
import type { OdooReadOnlyClient } from "./odoo.ts";
import { STORES } from "./shopify.ts";
import { shopifyFor } from "./agent/ports_db.ts";
import { serviceClient } from "./supa.ts";

const SHOP_QUERY = `query PrintJob($q: String!) {
  orders(first: 1, query: $q) { nodes { name note lineItems(first: 40) { nodes { name sku quantity customAttributes { key value } } } } }
}`;
const isPrint = (s: string | null | undefined) => /^impresi[oó]n$/i.test(String(s ?? "").trim()) || /item personalization/i.test(String(s ?? ""));
const strip = (s: string) => s.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/[ \t]+/g, " ").trim();

interface Item { product: string; sku: string | null; qty: number; attrs: { key: string; value: string }[]; preview: string | null }

async function fromShopify(ref: string): Promise<{ items: Item[]; note: string | null } | null> {
  const store = /^SCA/i.test(ref) ? STORES["VE:casio"] : STORES["VE:cubitt"];
  const client = store ? shopifyFor(store) : null;
  if (!client) return null;
  // deno-lint-ignore no-explicit-any
  const data: any = await client.query(SHOP_QUERY, { q: `name:${ref}` });
  const n = data?.orders?.nodes?.[0];
  if (!n) return null;
  const items: Item[] = [];
  for (const l of n.lineItems?.nodes ?? []) {
    if (isPrint(l.sku) || isPrint(l.name)) continue;
    const all = (l.customAttributes ?? []) as { key: string; value: string }[];
    const attrs = all.filter((a) => a.key && !a.key.startsWith("_") && a.value && !/^https?:\/\//.test(a.value));
    const preview = all.find((a) => /^https?:\/\/.*\.(png|jpe?g|webp|gif)(\?|$)/i.test(a.value ?? ""))?.value ?? null;
    if (!attrs.length && !preview) continue; // a product of the order that is not personalized
    items.push({ product: String(l.name), sku: l.sku ?? null, qty: Number(l.quantity ?? 1), attrs, preview });
  }
  const note = String(n.note ?? "").match(/nota del cliente:\s*([^,]*)/i)?.[1]?.trim() || null;
  return { items, note };
}

async function fromOdoo(odoo: OdooReadOnlyClient, id: number): Promise<{ items: Item[]; note: string | null }> {
  const [o] = await odoo.read<Record<string, unknown>>("sale.order", [id], ["note", "it_packaging_instructions", "order_line"]);
  const lineIds = ((o?.order_line ?? []) as number[]).slice(0, 50);
  const lines = lineIds.length ? await odoo.read<Record<string, unknown>>("sale.order.line", lineIds, ["product_id", "name", "product_uom_qty", "display_type"]) : [];
  const items: Item[] = [];
  const printDesc: string[] = [];
  for (const l of lines) {
    const prod = Array.isArray(l.product_id) ? String(l.product_id[1]) : "";
    const desc = String(l.name ?? "").trim();
    if (l.display_type) { if (desc) printDesc.push(desc); continue; }
    if (isPrint(prod)) { if (desc && !isPrint(desc)) printDesc.push(desc); continue; }
    if (/delivery/i.test(prod)) continue;
    items.push({ product: prod, sku: null, qty: Number(l.product_uom_qty ?? 1), attrs: desc && desc !== prod ? [{ key: "Descripción", value: desc }] : [], preview: null });
  }
  const note = [strip(String(o?.note || "")), String(o?.it_packaging_instructions || "").trim(), ...printDesc].filter(Boolean).join("\n") || null;
  return { items, note };
}

export async function syncPrintJobs(odoo: OdooReadOnlyClient, country = "VE", budgetMs = 60_000) {
  const t0 = Date.now();
  const db = serviceClient();
  const { data, error } = await db.rpc("print_jobs_wanted", { p_country: country, p_limit: 40 });
  if (error) throw new Error(error.message);
  const want = (data ?? []) as { odoo_id: number; brand: string | null; odoo_name: string | null; client_ref: string | null; ordered_at: string | null }[];
  const rows: Record<string, unknown>[] = [];
  const errors: string[] = [];
  for (const w of want) {
    if (Date.now() - t0 > budgetMs) break;
    try {
      const shopRef = w.client_ref && /^SC[UA]\d/i.test(w.client_ref) ? w.client_ref : null;
      const shop = shopRef ? await fromShopify(shopRef) : null;
      const r = shop && (shop.items.length || shop.note) ? { ...shop, source: "shopify" } : { ...(await fromOdoo(odoo, w.odoo_id)), source: "odoo" };
      rows.push({ odoo_id: w.odoo_id, country, brand: w.brand, order_name: w.odoo_name, client_ref: w.client_ref, ordered_at: w.ordered_at, items: r.items, note: r.note, source: r.source });
    } catch (e) {
      errors.push(`${w.odoo_name}: ${String((e as Error).message).slice(0, 120)}`);
    }
  }
  if (rows.length) {
    const { error: e2 } = await db.rpc("print_jobs_set", { p_rows: rows });
    if (e2) throw new Error(e2.message);
  }
  return { wanted: want.length, stored: rows.length, errors: errors.slice(0, 5), ms: Date.now() - t0 };
}
