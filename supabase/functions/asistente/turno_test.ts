import { assertEquals } from "@std/assert";
import { cierraTurno, estadoDelTurno, motivoSinRespuesta } from "./turno.ts";

const msg = (id: string, type: string, extra: Record<string, unknown> = {}) => ({ id, type, processed_at: "2026-12-08T23:00:00Z", ...extra });
const texto = (t: string) => ({ content: [{ type: "text", text: t }] });

Deno.test("turno: only looks at events after the last user message", () => {
  const e = estadoDelTurno([
    msg("u1", "user.message", texto("hola")),
    msg("a1", "agent.message", texto("viejo")),
    msg("u2", "user.message", texto("consolidado")),
    msg("a2", "agent.message", texto("Voy por partes")),
  ]);
  assertEquals(e.mensajes.map((m) => m.id), ["a2"]);
});

Deno.test("turno: unanswered custom tools are pending; answered ones are not", () => {
  const e = estadoDelTurno([
    msg("u", "user.message"),
    msg("t1", "agent.custom_tool_use", { name: "odoo_pedido", input: { ref: "S1" } }),
    msg("t2", "agent.custom_tool_use", { name: "cashea_orden", input: { orden: "255452153" } }),
    msg("r1", "user.custom_tool_result", { custom_tool_use_id: "t1" }),
    msg("i", "session.status_idle", { stop_reason: { type: "requires_action", event_ids: ["t2"] } }),
  ]);
  assertEquals(e.herramientas.map((h) => h.id), ["t2"]);
  assertEquals(e.reposo, "requires_action");
  assertEquals(e.faltan, []);
  assertEquals(cierraTurno(e.reposo), false);
});

// 8-dic: the session was idle waiting for 16 tools that the (late) list did not show yet → it must not end the turn
Deno.test("turno: idle waiting for tools the list does not show yet is not the end", () => {
  const e = estadoDelTurno([
    msg("u", "user.message"),
    msg("i", "session.status_idle", { stop_reason: { type: "requires_action", event_ids: ["t9", "t10"] } }),
  ]);
  assertEquals(e.faltan, ["t9", "t10"]);
  assertEquals(cierraTurno(e.reposo), false);
});

Deno.test("turno: still running (no idle after the last running) has no reposo", () => {
  const e = estadoDelTurno([
    msg("u", "user.message"),
    msg("i", "session.status_idle", { stop_reason: { type: "requires_action", event_ids: ["t1"] } }),
    msg("t1", "agent.custom_tool_use", { name: "odoo_pedido", input: {} }),
    msg("r1", "user.custom_tool_result", { custom_tool_use_id: "t1" }),
    msg("run", "session.status_running"),
  ]);
  assertEquals(e.reposo, null);
  assertEquals(e.herramientas, []);
});

Deno.test("turno: end_turn closes; budget and errors read well", () => {
  const e = estadoDelTurno([
    msg("u", "user.message"),
    msg("x", "session.error", { error: { type: "model_overloaded_error", message: "Overloaded" } }),
    msg("i", "session.status_idle", { stop_reason: { type: "retries_exhausted" } }),
  ]);
  assertEquals(cierraTurno(e.reposo), true);
  assertEquals(e.error, "el modelo está sobrecargado");
  assertEquals(motivoSinRespuesta(e.reposo, e.error).includes("sobrecargado"), true);
  assertEquals(motivoSinRespuesta("budget_reached", null).includes("US$5"), true);
});
