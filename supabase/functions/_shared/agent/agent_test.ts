import { assert, assertEquals, assertFalse } from "@std/assert";
import type { CatalogItem } from "../catalog.ts";
import { parseWater, waterLabelEs } from "../catalog.ts";
const waterLabel50 = () => waterLabelEs(parseWater("Resistente al agua 50 m"));
import { STORES } from "../shopify.ts";
import { HaikuAgentEngine, SAFE_FALLBACK_TEXT } from "./engine.ts";
import { OUTPUT_SCHEMA, parseAgentOutput } from "./output.ts";
import { polishReply } from "./prompt.ts";
import { callCostUsd } from "./pricing.ts";
import { MemoryCatalogPort, MemoryKbPort } from "./ports_memory.ts";
import type { AgentPorts, AgentProfile, CommercePort, TurnInput } from "./types.ts";
import { extractAmounts, parseAmount, stripTeamMentions, verifyReply } from "./verify.ts";

// ── fixtures ──

const ITEM: CatalogItem = {
  productGid: "gid://shopify/Product/111",
  brand: "cubitt",
  handle: "aura-pro",
  title: "Cubitt AURA Pro",
  productType: "Reloj inteligente",
  vendor: "Cubitt",
  line: "AURA",
  tags: ["smartwatch"],
  status: "ACTIVE",
  url: "https://cubitt.com.ve/products/aura-pro",
  gender: "unisex",
  familyCode: null,
  modelNorm: null,
  specs: { water: parseWater("IP68"), caseMm: null, solar: false, bluetooth: true, gps: false, bullets: ["Pantalla AMOLED", "Llamadas Bluetooth"] },
  imageUrl: "https://cdn.shopify.com/aura.jpg",
  variants: [{
    variantGid: "gid://shopify/ProductVariant/222",
    legacyId: 222,
    sku: "CT-AURA-PRO-BK",
    title: "Black",
    colorOriginal: "Black",
    colorEs: "negro",
    priceUsd: 59,
    compareAtUsd: 79,
    available: true,
    lowStock: false,
    imageUrl: null,
  }],
  searchText: "cubitt aura pro reloj inteligente smartwatch negro black",
};

const PROFILE: AgentProfile = { version: 1, model: "claude-haiku-5-5", effort: "low", kbDigest: "Tono: usted.", learnedRules: [] };

function input(text: string, over: Partial<TurnInput> = {}): TurnInput {
  return {
    conversationId: "conv-test",
    country: "VE",
    brand: "cubitt",
    channel: "webchat",
    now: new Date("2026-12-05T14:00:00Z"),
    timezone: "America/Caracas",
    contact: {},
    identity: { level: 0, partnerIds: [], verifiedRefs: [], failedAttempts: 0 },
    history: [],
    inbound: [{ kind: "text", text }],
    ...over,
  };
}

const commerceStub: CommercePort = {
  identifyByPhone: () => Promise.resolve({ status: "none" } as any),
  ordersForPartners: () => Promise.resolve([]),
  findOrderByRef: () => {
    throw new Error("must not be called at identity level 0");
  },
  verifyDocLast4: () => Promise.resolve(false),
  dispatchForOrder: () => Promise.resolve({ dispatches: [], pickings: [] } as any),
  invoiceStatus: () => Promise.resolve({ statusEs: "", invoices: [] } as any),
  warrantyMoves: () => Promise.resolve([]),
};

const ports = (): AgentPorts => ({
  catalog: new MemoryCatalogPort(STORES["VE:cubitt"], [ITEM]),
  commerce: commerceStub,
  kb: new MemoryKbPort([]),
});

const usage = { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 3000, cache_creation_input_tokens: 0 };

function final(obj: Record<string, unknown>) {
  const out = {
    mode: "reply",
    text: "",
    no_reply_reason: "",
    cards: [],
    vertical: "ventas",
    intent: "ventas.precio",
    stage: "ventas.proposal_sent",
    products: [],
    order_refs: [],
    handoff: { needed: false, reason: "otro", summary: "" },
    ...obj,
  };
  return { stop_reason: "end_turn", usage, content: [{ type: "thinking", thinking: "", signature: "x" }, { type: "text", text: JSON.stringify(out) }] };
}

function toolUse(name: string, args: Record<string, unknown>, id = "tu_1") {
  return { stop_reason: "tool_use", usage, content: [{ type: "tool_use", id, name, input: args }] };
}

function fakeClient(script: any[], bodies: any[] = []) {
  let i = 0;
  return {
    messages: {
      create: (body: any) => {
        bodies.push(structuredClone(body));
        const r = script[i++];
        if (!r) throw new Error("script exhausted");
        return Promise.resolve(r);
      },
    },
  } as any;
}

// ── verify ──

Deno.test("verify: amounts parse in both locales", () => {
  assertEquals(parseAmount("1.234,56"), 1234.56);
  assertEquals(parseAmount("1,234.56"), 1234.56);
  assertEquals(parseAmount("148.879"), 148879);
  assertEquals(extractAmounts("Cuesta $59 o 59 USD, ref. Bs. 1.234,50"), [59, 59, 1234.5]);
});

Deno.test("verify: announcing a search without a tool is flagged (conv 1152)", () => {
  const ctx = { channel: "webchat" as const, evidence: [], customerText: "tienen termos de 1litro?", now: new Date(), timezone: "America/Caracas", toolsUsed: 0 };
  for (const t of ["Sí, revisemos los termos disponibles para ti. Un momento.", "Dame un segundo y te digo.", "Permíteme buscarlo.", "Ya lo reviso."]) {
    assert(verifyReply(t, ctx).flags.includes("promised_without_tool"), t);
  }
  assertFalse(verifyReply("Sí, revisemos los termos disponibles para ti. Un momento.", { ...ctx, toolsUsed: 1 }).flags.includes("promised_without_tool"));
  assertFalse(verifyReply("Tenemos el Tumbler de 40 oz. ¿Te lo muestro?", ctx).flags.includes("promised_without_tool"));
});

Deno.test("verify: asking for the order number is not a broken promise (conv 1245)", () => {
  const ctx = { channel: "webchat" as const, evidence: [], customerText: "Revisar un pedido", now: new Date(), timezone: "America/Caracas", toolsUsed: 0 };
  for (const t of [
    "¡Claro! Vamos a revisar tu pedido. ¿Me compartes el número de pedido? Puede empezar con SCU, SCA o S.",
    "Déjame revisarlo. ¿Me indicas el número de orden de Cashea?",
  ]) {
    assertFalse(verifyReply(t, ctx).flags.includes("promised_without_tool"), t);
  }
  assert(verifyReply("Vamos a revisar tu pedido. Un momento.", ctx).flags.includes("promised_without_tool"));
});

Deno.test("verify: order data sentences are not product denials; negated status is fine (conv 1183)", () => {
  const ev = ['{"pedido":"S73840","estado":"confirmado","despacho":[{"agencia":"MRW CASHEA","guia":null,"estado_envio":"Pendiente"}]}'];
  const ctx = { channel: "webchat" as const, evidence: ev, customerText: "256855612", now: new Date(), timezone: "America/Caracas", toolsUsed: 1, catalogSearched: false };
  const ok = "Tu pedido S73840 está confirmado y en preparación para envío por MRW. Aún no tenemos el número de guía; tu pedido todavía no ha sido enviado.";
  assertEquals(verifyReply(ok, ctx).flags, []);
  // a real product denial still needs the catalog
  assert(verifyReply("No tenemos relojes de pared.", ctx).flags.includes("denied_without_catalog"));
  // a negation is wrong when the evidence says it happened
  const sent = { ...ctx, evidence: ['{"despacho":[{"estado_envio":"Enviado"}]}'] };
  assert(verifyReply("Tu pedido aún no ha sido enviado.", sent).flags.includes("unbacked_status"));
  assertFalse(verifyReply("Tu pedido fue enviado por MRW.", sent).flags.includes("unbacked_status"));
});

Deno.test("verify: unbacked price, link, code, status are flagged", () => {
  const ctx = { channel: "webchat" as const, evidence: ['{"precio_usd":59,"link":"https://cubitt.com.ve/cart/222:1?utm_source=kenex"}'], customerText: "", now: new Date(), timezone: "America/Caracas" };
  assert(verifyReply("Cuesta $59. Aquí su link: https://cubitt.com.ve/cart/222:1?utm_source=kenex", ctx).ok);
  assertEquals(verifyReply("Cuesta $65", ctx).flags, ["unbacked_price"]);
  assert(verifyReply("Compre aquí https://cubitt.com.ve/products/otro", ctx).flags.includes("unbacked_link"));
  assert(verifyReply("Su guía es 4455667788123", ctx).flags.length > 0);
  assert(verifyReply("Su pedido ya fue entregado", ctx).flags.includes("unbacked_status"));
  assert(verifyReply("Use el código KENEX20 para su descuento", ctx).flags.includes("discount_code"));
  // PEN-15693: the office code of an agency is not a coupon; a coupon named like an agency still is
  const agencies = "Enviamos por MRW, ZOOM, TEALCA o DOMESA. Dime el nombre y el código de la oficina de destino.";
  assertFalse(verifyReply(agencies, ctx).flags.includes("discount_code"));
  assert(verifyReply("Usa el código ZOOM20 al pagar", ctx).flags.includes("discount_code"));
  assert(verifyReply("Lo consulté en Odoo", ctx).flags.includes("internal_leak"));
  assert(verifyReply("Le llega en 2 a 3 días", ctx).flags.includes("unbacked_delivery_time"));
  assert(verifyReply("x".repeat(1300), ctx).flags.includes("too_long"));
});

Deno.test("verify: refs typed by the customer and evidence statuses are fine", () => {
  const ctx = { channel: "whatsapp" as const, evidence: ['{"pedido":"SCU29382","estado_envio":"Enviado","guia":"YM12345678"}'], customerText: "donde esta mi pedido SCU29382", now: new Date(), timezone: "America/Caracas" };
  const r = verifyReply("Su pedido SCU29382 fue enviado por Yummy, guía YM12345678.", ctx);
  assert(r.ok, r.details.join(" | "));
});

// ── output ──

Deno.test("output: schema has no unsupported keywords and parser fails closed", () => {
  const s = JSON.stringify(OUTPUT_SCHEMA);
  assertFalse(/minimum|maximum|minLength|maxLength|maxItems/.test(s));
  let threw = false;
  try {
    parseAgentOutput('{"mode":"reply","text":"hola"}');
  } catch {
    threw = true;
  }
  assert(threw);
});

Deno.test("pricing: haiku 5.5 small-prompt rate", () => {
  const c = callCostUsd("claude-haiku-5-5", { input_tokens: 50_000, output_tokens: 0 });
  assertEquals(Math.round(c * 1e6) / 1e6, 0.005);
  const c2 = callCostUsd("claude-haiku-5-5", { input_tokens: 1000, output_tokens: 1000, cache_read_input_tokens: 10_000 });
  assertEquals(Math.round(c2 * 1e7) / 1e7, 0.0007); // 0.0001 + 0.0005 + 0.0001
  const long = callCostUsd("claude-haiku-5-5", { input_tokens: 200_000, output_tokens: 0 });
  assertEquals(Math.round(long * 1e6) / 1e6, 0.1); // > 100K prompt → $0.50/MTok
});

// ── engine with a scripted client ──

Deno.test("engine: tool loop → card built from tool data, cost and cache settings", async () => {
  const bodies: any[] = [];
  const client = fakeClient([
    toolUse("catalog_search", { query: "aura pro", color: "negro" }),
    final({ text: "¡Buen día! El AURA Pro en negro cuesta $59 y está disponible.", cards: [{ product_id: "111", variant_id: "222" }], products: ["AURA Pro"] }),
  ], bodies);
  const r = await new HaikuAgentEngine({ client }).runTurn(input("tienen el aura pro en negro? cuanto cuesta"), ports(), PROFILE);
  assertEquals(r.outcome, "answered");
  assertEquals(r.reply?.cards.length, 1);
  assertEquals(r.reply?.cards[0].priceUsd, 59);
  assert(r.reply!.cards[0].url.includes("utm_content=conv-test"));
  assertEquals(r.modelCalls, 2);
  assert(r.costUsd > 0);
  // request shape
  assertEquals(bodies[0].thinking, { type: "adaptive" });
  assertEquals(bodies[0].output_config.effort, "low");
  assertEquals(bodies[0].system.at(-1).cache_control, { type: "ephemeral" });
  assertFalse("temperature" in bodies[0]);
  assertEquals(bodies[1].messages.at(-1).content[0].type, "tool_result");
  // thinking blocks are passed back unchanged
  assertEquals(bodies[1].messages[1].role, "assistant");
});

Deno.test("engine: invented price → two rewrites → still invented → blocked + handoff", async () => {
  const bodies: any[] = [];
  const client = fakeClient([
    final({ text: "Cuesta $99." }),
    final({ text: "Cuesta $98." }),
    final({ text: "Cuesta $97." }),
  ], bodies);
  const r = await new HaikuAgentEngine({ client }).runTurn(input("cuanto cuesta el aura pro"), ports(), PROFILE);
  assertEquals(r.outcome, "blocked");
  assertEquals(r.reply?.text, SAFE_FALLBACK_TEXT);
  assertEquals(r.handoff?.reason, "verificador_bloqueo");
  assertEquals(bodies[1].messages.at(-1).role, "system");
  assertEquals(bodies[2].effort ?? bodies[2].output_config.effort, "medium"); // second rewrite one step up
});

Deno.test("engine: second rewrite rescues a blocked draft (Gabriel 6-dic: reprocess, never leave without an answer)", async () => {
  const client = fakeClient([
    final({ text: "Cuesta $99." }),
    final({ text: "Cuesta $98." }),
    final({ text: "No tengo ese precio confirmado ahora mismo. ¿Te muestro los modelos disponibles?" }),
  ]);
  const r = await new HaikuAgentEngine({ client }).runTurn(input("cuanto cuesta el aura pro"), ports(), PROFILE);
  assertEquals(r.outcome, "answered");
  assert(r.guardFlags.includes("rewrite2:unbacked_price"));
  assertFalse(r.reply!.text.includes("$"));
});

Deno.test("engine: rewrite that fixes the problem is sent", async () => {
  const client = fakeClient([
    final({ text: "Cuesta $99." }),
    toolUse("catalog_search", { query: "aura pro" }),
    final({ text: "El AURA Pro cuesta $59." }),
  ]);
  const r = await new HaikuAgentEngine({ client }).runTurn(input("cuanto cuesta el aura pro"), ports(), PROFILE);
  assertEquals(r.outcome, "answered");
  assert(r.guardFlags.includes("rewrite:unbacked_price"));
});

