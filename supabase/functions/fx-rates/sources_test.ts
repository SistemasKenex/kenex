import { assertEquals, assertThrows } from "@std/assert";
import { addDays, parseBcvHome, parseDolarApi, parseVeNumber, todayIn } from "./sources.ts";

// Excerpt of the BCV home page as served on 5-dic-2026 (Saturday: the box already shows Monday's rate).
const BCV_HTML = `
<div id="euro" class="col-sm-12 col-xs-12 "><strong class="strong-tb">1013,25437333</strong></div>
<div id="dolar" class="col-sm-12 col-xs-12 ">
  <div class="field-content" ><div class="row recuadrotsmc"><div class="col-sm-6 col-xs-6">
  <img src="/sites/default/files/dollar-04_2.png" class="icono_bss_blanco1"><span> USD</span></div>
  <div class="col-sm-6 col-xs-6 centrado textp" > <strong class="strong-tb">936,35180000</strong>  </div></div></div>
</div>
<div class="pull-right dinpro center">
Fecha Valor: <span  property="dc:date" datatype="xsd:dateTime" content="2026-12-07T00:00:00-04:00" class="date-display-single">Lunes, 07 Diciembre  2026</span>`;

Deno.test("parseVeNumber", () => {
  assertEquals(parseVeNumber("936,35180000"), 936.3518);
  assertEquals(parseVeNumber("1.036,35"), 1036.35);
});

Deno.test("parseBcvHome takes the USD box and its fecha valor", () => {
  const r = parseBcvHome(BCV_HTML);
  assertEquals(r.source, "bcv");
  assertEquals(r.rate, 936.3518);
  assertEquals(r.valid_on, "2026-12-07");
});

Deno.test("parseBcvHome fails loudly if the layout changes", () => {
  assertThrows(() => parseBcvHome("<html>sin tasa</html>"));
  assertThrows(() => parseBcvHome(BCV_HTML.replace(/Fecha Valor:[\s\S]*/, "")));
});

Deno.test("parseDolarApi", () => {
  const r = parseDolarApi({ moneda: "USD", fuente: "oficial", promedio: 935.4819, fechaActualizacion: "2026-12-04T00:00:00-04:00" });
  assertEquals(r, { source: "fallback:dolarapi", rate: 935.4819, valid_on: "2026-12-04" });
  assertThrows(() => parseDolarApi({ promedio: null }));
});

Deno.test("todayIn uses Caracas time (UTC-4)", () => {
  assertEquals(todayIn("America/Caracas", new Date("2026-12-06T03:30:00Z")), "2026-12-05");
  assertEquals(todayIn("America/Caracas", new Date("2026-12-06T04:30:00Z")), "2026-12-06");
  assertEquals(addDays("2026-12-31", 1), "2027-01-01");
});
