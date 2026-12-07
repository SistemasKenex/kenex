// One-off / catch-up: copies Cashea orders (read only) into public.cashea_orders, newest first, until `days` back.
// deno run -A --env-file=.env.local scripts/cashea_backfill.ts [days=45]
import { casheaConfigured, fetchCasheaPage } from "../supabase/functions/_shared/cashea.ts";
import { serviceClient } from "../supabase/functions/_shared/supa.ts";

const days = Number(Deno.args[0] ?? 45);
const cutoff = Date.now() - days * 86400_000;
const db = serviceClient();
for (const brand of ["cubitt", "casio"]) {
  if (!casheaConfigured("VE", brand)) {
    console.log(brand, "sin configurar");
    continue;
  }
  let n = 0;
  for (let page = 0; ; page++) {
    let rows, fetched = 0;
    for (let attempt = 0; ; attempt++) {
      try {
        ({ rows, fetched } = await fetchCasheaPage("VE", brand, page * 100, 100));
        break;
      } catch (e) {
        if (attempt >= 3) throw e;
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
      }
    }
    if (!fetched) break;
    const { error } = await db.from("cashea_orders").upsert(rows, { onConflict: "brand,order_id" });
    if (error) throw new Error(error.message);
    n += rows.length;
    if (!rows.length) continue;
    const oldest = rows.at(-1)!.created_at;
    if (page % 20 === 0) console.log(brand, "página", page, "filas", n, "hasta", oldest);
    if (Date.parse(oldest) < cutoff) break; // the API sometimes sends 99 on a full page: only an empty page is the end
  }
  console.log(brand, "listo:", n);
}