Deno.test("orders: the number is enough to search (status + dispatch, no amounts); not found twice → person", async () => {
  const order = {
    id: 1, ref: "S75231", partnerId: 9, state: "sale", stateEs: "confirmado", date: "2026-12-04", brand: [], invoiceStatus: "no",
    invoiceStatusEs: "sin facturar", amountTotal: 120, currency: "USD", dispatchIds: [], invoiceIds: [], kind: "odoo_sale", casheaRef: "260182162",
  };
  const seen: string[] = [];
  const commerce: CommercePort = {
    ...commerceStub,
    findOrderByRef: (ref: string) => {
      seen.push(ref);
      return Promise.resolve(ref.startsWith("260182162") ? order as any : null);
    },
    dispatchForOrder: () => Promise.resolve({ dispatches: [{ agency: "MRW", category: "envio", trackingCode: "123456", status: "Enviado", date: "2026-12-05" }], pickings: [] } as any),
  };
  const p = { ...ports(), commerce };
  const c1 = fakeClient([
    toolUse("odoo_order_by_ref", { order_ref: "260182162 de cashea" }),
    final({ text: "Tu pedido está confirmado y salió por MRW con la guía 123456.", vertical: "pedidos", intent: "pedido.estado", stage: "pedidos.answered" }),
  ]);
  const r1 = await new HaikuAgentEngine({ client: c1 }).runTurn(input("la orden fue la 260182162 de cashea"), p, PROFILE);
  assertEquals(seen[0], "260182162");
  assertEquals(r1.toolCalls[0].orderLookup?.found, true);
  assert(r1.toolCalls[0].summary.includes("pedido_conocido"));
  assertFalse(r1.toolCalls[0].summary.includes("monto_total"));
  assertEquals(r1.identity.level, 0); // nothing verified by the number alone

  const c2 = fakeClient([
    toolUse("odoo_order_by_ref", { order_ref: "SCU11111" }),
    final({ text: "No encontré ese pedido. ¿Me confirmas el número?", vertical: "pedidos", intent: "pedido.estado", stage: "pedidos.answered" }),
  ]);
  const r2 = await new HaikuAgentEngine({ client: c2 }).runTurn(input("mi pedido es SCU11111"), p, PROFILE);
  assert(r2.toolCalls[0].summary.includes("no_encontrado"));
  assertEquals(r2.identity.lookupMisses, 1);
  const c3 = fakeClient([
    toolUse("odoo_order_by_ref", { order_ref: "SCU22222" }),
    final({ text: "Tampoco aparece.", vertical: "pedidos", intent: "pedido.estado", stage: "pedidos.answered" }),
  ]);
  const r3 = await new HaikuAgentEngine({ client: c3 }).runTurn(input("perdón, es SCU22222", { identity: r2.identity }), p, PROFILE);
  assert(r3.toolCalls[0].summary.includes("pedido_no_encontrado"));
});

Deno.test("orders: a Cashea order says where it was bought (app vs web: different exit times, conv 1248, 1274)", async () => {
  const order = {
    id: 2, ref: "S74390", partnerId: 9, state: "draft", stateEs: "por confirmar", date: "2026-12-02", brand: [], invoiceStatus: "no",
    invoiceStatusEs: "sin facturar", amountTotal: 40, currency: "USD", dispatchIds: [], invoiceIds: [], kind: "odoo_sale", casheaRef: "257963007",
  };
  const commerce: CommercePort = {
    ...commerceStub,
    findOrderByRef: () => Promise.resolve(order as any),
    dispatchForOrder: () => Promise.resolve({ dispatches: [], pickings: [] } as any),
  };
  const asked: string[] = [];
  const cashea = { find: () => Promise.resolve({ found: false, scanned: 0 }), channel: (id: string) => (asked.push(id), Promise.resolve("IN_APP")) };
  const c = fakeClient([
    toolUse("odoo_order_by_ref", { order_ref: "257963007" }),
    final({ text: "Tu pedido de la app de Cashea está por confirmar.", vertical: "pedidos", intent: "pedido.estado", stage: "pedidos.answered" }),
  ]);
  const r = await new HaikuAgentEngine({ client: c }).runTurn(input("257963007"), { ...ports(), commerce, cashea }, PROFILE);
  assertEquals(asked, ["257963007"]);
  assert(r.toolCalls[0].summary.includes('"compra_cashea":"app de Cashea"'), r.toolCalls[0].summary);
  const { casheaChannelEs } = await import("../cashea.ts");
  assertEquals(casheaChannelEs("WEB_CHECKOUT"), "tienda en línea");
  assertEquals(casheaChannelEs("REMOTE"), "venta a distancia por Cashea");
  assertEquals(casheaChannelEs(null), null);
});

Deno.test("orders: the order lists what was bought, named and colored from the catalog SKU, without prices (conv 1266)", async () => {
  const order = {
    id: 4, ref: "S74370", partnerId: 9, state: "sale", stateEs: "confirmado", date: "2026-12-06", brand: [], invoiceStatus: "no",
    invoiceStatusEs: "sin facturar", amountTotal: 75, currency: "USD", dispatchIds: [], invoiceIds: [], kind: "odoo_sale", casheaRef: "257881078",
  };
  const commerce: CommercePort = {
    ...commerceStub,
    findOrderByRef: () => Promise.resolve(order as any),
    orderLines: () => Promise.resolve([{ code: "ct-aura-pro-bk", name: "CT-AURA-PRO-BK", qty: 1 }, { code: "CT-OTRO-9", name: "CT-OTRO-9", qty: 2 }]),
  };
  const bodies: any[] = [];
  const c = fakeClient([
    toolUse("odoo_order_by_ref", { order_ref: "257881078" }),
    final({ text: "Tu pedido trae el Cubitt AURA Pro en color Black (negro).", vertical: "pedidos", intent: "pedido.estado", stage: "pedidos.answered" }),
  ], bodies);
  const r = await new HaikuAgentEngine({ client: c }).runTurn(input("de qué color es el reloj de mi pedido 257881078"), { ...ports(), commerce }, PROFILE);
  const s = r.toolCalls[0].summary;
  assert(s.includes('"producto":"Cubitt AURA Pro","color":"Black (negro)","cantidad":1'), s);
  assert(s.includes('"producto":"CT-OTRO-9","cantidad":2'), s);
  assert(JSON.stringify(bodies[1].messages).includes("Es postventa, no una venta"));
  assertFalse(s.includes("59"), s); // no price at status access
  const { lineCode } = await import("../odoo.ts");
  assertEquals(lineCode("[CT-PWANC4] Power Headphones"), "CT-PWANC4");
  assertEquals(lineCode("CT-PWANC4"), "CT-PWANC4");
  assertEquals(lineCode("Tumbler Spill-Free - Sand - Sand"), null);
  const { colorToEs } = await import("../catalog.ts");
  assertEquals(colorToEs("Rosewood"), "rosado claro");
  assertEquals(colorToEs("Deep Burgundy"), "vinotinto");
  assertEquals(colorToEs("Gun Metal"), "gris");
});

Deno.test("orders: a delivered or in-transit dispatch without a label is not «aún no salió» (7-dic review)", async () => {
  const order = {
    id: 3, ref: "S70001", partnerId: 9, state: "sale", stateEs: "confirmado", date: "2026-11-20", brand: [], invoiceStatus: "no",
    invoiceStatusEs: "sin facturar", amountTotal: 40, currency: "USD", dispatchIds: [1], invoiceIds: [], kind: "odoo_sale", casheaRef: "254000111",
  };
  for (const status of ["Entregado", "En ruta"]) {
    const commerce: CommercePort = {
      ...commerceStub,
      findOrderByRef: () => Promise.resolve(order as any),
      dispatchForOrder: () => Promise.resolve({
        dispatches: [{ id: 1, dispatch: "DSP/1", agency: "MRW CASHEA", category: "Nacional", trackingCode: "CS-0015", status, date: "2026-11-21", labelAt: null, labelAtUtc: null, shipped: true }],
        pickings: [],
      } as any),
    };
    const c = fakeClient([
      toolUse("odoo_dispatch", { order_ref: "S70001" }),
      final({ text: "Tu pedido ya salió.", vertical: "pedidos", intent: "pedido.estado", stage: "pedidos.answered" }),
    ]);
    const r = await new HaikuAgentEngine({ client: c }).runTurn(input("y mi pedido S70001?"), { ...ports(), commerce }, PROFILE);
    const s = r.toolCalls[0].summary;
    assert(!s.includes("aún no salió"), s);
    assert(s.includes("nota"), "la nota debe quedar dentro del resumen: " + s);
  }
});

Deno.test("orders: shipping-label photo + MRW number read from the label (Cashea), sent once", async () => {
  const order = {
    id: 1, ref: "S74376", partnerId: 9, state: "sale", stateEs: "confirmado", date: "2026-12-02", brand: [], invoiceStatus: "no",
    invoiceStatusEs: "sin facturar", amountTotal: 40, currency: "USD", dispatchIds: [10924], invoiceIds: [], kind: "odoo_sale", casheaRef: "257901650",
  };
  const commerce: CommercePort = {
    ...commerceStub,
    findOrderByRef: () => Promise.resolve(order as any),
    dispatchForOrder: () => Promise.resolve({
      dispatches: [{
        id: 10924, dispatch: "DSP/2026/10924", agency: "MRW CASHEA", category: "Nacional", trackingCode: "CS-001552666261202164732199640",
        status: "Enviado", date: "2026-12-02", labelAt: "2026-12-06 12:23", labelAtUtc: "2026-12-06T16:23:00.000Z", shipped: false,
      }],
      pickings: [],
    } as any),
  };
  const asked: number[] = [];
  const labels = { trackingNumber: (d: { id: number }) => (asked.push(d.id), Promise.resolve("303100502000089")) };
  const p = { ...ports(), commerce, labels };
  const c1 = fakeClient([
    toolUse("odoo_order_by_ref", { order_ref: "257901650" }),
    final({ text: "Tu pedido salió por MRW el 6 de diciembre. Tu guía de MRW es 303100502000089; te adjunto la foto de la guía.", vertical: "pedidos", intent: "pedido.estado", stage: "pedidos.answered" }),
  ]);
  const r1 = await new HaikuAgentEngine({ client: c1 }).runTurn(input("la guía de mrw de mi pedido 257901650"), p, PROFILE);
  assertEquals(asked, [10924]);
  assert(r1.toolCalls[0].summary.includes("303100502000089"));
  assert(r1.toolCalls[0].summary.includes("codigo_cashea"));
  assert(r1.toolCalls[0].summary.includes("fecha_salida"));
  assert(r1.toolCalls[0].summary.includes('"fecha_salida":"domingo, 6 d')); // weekday written out (conv 1263)
  assertEquals(r1.reply?.labels, [{ dispatchId: 10924, labelAtUtc: "2026-12-06T16:23:00.000Z", agency: "MRW CASHEA", tracking: "303100502000089" }]);

  // already sent in this conversation → not attached again
  const c2 = fakeClient([
    toolUse("odoo_order_by_ref", { order_ref: "257901650" }),
    final({ text: "La guía de MRW es 303100502000089.", vertical: "pedidos", intent: "pedido.estado", stage: "pedidos.answered" }),
  ]);
  const r2 = await new HaikuAgentEngine({ client: c2 }).runTurn(input("¿me repites la guía?", { sentLabels: [10924] }), p, PROFILE);
  assertEquals(r2.reply?.labels, []);
});

Deno.test("orders: the carrier printed on the label wins over Odoo's agency (PEN-15630: changed MRW → Zoom)", async () => {
  const order = {
    id: 82465, ref: "SCU30087", partnerId: 9, state: "sale", stateEs: "confirmado", date: "2026-12-06", brand: [], invoiceStatus: "invoiced",
    invoiceStatusEs: "facturado", amountTotal: 46817.59, currency: "VES", dispatchIds: [13331], invoiceIds: [], kind: "odoo_sale",
  };
  const dispatch = (agency: string) => ({
    dispatches: [{
      id: 13331, dispatch: "DSP/2026/13331", agency, category: "Nacional", trackingCode: "1731199702",
      status: "Pendiente", date: "2026-12-07", labelAt: "2026-12-09 15:57", labelAtUtc: "2026-12-09T19:57:39.000Z", shipped: true,
    }],
    pickings: [],
  });
  const run = async (agency: string, carrier: string | null) => {
    const commerce: CommercePort = { ...commerceStub, findOrderByRef: () => Promise.resolve(order as any), dispatchForOrder: () => Promise.resolve(dispatch(agency) as any) };
    const labels = { trackingNumber: () => Promise.resolve(null), carrier: () => Promise.resolve(carrier) };
    const c = fakeClient([
      toolUse("odoo_dispatch", { order_ref: "SCU30087" }),
      final({ text: "Tu pedido va por Zoom, guía 1731199702.", vertical: "pedidos", intent: "pedido.estado", stage: "pedidos.answered" }),
    ]);
    return await new HaikuAgentEngine({ client: c }).runTurn(input("estatus de mi pedido SCU30087"), { ...ports(), commerce, labels }, PROFILE);
  };
  // Odoo says MRW, the label is ZOOM → Nova is told ZOOM, with a note that the change is already done
  const r = await run("MRW", "ZOOM");
  const s = r.toolCalls[0].summary;
  assert(s.includes('"agencia":"ZOOM"'), s);
  assert(!s.includes('"agencia":"MRW"'), s);
  assert(s.includes("ese cambio ya está hecho"), s);
  assertEquals(r.reply?.labels?.[0]?.agency, "ZOOM");
  // label agrees with Odoo (MRW CASHEA / MRW) or is unreadable → Odoo's agency as before, no note
  for (const [agency, carrier] of [["MRW CASHEA", "MRW"], ["MRW", null], ["MRW", "OTRA"]] as const) {
    const r2 = await run(agency, carrier);
    const s2 = r2.toolCalls[0].summary;
    assert(s2.includes(`"agencia":"${agency}"`), s2);
    assert(!s2.includes("La guía impresa es de"), s2);
  }
});

