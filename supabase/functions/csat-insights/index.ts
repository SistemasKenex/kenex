// AI analysis of the satisfaction-survey comments (Gabriel, 6-dic-2026: «darle análisis a lo que escribieron»).
// POST { country, brand, days } with the user's JWT. Deployed WITH JWT verification.
// The comments are read with the caller's own client (RPC csat_responses, security invoker), so RLS decides: only admin
// and supervisor of the country (with their brand scope) get rows. The result is cached in csat_insights.
// Privacy: the model only sees score, channel, closing type and the comment text (no names, phones or emails).
import Anthropic from "npm:@anthropic-ai/sdk@1.17.0";
import { json, preflight } from "../_shared/http.ts";
import { rpc, serviceClient, userClient } from "../_shared/supa.ts";
import { callCostUsd } from "../_shared/agent/pricing.ts";

const MODEL = "claude-haiku-5-5";
const MIN_COMMENTS = 3;

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["resumen", "temas", "elogios", "mejoras", "alertas"],
  properties: {
    resumen: { type: "string", description: "2 a 4 frases: qué dicen los clientes en conjunto." },
    temas: {
      type: "array",
      description: "Temas que se repiten, de más a menos mencionado (máximo 8).",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["tema", "tipo", "menciones", "ejemplo"],
        properties: {
          tema: { type: "string" },
          tipo: { type: "string", enum: ["elogio", "queja", "sugerencia", "mixto"] },
          menciones: { type: "integer" },
          ejemplo: { type: "string", description: "Cita textual corta de un comentario." },
        },
      },
    },
    elogios: { type: "array", items: { type: "string" }, description: "Qué valoran (máximo 5)." },
    mejoras: { type: "array", items: { type: "string" }, description: "Qué hay que mejorar, accionable (máximo 5)." },
    alertas: { type: "array", items: { type: "string" }, description: "Casos graves que piden acción ya (vacío si no hay)." },
  },
};

const CLOSE_LABEL: Record<string, string> = { won: "venta ganada", lost: "venta perdida", closed: "caso cerrado", resolved: "resuelta" };

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json(req, { error: "Método no permitido" }, 405);
  const db = userClient(req);
  if (!db) return json(req, { error: "Inicia sesión" }, 401);
  const { data: auth } = await db.auth.getUser();
  if (!auth?.user) return json(req, { error: "Sesión inválida o vencida: vuelve a iniciar sesión." }, 401);
  const body = await req.json().catch(() => ({}));
  const country = String(body.country ?? "");
  if (!/^[A-Z]{2}$/.test(country)) return json(req, { error: "País inválido." }, 400);
  const brand = body.brand === "cubitt" || body.brand === "casio" ? body.brand : "all";
  const days = body.days === null || body.days === undefined ? null : Math.max(1, Math.min(365, Number(body.days) || 30));

  try {
    const { data: rows, error } = await db.rpc("csat_responses", { p_country: country, p_brand: brand, p_days: days, p_include_test: false });
    if (error) throw new Error(error.message);
    const withComment = (rows ?? []).filter((r: any) => r.comment && String(r.comment).trim());
    if (withComment.length < MIN_COMMENTS) {
      return json(req, { error: `Hacen falta al menos ${MIN_COMMENTS} comentarios en el periodo para analizarlos (hay ${withComment.length}).` }, 422);
    }
    // a few analyses per hour per person are plenty; this guards the bill
    if (!(await rpc<boolean>("motor_rate_hit", { p_key: `csat-ai:${auth.user.id}`, p_window_s: 3600, p_max: 10 }))) {
      return json(req, { error: "Ya pediste varios análisis en la última hora. Intenta más tarde." }, 429);
    }

    const lines = withComment.slice(0, 400).map((r: any, i: number) =>
      `${i + 1}. [${r.score}/10 · ${r.channel_kind} · ${CLOSE_LABEL[r.close_kind] ?? r.close_kind}] ${String(r.comment).replace(/\s+/g, " ").slice(0, 600)}`
    );
    const total = (rows ?? []).length;
    const client = new Anthropic({ apiKey: Deno.env.get("ANTHROPIC_API_KEY"), timeout: 60_000, maxRetries: 2 });
    const resp: any = await client.messages.create({
      model: MODEL,
      max_tokens: 4000,
      system:
        "Analizas comentarios de una encuesta de satisfacción (pregunta: «¿qué tan probable es que nos recomiendes?», de 0 a 10) " +
        "de clientes de una tienda de relojes inteligentes y accesorios en Venezuela, atendidos por chat (asistente virtual Nova y asesores). " +
        "Escribe en español neutro, claro y concreto, sin adornos. Basa todo en los comentarios: no inventes temas ni cifras; " +
        "«menciones» es cuántos comentarios tocan el tema. Las citas deben ser textuales. No nombres personas. " +
        "Puntaje: 9-10 promotores, 7-8 pasivos, 0-6 detractores.",
      messages: [{
        role: "user",
        content: `Respuestas en el periodo: ${total}; con comentario: ${withComment.length}.\n\nComentarios:\n${lines.join("\n")}`,
      }],
      thinking: { type: "adaptive" },
      output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
    } as any);
    const text = (resp.content ?? []).find((b: any) => b.type === "text")?.text ?? "";
    let result: any;
    try {
      result = JSON.parse(text);
    } catch {
      throw new Error("El análisis no vino en el formato esperado. Intenta de nuevo.");
    }
    const cost = callCostUsd(MODEL, resp.usage);
    const { data: saved, error: se } = await serviceClient().from("csat_insights").insert({
      country, brand, days, n_comments: withComment.length, result, model: MODEL, cost_usd: cost, created_by: auth.user.id,
    }).select("id, created_at").single();
    if (se) console.error("csat_insights insert failed:", se.message);
    return json(req, { id: saved?.id ?? null, created_at: saved?.created_at ?? new Date().toISOString(), n_comments: withComment.length, result, cost_usd: cost });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("csat-insights:", msg);
    return json(req, { error: `No se pudo analizar: ${msg}` }, 500);
  }
});
