import { assert, assertEquals, assertFalse } from "@std/assert";
import { addsCaseData, decideWaitTurn, outOfHoursText, waitNote } from "./agent/wait_mode.ts";
import type { InboundItem } from "./agent/types.ts";

const t = (text: string): InboundItem => ({ kind: "text", text });
const base = { humanHours: "lunes a viernes de 9:00 a. m. a 5:00 p. m. (hora de Venezuela)", humanAvailableNow: true, humanNextOpen: null, periodKey: null, noticedPeriods: [] as string[] };

Deno.test("wait mode: inside business hours Nova says nothing to the customer", () => {
  const d = decideWaitTurn({ ...base, inbound: [t("hola, ¿alguien me atiende?")] });
  assertEquals(d.reply, null);
  assertEquals(d.note, null);
});

Deno.test("wait mode: out of hours Nova answers once per closed period, with no case information", () => {
  const closed = { ...base, humanAvailableNow: false, humanNextOpen: "el lunes 7 de diciembre a partir de las 9:00 a. m.", periodKey: "2026-12-07T09:00" };
  const d = decideWaitTurn({ ...closed, inbound: [t("hola")] });
  assert(d.reply);
  assert(d.reply!.text.includes("el lunes 7 de diciembre a partir de las 9:00 a. m."));
  assertEquals(d.reply!.payload, { type: "ooh_notice", period: "2026-12-07T09:00" });
  // the same closed period again: nothing
  assertEquals(decideWaitTurn({ ...closed, noticedPeriods: ["2026-12-07T09:00"], inbound: [t("hola otra vez")] }).reply, null);
  // a later closed period: one more
  assert(decideWaitTurn({ ...closed, periodKey: "2026-12-08T09:00", noticedPeriods: ["2026-12-07T09:00"], inbound: [t("hola")] }).reply);
  assertFalse(/pedido|orden|caso/i.test(outOfHoursText(closed.humanNextOpen, base.humanHours).replace(/Una persona del equipo/, "")));
});

Deno.test("wait mode: no schedule loaded means no out-of-hours notice", () => {
  assertEquals(decideWaitTurn({ ...base, humanHours: null, humanAvailableNow: false, inbound: [t("hola")] }).reply, null);
});

Deno.test("wait note: only new case data, never chit-chat", () => {
  assertEquals(waitNote([t("gracias"), t("ok, espero")]), null);
  assertEquals(waitNote([t("¿cuánto falta?")]), null);
  assert(waitNote([t("mi pedido es el #123456")])!.includes("#123456"));
  // live test 10-dic: connector words between the keyword and a short order number
  assert(waitNote([t("Mi número de pedido es 12345")])!.includes("12345"));
  assert(waitNote([t("la orden de compra: S04512")])!.includes("S04512"));
  assert(waitNote([t("aquí está el comprobante")]));
  assert(waitNote([{ kind: "image", text: "foto del equipo" }])!.includes("[imagen]"));
  assert(waitNote([t("x".repeat(150))]));
  assertFalse(addsCaseData(t("hola")));
});

Deno.test("wait note: several messages merge into one short note", () => {
  const n = waitNote([t("pedido 254537820"), { kind: "image" }, t("gracias")])!;
  assert(n.includes("254537820") && n.includes("[imagen]") && !n.includes("gracias"));
  assert(n.length <= 900);
});