Deno.test("orders: free text in Odoo's «Guía» is not given as the tracking; the label is read (conv 1246)", async () => {
  const { plausibleTracking } = await import("./tools.ts");
  assert(plausibleTracking("303100511000463"));
  assert(plausibleTracking("3031-0051-1000"));
  assertFalse(plausibleTracking("audifonos"));
  assertFalse(plausibleTracking("dia lunes"));
  const order = {
    id: 2, ref: "S70435", partnerId: 9, state: "sale", stateEs: "confirmado", date: "2026-11-28", brand: [], invoiceStatus: "no",
    invoiceStatusEs: "sin facturar", amountTotal: 40, currency: "USD", dispatchIds: [6968], invoiceIds: [], kind: "odoo_sale", casheaRef: "254919424",
  };
  const commerce: CommercePort = {
    ...commerceStub,
    findOrderByRef: () => Promise.resolve(order as any),
    dispatchForOrder: () => Promise.resolve({
      dispatches: [{ id: 6968, agency: "MRW", category: "Nacional", trackingCode: "audifonos", status: "Enviado", date: "2026-11-28",
        labelAt: "2026-11-29 08:51", labelAtUtc: "2026-11-29T12:51:00.000Z", shipped: true }],
      pickings: [],
    } as any),
  };
  const asked: number[] = [];
  const labels = { trackingNumber: (d: { id: number }) => (asked.push(d.id), Promise.resolve("303100511000463")) };
  const c = fakeClient([
    toolUse("odoo_order_by_ref", { order_ref: "254919424" }),
    final({ text: "Tu pedido salió por MRW. Tu guía es 303100511000463.", vertical: "pedidos", intent: "pedido.estado", stage: "pedidos.answered" }),
  ]);
  const r = await new HaikuAgentEngine({ client: c }).runTurn(input("254919424"), { ...ports(), commerce, labels }, PROFILE);
  assertEquals(asked, [6968]);
  assert(r.toolCalls[0].summary.includes("303100511000463"));
  assertFalse(r.toolCalls[0].summary.includes("audifonos"));
  assertEquals(r.reply?.labels?.[0]?.tracking, "303100511000463");
});

Deno.test("orders: Cashea number of a web purchase is found through the Shopify note (conv 1251)", async () => {
  const web = {
    id: 78315, ref: "SCU29441", partnerId: 9, state: "sale", stateEs: "confirmado", date: "2026-11-29", brand: [], invoiceStatus: "no",
    invoiceStatusEs: "sin facturar", amountTotal: 29, currency: "USD", dispatchIds: [], invoiceIds: [], kind: "shopify_cubitt",
  };
  const asked: string[] = [];
  const commerce: CommercePort = {
    ...commerceStub,
    findOrderByRef: (ref: string) => (asked.push(ref), Promise.resolve(ref === "SCU29441" ? web as any : null)),
  };
  const webOrders = { nameByCasheaId: (id: string) => Promise.resolve(id === "255963589" ? "SCU29441" : null) };
  const c = fakeClient([
    toolUse("odoo_order_by_ref", { order_ref: "255963589" }),
    final({ text: "Encontré tu pedido SCU29441: está confirmado.", vertical: "pedidos", intent: "pedido.estado", stage: "pedidos.answered" }),
  ]);
  const r = await new HaikuAgentEngine({ client: c }).runTurn(input("255963589"), { ...ports(), commerce, webOrders }, PROFILE);
  assertEquals(asked, ["255963589", "SCU29441"]);
  assert(r.toolCalls[0].summary.includes("SCU29441"));
  assert(r.toolCalls[0].summary.includes("255963589")); // orden_cashea
  assertEquals(r.outcome, "answered");
});

Deno.test("orders: a Cashea number in neither Odoo nor Shopify is checked in Cashea on its own (7-dic)", async () => {
  const { casheaRowFromApi } = await import("../cashea.ts");
  const row = casheaRowFromApi({
    identifierNumber: 255963589, createdAt: "2026-11-29T19:34:00Z", status: { name: "IN_PROGRESS" }, deliveryStatus: "TO_DELIVER",
    channel: "WEB_CHECKOUT", store: { name: "Ecommerce Cubitt" }, amount: 29, paymentDetails: { user: { fullName: "X", identificationNumber: "V1" } },
    orderProducts: [{ product: { name: "Cubitt AURA Pro" }, quantity: 1 }],
  }, "cubitt");
  assertEquals(row?.order_id, 255963589);
  assertEquals(row?.products, [{ name: "Cubitt AURA Pro", qty: 1 }]);
  assertFalse(JSON.stringify(row).includes("V1")); // no buyer data
  const commerce: CommercePort = { ...commerceStub, findOrderByRef: () => Promise.resolve(null) };
  const cashea = { find: () => Promise.resolve({ found: true, scanned: 0, status: "IN_PROGRESS", deliveryStatus: "TO_DELIVER", channel: "WEB_CHECKOUT", store: "Ecommerce Cubitt", createdAt: "2026-12-06T10:00:00Z", products: [{ name: "Cubitt AURA Pro", qty: 1 }] }) };
  const c = fakeClient([
    toolUse("odoo_order_by_ref", { order_ref: "261000111" }),
    final({ text: "Tu orden de Cashea está en proceso y aún no aparece en nuestro registro de pedidos.", vertical: "pedidos", intent: "pedido.estado", stage: "pedidos.answered" }),
  ]);
  const r = await new HaikuAgentEngine({ client: c }).runTurn(input("261000111"), { ...ports(), commerce, cashea }, PROFILE);
  assert(r.toolCalls[0].summary.includes("orden_cashea_encontrada"));
  assert(r.toolCalls[0].summary.includes("tienda en línea"));
  assertEquals(r.identity.lookupMisses ?? 0, 0);
});

Deno.test("orders: label picking and the double reading of the tracking number", async () => {
  const { pickLabels } = await import("./tools.ts");
  const { agreedTrackingNumber } = await import("../dispatch_label.ts");
  const cand = [{ dispatchId: 1, labelAtUtc: "x", agency: "MRW", tracking: "303101200008670", numbers: ["303101200008670"] }];
  assertEquals(pickLabels("Tu guía es 3031 0120 0008 670", cand).length, 1); // spaced digits still match
  assertEquals(pickLabels("Aquí tienes la guía de tu envío.", cand).length, 1); // only one dispatch, talks about the guide
  assertEquals(pickLabels("Tu pedido está confirmado.", cand).length, 0);
  assertEquals(pickLabels("Tu guía es 303101200008670", cand, [1]).length, 0);
  assertEquals(agreedTrackingNumber("303100502000089", "303100502000089"), "303100502000089");
  assertEquals(agreedTrackingNumber("303100502000089", "303100502000088"), null);
  assertEquals(agreedTrackingNumber("", ""), null);
});

Deno.test("orders: Cashea numbers parse with or without store suffix; cédula-like 7 digits do not", async () => {
  const { parseOrderRef } = await import("../odoo.ts");
  assertEquals(parseOrderRef("249577173"), { kind: "cashea", ref: "249577173" });
  assertEquals(parseOrderRef("260182162-638"), { kind: "cashea", ref: "260182162" });
  assertEquals(parseOrderRef("Cashea 260182162"), { kind: "cashea", ref: "260182162" });
  assertEquals(parseOrderRef("SCU30123")?.kind, "shopify_cubitt");
  assertEquals(parseOrderRef("1234567"), null);
});

Deno.test("engine: refusal → safe handoff, nothing invented", async () => {
  const client = fakeClient([{ stop_reason: "refusal", usage, content: [] }]);
  const r = await new HaikuAgentEngine({ client }).runTurn(input("..."), ports(), PROFILE);
  assertEquals(r.outcome, "handoff");
  assertEquals(r.handoff?.reason, "refusal");
});

Deno.test("engine: API failure → error, no reply (fail closed)", async () => {
  const client = { messages: { create: () => Promise.reject(new Error("overloaded")) } } as any;
  const r = await new HaikuAgentEngine({ client }).runTurn(input("hola"), ports(), PROFILE);
  assertEquals(r.outcome, "error");
  assertEquals(r.reply, null);
});

Deno.test("engine: handoff tool is recorded", async () => {
  const client = fakeClient([
    toolUse("handoff_to_human", { reason: "pide_persona", summary: "Cliente pide hablar con una persona." }),
    final({ text: "Claro, le paso con una persona del equipo, que le escribirá por aquí.", vertical: "info", intent: "otro", stage: "info.inquiry", handoff: { needed: true, reason: "pide_persona", summary: "Pide persona." } }),
  ]);
  const r = await new HaikuAgentEngine({ client }).runTurn(input("quiero hablar con una persona"), ports(), PROFILE);
  assertEquals(r.outcome, "handoff");
  assertEquals(r.handoff?.reason, "pide_persona");
});

Deno.test("verify: fault admission is flagged, calm validation is not", () => {
  const ctx = { channel: "whatsapp" as const, evidence: [], customerText: "", now: new Date(), timezone: "America/Caracas" };
  for (const bad of ["Tiene toda la razón, fue un error nuestro.", "Lamentamos el mal servicio.", "Es inaceptable lo que pasó.", "Le pedimos disculpas por las molestias ocasionadas.", "Tienes razón", "Le vamos a reembolsar"]) {
    assert(verifyReply(bad, ctx).flags.includes("fault_admission"), bad);
  }
  assert(verifyReply("Estamos aquí para ayudarle. Ya estoy revisando su caso y le paso con un asesor.", ctx).ok);
});

Deno.test("polish: greeting forced on first message, comma capitalization fixed", () => {
  const first = { brand: "cubitt", history: [] } as unknown as TurnInput;
  const later = { brand: "casio", history: [{ author: "agent", text: "hola", at: "" }] } as unknown as TurnInput;
  assertEquals(
    polishReply("Hola, con gusto te ayudo. Primero probemos esto.", first, "Nova"),
    "¡Hola! Recibe un cordial saludo del Team Cubitt. Soy Nova, asistente virtual de Cubitt.\nCon gusto te ayudo. Primero probemos esto.",
  );
  assertEquals(
    polishReply("¡Hola, María! Tengo estas opciones.", first, "Nova"),
    "¡Hola! Recibe un cordial saludo del Team Cubitt. Soy Nova, asistente virtual de Cubitt.\nTengo estas opciones.",
  );
  const greeted = "¡Hola! Recibe un cordial saludo del Team Cubitt. Soy Nova, asistente virtual de Cubitt. ¿En qué te ayudo?";
  assertEquals(polishReply(greeted, first, "Nova"), greeted);
  assertEquals(polishReply("Entiendo, Gracias por avisarnos. Claro, Prueba, te paso.", later, "Nova"), "Entiendo, gracias por avisarnos. Claro, Prueba, te paso.");
  assertEquals(polishReply("Te esperamos en Caracas, La Guaira o Valencia.", later, "Nova"), "Te esperamos en Caracas, La Guaira o Valencia.");
});

Deno.test("polish: a nameless customer is never called by the brand (6-dic)", () => {
  const later = { brand: "cubitt", history: [{ author: "agent", text: "hola", at: "" }] } as unknown as TurnInput;
  assertEquals(polishReply("Gracias, Cubitt, tu identidad quedó verificada.", later, "Nova"), "Gracias, tu identidad quedó verificada.");
  assertEquals(polishReply("¡Perfecto, Casio! Ya lo reviso.", later, "Nova"), "¡Perfecto! Ya lo reviso.");
  for (const ok of ["Claro, Casio tiene garantía de un año.", "Gracias por elegir Cubitt.", "Soy Nova, asistente virtual de Cubitt.", "Gracias, María, ya lo reviso."]) {
    assertEquals(polishReply(ok, later, "Nova"), ok);
  }
});

Deno.test("verify: promised person without handoff, only those sentences are dropped (6-dic)", () => {
  const ctx = { channel: "webchat" as const, evidence: [], customerText: "", now: new Date(), timezone: "America/Caracas", handoffActive: false };
  const draft = "Tu pedido S74938 está facturado. Factura FV/2026/06537 del 5 de diciembre, pendiente de pago. Una persona del equipo te escribirá para enviarte el PDF.";
  assert(verifyReply(draft, ctx).flags.includes("team_mention_without_handoff"));
  const kept = stripTeamMentions(draft);
  assertEquals(kept, "Tu pedido S74938 está facturado. Factura FV/2026/06537 del 5 de diciembre, pendiente de pago.");
  assertFalse(verifyReply(kept, ctx).flags.includes("team_mention_without_handoff"));
  const offer = "Si quieres el PDF, te paso con una persona del equipo para que te lo envíe.";
  assertEquals(stripTeamMentions(offer), offer);
});

Deno.test("hours: schedule text and next opening", async () => {
  const { hoursText, time12 } = await import("./hours.ts");
  assertEquals(time12("09:00"), "9:00 a. m.");
  assertEquals(time12("17:00"), "5:00 p. m.");
  assertEquals(time12("14:00"), "2:00 p. m.");
  const schedule = [1, 2, 3, 4, 5].map((d) => ({ weekday: d, open: "09:00", close: "17:00" })).concat([{ weekday: 6, open: "09:00", close: "14:00" }]);
  // Saturday 5-dic-2026 18:00 Caracas (22:00 UTC) → Monday 7-dic 9:00
  const sat = hoursText({ timezone: "America/Caracas", open_now: false, next_open: "2026-12-07T13:00:00Z", next_open_local: "2026-12-07T09:00", schedule, holidays: [] }, new Date("2026-12-05T22:00:00Z"))!;
  assertEquals(sat.schedule, "lunes a viernes de 9:00 a. m. a 5:00 p. m.; sábados de 9:00 a. m. a 2:00 p. m.; domingos sin atención (hora de Venezuela)");
  assertEquals(sat.nextOpen, "el lunes 7 de diciembre a partir de las 9:00 a. m.");
  // Sunday → tomorrow Monday
  const sun = hoursText({ timezone: "America/Caracas", open_now: false, next_open: "2026-12-07T13:00:00Z", next_open_local: "2026-12-07T09:00", schedule, holidays: [] }, new Date("2026-12-06T15:00:00Z"))!;
  assertEquals(sun.nextOpen, "mañana lunes a partir de las 9:00 a. m.");
  // Monday 7:00 → today
  const mon = hoursText({ timezone: "America/Caracas", open_now: false, next_open: "2026-12-07T13:00:00Z", next_open_local: "2026-12-07T09:00", schedule, holidays: [] }, new Date("2026-12-07T11:00:00Z"))!;
  assertEquals(mon.nextOpen, "hoy a partir de las 9:00 a. m.");
  assertEquals(hoursText({ timezone: "America/Caracas", open_now: true, next_open: null, next_open_local: null, schedule, holidays: [] }, new Date())!.nextOpen, null);
});

