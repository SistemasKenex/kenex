// Estado de un turno a partir de los eventos de la sesión (8-dic). Lo usa «seguir» para ponerse al día sin depender
// del stream: el stream no repite lo anterior a su apertura y la lista puede llegar un instante atrasada.
//
// Incidente del 8-dic (sesn_016b…, 7:23 p. m.): el agente pidió 16 herramientas justo cuando el navegador se
// reconectaba; la lista aún no las traía y la sesión figuraba «idle» (esperando esas herramientas), así que la función
// dio el turno por terminado sin texto y el widget mostró «No obtuve respuesta». Nadie respondió esas herramientas.

/** Tipos de evento que importan para retomar un turno. */
export const TIPOS_TURNO = [
  "user.message",
  "agent.message",
  "agent.custom_tool_use",
  "user.custom_tool_result",
  "session.status_running",
  "session.status_idle",
  "session.status_rescheduled",
  "session.status_terminated",
  "session.error",
] as const;

export interface EstadoTurno {
  /** Lo que el agente ya dijo en este turno. */
  mensajes: { id: string; texto: string }[];
  /** Herramientas propias pedidas en este turno y aún sin resultado. */
  herramientas: { id: string; name: string; input: unknown }[];
  /**
   * Cómo quedó la sesión según la lista: null = trabajando (o la lista aún no trae el reposo);
   * si no, el stop_reason del último reposo (end_turn, requires_action, budget_reached, retries_exhausted, refusal) o «terminated».
   */
  reposo: string | null;
  /** Herramientas que el último reposo espera y que la lista todavía no trae (lista atrasada: volver a pedirla). */
  faltan: string[];
  /** El último error de la sesión en este turno, legible. */
  error: string | null;
}

export function textoDe(ev: any): string {
  return (ev?.content ?? []).filter((b: any) => b?.type === "text").map((b: any) => b.text).join("");
}

/** `evs` en orden cronológico; se toma desde el último mensaje del usuario. */
export function estadoDelTurno(evs: any[]): EstadoTurno {
  let i = evs.length - 1;
  while (i >= 0 && evs[i]?.type !== "user.message") i--;
  const turno = evs.slice(i + 1);
  const respondidas = new Set(turno.filter((e) => e.type === "user.custom_tool_result").map((e) => e.custom_tool_use_id));
  const pedidas = new Set<string>();
  const out: EstadoTurno = { mensajes: [], herramientas: [], reposo: null, faltan: [], error: null };
  let ultimoEstado: any = null;
  for (const ev of turno) {
    if (ev.type === "agent.message") {
      const texto = textoDe(ev);
      if (texto.trim()) out.mensajes.push({ id: ev.id, texto });
    } else if (ev.type === "agent.custom_tool_use") {
      pedidas.add(ev.id);
      if (!respondidas.has(ev.id)) out.herramientas.push({ id: ev.id, name: ev.name, input: ev.input });
    } else if (ev.type === "session.error") {
      out.error = describirErrorSesion(ev);
    } else if (/^session\.status_/.test(ev.type)) {
      ultimoEstado = ev;
    }
  }
  if (ultimoEstado?.type === "session.status_terminated") out.reposo = "terminated";
  else if (ultimoEstado?.type === "session.status_idle") {
    out.reposo = ultimoEstado.stop_reason?.type ?? "end_turn";
    if (out.reposo === "requires_action") {
      out.faltan = (ultimoEstado.stop_reason?.event_ids ?? []).filter((id: string) => !pedidas.has(id) && !respondidas.has(id));
    }
  }
  return out;
}

/** Un reposo que cierra el turno (no espera herramientas). */
export const cierraTurno = (reposo: string | null) => reposo !== null && reposo !== "requires_action";

/** Texto para el admin cuando el turno cierra sin respuesta del agente. */
export function motivoSinRespuesta(reposo: string | null, error: string | null): string {
  if (reposo === "budget_reached") return "Esta conversación llegó a su tope de US$5. Empieza una conversación nueva.";
  if (reposo === "refusal") return "El modelo no quiso responder esa solicitud. Reformúlala o divídela.";
  if (reposo === "retries_exhausted") return `El agente falló varias veces seguidas${error ? ` (${error})` : ""}. Prueba de nuevo en un momento.`;
  if (reposo === "terminated") return "La sesión terminó. Empieza una conversación nueva.";
  if (error) return `El agente se detuvo por un error: ${error}. Prueba de nuevo.`;
  return "El agente terminó sin escribir una respuesta. Pídele que te dé el resultado.";
}

export function describirErrorSesion(ev: any): string {
  const e = ev?.error ?? {};
  const tipo = String(e.type ?? "error");
  const msg = typeof e.message === "string" ? e.message.slice(0, 200) : "";
  const legible: Record<string, string> = {
    model_overloaded_error: "el modelo está sobrecargado",
    model_rate_limited_error: "límite de uso del modelo",
    billing_error: "problema de facturación en Anthropic",
    tool_use_limit_reached_error: "llegó al tope de herramientas del turno",
    compaction_limit_reached_error: "la conversación se hizo demasiado larga",
  };
  return legible[tipo] ?? (msg || tipo);
}
