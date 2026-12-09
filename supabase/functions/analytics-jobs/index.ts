// Analítica, trabajos de fondo y de IA (Gabriel, 6-dic-2026; migración 0455). Deployed WITH JWT verification.
// POST { action, ... }:
//   attribution  (cron, x-kenex-secret): conversations that got a purchase link or a pago_asistido handoff in the last
//                8 days → Odoo orders of that customer (phone, email or cédula given in the chat) placed between the link
//                and 7 days after → conversation_orders with source 'auto' and summary.matched_by. Odoo read only.
//                Nova never sees these (turn.ts only loads source 'manual').
//   digest       (cron: every active country, last Monday–Sunday; or an admin/supervisor with the JWT: { country,
//                from?, to? }, default the last 7 days) → numbers (app.analytics_build) + AI narrative (Haiku 5.5) →
//                analytics_digests, and email to settings.analytics_digest_recipients[country] when Resend can send.
//   gaps         (admin/supervisor with the JWT: { country, brand, from, to }) → admin_kb_gaps with the caller's
//                client (role and brand checks in the RPC) → AI grouping into topics for the knowledge base →
//                kb_gap_insights.
import { asyncIfAsked } from "../_shared/async_call.ts";
import Anthropic from "npm:@anthropic-ai/sdk@1.17.0";
import { hasInternalSecret, json, preflight } from "../_shared/http.ts";
import { rpc, serviceClient, userClient } from "../_shared/supa.ts";
import { callCostUsd } from "../_shared/agent/pricing.ts";
import { odooFromEnv, type OrderRecord } from "../_shared/odoo.ts";
import { sendEmail } from "../_shared/email/resend.ts";

const MODEL = "claude-haiku-5-5";
const ATTRIBUTION_WINDOW_DAYS = 7;
const MAX_CANDIDATES = 80;

// 0526: calls from the database answer at once and run in the background (see _shared/async_call.ts)
const serve = (h: (req: Request) => Promise<Response>) =>
  Deno.serve(async (req) => (await asyncIfAsked(req, h, (b) => `analytics:${String(b.action ?? b.job ?? "")}`, 400)) ?? h(req));

serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json(req, { error: "Método no permitido" }, 405);
  const body = await req.json().catch(() => ({} as Record<string, unknown>));
  const internal = hasInternalSecret(req);
  try {
    if (body.action === "attribution") {
      if (!internal) return json(req, { error: "Solo el sistema corre la detección de pedidos." }, 403);
      return json(req, await attribution());
    }
    if (body.action === "digest") {
      if (internal) return json(req, await digestCron());
      return await digestManual(req, body);
    }
    if (body.action === "gaps") return await gaps(req, body);
    return json(req, { error: "Acción desconocida" }, 400);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("analytics-jobs:", body.action, msg);
    return json(req, { error: msg.slice(0, 300) }, 500);
  }
});

// ───────────────────────── attribution ─────────────────────────
interface Candidate {
  conversation_id: string;
  at: string;
  country: string;
  brand: string | null;
  phone: string | null;
  email: string | null;
  doc: string | null;
  given: { email?: string | null; phone?: string | null }[];
  auto_refs: string[];
  asked_refs: string[]; // orders the customer asked about (source 'consulta', 0456)
}