Deno.test("warranty: processing intent hands off, policy questions do not", async () => {
  const { mentionsWarrantyClaim } = await import("./prompt.ts");
  const claims = [
    "quiero la garantía", "quiero hacer válida la garantía de mi reloj", "necesito reclamar la garantía",
    "mi reloj está defectuoso", "el aura 2 no sirve", "me llegó dañado", "quiero un cambio del reloj",
    "que me lo cambien por favor", "necesito un reemplazo", "no carga, quiero que me lo cambien",
    "no enciende, lo pueden revisar por garantía?", "cómo va mi garantía?", "qué pasó con el caso de garantía que abrí",
  ];
  const info = [
    "cuánto dura la garantía?", "qué cubre la garantía?", "la garantía incluye la correa?", "el aura pro 2 tiene garantía?",
    "cuáles son los requisitos para hacer válida la garantía?", "mi reloj no carga, cómo lo arreglo?",
    "tienen el aura pro 2?", "cuál es la tasa de cambio?", "quiero cambiar la correa", "no carga, la garantía cubre la batería?",
  ];
  for (const t of claims) assert(mentionsWarrantyClaim(t), `debería traspasar: ${t}`);
  for (const t of info) assertFalse(mentionsWarrantyClaim(t), `no debería traspasar: ${t}`);
  // 7-dic review: a wrong color is cambio_o_cancelacion and "¿y si…?" is a sales doubt, not a warranty claim
  for (const t of ["quiero cambiarlo, me equivoqué de color", "me lo pueden cambiar por otro color?", "quiero un cambio, no me gustó", "¿y si me llega dañado?", "qué pasa si viene defectuoso?", "y si no enciende me lo cambian?"]) {
    assertFalse(mentionsWarrantyClaim(t), `no es garantía: ${t}`);
  }
  for (const t of ["me llegó dañado y quiero cambiarlo por otro color", "quiero cambiarlo, no enciende"]) assert(mentionsWarrantyClaim(t), `sí es garantía: ${t}`);
});

Deno.test("engine: probe handoff ('no se necesita traspaso') is ignored", async () => {
  const client = fakeClient([
    toolUse("handoff_to_human", { reason: "venta_especial", summary: "No se necesita traspaso todavía." }),
    final({ text: "Sí, tenemos bocinas. ¿Te muestro algunas?", intent: "ventas.disponibilidad", stage: "ventas.advising" }),
  ]);
  const r = await new HaikuAgentEngine({ client }).runTurn(input("tienes cornetas?", { history: [{ author: "agent", text: "hola", at: "" }] }), ports(), PROFILE);
  assertEquals(r.handoff, null);
  assertEquals(r.outcome, "answered");
});

Deno.test("handoff: only probe phrases about the handoff are ignored (conv 1237, 1241)", async () => {
  const { isNoopHandoff } = await import("./tools.ts");
  assert(isNoopHandoff("venta_especial", "No se necesita traspaso todavía."));
  assert(isNoopHandoff("otro", "Aún no hace falta pasar a una persona; sigo atendiendo."));
  assert(isNoopHandoff("otro", "Traspaso no necesario por ahora."));
  assert(isNoopHandoff("otro", "Es una prueba."));
  // real summaries that happen to contain "aún no"
  assert(!isNoopHandoff("pide_persona", "Envío MRW Cashea pendiente, aún no despachado. Aceptó que un asesor lo revise."));
  assert(!isNoopHandoff("otro", "Envío MRW Cashea pendiente, aún no despachado. Cliente indica que la página marca llegada el día 8. Aceptó que un asesor lo revise."));
  assert(!isNoopHandoff("reclamo", "Salida anulada desde el 2 de diciembre, sin guía. Aún no se pidió verificación de identidad."));
  assert(!isNoopHandoff("reclamo", "La garantía no aplica según el cliente; pide revisión."));
});

Deno.test("verify: mention of a person of the team without a handoff → rewrite", async () => {
  const client = fakeClient([
    final({ text: "Listo. El sistema dejó registrada tu consulta para una persona del equipo, que te escribirá por aquí.", intent: "ventas.disponibilidad", stage: "ventas.advising" }),
    final({ text: "¡Listo! ¿Quieres algo más?", intent: "ventas.disponibilidad", stage: "ventas.advising" }),
  ]);
  const r = await new HaikuAgentEngine({ client }).runTurn(input("dale", { history: [{ author: "agent", text: "hola", at: "" }] }), ports(), PROFILE);
  assert(r.guardFlags.some((f) => f.startsWith("rewrite:team_mention_without_handoff")));
  assertEquals(r.reply?.text, "¡Listo! ¿Quieres algo más?");
  const ok = verifyReply("Te paso con una persona del equipo, que te escribirá por aquí.", { channel: "webchat", evidence: [], customerText: "", now: new Date(), timezone: "America/Caracas", handoffActive: true });
  assert(!ok.flags.includes("team_mention_without_handoff"));
});

Deno.test("cart: checkout by payment method (Bs direct, divisas pre-filled, asesor)", async () => {
  const { MemoryCartPort } = await import("./ports_memory.ts");
  const { cartLink, bsCheckoutLink, usdCheckoutLink } = await import("../shopify.ts");
  const store = STORES["VE:cubitt"];
  const url = cartLink(store, [{ legacyId: 222, qty: 2 }], "conv-test");
  assert(url.includes("/cart/222:2?storefront=true&utm_source=kenex"));
  const bs = bsCheckoutLink(store, [{ legacyId: 222, qty: 2 }, { legacyId: 333, qty: 1 }], "conv-test");
  assertEquals(decodeURIComponent(new URL(bs).searchParams.get("return_to")!), "/cart/add?items[0][id]=222&items[0][quantity]=2&items[1][id]=333&items[1][quantity]=1&return_to=/pages/checkout");
  assert(bs.startsWith("https://cubitt.com.ve/cart/clear?"));
  const usd = new URL(usdCheckoutLink(store, [{ legacyId: 222, qty: 2 }], "conv-test", { email: "a@b.co", first_name: "Ana", last_name: "Pérez", phone: "04141234567", province: "Miranda" }));
  assertEquals(usd.pathname, "/cart/222:2");
  assertEquals(usd.searchParams.get("checkout[email]"), "a@b.co");
  assertEquals(usd.searchParams.get("checkout[shipping_address][last_name]"), "Pérez");
  assertEquals(usd.searchParams.get("checkout[shipping_address][country]"), "VE");
  assertFalse(usd.searchParams.has("storefront"));

  // 1) débito inmediato → Bs link
  let p = { ...ports(), cart: new MemoryCartPort(store, [ITEM], "conv-test") };
  let client = fakeClient([
    toolUse("cart_update", { items: [{ variant_id: "222", qty: 2 }], mode: "add" }, "tu_1"),
    toolUse("cart_checkout", { metodo: "debito_inmediato" }, "tu_2"),
    final({ text: "¡Listo! Tu pedido: 2 AURA negro, subtotal USD 118. Pagas en bolívares con débito inmediato: en el link completas tus datos y el pago.", intent: "ventas.disponibilidad", stage: "ventas.link_sent" }),
  ]);
  let r = await new HaikuAgentEngine({ client }).runTurn(input("quiero 2 del aura negro, pago con débito inmediato", { history: [{ author: "agent", text: "hola", at: "" }] }), p, PROFILE);
  assertEquals(r.outcome, "answered", r.error + JSON.stringify(r.guardFlags));
  assertEquals(r.reply?.cartCheckout?.url, bsCheckoutLink(store, [{ legacyId: 222, qty: 2 }], "conv-test"));
  assertEquals(r.reply?.cartCheckout?.subtotal_usd, 118);
  assertEquals(r.reply?.cartCheckout?.items[0].qty, 2);

  // 2) PayPal without data → asks; with data → pre-filled link
  p = { ...ports(), cart: new MemoryCartPort(store, [ITEM], "conv-test") };
  await p.cart.change("gid://shopify/ProductVariant/222", 1, "add");
  const cliente = { email: "ana@example.com", nombre: "Ana", apellido: "Pérez", telefono: "0414 123 4567", direccion: "Av. Principal 1", ciudad: "Caracas", estado: "Distrito Capital" };
  client = fakeClient([
    toolUse("cart_checkout", { metodo: "paypal" }, "tu_1"),
    toolUse("cart_checkout", { metodo: "paypal", cliente }, "tu_2"),
    final({ text: "¡Listo! Subtotal USD 59. Pagas en divisas con PayPal: tus datos ya van cargados; revísalos, elige el envío y completa el pago.", intent: "ventas.disponibilidad", stage: "ventas.link_sent" }),
  ]);
  r = await new HaikuAgentEngine({ client }).runTurn(input("pago con paypal", { history: [{ author: "agent", text: "hola", at: "" }] }), p, PROFILE);
  assertEquals(r.outcome, "answered", r.error + JSON.stringify(r.guardFlags));
  const first = JSON.stringify(r.toolCalls[0]);
  assert(first.includes("correo") && first.includes("apellido"), first);
  const co = new URL(r.reply!.cartCheckout!.url);
  assertEquals(co.searchParams.get("checkout[shipping_address][first_name]"), "Ana");
  assertEquals(co.searchParams.get("checkout[shipping_address][province]"), "Distrito Capital");

  // 3) Pago Móvil → handoff to an advisor (pago_asistido), no link
  p = { ...ports(), cart: new MemoryCartPort(store, [ITEM], "conv-test") };
  await p.cart.change("gid://shopify/ProductVariant/222", 1, "add");
  client = fakeClient([
    toolUse("cart_checkout", { metodo: "pago_movil" }, "tu_1"),
    final({ text: "¡Perfecto! Un asesor te escribirá por aquí para completar el pago con Pago Móvil y te pedirá el comprobante.", intent: "ventas.disponibilidad", stage: "ventas.link_sent" }),
  ]);
  r = await new HaikuAgentEngine({ client }).runTurn(input("pago móvil", { history: [{ author: "agent", text: "hola", at: "" }] }), p, PROFILE);
  assertEquals(r.handoff?.reason, "pago_asistido", JSON.stringify(r.guardFlags));
  assert(r.handoff!.summary.includes("Pago Móvil") && r.handoff!.summary.includes("1 ×"), r.handoff!.summary);
  assertEquals(r.reply?.cartCheckout ?? null, null);

  // 4) the model leaves the email out: it is taken from what the customer wrote
  p = { ...ports(), cart: new MemoryCartPort(store, [ITEM], "conv-test") };
  await p.cart.change("gid://shopify/ProductVariant/222", 1, "add");
  client = fakeClient([
    toolUse("cart_checkout", { metodo: "paypal", cliente: { nombre: "Ana", apellido: "Pérez" } }, "tu_1"),
    final({ text: "¡Listo! Subtotal USD 59. Pagas en divisas con PayPal.", intent: "ventas.disponibilidad", stage: "ventas.link_sent" }),
  ]);
  r = await new HaikuAgentEngine({ client }).runTurn(input("Ana Pérez, ana.perez@example.com, 0414-123-4567", { history: [{ author: "agent", text: "hola", at: "" }] }), p, PROFILE);
  const co4 = new URL(r.reply!.cartCheckout!.url);
  assertEquals(co4.searchParams.get("checkout[email]"), "ana.perez@example.com");
  assertEquals(co4.searchParams.get("checkout[shipping_address][phone]"), "0414-123-4567");
  assertEquals(JSON.stringify(r.toolCalls[0].args).includes("Ana"), false);

  // 5) Zelle / Venmo / Banesco Panamá go to an advisor (Gabriel, 6-dic): handoff, no link
  p = { ...ports(), cart: new MemoryCartPort(store, [ITEM], "conv-test") };
  await p.cart.change("gid://shopify/ProductVariant/222", 1, "add");
  client = fakeClient([
    toolUse("cart_checkout", { metodo: "zelle" }, "tu_1"),
    final({ text: "¡Perfecto! Un asesor te escribirá por aquí con los datos para pagar por Zelle y te pedirá el comprobante.", intent: "ventas.disponibilidad", stage: "ventas.link_sent" }),
  ]);
  r = await new HaikuAgentEngine({ client }).runTurn(input("por zelle", { history: [{ author: "agent", text: "hola", at: "" }] }), p, PROFILE);
  assertEquals(r.handoff?.reason, "pago_asistido", JSON.stringify(r.guardFlags));
  assert(r.handoff!.summary.includes("Zelle"), r.handoff!.summary);
  assertEquals(r.reply?.cartCheckout ?? null, null);
});

Deno.test("cart: every change attaches the cart summary with the cart-page link", async () => {
  const { MemoryCartPort } = await import("./ports_memory.ts");
  const { cartLink } = await import("../shopify.ts");
  const store = STORES["VE:cubitt"];
  // cart_update by text → summary (stage cart) with the storefront cart link
  let p = { ...ports(), cart: new MemoryCartPort(store, [ITEM], "conv-test") };
  let client = fakeClient([
    toolUse("cart_update", { items: [{ variant_id: "222", qty: 3 }], mode: "add" }, "tu_1"),
    final({ text: "¡Listo! Agregué 3 AURA negro; abajo te dejo tu carrito. ¿Quieres algo más o pasamos al pago?", intent: "ventas.disponibilidad" }),
  ]);
  let r = await new HaikuAgentEngine({ client }).runTurn(input("agrégame 3 aura negro", { history: [{ author: "agent", text: "hola", at: "" }] }), p, PROFILE);
  assertEquals(r.outcome, "answered", r.error + JSON.stringify(r.guardFlags));
  assertEquals(r.reply?.cartCheckout?.stage, "cart");
  assertEquals(r.reply?.cartCheckout?.url, cartLink(store, [{ legacyId: 222, qty: 3 }], "conv-test"));
  assertEquals(r.reply?.cartCheckout?.items[0].qty, 3);
  // a turn that does not touch the cart → no summary
  client = fakeClient([final({ text: "Tiene resistencia al agua de 50 m (5 ATM).", intent: "ventas.especificaciones" })]);
  r = await new HaikuAgentEngine({ client }).runTurn(input("¿es resistente al agua?", { history: [{ author: "agent", text: "hola", at: "" }] }), p, PROFILE);
  assertEquals(r.reply?.cartCheckout ?? null, null);
  // the customer used the card button (cart event) → summary too
  p = { ...ports(), cart: new MemoryCartPort(store, [ITEM], "conv-test") };
  await p.cart.change("gid://shopify/ProductVariant/222", 1, "add");
  client = fakeClient([final({ text: "¡Listo! Agregaste el AURA negro. ¿Quieres algo más?", intent: "ventas.disponibilidad" })]);
  const ev = input("x", { history: [{ author: "agent", text: "hola", at: "" }] });
  ev.inbound = [{ kind: "cart", text: "Agregó al carrito: AURA · Negro" }] as any;
  r = await new HaikuAgentEngine({ client }).runTurn(ev, p, PROFILE);
  assertEquals(r.reply?.cartCheckout?.stage, "cart");
  assertEquals(r.reply?.cartCheckout?.subtotal_usd, 59);
});

