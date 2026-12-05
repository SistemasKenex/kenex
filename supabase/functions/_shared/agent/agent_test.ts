import { assert, assertEquals, assertFalse } from "@std/assert";
import type { CatalogItem } from "../catalog.ts";
import { parseWater } from "../catalog.ts";
import { STORES } from "../shopify.ts";
import { HaikuAgentEngine, SAFE_FALLBACK_TEXT } from "./engine.ts";
import { OUTPUT_SCHEMA, parseAgentOutput } from "./output.ts";
import { polishReply } from "./prompt.ts";
import { callCostUsd } from "./pricing.ts";
import { MemoryCatalogPort, MemoryKbPort } from "./ports_memory.ts";
import type { AgentPorts, AgentProfile, CommercePort, TurnInput } from "./types.ts";
import { extractAmounts, parseAmount, verifyReply } from "./verify.ts";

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

Deno.test("verify: unbacked price, link, code, status are flagged", () => {
  const ctx = { channel: "webchat" as const, evidence: ['{"precio_usd":59,"link":"https://cubitt.com.ve/cart/222:1?utm_source=kenex"}'], customerText: "", now: new Date(), timezone: "America/Caracas" };
  assert(verifyReply("Cuesta $59. Aquí su link: https://cubitt.com.ve/cart/222:1?utm_source=kenex", ctx).ok);
  assertEquals(verifyReply("Cuesta $65", ctx).flags, ["unbacked_price"]);
  assert(verifyReply("Compre aquí https://cubitt.com.ve/products/otro", ctx).flags.includes("unbacked_link"));
  assert(verifyReply("Su guía es 4455667788123", ctx).flags.length > 0);
  assert(verifyReply("Su pedido ya fue entregado", ctx).flags.includes("unbacked_status"));
  assert(verifyReply("Use el código KENEX20 para su descuento", ctx).flags.includes("discount_code"));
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

Deno.test("engine: invented price → one rewrite → still invented → blocked + handoff", async () => {
  const bodies: any[] = [];
  const client = fakeClient([
    final({ text: "Cuesta $99." }),
    final({ text: "Cuesta $98." }),
  ], bodies);
  const r = await new HaikuAgentEngine({ client }).runTurn(input("cuanto cuesta el aura pro"), ports(), PROFILE);
  assertEquals(r.outcome, "blocked");
  assertEquals(r.reply?.text, SAFE_FALLBACK_TEXT);
  assertEquals(r.handoff?.reason, "verificador_bloqueo");
  assertEquals(bodies[1].messages.at(-1).role, "system");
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

Deno.test("engine: order lookup at level 0 never touches Odoo and asks for verification", async () => {
  const client = fakeClient([
    toolUse("odoo_order_by_ref", { order_ref: "SCU29382" }),
    final({ text: "Con gusto. ¿Me indica los últimos 4 dígitos de la cédula del titular?", vertical: "pedidos", intent: "pedido.estado", stage: "pedidos.verifying_identity", order_refs: ["SCU29382"] }),
  ]);
  const r = await new HaikuAgentEngine({ client }).runTurn(input("donde esta mi pedido SCU29382"), ports(), PROFILE);
  assertEquals(r.outcome, "answered");
  assertEquals(r.toolCalls[0].orderLookup?.found, false);
  assert(r.toolCalls[0].summary.includes("requiere_verificacion"));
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
