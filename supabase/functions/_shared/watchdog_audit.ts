// Vigilante: revisión con IA de una conversación (0459, Gabriel 7-dic-2026). Haiku lee la conversación con lo que
// consultó Nova (resultados de las herramientas) y dice si el cliente quedó sin respuesta o con un dato equivocado
// («guía: audifonos», «no aparece» cuando el pedido existe). Solo marca para un supervisor: nunca le escribe al cliente.
// Se usa desde la función guardian (conversaciones con riesgo, 3 min después de la última actividad) y desde el
// repaso manual (scripts).
import Anthropic from "npm:@anthropic-ai/sdk@1.17.0";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.4";
import { callCostUsd } from "./agent/pricing.ts";

export const AUDIT_MODEL = "claude-haiku-5-5";

export const AUDIT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["estado", "problemas", "resumen"],
  properties: {
    estado: { type: "string", enum: ["ok", "revisar"] },
    problemas: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["tipo", "detalle", "cita"],
        properties: {
          tipo: {
            type: "string",
            enum: ["sin_respuesta", "dato_incorrecto", "contradice_herramienta", "no_encontrado_dudoso", "promesa_sin_cumplir", "bucle", "respuesta_incompleta", "otro"],
          },
          detalle: { type: "string" },
          cita: { type: "string" },
        },
      },
    },
    resumen: { type: "string" },
  },
} as const;

export interface AuditResult {
  estado: "ok" | "revisar";
  problemas: Array<{ tipo: string; detalle: string; cita: string }>;
  resumen: string;
}

const SYSTEM = [
  "Eres el vigilante de calidad de Nova, la asistente virtual de Cubitt y Casio en Venezuela (chat web, WhatsApp e Instagram).",
  "Recibes una conversación con lo que consultó Nova en el sistema (resultados de herramientas). Los resultados de herramientas son la verdad.",
  "Marca «revisar» solo si hay un problema concreto que un supervisor debe atender ahora:",
  "1) sin_respuesta: el último pedido o pregunta del cliente quedó sin contestar (ni Nova ni una persona respondieron después).",
  "2) dato_incorrecto o contradice_herramienta: Nova dio un dato distinto al de las herramientas, o algo que no es lo que dice ser (por ejemplo, un «número de guía» que no es un número de rastreo, un estado o una fecha distintos).",
  "3) no_encontrado_dudoso: Nova dijo que un pedido o producto no existe o no aparece, pero hay señales de que sí (otra herramienta lo encontró, el número tiene formato válido de Cashea de 9 dígitos y el cliente insiste, etc.).",
  "4) promesa_sin_cumplir: dijo que buscaría o confirmaría algo y no lo hizo, o prometió que una persona escribiría y no hubo traspaso.",
  "5) bucle: pidió un dato que el cliente ya dio, o repitió la misma respuesta sin avanzar.",
  "6) respuesta_incompleta: el cliente preguntó varias cosas y quedó alguna sin responder.",
  "No marques por un resultado de herramienta que llega cortado ni porque falte una consulta antigua: solo ves las últimas. Nova también lee la foto de la guía que subió el equipo; un número de guía tomado de esa foto es válido. En Odoo el estado de la orden de venta sigue siendo «confirmado» aunque ya esté en preparación o enviada en el módulo de despacho: no marques contradicción si el despacho o la guía respaldan lo que dijo Nova.",
  "Las anotaciones de la transcripción como «(envió botón con enlace de compra)» o «(envió encuesta)» son metadatos del sistema, NO texto literal enviado al cliente: nunca las marques como marcadores sin reemplazar.",
  "No marques estilo, tono, longitud, saludos ni que el mensaje de espera diga que una persona escribirá si hubo traspaso. Fuera de horario es normal que la persona responda al día siguiente.",
  "Si lo último es Nova pidiéndole un dato al cliente (número de pedido, cédula, color) y el cliente aún no contesta, es «ok»: el turno es del cliente, aunque al inicio haya reclamado.",
  "Si después del problema ya respondió una persona del equipo o Nova lo corrigió, juzga el estado final: si quedó resuelto, es «ok».",
  "La «cita» es el fragmento textual del mensaje con el problema (máximo 120 caracteres). «resumen»: una frase para el supervisor con qué falta hacer (sin datos personales).",
  "Si todo está bien: estado «ok», problemas vacío y resumen «Sin problemas».",
].join("\n");

const fmtTime = (iso: string) =>
  new Intl.DateTimeFormat("es-VE", { timeZone: "America/Caracas", weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));

const AUTHOR: Record<string, string> = { contact: "CLIENTE", ai: "NOVA", user: "ASESOR", system: "SISTEMA" };