Deno.test("water labels give meters and ATM; trust objection is not a warranty claim", async () => {
  const { mentionsWarrantyClaim } = await import("./prompt.ts");
  assertEquals(waterLabel50(), "resistente al agua 50 m (5 ATM): piscina y natación ligera; no para buceo ni deportes acuáticos de alta velocidad");
  assertFalse(mentionsWarrantyClaim("a mi prima le salió el reloj malo y no se lo cambiaron, yo no quiero comprar si no me aseguran eso"));
  assertFalse(mentionsWarrantyClaim("y si me sale malo me lo cubren?"));
});

Deno.test("products[] keeps only catalog products; human-verified identity", async () => {
  const { catalogProductsOnly } = await import("./engine.ts");
  const { TurnState } = await import("./tools.ts");
  const st = new TurnState({ level: 0, partnerIds: [], verifiedRefs: [], failedAttempts: 0 });
  st.products.set("111", ITEM);
  const inp = input("x", { history: [{ author: "agent", text: "[ficha enviada: Power Pro Gen2 · azul · 116.25 USD]", at: "" }] });
  assertEquals(catalogProductsOnly(["Cubitt AURA Pro", "Cashea", "Pago Móvil", "Power Pro Gen2"], st, inp), ["Cubitt AURA Pro", "Power Pro Gen2"]);
  const { withHumanVerification } = await import("../turn.ts");
  const id = withHumanVerification({ level: 0, partnerIds: [], verifiedRefs: [], failedAttempts: 0 }, 2, 4242);
  assertEquals([id.level, id.humanVerified, id.partnerIds], [2, true, [4242]]);
  const kept = withHumanVerification({ ...id }, 2, 4242);
  assertEquals(kept.partnerIds, [4242]);
  const motorOnly = withHumanVerification({ level: 2, partnerIds: [7], verifiedRefs: ["SCU1"], failedAttempts: 0 }, 2, 4242);
  assertFalse(!!motorOnly.humanVerified);
});

Deno.test("engine: empty twice → second nudge quotes the customer at medium effort", async () => {
  const bodies: any[] = [];
  const client = fakeClient([
    final({ text: "" }),
    final({ text: "" }),
    final({ text: "Aceptamos Pago Móvil, transferencia y tarjeta; Binance no está en la lista." , intent: "ventas.metodos_pago", stage: "ventas.advising" }),
  ], bodies);
  const later = { history: [{ author: "agent" as const, text: "hola", at: "" }] };
  const r = await new HaikuAgentEngine({ client }).runTurn(input("que metodos de pago aceptan? aceptan binance?", later), ports(), PROFILE);
  assertEquals(r.outcome, "answered");
  assert(r.guardFlags.includes("retry2:empty_or_invalid_output"));
  assertEquals(bodies[2].output_config.effort, "medium");
  assert(JSON.stringify(bodies[2].messages).includes("aceptan binance"));
});

Deno.test("engine: greeting-only reply to a question is retried; greeting to 'hola' is fine", async () => {
  const { isGreetingOnly, customerAsked } = await import("./prompt.ts");
  assert(isGreetingOnly("¡Hola! Recibe un cordial saludo del Team Cubitt. Soy Nova, asistente virtual de Cubitt. ¿En qué te puedo ayudar?"));
  assert(isGreetingOnly("Hola"));
  assertFalse(isGreetingOnly("¡Hola! Sí, el AURA Pro sirve para nadar: 50 m (5 ATM)."));
  assertFalse(customerAsked(input("hola")));
  assert(customerAsked(input("puedo nadar con el aura pro?")));
  const client = fakeClient([
    final({ text: "Hola" }),
    final({ text: "Sí, puedes nadar con él: resiste 50 m (5 ATM).", intent: "ventas.disponibilidad", stage: "ventas.advising" }),
  ]);
  const r = await new HaikuAgentEngine({ client }).runTurn(input("puedo nadar con el aura pro?"), ports(), PROFILE);
  assert(r.guardFlags.includes("retry:empty_or_invalid_output"));
  assert(r.reply!.text.includes("50 m (5 ATM)"));
});

Deno.test("warranty claim: forced handoff does not repeat a handoff sentence already written", async () => {
  const { mentionsHandoff } = await import("./prompt.ts");
  assert(mentionsHandoff("Te paso con un asesor de garantías."));
  assert(mentionsHandoff("Una persona del equipo retomará tu caso el lunes."));
  assertFalse(mentionsHandoff("¿Quieres que te muestre otros modelos?"));
  const text = "Lamento lo de tu reloj. Te paso con una persona del equipo de garantías, que retomará tu caso el lunes 7 de diciembre a partir de las 9:00 a. m.";
  const client = fakeClient([final({ text, vertical: "garantias", intent: "garantia.reclamo", stage: "ventas.advising" })]);
  const r = await new HaikuAgentEngine({ client }).runTurn(
    input("mi reloj no enciende, quiero hacer valida la garantia", {
      history: [{ author: "agent", text: "hola", at: "" }], humanAvailableNow: false, humanHours: "lunes a viernes de 9:00 a. m. a 5:00 p. m.",
      humanNextOpen: "el lunes 7 de diciembre a partir de las 9:00 a. m.",
    }), ports(), PROFILE);
  assert(r.guardFlags.includes("forced_handoff_warranty"));
  assertFalse(r.guardFlags.some((f) => f.includes("team_mention")));
  assertEquals((r.reply!.text.match(/Te paso con/g) ?? []).length, 1);
  assertEquals(r.handoff?.reason, "garantia_reclamo");
});

Deno.test("verify: a conditional handoff offer is allowed without a handoff; a promise is not", () => {
  const ctx = { channel: "webchat" as const, evidence: [], customerText: "", now: new Date(), timezone: "America/Caracas", handoffActive: false };
  for (const t of [
    "Prueba con otro cable. Si quieres hacer válida la garantía, te paso con un asesor.",
    "¿Quieres que te pase con un asesor para revisarlo?",
    "Si lo prefieres, puedo pasarte con un asesor de garantías.",
  ]) assert(!verifyReply(t, ctx).flags.includes("team_mention_without_handoff"), t);
  for (const t of ["Te paso con un asesor.", "Una persona del equipo te escribirá por aquí."]) {
    assert(verifyReply(t, ctx).flags.includes("team_mention_without_handoff"), t);
  }
});

Deno.test("engine: stray handoff contradicted by the final output is dropped; must-handoff reasons stay", async () => {
  const later = { history: [{ author: "agent" as const, text: "hola", at: "" }] };
  const c1 = fakeClient([
    toolUse("handoff_to_human", { reason: "kb_sin_respuesta", summary: "Cliente pregunta por un modelo de la foto." }),
    final({ text: "Ese estilo lo tenemos en el AURA 2. ¿Te lo muestro?", intent: "ventas.disponibilidad", stage: "ventas.advising" }),
  ]);
  const r1 = await new HaikuAgentEngine({ client: c1 }).runTurn(input("y este lo tienen?", later), ports(), PROFILE);
  assertEquals(r1.handoff, null);
  assert(r1.guardFlags.includes("ignored_stray_handoff:kb_sin_respuesta"));
  const c2 = fakeClient([
    toolUse("handoff_to_human", { reason: "pide_persona", summary: "Pide hablar con una persona." }),
    final({ text: "Claro, ya te atiendo.", intent: "otro", vertical: "info", stage: "info.answered" }),
  ]);
  const r2 = await new HaikuAgentEngine({ client: c2 }).runTurn(input("quiero hablar con alguien", later), ports(), PROFILE);
  assertEquals(r2.handoff?.reason, "pide_persona");
});

Deno.test("voice notes: two unintelligible in a row → forced handoff; counter from the conversation", async () => {
  const { voiceFailures } = await import("../turn.ts");
  const msgs = [
    { id: "a1", direction: "in", author_type: "contact", kind: "audio" },
    { id: "o1", direction: "out", author_type: "ai", kind: "text" },
    { id: "a2", direction: "in", author_type: "contact", kind: "audio" },
  ];
  const md = new Map<string, any>([["a1", { stt_status: "empty" }], ["a2", { stt_status: "unintelligible" }]]);
  assertEquals(voiceFailures(msgs, md), 2);
  md.set("a1", { stt_status: "done" });
  assertEquals(voiceFailures(msgs, md), 1);
  const client = fakeClient([final({ text: "No logré escucharte. ¿Me lo escribes?", vertical: "info", intent: "otro", stage: "info.answered" })]);
  const r = await new HaikuAgentEngine({ client }).runTurn(
    input("", { inbound: [{ kind: "audio", stt: { status: "empty" } }], voiceFailuresInRow: 2, history: [{ author: "agent", text: "hola", at: "" }] }),
    ports(), PROFILE);
  assertEquals(r.handoff?.reason, "nota_de_voz_ininteligible");
  assert(r.guardFlags.includes("forced_handoff_voice"));
});

Deno.test("verify: the customer's own budget may be echoed, not turned into a price (6-dic)", () => {
  const ctx = { channel: "webchat" as const, evidence: ['{"precio_usd":89}'], customerText: "cual me recomiendas, tengo 100 dolares", now: new Date(), timezone: "America/Caracas" };
  assert(verifyReply("Con tus 100 USD te recomiendo el Aura Pro a $89.", ctx).ok);
  assert(verifyReply("Hasta 100 $ tienes estas opciones; el Aura Pro está en $89.", ctx).ok);
  assertEquals(verifyReply("El Aura Pro cuesta 100 USD.", ctx).flags, ["unbacked_price"]);
});

Deno.test("verify: unit price times a quantity the customer wrote may be quoted (6-dic)", () => {
  const ctx = { channel: "webchat" as const, evidence: ['{"precio_usd":189}'], customerText: "Quiero 5 relojes TERRA, qué precio me ofreces", now: new Date(), timezone: "America/Caracas" };
  assert(verifyReply("Cada TERRA cuesta 189 USD, así que los 5 salen en 945 USD.", ctx).ok);
  assertEquals(verifyReply("Los 5 te quedan en 900 USD.", ctx).flags, ["unbacked_price"]);
  const words = { ...ctx, customerText: "quiero cinco" };
  assert(verifyReply("Los cinco salen en $945.", words).ok);
  assertEquals(verifyReply("Te quedan en 1134 USD.", ctx).flags, ["unbacked_price"]); // 6 × 189: nobody asked for 6
});

// ── repaso de pendientes por asesor (7-dic): fixes 2–7 ──

const order7 = (over: Record<string, unknown> = {}) => ({
  id: 7, ref: "S71859", partnerId: 9, state: "sale", stateEs: "confirmado", date: "2026-12-04", brand: [], invoiceStatus: "no",
  invoiceStatusEs: "sin facturar", amountTotal: 40, currency: "USD", dispatchIds: [], invoiceIds: [], kind: "odoo_sale", ...over,
});
async function lookup7(order: Record<string, unknown>, d: { dispatches: unknown[]; pickings: unknown[] }, cashea?: Record<string, unknown>, now = "2026-12-07T20:00:00Z") {
  const commerce: CommercePort = { ...commerceStub, findOrderByRef: () => Promise.resolve(order as any), dispatchForOrder: () => Promise.resolve(d as any) };
  const c = fakeClient([
    toolUse("odoo_order_by_ref", { order_ref: String(order.ref) }),
    final({ text: "Listo.", vertical: "pedidos", intent: "pedido.estado", stage: "pedidos.answered" }),
  ]);
  const p = { ...ports(), commerce, ...(cashea ? { cashea: cashea as any } : {}) };
  const r = await new HaikuAgentEngine({ client: c }).runTurn(input(`mi pedido ${order.ref}`, { now: new Date(now) }), p, PROFILE);
  return r.toolCalls[0].summary;
}

Deno.test("fix 2: our own rider is «nuestro motorizado», never «agencia Interno …»; MRW CASHEA is pickup at MRW (#1290, 1415)", async () => {
  const s = await lookup7(order7(), {
    dispatches: [{ id: 1, dispatch: "D/1", agency: "Interno Sebastian", category: "Delivery", trackingCode: null, status: "Enviado", date: "2026-12-05", labelAt: null, labelAtUtc: null, shipped: true }],
    pickings: [],
  });
  assert(s.includes('"agencia":"delivery con nuestro motorizado"'), s);
  assert(!s.includes("Sebastian"), s);
  assert(s.includes("nuestro motorizado"), s);
  const m = await lookup7(order7(), {
    dispatches: [{ id: 2, dispatch: "D/2", agency: "MRW CASHEA", category: "Nacional", trackingCode: "303100804000202", status: "Enviado", date: "2026-12-05", labelAt: null, labelAtUtc: null, shipped: true }],
    pickings: [],
  });
  assert(m.includes("no una contradicción"), m);
});

Deno.test("fix 3: pide_persona needs the customer to ask or accept; otherwise no handoff (#1424, 1483, 1503)", async () => {
  const { customerWantsPerson } = await import("./tools.ts");
  const h = (author: "agent" | "customer", text: string) => ({ author, text, at: "" });
  assert(customerWantsPerson({ inbound: [{ kind: "text", text: "necesito hablar con un asesor" }], history: [] }));
  assert(customerWantsPerson({ inbound: [{ kind: "text", text: "sí, por favor" }], history: [h("agent", "¿Quieres que te pase con una persona del equipo?")] }));
  assertFalse(customerWantsPerson({ inbound: [{ kind: "text", text: "no, gracias" }], history: [h("agent", "¿Quieres que te pase con una persona del equipo?")] }));
  assertFalse(customerWantsPerson({ inbound: [{ kind: "text", text: "cuándo llega mi pedido S70001?" }], history: [] }));
  const c = fakeClient([
    toolUse("handoff_to_human", { reason: "pide_persona", summary: "Pedido en plazo. No lo pidió explícitamente." }),
    final({ text: "Tu pedido sale en 3 a 5 días hábiles.", vertical: "pedidos", intent: "pedido.estado", stage: "pedidos.answered" }),
  ]);
  const r = await new HaikuAgentEngine({ client: c }).runTurn(input("cuándo llega mi pedido?", { history: [h("agent", "hola")] }), ports(), PROFILE);
  assertEquals(r.handoff, null);
  assert(r.toolCalls[0].summary.includes("no pidió hablar con una persona"), r.toolCalls[0].summary);
});

Deno.test("fix 4: Cashea «CS-…» shipping codes parse as their own kind (#1514)", async () => {
  const { parseOrderRef } = await import("../odoo.ts");
  assertEquals(parseOrderRef("CS-001570611261204222736166840"), { kind: "cashea_guia", ref: "CS-001570611261204222736166840" });
  assertEquals(parseOrderRef("mi guía es cs 001570611261204222736166840"), { kind: "cashea_guia", ref: "CS-001570611261204222736166840" });
  // the 9-digit Cashea number still works, and is not taken from inside a CS code
  assertEquals(parseOrderRef("260182162"), { kind: "cashea", ref: "260182162" });
});

