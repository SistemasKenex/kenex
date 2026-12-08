import { assert, assertEquals } from "@std/assert";
import { caracas, ejecutar } from "./tools.ts";

const db = {} as never; // the Odoo/Cashea guards below answer before touching the database or the network

Deno.test("asistente: odoo_leer only reads allowlisted models", async () => {
  const r = await ejecutar("odoo_leer", { modelo: "res.users", campos: ["login"] }, db);
  assert(r.error && /no permitido/i.test(r.texto));
});

Deno.test("asistente: odoo_leer refuses identity documents and addresses", async () => {
  const r = await ejecutar("odoo_leer", { modelo: "res.partner", campos: ["name", "vat", "street"] }, db);
  assert(r.error && /vat/.test(r.texto) && /street/.test(r.texto));
});

Deno.test("asistente: odoo_leer needs explicit fields", async () => {
  const r = await ejecutar("odoo_leer", { modelo: "sale.order" }, db);
  assert(r.error);
});

Deno.test("asistente: cashea_orden validates the 9-digit number", async () => {
  const r = await ejecutar("cashea_orden", { orden: "12" }, db);
  assert(r.error);
});

Deno.test("asistente: unknown tool", async () => {
  const r = await ejecutar("borrar_todo", {}, db);
  assertEquals(r.error, true);
});

Deno.test("asistente: Caracas time", () => {
  assert(/07\/12\/2026/.test(caracas("2026-12-08T01:30:00Z") ?? ""));
});