/** Text the auditor reads: messages, Nova's tool results and runs, in time order. No phone numbers or e-mails. */
export async function buildAuditTranscript(db: SupabaseClient, conversationId: string): Promise<{ text: string; lastAt: string | null; number: number | null }> {
  const [{ data: conv }, { data: msgs }, { data: tools }, { data: runs }, { data: hand }] = await Promise.all([
    db.from("conversations").select("number,brand,channel_kind,status,handled_by").eq("id", conversationId).maybeSingle(),
    db.from("messages").select("created_at,author_type,direction,kind,body,is_private,payload")
      .eq("conversation_id", conversationId).order("created_at", { ascending: false }).limit(60),
    db.from("tool_calls").select("created_at,tool,args,ok,result_summary").eq("conversation_id", conversationId)
      .order("created_at", { ascending: false }).limit(25),
    db.from("ai_runs").select("created_at,outcome,guard_flags").eq("conversation_id", conversationId)
      .order("created_at", { ascending: false }).limit(20),
    db.from("handoffs").select("created_at,reason").eq("conversation_id", conversationId).order("created_at", { ascending: false }).limit(10),
  ]);
  const scrub = (t: string) => t.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[correo]").replace(/(?<![\w-])(?:\+?58|0)4\d{2}[\s.-]?\d{3}[\s.-]?\d{2}[\s.-]?\d{2}(?!\d)/g, "[teléfono]");
  const ev: Array<{ at: string; line: string }> = [];
  for (const m of msgs ?? []) {
    if (m.kind === "event" && !m.payload?.cart) continue;
    const who = m.is_private ? `${AUTHOR[m.author_type] ?? m.author_type} (nota interna)` : AUTHOR[m.author_type] ?? m.author_type;
    const body = m.kind === "image" ? `[imagen] ${m.body ?? ""}` : m.kind === "product_card" ? `[ficha de producto] ${m.body ?? ""}` : m.body ?? `[${m.kind}]`;
    const extra = m.payload?.cart_checkout ? " (envió botón con enlace de compra)" : m.payload?.type === "csat" ? " (envió encuesta)" : "";
    ev.push({ at: m.created_at, line: `${who}: ${scrub(String(body)).slice(0, 900)}${extra}` });
  }
  for (const t of tools ?? []) {
    ev.push({ at: t.created_at, line: `  · Nova consultó ${t.tool}(${scrub(JSON.stringify(t.args ?? {})).slice(0, 160)}) → ${scrub(String(t.result_summary ?? "")).slice(0, 2000)}` });
  }
  for (const r of runs ?? []) {
    if (r.outcome === "answered") continue;
    ev.push({ at: r.created_at, line: `  · turno de Nova: ${r.outcome}${(r.guard_flags ?? []).length ? ` (${(r.guard_flags as string[]).slice(0, 6).join(", ")})` : ""}` });
  }
  for (const h of hand ?? []) ev.push({ at: h.created_at, line: `  · traspaso a una persona (${h.reason ?? "otro"})` });
  ev.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const lastAt = (msgs ?? [])[0]?.created_at ?? null;
  const head = conv ? `Conversación #${conv.number} · marca ${conv.brand} · canal ${conv.channel_kind} · estado ${conv.status} · la lleva ${conv.handled_by === "ai" ? "Nova" : "una persona"}` : "";
  return { text: [head, ...ev.map((e) => `[${fmtTime(e.at)}] ${e.line}`)].join("\n"), lastAt, number: conv?.number ?? null };
}

export async function auditConversation(
  db: SupabaseClient,
  client: Anthropic,
  conversationId: string,
  signals: string[] = [],
  opts: { save?: boolean; effort?: "low" | "medium" } = {},
): Promise<{ result: AuditResult | null; costUsd: number; number: number | null; error?: string }> {
  const { text, lastAt, number } = await buildAuditTranscript(db, conversationId);
  if (!lastAt) return { result: null, costUsd: 0, number, error: "sin mensajes" };
  let result: AuditResult | null = null;
  let cost = 0;
  let error: string | undefined;
  // 4.000 tokens and one retry at low effort: with 1.500 the thinking ate the budget and the JSON came out cut
  // (4 failed audits on 7-dic; a failed audit is not retried until a new message arrives).
  for (const effort of [opts.effort ?? "medium", "low"] as const) {
    try {
      const resp: any = await client.messages.create({
        model: AUDIT_MODEL,
        max_tokens: 4000,
        system: SYSTEM,
        messages: [{ role: "user", content: `Señales: ${signals.join(", ") || "ninguna"}\n\n${text}` }],
        thinking: { type: "adaptive" },
        output_config: { effort, format: { type: "json_schema", schema: AUDIT_SCHEMA } },
      } as any);
      cost += callCostUsd(AUDIT_MODEL, resp.usage);
      const out = (resp.content ?? []).find((b: any) => b.type === "text")?.text ?? "";
      result = JSON.parse(out) as AuditResult;
      if (result.estado === "revisar" && !result.problemas?.length) result.estado = "ok";
      error = undefined;
      break;
    } catch (e) {
      error = String((e as Error).message).slice(0, 300);
      result = null;
    }
  }
  if (opts.save !== false) {
    const { data: conv } = await db.from("conversations").select("country").eq("id", conversationId).maybeSingle();
    await db.from("watchdog_audits").upsert({
      conversation_id: conversationId,
      audited_through: lastAt,
      status: result ? result.estado : "error",
      result: result ?? { error },
      signals,
      model: AUDIT_MODEL,
      cost_usd: cost,
      audited_at: new Date().toISOString(),
    });
    if (result?.estado === "revisar" && conv) {
      await db.from("watchdog_events").upsert({
        country: conv.country,
        conversation_id: conversationId,
        kind: "auditoria",
        action: "alerta",
        anchor_at: lastAt,
        detail: { resumen: result.resumen, problemas: result.problemas.slice(0, 5), senales: signals },
      }, { onConflict: "conversation_id,kind,action,anchor_at", ignoreDuplicates: true });
    } else if (result?.estado === "ok") {
      // 0540: si una revisión posterior confirma que la conversación quedó resuelta («ok»), cerrar alertas previas de auditoría
      await db.from("watchdog_events")
        .update({ resolved_at: new Date().toISOString() })
        .eq("conversation_id", conversationId)
        .eq("kind", "auditoria")
        .is("resolved_at", null);
    }
  }
  return { result, costUsd: cost, number, error };
}