Deno.test("fix 5: a link already given in the conversation may be repeated (#1513)", () => {
  const base = { channel: "webchat" as const, evidence: [], customerText: "", now: new Date(), timezone: "America/Caracas" };
  assert(verifyReply("Rastréalo en https://mrwve.com/", base).flags.includes("unbacked_link"));
  assertFalse(verifyReply("Rastréalo en https://mrwve.com/", { ...base, priorTeamText: "Puedes rastrearlo en https://mrwve.com/." }).flags.includes("unbacked_link"));
});

Deno.test("fix 6: cambio_entrega is a model reason routed to pedidos; Cashea «acordar con la tienda» reaches Nova", async () => {
  const { HANDOFF_REASONS } = await import("./types.ts");
  assert((HANDOFF_REASONS as readonly string[]).includes("cambio_entrega"));
  const c = fakeClient([
    toolUse("handoff_to_human", { reason: "cambio_entrega", summary: "Pedido S75641 · delivery · Caracas · — · Los Ruices, calle 2." }),
    final({ text: "Listo, una persona del equipo te escribirá por aquí para el cambio de entrega.", vertical: "info", intent: "otro", stage: "info.inquiry", handoff: { needed: true, reason: "cambio_entrega", summary: "x" } }),
  ]);
  const r = await new HaikuAgentEngine({ client: c }).runTurn(input("quiero que me lo lleven a Los Ruices"), ports(), PROFILE);
  assertEquals(r.handoff?.reason, "cambio_entrega");
  assertEquals(r.vertical, "pedidos");
  const info = () => Promise.resolve({ channel: "IN_APP", createdAt: "2026-12-04T15:00:00Z", deliveryType: "AGREE_WITH_STORE", status: "IN_PROGRESS", deliveryStatus: "TO_DELIVER", syncedAt: "2026-12-07T19:00:00Z" });
  const s = await lookup7(order7({ casheaRef: "255807678" }), { dispatches: [], pickings: [] }, { find: () => Promise.resolve({ found: false, scanned: 0 }), info });
  assert(s.includes('"entrega_elegida_en_cashea":"acordar la entrega con la tienda"'), s);
  assert(s.includes("cambio_entrega"), s);
});

Deno.test("fix 7: anulada, devuelto, late and Odoo/Cashea mismatch go to pedido_atrasado; stale mirror is not trusted", async () => {
  // «salida anulada» is never given as such
  const a = await lookup7(order7(), { dispatches: [], pickings: [{ picking: "WH/OUT/1", state: "cancel", scheduledDate: "2026-12-01", doneDate: null }] });
  assert(!a.includes("salida anulada\""), a);
  assert(a.includes("pedido_atrasado"), a);
  // returned by the agency
  const d = await lookup7(order7(), {
    dispatches: [{ id: 3, dispatch: "D/3", agency: "MRW", category: "Nacional", trackingCode: "303101503000224", status: "Devuelto", date: "2026-11-27", labelAt: null, labelAtUtc: null, shipped: true }],
    pickings: [],
  });
  assert(d.includes("pedido_atrasado"), d);
  // confirmed, no dispatch, bought 9 business days ago (Cashea date counts, not Odoo's later date)
  const info = (over: Record<string, unknown> = {}) => () =>
    Promise.resolve({ channel: "IN_APP", createdAt: "2026-11-25T15:00:00Z", deliveryType: "SHIPMENT", status: "IN_PROGRESS", deliveryStatus: "TO_DELIVER", syncedAt: "2026-12-07T19:00:00Z", ...over });
  const cashea = (over: Record<string, unknown> = {}) => ({ find: () => Promise.resolve({ found: false, scanned: 0 }), info: info(over) });
  const late = await lookup7(order7({ casheaRef: "255807678", date: "2026-12-06" }), { dispatches: [], pickings: [] }, cashea());
  assert(late.includes("más de 5 días hábiles"), late);
  const onTime = await lookup7(order7({ date: "2026-12-04" }), { dispatches: [], pickings: [] });
  assertFalse(onTime.includes("más de 5 días hábiles"), onTime);
  // cancelled in Odoo, still active in a fresh Cashea row → do not assert either; person
  const mm = await lookup7(order7({ casheaRef: "255807678", state: "cancel", stateEs: "cancelado" }), { dispatches: [], pickings: [] }, cashea());
  assert(mm.includes("no coincide"), mm);
  // the same with a row synced 8 h ago: not trusted
  const stale = await lookup7(order7({ casheaRef: "255807678", state: "cancel", stateEs: "cancelado" }), { dispatches: [], pickings: [] }, cashea({ syncedAt: "2026-12-07T10:14:00Z" }));
  assertFalse(stale.includes("no coincide"), stale);
});

Deno.test("Cashea cancellation: who and why are mirrored (no buyer data); Nova says only who (msg 5042)", async () => {
  const { casheaRowFromApi, casheaCancelledByEs, statusFromRow } = await import("../cashea.ts");
  const row = casheaRowFromApi({
    identifierNumber: 261357805, createdAt: "2026-12-07T21:00:00Z", status: { name: "CANCELLED" }, channel: "IN_STORE",
    paymentDetails: { user: { fullName: "x", identificationNumber: "1" } },
    data: { cancellationReason: "Corrección del monto de la orden", cancelledBy: "Cubitt Sambil Barquisimeto", canceledAtMilliseconds: 1796682531220, originCancellation: "MERCHANT" },
  }, "cubitt")!;
  assertEquals(row.cancelled_by, "Cubitt Sambil Barquisimeto");
  assertEquals(row.cancellation_reason, "Corrección del monto de la orden");
  assert(row.cancelled_at?.startsWith("2026-"), String(row.cancelled_at));
  assertFalse(JSON.stringify(row).includes("identificationNumber"));
  const st = statusFromRow(row);
  assertEquals(casheaCancelledByEs(st.cancellation), "la tienda");
  assertEquals(casheaCancelledByEs({ by: "unknown", reason: "", at: null, origin: null }), null);
  assertEquals(casheaCancelledByEs({ by: "unknown", reason: null, at: null, origin: "CLIENT" }), "el cliente");
  // Nova's lookup of a Cashea-only order
  const cashea = { find: () => Promise.resolve({ ...st, scanned: 0 }) };
  const c = fakeClient([toolUse("odoo_order_by_ref", { order_ref: "261357805" }), final({ text: "Listo.", vertical: "pedidos", intent: "pedido.estado", stage: "pedidos.answered" })]);
  const commerce: CommercePort = { ...commerceStub, findOrderByRef: () => Promise.resolve(null) };
  const r = await new HaikuAgentEngine({ client: c }).runTurn(input("mi orden 261357805"), { ...ports(), commerce, cashea: cashea as any }, PROFILE);
  const s = r.toolCalls[0].summary;
  assert(s.includes("anulada en Cashea (la anuló la tienda)"), s);
  assert(s.includes("motivo_interno_no_citar"), s);
});

Deno.test("Cashea cancellation by the buyer: their name (cancelledBy) is never kept", async () => {
  const { casheaRowFromApi, casheaCancelledByEs, cancellationOf } = await import("../cashea.ts");
  const row = casheaRowFromApi({
    identifierNumber: 261320071, createdAt: "2026-12-07T21:00:00Z", status: { name: "CANCELLED" }, channel: "IN_APP",
    data: { cancellationReason: "", cancelledBy: "NOMBRE DEL COMPRADOR", canceledAtMilliseconds: 1796682583843, originCancellation: "USER" },
  }, "cubitt")!;
  assertEquals(row.cancelled_by, null);
  assertEquals(row.cancellation_reason, null);
  assertEquals(casheaCancelledByEs(cancellationOf(row)), "el cliente");
  assertEquals(casheaCancelledByEs({ by: "Admin Cashea Online", reason: "Arrepentimiento del comprador", at: null, origin: "MERCHANT_WEB" }), "la tienda");
  assertEquals(casheaCancelledByEs({ by: null, reason: "Cancelled by checkout", at: null, origin: "CHECKOUT" }), null);
});

// ── stock from Odoo (Gabriel, 13-dic-2026: Odoo is the source of truth; no «un asesor va a confirmarte» line) ──

Deno.test("engine: a reply stating stock is sent as is, without promising an advisor", async () => {
  const client = fakeClient([
    toolUse("catalog_search", { query: "aura pro", color: "negro" }),
    final({ text: "¡Buen día! El AURA Pro en negro cuesta $59 y está disponible.", cards: [{ product_id: "111", variant_id: "222" }], products: ["AURA Pro"] }),
  ]);
  const r = await new HaikuAgentEngine({ client }).runTurn(input("tienen el aura pro en negro?"), ports(), PROFILE);
  assertFalse(r.reply!.text.includes("Un asesor va a confirmarte"), r.reply!.text);
  assertFalse(r.guardFlags.includes("appended_stock_confirm"));
});

Deno.test("catalog tools: Odoo ONLINE free stock decides the availability Nova reads", async () => {
  const { TurnState, ToolExecutor } = await import("./tools.ts");
  const run = async (free: Map<string, number> | Error, country = "VE") => {
    const asked: string[][] = [];
    const commerce: CommercePort = {
      ...commerceStub,
      freeQtyOnline: (skus: string[]) => {
        asked.push(skus);
        return free instanceof Error ? Promise.reject(free) : Promise.resolve(free);
      },
    };
    const st = new TurnState({ level: 0, partnerIds: [], verifiedRefs: [], failedAttempts: 0 });
    const ex = new ToolExecutor(input("tienen el aura pro?", { country }), { ...ports(), commerce }, st);
    const out = JSON.parse((await ex.run("catalog_search", { query: "aura pro" })).content);
    return { disp: out.resultados?.[0]?.variantes?.[0]?.disponibilidad, asked };
  };
  assertEquals((await run(new Map([["CT-AURA-PRO-BK", 0]]))).disp, "agotado"); // store says yes, Odoo says no: Odoo wins
  assertEquals((await run(new Map([["CT-AURA-PRO-BK", 2]]))).disp, "pocas_unidades"); // Cubitt lowStockMax = 2
  assertEquals((await run(new Map([["CT-AURA-PRO-BK", 9]]))).disp, "disponible");
  assertEquals((await run(new Map())).disp, "disponible"); // SKU unknown to Odoo: the store's value
  assertEquals((await run(new Error("odoo down"))).disp, "disponible"); // Odoo failing never breaks the answer
  const pa = await run(new Map([["CT-AURA-PRO-BK", 0]]), "PA");
  assertEquals([pa.disp, pa.asked.length], ["disponible", 0]); // ONLINE warehouse is Venezuela's
});

Deno.test("PEN-15676: Casio parts and repairs are their own handoff reason, routed to the service team (garantías)", async () => {
  const { HANDOFF_REASONS, INTENTS } = await import("./types.ts");
  assert((HANDOFF_REASONS as readonly string[]).includes("repuesto_o_servicio"));
  assert((INTENTS as readonly string[]).includes("garantia.servicio"));
  const c = fakeClient([
    toolUse("handoff_to_human", { reason: "repuesto_o_servicio", summary: "Foto de un Casio AE-1300WH con la correa rota: pide la correa de repuesto." }),
    final({ text: "Te paso con el equipo de repuestos y servicio técnico; te escribirá por aquí.", vertical: "ventas", intent: "otro", stage: "ventas.advising", handoff: { needed: true, reason: "repuesto_o_servicio", summary: "x" } }),
  ]);
  const r = await new HaikuAgentEngine({ client: c }).runTurn(input("[imagen]"), ports(), PROFILE);
  assertEquals(r.handoff?.reason, "repuesto_o_servicio");
  assertEquals(r.vertical, "garantias");
  assertEquals(r.intent, "garantia.servicio", "the intent drives the «Repuestos y servicio» label even if the model left «otro»");
  // without that handoff the intent never carries the label (seen 10-dic on a Cubitt sync question)
  const c2 = fakeClient([final({ text: "Prueba desvincular y volver a vincular el reloj en Cubitt Pro.", vertical: "garantias", intent: "garantia.servicio", stage: "garantias.request", handoff: { needed: false, reason: "otro", summary: "" } })]);
  const r2 = await new HaikuAgentEngine({ client: c2 }).runTurn(input("mi reloj no sincroniza"), ports(), PROFILE);
  assertEquals(r2.intent, "garantia.requisitos");
  const { buildSystem } = await import("./prompt.ts");
  const casio = buildSystem({ brand: "casio", country: "VE" }, PROFILE).map((b) => b.text).join("\n");
  assert(casio.includes("repuesto_o_servicio"), "the Casio prompt routes parts and repairs");
  assert(/solo (manda|envía) una foto/i.test(casio), "photo-only messages are covered");
});

Deno.test("PEN-15685: Nova reads what advisors answered in recent cases and hands off when order data differs", async () => {
  const { HANDOFF_REASONS } = await import("./types.ts");
  const { buildUserMessage, buildSystem } = await import("./prompt.ts");
  assert((HANDOFF_REASONS as readonly string[]).includes("difiere_de_asesor"));
  const recentCases = [{
    number: 5192, date: "2026-12-09", intent: "pedido.estado", vertical: "pedidos", status: "resolved",
    advisorMessages: [{ at: "2026-12-09T15:48:02Z", text: "Tu pedido ya fue entregado el martes." }],
  }];
  const msg = buildUserMessage(input("¿cuándo llega mi pedido?", { recentCases }));
  assert(msg.includes("Lo que el equipo ya le respondió a este cliente en casos recientes"), "the section is rendered");
  assert(msg.includes("Caso #5192") && msg.includes("Tu pedido ya fue entregado el martes."));
  assertFalse(buildUserMessage(input("hola")).includes("casos recientes"), "no section without recent cases");
  const sys = buildSystem({ brand: "cubitt", country: "VE" }, PROFILE).map((b) => b.text).join("\n");
  assert(sys.includes("difiere_de_asesor"), "the prompt explains when to use the reason");
  // the handoff with the new reason is accepted, keeps its summary and keeps the conversation's vertical
  const summary = "El asesor dijo que el pedido se entregó el martes; Odoo lo muestra pendiente de despacho.";
  const c = fakeClient([
    toolUse("handoff_to_human", { reason: "difiere_de_asesor", summary }),
    final({ text: "Un asesor del equipo te escribirá por aquí para confirmarte el estado.", vertical: "pedidos", intent: "pedido.estado", stage: "pedidos.escalated", handoff: { needed: true, reason: "difiere_de_asesor", summary } }),
  ]);
  const r = await new HaikuAgentEngine({ client: c }).runTurn(input("¿cuándo llega mi pedido?", { recentCases }), ports(), PROFILE);
  assertEquals(r.handoff?.reason, "difiere_de_asesor");
  assertEquals(r.handoff?.summary, summary);
  assertEquals(r.vertical, "pedidos");
});

