// Read-only check of OdooCommerce.ordersByIdentity (analytics auto-attribution, 0455): takes recent real orders, reads
// their customer's phone/email/cédula and verifies that the search by each identifier, in a window that starts 1 h
// before the order, finds that same order. Prints only order refs and pass/fail, never personal data.
//   deno run --allow-net --allow-read --allow-env scripts/odoo_attribution_check.ts .env.local [n=8]
import { OdooCommerce, OdooReadOnlyClient } from "../supabase/functions/_shared/odoo.ts";
const envText = await Deno.readTextFile(Deno.args[0] ?? ".env.local");
const env = Object.fromEntries(envText.split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "")]));
const raw = new OdooReadOnlyClient({ url: env.ODOO_URL, db: env.ODOO_DB, user: env.ODOO_USER, apiKey: env.ODOO_API_KEY, timeoutMs: 20000 });
const odoo = new OdooCommerce(raw);
const N = Number(Deno.args[1] ?? 8);
const orders = await raw.searchRead<Record<string, any>>("sale.order", [["state", "!=", "cancel"], ["client_order_ref", "=like", "SC%"]], ["name", "client_order_ref", "partner_id", "date_order"], N, "id desc");
let ok = 0, total = 0;
for (const o of orders) {
  if (!o.partner_id) continue;
  const [p] = await raw.read<Record<string, any>>("res.partner", [o.partner_id[0]], ["phone_sanitized", "email", "vat"]);
  const at = new Date(String(o.date_order).replace(" ", "T") + "Z");
  const since = new Date(at.getTime() - 3600_000).toISOString();
  const until = new Date(at.getTime() + 7 * 86400_000).toISOString();
  for (const [kind, ids] of [
    ["telefono", { phones: p.phone_sanitized ? [p.phone_sanitized] : [], emails: [], vats: [] }],
    ["correo", { phones: [], emails: p.email ? [p.email] : [], vats: [] }],
    ["cedula", { phones: [], emails: [], vats: p.vat ? [p.vat] : [] }],
  ] as const) {
    if (!ids.phones.length && !ids.emails.length && !ids.vats.length) continue;
    total++;
    const found = await odoo.ordersByIdentity(ids as any, since, until, 5);
    const hit = found.some((f) => f.id === o.id);
    if (hit) ok++;
    console.log(`${o.client_order_ref} · ${kind}: ${hit ? "OK" : "NO"} (${found.length} encontradas, matched_by=${found.find((f) => f.id === o.id)?.matchedBy ?? "-"})`);
  }
}
console.log(`\n${ok}/${total} encontradas por su propio dato`);
