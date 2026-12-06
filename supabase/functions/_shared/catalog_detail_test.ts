import { assert, assertEquals } from "jsr:@std/assert@1";
import { richTextToText } from "./text.ts";
import { productDetail } from "./shopify.ts";

Deno.test("richTextToText: paragraphs and list items from a Shopify rich_text metafield", () => {
  const v = JSON.stringify({ type: "root", children: [
    { type: "paragraph", children: [{ type: "text", value: "Control de temperatura:", bold: true }, { type: "text", value: " caliente 6 h, frío 12 h." }] },
    { type: "list", listType: "unordered", children: [
      { type: "list-item", children: [{ type: "text", value: "Capacidad:", bold: true }, { type: "text", value: " 20 oz" }] },
      { type: "list-item", children: [{ type: "text", value: "Material:", bold: true }, { type: "text", value: " acero inoxidable" }] },
    ] },
  ] });
  assertEquals(richTextToText(v), "Control de temperatura: caliente 6 h, frío 12 h.\n• Capacidad: 20 oz\n• Material: acero inoxidable");
  assertEquals(richTextToText(null), "");
});

Deno.test("productDetail: description + hero + benefits + specs (Coffee Mug said steel and 8 h hot on the page)", () => {
  const d = productDetail({
    descriptionHtml: "<p>Interior de cerámica y cuerpo de acero inoxidable de doble pared; calientes hasta por 8 horas.</p>",
    heroText: { value: "Elegante, compacto y duradero" },
    specifications: { value: JSON.stringify({ type: "root", children: [{ type: "list", children: [{ type: "list-item", children: [{ type: "text", value: "Capacidad: 12 oz" }] }] }] }) },
  });
  assert(d.includes("acero inoxidable"));
  assert(d.includes("8 horas"));
  assert(d.includes("Elegante"));
  assert(d.includes("• Capacidad: 12 oz"));
});