async function attribution() {
  const cands = await rpc<Candidate[]>("motor_attribution_candidates", { p_days: ATTRIBUTION_WINDOW_DAYS + 1 });
  // Odoo is connected for Venezuela only
  const ve = cands.filter((c) => c.country === "VE").slice(0, MAX_CANDIDATES);
  const odoo = odooFromEnv();
  let checked = 0, linked = 0, noIdentity = 0;
  const tzDay = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Caracas", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
  const link = async (c: Candidate, o: OrderRecord, matchedBy: string) =>
    await rpc<boolean>("motor_link_order_auto", {
      p_conversation_id: c.conversation_id,
      p_ref: o.ref,
      p_odoo_order_id: o.kind === "pos" ? null : o.id,
      p_summary: {
        date: o.date,
        status: o.stateEs,
        total: o.amountTotal,
        currency: o.currency,
        customer: o.partnerName ?? null,
        kind: o.kind,
        cashea: o.casheaRef ?? null,
        matched_by: matchedBy,
        link_at: c.at,
      },
    });
  for (const c of ve) {
    // 1) an order the customer asked about by number counts if it was placed on/after the link day and within 7 days
    const linkDay = tzDay(c.at);
    const lastDay = tzDay(new Date(new Date(c.at).getTime() + ATTRIBUTION_WINDOW_DAYS * 86_400_000).toISOString());
    for (const ref of c.asked_refs.slice(0, 5)) {
      const o = await odoo.findOrderByRef(ref);
      if (o?.date && o.date >= linkDay && o.date <= lastDay && o.state !== "cancel" && (await link(c, { ...o, ref }, "numero_de_orden"))) linked++;
    }
    // 2) orders found by what the customer gave in the chat
    const phones = [c.phone, ...c.given.map((g) => g.phone)].filter((x): x is string => !!x && /\d{7,}/.test(x.replace(/\D/g, "")));
    const emails = [c.email, ...c.given.map((g) => g.email)].filter((x): x is string => !!x && x.includes("@"));
    const vats = [c.doc].filter((x): x is string => !!x);
    if (!phones.length && !emails.length && !vats.length) {
      noIdentity++;
      continue;
    }
    checked++;
    const since = new Date(new Date(c.at).getTime() - 30 * 60_000).toISOString();
    const until = new Date(new Date(c.at).getTime() + ATTRIBUTION_WINDOW_DAYS * 86_400_000).toISOString();
    const found = await odoo.ordersByIdentity({ phones, emails, vats }, since, until, 5);
    for (const o of found) {
      if (c.auto_refs.includes(o.ref.toUpperCase())) continue;
      if (await link(c, o, o.matchedBy)) linked++;
    }
  }
  return { ok: true, candidates: cands.length, checked, no_identity: noIdentity, linked };
}

// ───────────────────────── weekly digest ─────────────────────────
const DIGEST_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["titular", "resumen", "destacados", "alertas", "recomendaciones"],
  properties: {
    titular: { type: "string", description: "Una frase con lo más importante de la semana." },
    resumen: { type: "string", description: "3 a 5 frases: volumen, IA, asesores, ventas, satisfacción." },
    destacados: { type: "array", items: { type: "string" }, description: "Lo que salió bien, con su cifra (máximo 5)." },
    alertas: { type: "array", items: { type: "string" }, description: "Lo que salió mal o pide acción, con su cifra (máximo 5)." },
    recomendaciones: { type: "array", items: { type: "string" }, description: "Acciones concretas para la semana que viene (máximo 5)." },
  },
};

