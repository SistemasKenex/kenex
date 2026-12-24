// PEN-15887: Nova sent web customers to collect at the Caracas Outlet store. Drafts copied from production (22 to 24-dic).
import { assert, assertEquals, assertFalse } from "@std/assert";
import { pickupFlags, stripPickup } from "./pickup.ts";
import { verifyReply } from "./verify.ts";

const flags = (text: string, customerText = "¿me llega hoy?", evidence: string[] = []) =>
  pickupFlags(text, { customerText, evidence }).map((f) => f.flag);

const REPORTED = "Por ahora, la entrega de hoy antes de las 2 p. m. no es posible.\n\n" +
  "Lo más rápido es retirarlo en nuestra sede de Boleíta (Caracas Outlet, Nivel Plaza, Local K-5). Si quieres esa opción, dime y te paso con un asesor para coordinarlo.\n\n" +
  "Para avanzar, ¿qué producto y color quieres llevar?";

Deno.test("PEN-15887: the reported reply is flagged for the store address and for the unsolicited offer", () => {
  assertEquals(flags(REPORTED, "Quiero comprar por la página web y pagar con Cashea. ¿La entrega la hacen hoy?"), ["pickup_at_outlet", "pickup_offered"]);
  const v = verifyReply(REPORTED, { channel: "whatsapp", evidence: [], customerText: "¿llega hoy?", now: new Date("2026-12-23T13:48:00Z"), timezone: "America/Caracas" });
  assert(v.flags.includes("pickup_at_outlet") && v.flags.includes("pickup_offered"), v.flags.join());
});

Deno.test("PEN-15887: Caracas Outlet is never the pickup place, even when the customer asks for pickup", () => {
  for (const t of [
    "Si compras en la web, puedes retirarlo en nuestra sede de Boleíta (Caracas Outlet). Lo pides por este chat.",
    "Grecco, la sede para retirar pedidos en persona es Caracas Outlet (Boleíta): Calle Imboca, Boleíta Norte, Nivel Plaza, Local K-5.",
    "2. Caracas Outlet (Boleíta): lunes a sábado de 9:00 a. m. a 8:00 p. m. Es la sede de Boleíta, la misma donde puedes retirar un pedido online.",
    "Puedes retirarlo en la sede de Boleíta. La dirección es Calle Imboca, Local K-5.",
  ]) assertEquals(flags(t, "¿dónde puedo retirar mi pedido?"), ["pickup_at_outlet"], t);
});

Deno.test("PEN-15887: pickup is not offered on our own initiative", () => {
  for (const t of [
    "Retiro en nuestra sede de Boleíta: es lo más rápido. Pídelo por este chat.",
    "Dime cuántas unidades necesitas y si prefieres delivery o retiro en Boleíta.",
    "¿Prefieres envío nacional o retiro?",
    "Por este chat un asesor confirma el retiro y cuándo puedes pasar.",
  ]) assertEquals(flags(t), ["pickup_offered"], t);
});

Deno.test("PEN-15887: valid replies stay untouched", () => {
  // the customer asked: head office, confirmed by an advisor
  const office = "En las tiendas no. Se puede en nuestra sede administrativa de Boleíta (Calle Miraima, Edificio Jezuryn), si un asesor lo confirma antes.";
  for (const q of ["¿puedo retirarlo?", "¿puedo pasar a buscarlo?", "Puedo retíralo en la tienda?", "si no lo he comprado, ¿dónde podría hacer pick up?"]) assertEquals(flags(office, q), [], q);
  // the store as a store
  assertEquals(flags("Tiendas en Caracas:\n- Caracas Outlet (Boleíta): Calle Imboca, Nivel Plaza, Local K-5. L-S 9:00 a. m. a 8:00 p. m.\n- Sambil La Candelaria: Local AB-56."), []);
  // telling them apart
  assertEquals(flags("Andres, el retiro no es en la tienda Caracas Outlet. Es en nuestra sede administrativa de Boleíta: Calle Miraima.", "¿Puedo retirarlos por esa tienda?"), []);
  assertEquals(flags("Ojo: en las tiendas, como Caracas Outlet, no se retiran pedidos de la web."), []);
  // carriers
  assertEquals(flags("Envío nacional por MRW, ZOOM, TEALCA o DOMESA: retiras en la oficina de la agencia que elijas."), []);
  assertEquals(flags("Tu pedido está en la agencia MRW de Boleíta, ya puedes retirarlo."), []);
  // purchases of the Cashea app do have pickup
  assertEquals(flags("En la app de Cashea puedes elegir retiro en nuestra sede de Boleíta."), []);
  assertEquals(flags("Tu retiro es en la sede de Boleíta.", "mi pedido 123456789", ['{"nota":"Compra hecha en la app de Cashea. Plazos"}']), []);
});

Deno.test("PEN-15887: last resort drops only the wrong sentences and states the rule when asked", () => {
  const noAsk = { customerText: "¿llega hoy?", evidence: [] };
  const kept = stripPickup(REPORTED, noAsk);
  assert(kept.includes("la entrega de hoy antes de las 2 p. m. no es posible.") && kept.includes("¿qué producto y color quieres llevar?"), kept);
  assertFalse(/Outlet|retir/i.test(kept), kept);
  const ask = { customerText: "¿dónde retiro?", evidence: [] };
  const fixed = stripPickup("Hola, Grecco. La sede para retirar es Caracas Outlet: Calle Imboca, Local K-5.", ask);
  assert(fixed.startsWith("Hola, Grecco.") && fixed.includes("Calle Miraima"), fixed);
  assertEquals(pickupFlags(fixed, ask), []);
  assertEquals(pickupFlags(kept, noAsk), []);
});
