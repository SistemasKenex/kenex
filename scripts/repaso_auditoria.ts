// Repaso: AI audit (same as the vigilante's) over every real conversation with Nova, without saving alerts.
// deno run -A --env-file=.env.local scripts/repaso_auditoria.ts out.json [desde=2026-12-05]
import Anthropic from "npm:@anthropic-ai/sdk@1.17.0";
import { serviceClient } from "../supabase/functions/_shared/supa.ts";
import { auditConversation } from "../supabase/functions/_shared/watchdog_audit.ts";

const [out, since = "2026-12-05"] = Deno.args;
const db = serviceClient();
const { data: convs, error } = await db.from("conversations").select("id,number,labels").gte("created_at", since).order("number");
if (error) throw error;
const real = (convs ?? []).filter((c: any) => !(c.labels ?? []).includes("test"));
const client = new Anthropic({ apiKey: Deno.env.get("ANTHROPIC_API_KEY"), timeout: 90_000, maxRetries: 3 });
const results: any[] = [];
let cost = 0;
for (let i = 0; i < real.length; i += 5) {
  const batch = real.slice(i, i + 5);
  const res = await Promise.all(batch.map(async (c: any) => {
    const { count } = await db.from("ai_runs").select("id", { count: "exact", head: true }).eq("conversation_id", c.id);
    if (!count) return null;
    const r = await auditConversation(db, client, c.id, ["repaso"], { save: false });
    cost += r.costUsd;
    return { number: c.number, id: c.id, ...r };
  }));
  results.push(...res.filter(Boolean));
  console.log(`${Math.min(i + 5, real.length)}/${real.length} · revisar ${results.filter((r) => r.result?.estado === "revisar").length} · USD ${cost.toFixed(3)}`);
}
Deno.writeTextFileSync(out, JSON.stringify(results, null, 1));
console.log("listo", results.length, "USD", cost.toFixed(3));