function todayIn(tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
function addDays(day: string, n: number): string {
  const d = new Date(day + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** Last full Monday–Sunday week before `today`. */
function lastWeek(today: string): { from: string; to: string } {
  const dow = (new Date(today + "T12:00:00Z").getUTCDay() + 6) % 7; // 0 = Monday
  const from = addDays(today, -dow - 7);
  return { from, to: addDays(from, 6) };
}

async function digestCron() {
  const db = serviceClient();
  const { data: countries, error } = await db.from("countries").select("code, timezone").eq("active", true);
  if (error) throw new Error(error.message);
  const out: unknown[] = [];
  for (const c of countries ?? []) {
    const w = lastWeek(todayIn(c.timezone ?? "America/Caracas"));
    const { data: done } = await db.from("analytics_digests").select("id").eq("country", c.code).eq("date_from", w.from).eq("date_to", w.to).is("created_by", null).limit(1);
    if (done?.length) {
      out.push({ country: c.code, skipped: "ya existe" });
      continue;
    }
    out.push({ country: c.code, ...(await buildDigest(c.code, w.from, w.to, null, true)) });
  }
  return { ok: true, digests: out };
}

async function digestManual(req: Request, body: Record<string, unknown>) {
  const db = userClient(req);
  if (!db) return json(req, { error: "Inicia sesión" }, 401);
  const { data: auth } = await db.auth.getUser();
  if (!auth?.user) return json(req, { error: "Sesión inválida o vencida: vuelve a iniciar sesión." }, 401);
  const country = String(body.country ?? "");
  if (!/^[A-Z]{2}$/.test(country)) return json(req, { error: "País inválido." }, 400);
  const { data: c } = await serviceClient().from("countries").select("timezone").eq("code", country).maybeSingle();
  const today = todayIn(c?.timezone ?? "America/Caracas");
  const isDay = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const to = isDay(body.to) ? String(body.to) : today;
  const from = isDay(body.from) ? String(body.from) : addDays(to, -6);
  // gate: the caller's own read (role check in the RPC); the digest covers both brands, so brand-restricted users can't
  const { data: probe, error } = await db.rpc("admin_analytics", { p_country: country, p_brand: null, p_from: from, p_to: to });
  if (error) return json(req, { error: error.message }, error.code === "42501" ? 403 : 400);
  if ((probe as { brands?: unknown })?.brands) return json(req, { error: "El resumen cubre ambas marcas: lo genera alguien con acceso a las dos." }, 403);
  if (!(await rpc<boolean>("motor_rate_hit", { p_key: `digest-ai:${auth.user.id}`, p_window_s: 3600, p_max: 6 }))) {
    return json(req, { error: "Ya generaste varios resúmenes en la última hora. Intenta más tarde." }, 429);
  }
  return json(req, await buildDigest(country, from, to, auth.user.id, body.email === true));
}

const n0 = (v: unknown) => Number(v ?? 0);
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : null);

/** The facts the model sees: aggregates only (no customer names, phones or messages). */
function factsOf(d: any) {
  const k = d.kpis, p = d.prev, t = d.times, s = d.sales;
  return {
    periodo: { desde: d.from, hasta: d.to, dias: d.days_n },
    conversaciones: { total: k.convs, anterior: p.convs, mensajes_clientes: k.inbound, clientes_nuevos: k.contacts_new },
    nova: {
      resueltas_sola_pct: pct(k.ai_only, k.convs), anterior_pct: pct(p.ai_only, p.convs),
      primera_respuesta_s: d.ai.first_p50, traspasos: k.handoffs, motivos_traspaso: d.handoff_reasons,
      costo_usd: Number(n0(k.ai_cost).toFixed(4)), bloqueos: (d.ai.outcomes ?? []).find((o: any) => o.k === "blocked")?.n ?? 0,
    },
    asesores: {
      primera_respuesta_tras_traspaso_mediana_s: t.human_first_p50, anterior_s: p.human_first_p50,
      traspasos_atendidos: t.handoffs_answered, traspasos: t.handoffs, dentro_sla: t.handoffs_in_sla,
      respuesta_mediana_s: t.reply_p50, resolucion_mediana_s: t.resolution_p50,
      por_asesor: (d.advisors ?? []).map((a: any) => ({ nombre: a.name, atendidas: a.attended, mensajes: a.msgs, primera_respuesta_s: a.first_p50, resueltas: a.resolved, ventas: a.won })),
    },
    ventas: {
      embudo: s.funnel, ganadas: s.won, monto_ganado_usd: s.won_usd, perdidas: s.lost, motivos_perdida: s.lost_reasons,
      links: s.links, monto_links_usd: s.links_usd, pedidos: s.orders, monto_pedidos_usd: s.orders_usd, pedidos_detectados_auto: s.orders_auto,
      anterior: { ganadas: p.won, links: p.links, pedidos: p.orders },
    },
    temas: { lo_que_mas_preguntan: d.topics?.intents, productos_ofrecidos: (d.topics?.offered ?? []).map((x: any) => ({ k: x.k, conversaciones: x.convs })) },
    sin_respuesta_de_nova: d.gaps_n,
    encuestas: { enviadas: d.csat?.sent, respondidas: d.csat?.answered, nps: d.csat?.nps, promedio: d.csat?.avg },
    ahora: d.now,
  };
}

async function buildDigest(country: string, from: string, to: string, by: string | null, email: boolean) {
  const db = serviceClient();
  const data = await rpc<any>("motor_analytics_build", { p_country: country, p_from: from, p_to: to });
  let narrative: unknown = null, cost: number | null = null;
  if (n0(data?.kpis?.convs) > 0) {
    const client = new Anthropic({ apiKey: Deno.env.get("ANTHROPIC_API_KEY"), timeout: 90_000, maxRetries: 2 });
    const resp: any = await client.messages.create({
      model: MODEL,
      max_tokens: 3000,
      system:
        "Escribes el resumen semanal para la gerencia de atención al cliente de una tienda de relojes inteligentes y accesorios en " +
        "Venezuela (marcas Cubitt y Casio). Atienden por chat: Nova, la asistente virtual, y asesores humanos. " +
        "Escribe en español, claro, directo y profesional, sin adornos ni lenguaje de consultor. Usa SOLO las cifras de los datos; " +
        "no inventes ni estimes. Si una cifra falta o es nula, no la menciones. Tiempos en segundos: tradúcelos a minutos u horas. " +
        "Compara con el periodo anterior solo si tiene datos (mayor que cero). Las recomendaciones deben salir de los datos. " +
        "No culpes a personas por nombre en las alertas; habla del equipo.",
      messages: [{ role: "user", content: `Datos de la semana (JSON):\n${JSON.stringify(factsOf(data))}` }],
      thinking: { type: "adaptive" },
      output_config: { effort: "medium", format: { type: "json_schema", schema: DIGEST_SCHEMA } },
    } as any);
    const text = (resp.content ?? []).find((b: any) => b.type === "text")?.text ?? "";
    try {
      narrative = JSON.parse(text);
    } catch {
      narrative = null;
    }
    cost = callCostUsd(MODEL, resp.usage);
  }

  // email
  let emailedTo: string[] = [];
  let status = email ? "no_recipients" : "not_requested";
  if (email) {
    const { data: set } = await db.from("settings").select("key, value").in("key", ["analytics_digest_recipients", "public_app_url"]);
    const recips = ((set?.find((r) => r.key === "analytics_digest_recipients")?.value as Record<string, unknown> | undefined)?.[country] ?? []) as unknown;
    const list = Array.isArray(recips) ? recips.map(String).filter((e) => /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(e)).slice(0, 20) : [];
    const base = String(set?.find((r) => r.key === "public_app_url")?.value ?? "https://kenex.vercel.app").replace(/\/$/, "");
    if (list.length) {
      const { subject, html, text } = emailOf(country, from, to, data, narrative as any, `${base}/analitica`);
      const fails: string[] = [];
      for (const to_ of list) {
        const r = await sendEmail({ to: to_, subject, html, text, idempotencyKey: `digest:${country}:${from}:${to}:${to_}`, tags: { kind: "analytics_digest" } });
        if (r.ok) emailedTo.push(to_);
        else fails.push(r.reason === "error" ? `error: ${r.message}` : r.reason);
      }
      status = fails.length ? (emailedTo.length ? `parcial: ${fails[0]}` : fails[0]) : "sent";
    }
  }
  const { data: saved, error } = await db.from("analytics_digests").insert({
    country, date_from: from, date_to: to, data, narrative, model: narrative ? MODEL : null, cost_usd: cost,
    emailed_to: emailedTo, email_status: status, created_by: by,
  }).select("id, created_at").single();
  if (error) throw new Error(`No se pudo guardar el resumen: ${error.message}`);
  return { ok: true, id: saved.id, created_at: saved.created_at, from, to, narrative, email_status: status, emailed_to: emailedTo, cost_usd: cost };
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
function emailOf(country: string, from: string, to: string, d: any, n: any, url: string) {
  const k = d.kpis;
  const dm = (x: string) => `${Number(x.slice(8, 10))}/${Number(x.slice(5, 7))}`;
  const mins = (s: number | null) => (s == null ? "—" : s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1).replace(".", ",")} h`);
  const rows: [string, string][] = [
    ["Conversaciones", String(k.convs)],
    ["Resueltas solo por Nova", `${pct(k.ai_only, k.convs) ?? "—"} %`],
    ["1.ª respuesta humana (mediana)", mins(k.human_first_p50)],
    ["Ventas ganadas", `${k.won} · US$ ${Math.round(n0(k.won_usd))}`],
    ["Pedidos", `${k.orders} · US$ ${Math.round(n0(k.orders_usd))}`],
    ["NPS", k.nps == null ? "—" : String(k.nps)],
  ];
  const list = (title: string, items: string[] | undefined) =>
    items?.length ? `<h3 style="font-size:14px;margin:16px 0 6px">${esc(title)}</h3><ul style="margin:0;padding-left:18px">${items.map((i) => `<li style="margin:3px 0">${esc(i)}</li>`).join("")}</ul>` : "";
  const subject = `Resumen semanal de atención · ${country} · ${dm(from)} al ${dm(to)}`;
  const html = `<div style="font-family:Arial,sans-serif;color:#1a1a1a;max-width:620px">
<h2 style="font-size:18px;margin:0 0 4px">${esc(n?.titular ?? subject)}</h2>
<p style="color:#52525b;margin:0 0 14px;font-size:13px">Del ${dm(from)} al ${dm(to)} · ${esc(country)}</p>
<table style="border-collapse:collapse;font-size:13px;width:100%">${rows.map(([a, b]) => `<tr><td style="padding:5px 0;border-bottom:1px solid #eee;color:#52525b">${a}</td><td style="padding:5px 0;border-bottom:1px solid #eee;text-align:right;font-weight:bold">${esc(b)}</td></tr>`).join("")}</table>
${n?.resumen ? `<p style="font-size:14px;line-height:1.5">${esc(n.resumen)}</p>` : ""}
${list("Lo que salió bien", n?.destacados)}${list("Lo que pide atención", n?.alertas)}${list("Recomendaciones", n?.recomendaciones)}
<p style="margin-top:20px"><a href="${esc(url)}" style="background:#3442c7;color:#fff;padding:9px 14px;border-radius:6px;text-decoration:none;font-size:13px">Abrir la analítica</a></p>
<p style="color:#6b6b74;font-size:11px;margin-top:18px">Kenex · resumen automático. Texto redactado con IA a partir de las cifras del sistema.</p></div>`;
  const text = [n?.titular ?? subject, `Del ${dm(from)} al ${dm(to)}`, "", ...rows.map(([a, b]) => `${a}: ${b}`), "", n?.resumen ?? "",
    ...(n?.destacados ?? []).map((x: string) => `+ ${x}`), ...(n?.alertas ?? []).map((x: string) => `! ${x}`),
    ...(n?.recomendaciones ?? []).map((x: string) => `> ${x}`), "", url].join("\n");
  return { subject, html, text };
}

// ───────────────────────── KB gaps grouping ─────────────────────────
const GAPS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["resumen", "temas", "productos_pedidos"],
  properties: {
    resumen: { type: "string", description: "2 a 3 frases: qué no está pudiendo responder Nova." },
    temas: {
      type: "array",
      description: "Temas que faltan en la base de conocimiento, de más a menos frecuente (máximo 10). No incluyas pedidos de producto.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["tema", "veces", "ejemplos", "que_documentar", "conversaciones"],
        properties: {
          tema: { type: "string" },
          veces: { type: "integer" },
          ejemplos: { type: "array", items: { type: "string" }, description: "1 a 3 preguntas textuales de clientes." },
          que_documentar: { type: "string", description: "Qué dato o política tendría que escribir Kenex para que Nova responda. No inventes la respuesta." },
          conversaciones: { type: "array", items: { type: "integer" }, description: "Números de conversación de ejemplo (máximo 5)." },
        },
      },
    },
    productos_pedidos: {
      type: "array",
      description: "Productos o modelos que los clientes pidieron y el catálogo no encontró (máximo 10).",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["producto", "veces"],
        properties: { producto: { type: "string" }, veces: { type: "integer" } },
      },
    },
  },
};
const KIND_LABEL: Record<string, string> = { traspaso: "traspaso por falta de información", catalogo: "búsqueda de catálogo sin resultados", kb: "búsqueda en la base sin resultados", sin_dato: "Nova dijo que no tiene el dato" };

async function gaps(req: Request, body: Record<string, unknown>) {
  const db = userClient(req);
  if (!db) return json(req, { error: "Inicia sesión" }, 401);
  const { data: auth } = await db.auth.getUser();
  if (!auth?.user) return json(req, { error: "Sesión inválida o vencida: vuelve a iniciar sesión." }, 401);
  const country = String(body.country ?? "");
  const brand = body.brand === "cubitt" || body.brand === "casio" ? String(body.brand) : null;
  const isDay = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
  if (!/^[A-Z]{2}$/.test(country) || !isDay(body.from) || !isDay(body.to)) return json(req, { error: "Parámetros inválidos." }, 400);
  const { data: rows, error } = await db.rpc("admin_kb_gaps", { p_country: country, p_brand: brand, p_from: body.from, p_to: body.to, p_limit: 400 });
  if (error) return json(req, { error: error.message }, error.code === "42501" ? 403 : 400);
  const items = (rows ?? []) as any[];
  if (items.length < 3) return json(req, { error: `Hacen falta al menos 3 casos en el periodo para agruparlos (hay ${items.length}).` }, 422);
  if (!(await rpc<boolean>("motor_rate_hit", { p_key: `gaps-ai:${auth.user.id}`, p_window_s: 3600, p_max: 10 }))) {
    return json(req, { error: "Ya pediste varios análisis en la última hora. Intenta más tarde." }, 429);
  }
  const lines = items.slice(0, 400).map((r, i) =>
    `${i + 1}. [#${r.number} · ${KIND_LABEL[r.kind] ?? r.kind}] Cliente: «${String(r.question ?? "").replace(/\s+/g, " ").slice(0, 280)}»` +
    (r.detail ? ` · ${r.kind === "catalogo" || r.kind === "kb" ? "buscó" : "detalle"}: «${String(r.detail).replace(/\s+/g, " ").slice(0, 280)}»` : "")
  );
  const client = new Anthropic({ apiKey: Deno.env.get("ANTHROPIC_API_KEY"), timeout: 90_000, maxRetries: 2 });
  const resp: any = await client.messages.create({
    model: MODEL,
    max_tokens: 5000,
    system:
      "Analizas los casos en que Nova, la asistente virtual de una tienda de relojes inteligentes y accesorios en Venezuela (Cubitt y Casio), " +
      "no pudo responder. El objetivo es decirle al equipo qué información falta cargar en la base de conocimiento. " +
      "Agrupa por tema, cuenta los casos de cada uno y cita preguntas textuales. Descarta los casos que no son una pregunta del cliente " +
      "(saludos, reclamos de un pedido ya atendido, datos personales). Los productos que el catálogo no encontró van aparte. " +
      "No inventes respuestas ni políticas: solo di qué hay que documentar. Español claro y directo. No incluyas datos personales.",
    messages: [{ role: "user", content: `Casos (${items.length}):\n${lines.join("\n")}` }],
    thinking: { type: "adaptive" },
    output_config: { effort: "medium", format: { type: "json_schema", schema: GAPS_SCHEMA } },
  } as any);
  const text = (resp.content ?? []).find((b: any) => b.type === "text")?.text ?? "";
  let result: unknown;
  try {
    result = JSON.parse(text);
  } catch {
    return json(req, { error: "El análisis no vino en el formato esperado. Intenta de nuevo." }, 502);
  }
  const cost = callCostUsd(MODEL, resp.usage);
  const { data: saved, error: se } = await serviceClient().from("kb_gap_insights").insert({
    country, brand, date_from: body.from, date_to: body.to, n_items: items.length, result, model: MODEL, cost_usd: cost, created_by: auth.user.id,
  }).select("id, created_at").single();
  if (se) console.error("kb_gap_insights insert failed:", se.message);
  return json(req, { id: saved?.id ?? null, created_at: saved?.created_at ?? new Date().toISOString(), n_items: items.length, result, cost_usd: cost });
}