// ── PEN-15743: order saved as «Entrega en Oficina» ──

const officeDispatch = (over: Record<string, unknown> = {}) => ({
  dispatches: [{ id: 5, dispatch: "D/5", agency: "Entrega en Oficina", category: "Oficina", trackingCode: null, status: "Pendiente", date: "2026-12-12", labelAt: null, labelAtUtc: null, shipped: false, ...over }],
  pickings: [],
});
async function officeTurn(brand: TurnInput["brand"], d = officeDispatch(), over: Partial<TurnInput> = {}, text = "Todavía no tiene número de guía.") {
  const order = order7({ ref: "S75835", date: "2026-12-01" });
  const commerce: CommercePort = { ...commerceStub, findOrderByRef: () => Promise.resolve(order as any), dispatchForOrder: () => Promise.resolve(d as any) };
  const c = fakeClient([
    toolUse("odoo_order_by_ref", { order_ref: "S75835" }),
    final({ text, vertical: "pedidos", intent: "pedido.estado", stage: "pedidos.answered" }),
  ]);
  return await new HaikuAgentEngine({ client: c }).runTurn(
    input("y la guía de mi pedido S75835?", { brand, now: new Date("2026-12-14T15:00:00Z"), humanAvailableNow: true, ...over }),
    { ...ports(), commerce },
    PROFILE,
  );
}

Deno.test("PEN-15743: office pickup → the team's exact message (Cubitt) and a person takes it", async () => {
  const { OFFICE_PICKUP_MESSAGES } = await import("./tools.ts");
  const r = await officeTurn("cubitt");
  const s = r.toolCalls[0].summary;
  assert(s.includes("retiro en oficina"), s);
  assert(!s.includes("más de 5 días hábiles"), "not a late shipment: " + s);
  assertEquals(r.reply?.text, OFFICE_PICKUP_MESSAGES["VE:cubitt"]);
  assert(r.reply!.text.startsWith("¡Hola! ✨ Esperamos que se encuentre excelente. Le saluda el Team Cubitt 🎧⚡"));
  assert(r.reply!.text.endsWith("¡Muchas gracias por elegir Cubitt! 🙌"));
  assertEquals(r.outcome, "handoff");
  assertEquals(r.handoff?.reason, "cambio_entrega");
  assert(r.handoff!.summary.includes("S75835"), r.handoff!.summary);
  assertEquals(r.vertical, "pedidos");
});

Deno.test("PEN-15743: the message is sent once; Casio has no message but still goes to a person", async () => {
  const { OFFICE_PICKUP_MESSAGES } = await import("./tools.ts");
  const again = await officeTurn("cubitt", officeDispatch(), {
    history: [{ author: "agent", text: OFFICE_PICKUP_MESSAGES["VE:cubitt"] }, { author: "customer", text: "delivery en caracas" }],
  }, "Gracias, una persona del equipo confirma su delivery.");
  assert(again.reply!.text.endsWith("Gracias, una persona del equipo confirma su delivery."), again.reply!.text);
  assertEquals(again.handoff?.reason, "cambio_entrega");
  const casio = await officeTurn("casio", officeDispatch(), {}, "Su pedido quedó registrado como retiro en oficina; una persona del equipo confirmará la entrega.");
  assert(!casio.reply!.text.includes("Le saluda el Team Cubitt"), casio.reply!.text);
  assertEquals(casio.handoff?.reason, "cambio_entrega");
});

Deno.test("PEN-15743: an office pickup already delivered, or a normal MRW dispatch, is untouched", async () => {
  const done = await officeTurn("cubitt", officeDispatch({ status: "Entregado" }), {}, "Su pedido ya fue entregado.");
  assert(done.reply!.text.endsWith("Su pedido ya fue entregado."), done.reply!.text);
  assertEquals(done.handoff, null);
  const mrw = await officeTurn("cubitt", officeDispatch({ agency: "MRW", category: "Nacional" }), {}, "Todavía no se ha cargado la guía.");
  assert(!mrw.toolCalls[0].summary.includes("retiro en oficina"), mrw.toolCalls[0].summary);
  assert(!mrw.reply!.text.includes("Le saluda el Team Cubitt"), mrw.reply!.text);
  assertEquals(mrw.handoff, null);
});

// ── PEN-15739: store availability and clear purchase intent go to the sales advisor ──

Deno.test("PEN-15739: store availability → sales queue, visible motive, the customer hears an advisor takes it", async () => {
  const { HANDOFF_REASONS } = await import("./types.ts");
  assert((HANDOFF_REASONS as readonly string[]).includes("disponibilidad_tienda"));
  const bodies: any[] = [];
  const c = fakeClient([
    toolUse("handoff_to_human", { reason: "disponibilidad_tienda", summary: "Pregunta si el AURA negro está en la tienda del Sambil Caracas." }),
    // the model forgets to tell the customer: the line is added
    final({ text: "El AURA negro está disponible en nuestra tienda en línea.", vertical: "info", intent: "ventas.disponibilidad", stage: "info.inquiry", handoff: { needed: true, reason: "disponibilidad_tienda", summary: "x" } }),
  ], bodies);
  const r = await new HaikuAgentEngine({ client: c }).runTurn(input("¿tienen el AURA negro en la tienda del Sambil?", { humanAvailableNow: true }), ports(), PROFILE);
  assertEquals(r.outcome, "handoff", `${r.error} ${JSON.stringify(r.guardFlags)}`);
  assertEquals(r.handoff?.reason, "disponibilidad_tienda");
  assertEquals(r.vertical, "ventas");
  assert(r.handoff!.summary.startsWith("Pregunta disponibilidad en tienda:"), r.handoff!.summary);
  assert(r.handoff!.summary.includes("Sambil Caracas"), r.handoff!.summary);
  assert(/asesor de ventas/.test(r.reply!.text), r.reply!.text);
  // the model is offered the new reasons and told when to use them
  const tool = bodies[0].tools.find((t: any) => t.name === "handoff_to_human");
  assert(tool.input_schema.properties.reason.enum.includes("disponibilidad_tienda"));
  assert(tool.input_schema.properties.reason.enum.includes("quiere_comprar"));
});

Deno.test("PEN-15739: clear purchase intent → sales queue with «Quiere comprar»; an existing advisor line is not repeated", async () => {
  const { HANDOFF_REASONS } = await import("./types.ts");
  assert((HANDOFF_REASONS as readonly string[]).includes("quiere_comprar"));
  const text = "¡Excelente elección! Te paso con un asesor de ventas, que te escribirá por aquí para ayudarte con tu compra.";
  const c = fakeClient([
    toolUse("handoff_to_human", { reason: "quiere_comprar", summary: "Quiere comprar el AURA negro, 1 unidad." }),
    final({ text, intent: "ventas.disponibilidad", handoff: { needed: true, reason: "quiere_comprar", summary: "x" } }),
  ]);
  const r = await new HaikuAgentEngine({ client: c }).runTurn(input("lo quiero, ¿cómo lo compro?", { humanAvailableNow: true }), ports(), PROFILE);
  assertEquals(r.outcome, "handoff");
  assertEquals(r.handoff?.reason, "quiere_comprar");
  assertEquals(r.vertical, "ventas");
  assert(r.handoff!.summary.startsWith("Quiere comprar:"), r.handoff!.summary);
  assert(r.reply!.text.endsWith(text), r.reply!.text);
  assertEquals(r.reply!.text.match(/asesor de ventas/g)?.length, 1, r.reply!.text);
});

Deno.test("PEN-15739: only asking about a product (no purchase intent) is not handed over", async () => {
  const c = fakeClient([
    toolUse("catalog_search", { query: "aura" }),
    final({ text: "El AURA negro cuesta 59 USD y resiste el agua hasta 50 m (5 ATM).", intent: "ventas.precio", stage: "ventas.proposal_sent" }),
  ]);
  const r = await new HaikuAgentEngine({ client: c }).runTurn(input("¿qué precio tiene el AURA y es resistente al agua?", { humanAvailableNow: true }), ports(), PROFILE);
  assertEquals(r.handoff, null);
  assert(r.outcome !== "handoff", r.outcome);
  assertFalse(/asesor/.test(r.reply!.text), r.reply!.text);
});

Deno.test("PEN-15739: a manual payment keeps its own handoff (pago_asistido) over the purchase-intent one", async () => {
  const { MemoryCartPort } = await import("./ports_memory.ts");
  const p = { ...ports(), cart: new MemoryCartPort(STORES["VE:cubitt"], [ITEM], "conv-test") };
  await p.cart.change("gid://shopify/ProductVariant/222", 1, "add");
  for (const order of [["quiere_comprar", "pago"], ["pago", "quiere_comprar"]]) {
    const steps = order.map((s, i) => s === "pago"
      ? toolUse("cart_checkout", { metodo: "pago_movil" }, `tu_${i}`)
      : toolUse("handoff_to_human", { reason: "quiere_comprar", summary: "Quiere comprar el AURA negro." }, `tu_${i}`));
    const c = fakeClient([...steps, final({ text: "¡Perfecto! Un asesor te escribirá por aquí para completar el pago con Pago Móvil.", stage: "ventas.link_sent" })]);
    const r = await new HaikuAgentEngine({ client: c }).runTurn(input("lo quiero, pago móvil", { history: [{ author: "agent", text: "hola", at: "" }] }), p, PROFILE);
    assertEquals(r.handoff?.reason, "pago_asistido", order.join(">"));
    assert(r.handoff!.summary.includes("Pago Móvil"), r.handoff!.summary);
  }
});

// ── PEN-15838: wholesale customers in Garantías ──

Deno.test("wholesale: recognizes a customer who says they buy wholesale", async () => {
  const { declaresWholesale } = await import("./prompt.ts");
  for (const yes of ["Hola, soy cliente al mayor que requiere garantia", "compro al por mayor", "Somos mayoristas", "soy revendedora de cubitt", "Mi compra fue al MAYOR", "compré 20 relojes al mayor", "necesito garantía al mayor", "quiero hablar con una persona de al mayor", "me pasas con el asesor de garantías al mayor?"]) assert(declaresWholesale(yes), yes);
  for (const no of ["¿venden al mayor?", "tienen precios al mayor?", "quiero comprar al mayor", "¿cuánto es el mínimo para mayoristas?", "no soy cliente al mayor", "no compro al por mayor, es para mí", "Lo compré en Distribuidora Rower", "es para una persona mayor", "se lo regalé al mayor de mis hijos", "necesito garantía", "mi hermano mayor lo compró", "quiero hablar con una persona", "una persona mayor lo usa", "quiero hablar con alguien para comprar al mayor", "hay alguien que venda al mayor?", "quiero un asesor para precios al mayor", "me comunicas con el departamento de ventas al mayor?"]) assertFalse(declaresWholesale(no), no);
});

Deno.test("wholesale: a warranty chat goes to a person flagged as wholesale", async () => {
  const reply = final({ text: "Claro, cuéntame qué pasó con el reloj.", vertical: "garantias", intent: "garantia.requisitos", stage: "ventas.advising" });
  const r = await new HaikuAgentEngine({ client: fakeClient([reply]) }).runTurn(input("Hola, soy cliente al mayor que requiere garantia"), ports(), PROFILE);
  assertEquals(r.vertical, "garantias");
  assertEquals(r.handoff?.reason, "garantia_reclamo");
  assertEquals(r.wholesale, true);
  assert(r.handoff!.summary.startsWith("Cliente al mayor."));
  // said earlier in the chat: still wholesale
  const later = await new HaikuAgentEngine({ client: fakeClient([reply]) }).runTurn(
    input("mi reloj no enciende, quiero hacer valida la garantia", { history: [{ author: "customer", text: "soy mayorista", at: "" }] }), ports(), PROFILE);
  assertEquals(later.wholesale, true);
  // the model hands off with another reason (the customer asked for a person): still wholesale
  const person = await new HaikuAgentEngine({ client: fakeClient([final({ text: "Te paso con una persona del equipo.", vertical: "garantias", intent: "garantia.requisitos",
    handoff: { needed: true, reason: "pide_persona", summary: "Pide una persona." } })]) })
    .runTurn(input("soy cliente al mayor, quiero hablar con una persona"), ports(), PROFILE);
  assertEquals(person.handoff?.reason, "pide_persona");
  assertEquals(person.wholesale, true);
  // parts and repairs stay with the service team
  const parts = await new HaikuAgentEngine({ client: fakeClient([final({ text: "Te paso con el equipo de servicio técnico.", vertical: "garantias", intent: "otro",
    handoff: { needed: true, reason: "repuesto_o_servicio", summary: "Busca una correa." } })]) })
    .runTurn(input("soy mayorista, necesito una correa de repuesto"), ports(), PROFILE);
  assertEquals(parts.handoff?.reason, "repuesto_o_servicio");
  assertFalse(!!parts.wholesale);
});

Deno.test("wholesale: retail warranties and wholesale sales are not flagged", async () => {
  const claim = await new HaikuAgentEngine({ client: fakeClient([final({ text: "Lamento lo de tu reloj.", vertical: "garantias", intent: "garantia.reclamo" })]) })
    .runTurn(input("mi reloj no enciende, quiero hacer valida la garantia"), ports(), PROFILE);
  assertEquals(claim.handoff?.reason, "garantia_reclamo");
  assertFalse(!!claim.wholesale);
  const sale = await new HaikuAgentEngine({ client: fakeClient([final({ text: "Te cuento cómo comprar al mayor.", vertical: "ventas", intent: "ventas.disponibilidad" })]) })
    .runTurn(input("quiero comprar al mayor", { history: [{ author: "agent", text: "hola", at: "" }] }), ports(), PROFILE);
  assertFalse(!!sale.wholesale);
  assertEquals(sale.handoff, null);
});

Deno.test("hours: a special day tells until when there is service (PEN-15844)", async () => {
  const { hoursText } = await import("./hours.ts");
  const h = hoursText({
    timezone: "America/Caracas", open_now: true, next_open: null, next_open_local: null, schedule: [{ weekday: 4, open: "09:00", close: "22:00" }],
    holidays: [
      { date: "2026-12-24", name: "Nochebuena", open: null, close: "15:00" },
      { date: "2026-12-25", name: "Navidad", open: null, close: null },
      { date: "2026-12-31", name: "Fin de año", open: "10:00", close: "14:00" },
      { date: "2027-01-02", name: "Inventario", open: "11:00", close: null },
    ],
  }, new Date("2026-12-22T14:00:00Z"))!;
  assertEquals(h.holidays, [
    "24 de diciembre de 2026: Nochebuena (atención hasta las 3:00 p. m.)",
    "25 de diciembre de 2026: Navidad (sin atención)",
    "31 de diciembre de 2026: Fin de año (atención de 10:00 a. m. a 2:00 p. m.)",
    "2 de enero de 2027: Inventario (atención desde las 11:00 a. m.)",
  ]);
});

