import { assertEquals } from "@std/assert";
import { brandOf, casheaIdFromNote, channelOf } from "./orders_sync.ts";
import { noteFields } from "../commerce-lookup/order_detail.ts";

Deno.test("channelOf: Odoo sources of the online warehouse", () => {
  assertEquals(channelOf("CASHEA CUBITT", null), "cashea_app");
  assertEquals(channelOf("Cashea link Cubitt", null), "cashea_link");
  assertEquals(channelOf("SHOPIFY CASIO", "SCA8948"), "shopify");
  assertEquals(channelOf(null, "SCU28297"), "shopify");
  assertEquals(channelOf("Whatsapp Cubitt", null), "whatsapp");
  assertEquals(channelOf("MERCADOLIBRE", null), "mercadolibre");
  assertEquals(channelOf("Ventas Corporativas Online", null), "corporativo");
  assertEquals(channelOf(null, null), "otro");
});

Deno.test("brandOf: source or Shopify prefix", () => {
  assertEquals(brandOf("CASHEA CASIO", null), "casio");
  assertEquals(brandOf(null, "SCU1"), "cubitt");
  assertEquals(brandOf("Cubitt Marketplace", null), "cubitt");
  assertEquals(brandOf("CASHEA", null), null);
});

Deno.test("casheaIdFromNote: number in the Shopify note", () => {
  assertEquals(casheaIdFromNote("tasa: 1, cashea_order_id: 250667707, cashea_store_order_id: 250667707"), 250667707);
  assertEquals(casheaIdFromNote("telefono cliente: 04241889737"), null);
  assertEquals(casheaIdFromNote(null), null);
});

Deno.test("noteFields: pairs, empty values dropped, URLs kept whole", () => {
  const f = noteFields("nota del cliente: , cupon: , envio: ZOOM Retiro en agencia (agencia: ZOOM GUARENAS), costo envio: 5, guia ZOOM: 1725708060, etiqueta ZOOM: https://x.test/a?token=1");
  assertEquals(f.map((x) => x.key), ["envio", "costo envio", "guia ZOOM", "etiqueta ZOOM"]);
  assertEquals(f[0].value, "ZOOM Retiro en agencia (agencia: ZOOM GUARENAS)");
  assertEquals(f[3].value, "https://x.test/a?token=1");
});

import { addSecond, nextChangedPage } from "./orders_sync.ts";

Deno.test("addSecond: Odoo datetime format", () => {
  assertEquals(addSecond("2026-11-06 17:03:05"), "2026-11-06 17:03:06");
  assertEquals(addSecond("2026-12-31 23:59:59"), "2027-01-01 00:00:00");
});

Deno.test("nextChangedPage: a bulk write of 120 records in one second does not repeat pages", async () => {
  // fake Odoo: 120 records written in the same second (microseconds hidden), then 3 later ones
  const recs = [
    ...Array.from({ length: 120 }, (_, i) => ({ id: 1000 - i, write_date: "2026-11-06 17:03:05", us: i })),
    { id: 5, write_date: "2026-11-06 17:04:00", us: 0 },
    { id: 6, write_date: "2026-11-06 17:04:00", us: 1 },
    { id: 7, write_date: "2026-11-07 08:00:00", us: 0 },
  ];
  const full = (r: { write_date: string; us: number }) => `${r.write_date}.${String(r.us).padStart(6, "0")}`;
  const odoo = {
    searchRead: (_m: string, domain: unknown[], _f: string[], limit: number, order?: string) => {
      let rows = recs.filter((r) =>
        (domain as Array<[string, string, unknown]>).every(([f, op, v]) => {
          const c = f === "write_date" ? full(r).localeCompare(String(v)) : r.id - Number(v);
          if (op === ">=") return c >= 0;
          if (op === "<") return c < 0;
          if (op === ">") return c > 0;
          return true;
        })
      );
      rows = order === "id asc" ? rows.sort((a, b) => a.id - b.id) : rows.sort((a, b) => full(a).localeCompare(full(b)) || a.id - b.id);
      return Promise.resolve(rows.slice(0, limit).map(({ id, write_date }) => ({ id, write_date })) as never);
    },
  };
  const seen = new Set<number>();
  let cursor;
  for (let i = 0; i < 20; i++) {
    const pg = await nextChangedPage(odoo, "sale.order", [], [], cursor);
    if (!pg.rows.length) break;
    pg.rows.forEach((r) => seen.add(Number(r.id)));
    cursor = pg.cursor;
  }
  assertEquals(seen.size, 123);
});

import { toPlainText, toWhatsAppText, waMessageText } from "./meta.ts";

Deno.test("toWhatsAppText: markdown bold to WhatsApp bold", () => {
  assertEquals(toWhatsAppText("El **Terra** cuesta **55 USD**."), "El *Terra* cuesta *55 USD*.");
  assertEquals(toWhatsAppText("Precio: 5 * 2"), "Precio: 5 * 2");
  assertEquals(toPlainText("El **Terra**"), "El Terra");
});

Deno.test("waMessageText: non-text WhatsApp messages", () => {
  assertEquals(waMessageText({ type: "reaction", reaction: { emoji: "👍" } }), null);
  assertEquals(waMessageText({ type: "text", text: { body: "hola" } }), "hola");
  assertEquals(waMessageText({ type: "location", location: { latitude: 10.5, longitude: -66.9, name: "Sambil" } }), "📍 Ubicación compartida: Sambil\nhttps://maps.google.com/?q=10.5,-66.9");
  assertEquals(waMessageText({ type: "sticker", sticker: {} }), "[sticker]");
  assertEquals(waMessageText({ type: "contacts", contacts: [{ name: { formatted_name: "Ana" }, phones: [{ phone: "+58 414" }] }] }), "👤 Contacto compartido: Ana +58 414");
});
