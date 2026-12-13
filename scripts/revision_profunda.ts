// Revisión profunda (Gabriel, 13-dic-2026): toda conversación real con mensaje del cliente desde `desde`, auditada
// con criterios más amplios que el vigilante (también las respuestas de los asesores y el trato). Solo lee: no guarda
// alertas ni le escribe a nadie.
// deno run -A --env-file=.env.local scripts/revision_profunda.ts out.json [desde=2026-12-12T04:00:00Z]
import Anthropic from "npm:@anthropic-ai/sdk@1.17.0";
import { serviceClient } from "../supabase/functions/_shared/supa.ts";
import { AUDIT_MODEL, buildAuditTranscript } from "../supabase/functions/_shared/watchdog_audit.ts";
import { callCostUsd } from "../supabase/functions/_shared/agent/pricing.ts";

const [out, since = "2026-12-12T04:00:00Z"] = Deno.args;
const db = serviceClient();

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["estado", "problemas", "resumen", "tema", "cliente_quedo"],
  properties: {
    estado: { type: "string", enum: ["ok", "revisar"] },
    tema: { type: "string", enum: ["estado_pedido", "compra_producto", "garantia_falla", "pago_cashea", "envio_agencia", "devolucion_cambio", "mayorista", "otro"] },
    cliente_quedo: { type: "string", enum: ["atendido", "esperando_respuesta", "esperando_al_cliente", "molesto", "no_aplica"] },
    problemas: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["tipo", "quien", "gravedad", "detalle", "cita"],
        properties: {
          tipo: {
            type: "string",
            enum: ["sin_respuesta", "dato_incorrecto", "contradiccion", "contradice_herramienta", "no_encontrado_dudoso", "promesa_sin_cumplir", "bucle", "respuesta_incompleta", "trato", "otro"],
          },
          quien: { type: "string", enum: ["nova", "asesor", "sistema"] },
          gravedad: { type: "string", enum: ["alta", "media", "baja"] },
          detalle: { type: "string" },
          cita: { type: "string" },
        },
      },
    },
    resumen: { type: "string" },
  },
} as const;

const SYSTEM = [
  "Eres el supervisor de calidad del servicio al cliente de Cubitt y Casio en Venezuela. Atienden Nova (asistente virtual) y asesores humanos (ASESOR).",
  "Recibes una conversación con lo que Nova consultó en el sistema (los resultados de herramientas son la verdad). Revisa SOLO lo ocurrido desde el 12 de diciembre; lo anterior es contexto.",
  "Marca «revisar» si hay algo concreto que corregir o atender. Tipos:",
  "- sin_respuesta: el último mensaje o pregunta del cliente quedó sin contestar (nadie respondió después). Fuera de horario no es falla si se contestó al abrir.",
  "- dato_incorrecto: Nova o un asesor dio un dato falso o no respaldado (precio, stock, estado, guía, plazo, política, garantía).",
  "- contradiccion: dos mensajes del equipo (Nova y asesor, o el mismo) se contradicen entre sí.",
  "- contradice_herramienta: lo dicho no coincide con lo que devolvió el sistema.",
  "- no_encontrado_dudoso: dijo que algo no existe y hay señales de que sí.",
  "- promesa_sin_cumplir: prometió revisar, confirmar, escribir o enviar algo y no hay evidencia de que lo hizo.",
  "- bucle: pidió un dato que el cliente ya dio o repitió sin avanzar.",
  "- respuesta_incompleta: el cliente preguntó varias cosas y quedó alguna sin responder.",
  "- trato: respuesta seca, fría o que ignora un reclamo o molestia evidente del cliente.",
  "No marques por un resultado de herramienta que llega cortado ni porque falten consultas antiguas. En Odoo la orden sigue «confirmado» aunque esté despachada: no es contradicción si el despacho o la guía respaldan lo dicho. Nova lee la foto de la guía que subió el equipo: un número tomado de ahí es válido. Las anotaciones entre paréntesis («envió botón…», «envió encuesta») son metadatos. Si lo último es una pregunta al cliente y no contestó, el turno es del cliente (ok). Si el problema se corrigió después, juzga el estado final.",
  "gravedad: alta = el cliente quedó sin respuesta, con un dato falso que lo perjudica o molesto; media = falla real pero sin daño claro; baja = mejora.",
  "«cita»: fragmento textual del mensaje con el problema (máx. 120 caracteres). «resumen»: una frase con qué falta hacer, sin datos personales. Si todo está bien: «ok», problemas vacío, resumen «Sin problemas».",
].join("\n");

// Conversaciones reales con mensaje del cliente desde `since` (de a 1.000 por PostgREST).
const ids = new Set<string>();
for (let from = 0; ; from += 1000) {
  const { data, error } = await db.from("messages").select("conversation_id").eq("author_type", "contact").gte("created_at", since)
    .order("created_at").range(from, from + 999);
  if (error) throw error;
  for (const m of data ?? []) ids.add(m.conversation_id);
  if ((data ?? []).length < 1000) break;
}
const convs: any[] = [];
const lista = [...ids];
for (let i = 0; i < lista.length; i += 200) {
  const { data, error } = await db.from("conversations").select("id,number,labels,brand,status,handled_by,assignee_user_id")
    .in("id", lista.slice(i, i + 200));
  if (error) throw error;
  convs.push(...(data ?? []).filter((c: any) => !(c.labels ?? []).includes("test")));
}
convs.sort((a, b) => a.number - b.number);
console.log("conversaciones", convs.length);

const client = new Anthropic({ apiKey: Deno.env.get("ANTHROPIC_API_KEY"), timeout: 120_000, maxRetries: 3 });
const results: any[] = [];
let cost = 0;
for (let i = 0; i < convs.length; i += 6) {
  const res = await Promise.all(convs.slice(i, i + 6).map(async (c: any) => {
    const { text, lastAt } = await buildAuditTranscript(db, c.id);
    if (!lastAt) return { number: c.number, id: c.id, error: "sin mensajes" };
    for (const effort of ["medium", "low"] as const) {
      try {
        const resp: any = await client.messages.create({
          model: AUDIT_MODEL,
          max_tokens: 5000,
          system: SYSTEM,
          messages: [{ role: "user", content: text }],
          thinking: { type: "adaptive" },
          output_config: { effort, format: { type: "json_schema", schema: SCHEMA } },
        } as any);
        cost += callCostUsd(AUDIT_MODEL, resp.usage);
        const r = JSON.parse((resp.content ?? []).find((b: any) => b.type === "text")?.text ?? "");
        if (r.estado === "revisar" && !r.problemas?.length) r.estado = "ok";
        return { number: c.number, id: c.id, brand: c.brand, status: c.status, handled_by: c.handled_by, assignee_id: c.assignee_user_id, ...r };
      } catch (e) {
        if (effort === "low") return { number: c.number, id: c.id, error: String((e as Error).message).slice(0, 200) };
      }
    }
  }));
  results.push(...res);
  if ((i / 6) % 10 === 0) console.log(`${Math.min(i + 6, convs.length)}/${convs.length} · revisar ${results.filter((r) => r?.estado === "revisar").length} · USD ${cost.toFixed(3)}`);
}
Deno.writeTextFileSync(out, JSON.stringify(results, null, 1));
console.log("listo", results.length, "revisar", results.filter((r) => r?.estado === "revisar").length, "errores", results.filter((r) => r?.error).length, "USD", cost.toFixed(3));