// ── PEN-15887: web orders are not collected at the Caracas Outlet store ──

const OUTLET_DRAFT = "Los envíos tardan unos días hábiles. Lo más rápido es retirarlo en nuestra sede de Boleíta (Caracas Outlet, Local K-5). ¿Qué producto quieres llevar?";

Deno.test("PEN-15887: a draft that sends the customer to Caracas Outlet is rewritten before it is sent", async () => {
  const r = await new HaikuAgentEngine({
    client: fakeClient([final({ text: OUTLET_DRAFT }), final({ text: "Los envíos tardan unos días hábiles. ¿Qué producto quieres llevar?" })]),
  }).runTurn(input("puedo comprar online y me lo entregan hoy?"), ports(), PROFILE);
  assert(r.guardFlags.includes("rewrite:pickup_at_outlet") && r.guardFlags.includes("rewrite:pickup_offered"), r.guardFlags.join());
  assertFalse(/Outlet|retirar/i.test(r.reply!.text), r.reply!.text);
});

Deno.test("PEN-15887: a model that insists still answers, without the pickup sentence and without a block", async () => {
  const r = await new HaikuAgentEngine({
    client: fakeClient([final({ text: OUTLET_DRAFT }), final({ text: OUTLET_DRAFT }), final({ text: OUTLET_DRAFT })]),
  }).runTurn(input("puedo comprar online y me lo entregan hoy?"), ports(), PROFILE);
  assert(r.guardFlags.includes("vigilante_fallback:pickup_stripped"), r.guardFlags.join());
  assertFalse(/Outlet|retirar/i.test(r.reply!.text), r.reply!.text);
  assert(r.reply!.text.includes("¿Qué producto quieres llevar?"), r.reply!.text);
  assertEquals(r.handoff, null);
});

Deno.test("earbuds that do not charge get the cleaning steps once, before a person", async () => {
  const { earbudsCleaningDue } = await import("./prompt.ts");
  const due = (text: string, over: Partial<TurnInput> = {}) => earbudsCleaningDue(input(text, over));
  for (const t of [
    "Hola buenas tardes. Los audífonos no prenden", "El audífono izquierdo no carga y tiene poco uso", "Mis power buds no me cargan, quiero la garantía",
    "Compre unos audifonos que eran para el niño jesus y no prenden cuantos dias tienen de garantia", "unos audífonos open ear, solo suena uno",
    "Un auricular dejó de cargar", "los audífonos no quieren conectarse, no se escuchan", "el auricular izquierdo hace mal contacto",
  ]) assert(due(t), t);
  for (const t of [
    "mi reloj no carga", "¿tienen audífonos?", "cuánto tiempo de garantía tienen los audífonos open ear?", "se me quebraron los audífonos y no prenden",
    "ya limpié los audífonos y no cargan", "los audífonos de diadema no prenden", "un auricular para niños no enciende", "se mojaron los audífonos y no cargan",
    "mis audífonos no prenden, quiero hablar con una persona", "los auriculares que me sustituyeron no cargan", "¿y si los audífonos no cargan?",
  ]) assertFalse(due(t), t);
  // once: already explained, or a person is on the case
  assertFalse(due("siguen igual, no cargan", { history: [{ author: "customer", text: "mis audífonos no cargan" }, { author: "agent", text: "Limpia los contactos de carga con un paño seco." }] }));
  assertFalse(due("mis audífonos no cargan", { history: [{ author: "human", text: "Hola, soy Javier" }] }));
  assertFalse(due("mis audífonos no cargan", { brand: "casio" }));

  // the image: with the steps when the model is known, or later when the customer says it; once
  const { earbudsImageModel } = await import("./prompt.ts");
  const told = { author: "agent" as const, text: "Limpia los contactos de carga." };
  assertEquals(earbudsImageModel(input("mis Power Earbuds Pro no cargan")), "Earbuds Pro");
  assertEquals(earbudsImageModel(input("mis Power Open-Ear Earbuds no cargan")), "Open Earbuds");
  assertEquals(earbudsImageModel(input("mis audífonos no cargan")), null);
  assertEquals(earbudsImageModel(input("son los power buds", { history: [told] })), "Power Buds");
  assertEquals(earbudsImageModel(input("son los power buds", { history: [told, { author: "agent", text: "Aquí ves dónde están los contactos y los pines de carga de tus Power Buds." }] })), null);
  assertEquals(earbudsImageModel(input("quiero unos power buds")), null);

  // engine: asking for the warranty does not force the handoff the first time, and does the second
  const steps = "Lamento lo de tus audífonos. Limpia los contactos de carga con un paño suave y seco. ¿Volvieron a cargar?";
  const first = await new HaikuAgentEngine({ client: fakeClient([final({ text: steps, vertical: "garantias", intent: "garantia.requisitos" })]) })
    .runTurn(input("mis power buds no cargan, quiero hacer valida la garantia"), ports(), PROFILE);
  assertEquals(first.handoff, null);
  const second = await new HaikuAgentEngine({ client: fakeClient([final({ text: "Entiendo.", vertical: "garantias", intent: "garantia.reclamo" })]) })
    .runTurn(input("siguen igual, quiero hacer valida la garantia", { history: [{ author: "customer", text: "mis power buds no cargan" }, { author: "agent", text: steps }] }), ports(), PROFILE);
  assertEquals(second.handoff?.reason, "garantia_reclamo");
});

Deno.test("PEN-15897: outbound order template is visible to Nova, gives the Cashea ref and keeps first greeting", async () => {
  const { conversationOrderRefs, isFirstMessage } = await import("./prompt.ts");
  const tpl = "[aviso automático enviado al cliente] *Orden recibida*\n¡Hola! Recibimos tu pedido Cashea 276039279 con modalidad envío.";
  const turn = input("Hola quiero escoger colores", { history: [{ author: "agent", text: tpl, at: "" }] });
  assertEquals(conversationOrderRefs(turn), ["276039279"]);
  assert(isFirstMessage(turn));
});

Deno.test("PEN-15897: verifier flags confirming/noting/changing colors after a Cashea purchase, but allows normal sales and warranties", () => {
  const casheaCtx = {
    channel: "whatsapp" as const,
    evidence: [],
    customerText: "Ya realice transacción por cashea\nCS-001715186261225020637989554",
    priorTeamText: "[aviso automático enviado al cliente] Recibimos tu pedido Cashea 276039279",
    now: new Date(),
    timezone: "America/Caracas",
  };
  for (const bad of [
    "También dime si esa compra incluye los dos Hydro Bottle (verde oliva y lila) que tienes en el carrito, para no duplicarlos.",
    "También confírmame si esa compra incluye los dos Hydro Bottle (verde oliva y lila) que tienes en el carrito, para no duplicarlos.",
    "Anoté que tu compra por Cashea incluye el Hydro Bottle verde oliva y el lila, así que no los vamos a duplicar.",
    "Un asesor te puede ayudar a cambiar el color de tu compra.",
  ]) {
    assert(verifyReply(bad, casheaCtx).flags.includes("post_purchase_color_confirm"), bad);
  }
  assertFalse(
    verifyReply(
      "En Cashea cada color tiene su propia publicación y el inventario se reserva al pagar, por lo que no se realizan cambios de color ni se elige el color por chat una vez generada la compra.",
      casheaCtx,
    ).flags.includes("post_purchase_color_confirm"),
  );
  // Pre-purchase sales and warranty claims stay untouched
  const salesCtx = { channel: "whatsapp" as const, evidence: [], customerText: "Quiero un termo Hydro Bottle", now: new Date(), timezone: "America/Caracas" };
  assertFalse(verifyReply("¿Qué color prefieres? Lo tenemos en negro, verde oliva y lila.", salesCtx).flags.includes("post_purchase_color_confirm"));
  const warrantyCtx = { channel: "whatsapp" as const, evidence: [], customerText: "Compré por Cashea y mi reloj no carga, quiero la garantía", now: new Date(), timezone: "America/Caracas" };
  assertFalse(verifyReply("Para tramitar la garantía, indícame el modelo y color del producto.", warrantyCtx).flags.includes("post_purchase_color_confirm"));
});

Deno.test("PEN-15897: engine rewrites a draft that asks to confirm colors of a Cashea purchase", async () => {
  const badDraft = "Revisé el código CS-001715186261225020637989554 y no aparece. También confírmame si esa compra incluye los dos Hydro Bottle (verde oliva y lila) que tienes en el carrito.";
  const goodDraft = "En Cashea cada color tiene su propia publicación y el inventario se reserva al pagar, así que no se realizan cambios de color una vez generada la compra.";
  const r = await new HaikuAgentEngine({
    client: fakeClient([final({ text: badDraft, vertical: "pedidos", intent: "pedido.cambio" }), final({ text: goodDraft, vertical: "pedidos", intent: "pedido.cambio" })]),
  }).runTurn(input("Ya realice transacción por cashea CS-001715186261225020637989554", { history: [{ author: "agent", text: "hola", at: "" }] }), ports(), PROFILE);
  assert(r.guardFlags.includes("rewrite:post_purchase_color_confirm"), r.guardFlags.join());
  assert(r.reply!.text.includes("no se realizan cambios de color"), r.reply!.text);
});

// PEN-15940: half an emoji anywhere in the turn makes the database (or the model API) reject the whole request.
// JSON.stringify writes a lone surrogate as \udXXX, so one look at the serialized value covers every nested text.
const splitsEmoji = (v: unknown) => /\\ud[89a-f]/i.test(JSON.stringify(v));

Deno.test("engine: long texts with emojis are cut without splitting an emoji", async () => {
  const history: TurnInput["history"] = [{ author: "agent", text: "hola", at: "" }];
  const run = (script: any[], text: string, over: Partial<TurnInput> = {}, bodies: any[] = []) =>
    new HaikuAgentEngine({ client: fakeClient(script, bodies) }).runTurn(input(text, { history, ...over }), ports(), PROFILE);
  const personReply = { text: "Claro, te paso con una persona del equipo, que te escribirá por aquí.", vertical: "info", intent: "otro", stage: "info.inquiry" };

  for (const pad of ["", "x"]) {
    const long = pad + "🤩".repeat(1200);

    const byTool = await run([
      toolUse("handoff_to_human", { reason: "pide_persona", summary: long }),
      final({ ...personReply, handoff: { needed: true, reason: "pide_persona", summary: "x" } }),
    ], "quiero hablar con una persona");
    assertEquals(byTool.handoff?.reason, "pide_persona");
    assertFalse(splitsEmoji(byTool), `handoff tool pad=${pad.length}`);

    const byOutput = await run([final({ ...personReply, handoff: { needed: true, reason: "pide_persona", summary: long } })], "quiero hablar con una persona");
    assert(byOutput.handoff!.summary.length > 1000);
    assertFalse(splitsEmoji(byOutput), `handoff in the output pad=${pad.length}`);

    const wholesale = await run([final({ ...personReply, vertical: "garantias", stage: "garantias.request", handoff: { needed: true, reason: "garantia_reclamo", summary: long } })], "soy cliente al mayor que requiere garantía");
    assert(wholesale.handoff!.summary.startsWith("Cliente al mayor."));
    assertFalse(splitsEmoji(wholesale), `wholesale pad=${pad.length}`);

    const sales = await run([final({ ...personReply, vertical: "ventas", handoff: { needed: true, reason: "quiere_comprar", summary: long } })], "lo quiero comprar ya");
    assert(sales.handoff!.summary.length > 1000);
    assertFalse(splitsEmoji(sales), `sales motive pad=${pad.length}`);

    const refusal = await run([{ stop_reason: "refusal", usage, content: [] }], long);
    assertEquals(refusal.handoff?.reason, "refusal");
    assertFalse(splitsEmoji(refusal), `refusal pad=${pad.length}`);

    const failed = await new HaikuAgentEngine({ client: { messages: { create: () => Promise.reject(new Error(long)) } } as any })
      .runTurn(input("hola"), ports(), PROFILE);
    assertEquals(failed.outcome, "error");
    assertFalse(splitsEmoji(failed), `error pad=${pad.length}`);

    // the rejected draft goes back to the model
    const bodies: any[] = [];
    await run([
      final({ text: `Lamentamos el mal servicio. ${long}`, vertical: "info", intent: "otro", stage: "info.inquiry" }),
      final({ text: "Estoy aquí para ayudarte. ¿Qué necesitas?", vertical: "info", intent: "otro", stage: "info.inquiry" }),
    ], "hola", {}, bodies);
    assertEquals(bodies.length, 2);
    assertFalse(splitsEmoji(bodies), `draft pad=${pad.length}`);
  }
});

Deno.test("engine: tool log and assisted payment data are cut without splitting an emoji", async () => {
  const { MemoryCartPort } = await import("./ports_memory.ts");
  for (const pad of ["", "x"]) {
    const kb = { search: () => Promise.resolve(["k1", "k2", "k3", "k4"].map((id) => ({ id, documentTitle: "Garantía", heading: "Cobertura", body: pad + "🤩".repeat(400), assets: [] }))) } as any;
    const search = await new HaikuAgentEngine({
      client: fakeClient([toolUse("kb_search", { query: "garantía" }), final({ text: "Con gusto te ayudo.", vertical: "info", intent: "otro", stage: "info.inquiry" })]),
    }).runTurn(input("garantía"), { ...ports(), kb }, PROFILE);
    assert(search.toolCalls[0].summary.length > 1900, JSON.stringify(search.toolCalls[0]));
    assertFalse(splitsEmoji(search.toolCalls), `tool summary pad=${pad.length}`);

    const p = { ...ports(), cart: new MemoryCartPort(STORES["VE:cubitt"], [ITEM], "conv-test") };
    await p.cart.change("gid://shopify/ProductVariant/222", 1, "add");
    const pay = await new HaikuAgentEngine({
      client: fakeClient([
        toolUse("cart_checkout", { metodo: "pago_movil", cliente: { direccion: pad + "🏠".repeat(100) } }),
        final({ text: "¡Perfecto! Un asesor te escribirá por aquí para completar el pago con Pago Móvil.", intent: "ventas.disponibilidad", stage: "ventas.link_sent" }),
      ]),
    }).runTurn(input("pago móvil", { history: [{ author: "agent", text: "hola", at: "" }] }), p, PROFILE);
    assert(pay.handoff!.summary.includes("direccion: "), pay.handoff!.summary);
    assertFalse(splitsEmoji(pay.handoff), `customer data pad=${pad.length}`);
  }
});
