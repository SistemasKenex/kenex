// Agent tools: definitions + executor.
//
// Language: tool descriptions are in Spanish on purpose. The system prompt, the KB, the catalog and the
// customer all speak Spanish, and the domain words ("guía", "cédula", "pedido", "agencia") have no clean
// English twin; one language end to end avoids translation drift in Haiku. Names stay snake_case English.
//
// Identity rules are enforced HERE, not in the prompt: a tool never returns order data above the
// conversation's identity level, and never confirms whether an order/phone/document exists to an
// unverified person.

import type Anthropic from "npm:@anthropic-ai/sdk@1.17.0";
import { type CatalogItem, cardName, compatibilityOf, detailMatches, fitsModel, specBullets, waterLabelEs } from "../catalog.ts";
import { type OrderRecord, parseOrderRef } from "../odoo.ts";
import { CASHEA_DELIVERY_ES, CASHEA_STATUS_ES, casheaCancelledByEs, casheaChannelEs, type CasheaOrderStatus, casheaOrderStatus } from "../cashea.ts";
import { jpegImageUrl, productLink } from "../shopify.ts";
import { truncateGraphemes } from "../text.ts";
import { STAGE_ENUM } from "./output.ts";
import { agencyFromLabel } from "../dispatch_label.ts";
import { CARRIER_RE } from "../carriers.ts";
import { MAX_UNVERIFIED_ORDER_LOOKUPS } from "./guard.ts";
import { asksForPerson, customerTextForVerify, foldText } from "./prompt.ts";
import {
  type AgentPorts,
  type CartCheckout,
  type CasheaMirrorInfo,
  type CartView,
  HANDOFF_REASONS,
  SALES_INTEREST_MOTIVE,
  type HandoffReason,
  type IdentityState,
  type KbAssetRef,
  type KbHit,
  type LabelRef,
  type ProductCard,
  type ToolCallLog,
  type TurnInput,
  type Vertical,
} from "./types.ts";

// "otro" is reserved for the motor (kill switches); the model must pick a concrete reason.
const MODEL_HANDOFF_REASONS = HANDOFF_REASONS.filter((r) => r !== "otro" && r !== "pago_asistido");

/**
 * How each payment method is closed (Gabriel, 6-dic-2026): Pago Móvil, transferencia, Cashea and cash in USD go to an
 * advisor; débito inmediato and national card get the store's bolívares checkout; the rest of divisas get the Shopify
 * checkout pre-filled with the customer's data.
 */
const PAY_METHODS: Record<string, { route: "asesor" | "bs" | "usd"; label: string; customer?: string; advisor?: string; after?: string; onlyBrand?: string }> = {
  pago_movil: { route: "asesor", label: "Pago Móvil", customer: "Dile que un asesor le escribirá por aquí para completar el pago con Pago Móvil y le pedirá el comprobante para procesar su pedido.", advisor: "Enviar datos de Pago Móvil, pedir el comprobante y procesar la orden en el admin." },
  transferencia_bs: { route: "asesor", label: "transferencia en bolívares", customer: "Dile que un asesor le escribirá por aquí con los datos para la transferencia y le pedirá el comprobante para procesar su pedido.", advisor: "Enviar datos de transferencia, pedir el comprobante y procesar la orden en el admin." },
  cashea: { route: "asesor", label: "Cashea", customer: "Si aún no los dio, pídele su nombre completo, cédula y teléfono vinculados a su cuenta de Cashea (el asesor los necesita para procesar el pedido) y dile que un asesor le escribirá por aquí para completar la compra en cuotas.", advisor: "Con el nombre, la cédula y el teléfono de la cuenta Cashea del cliente, procesar el pedido internamente o generar el link de Cashea y enviárselo." },
  efectivo_usd: { route: "asesor", label: "efectivo en divisas", customer: "Dile que un asesor le escribirá por aquí para coordinar la entrega y el pago en efectivo.", advisor: "Coordinar entrega y recepción del pago en efectivo (solo Caracas)." },
  debito_inmediato: { route: "bs", label: "débito inmediato" },
  tarjeta_nacional: { route: "bs", label: "tarjeta nacional de débito o crédito" },
  paypal: { route: "usd", label: "PayPal" },
  // Zelle/Venmo/Banesco Panamá and bank deposit go to an advisor (Gabriel, 6-dic): they send the account details and
  // check the payment by hand
  zelle: { route: "asesor", label: "Zelle, Venmo o Banesco Panamá", customer: "Dile que un asesor le escribirá por aquí con los datos para pagar por Zelle, Venmo o Banesco Panamá y le pedirá el comprobante para procesar su pedido.", advisor: "Enviar los datos de Zelle, Venmo o Banesco Panamá, pedir el comprobante y procesar la orden en el admin." },
  tarjeta_usd: { route: "usd", label: "tarjeta en divisas (Sigma Pay)", onlyBrand: "casio", after: "Tu banco puede pedirte un código de autorización de la transacción." },
  deposito_usd: { route: "asesor", label: "depósito bancario", onlyBrand: "casio", customer: "Dile que un asesor le escribirá por aquí con los datos para el depósito y le pedirá el comprobante para procesar su pedido.", advisor: "Enviar los datos para el depósito bancario, pedir el comprobante y procesar la orden en el admin." },
};

const obj = (properties: Record<string, unknown>, required: string[] = [], description?: string) => ({
  type: "object" as const,
  additionalProperties: false,
  ...(description ? { description } : {}),
  properties,
  required,
});

export const TOOL_DEFINITIONS: Anthropic.Tool[] = [
  {
    name: "catalog_search",
    description:
      "Busca productos en el catálogo de la tienda de esta marca (espejo de Shopify). Úsala SIEMPRE antes de mencionar un producto, precio, color o disponibilidad. " +
      "Pasa en `query` las palabras del cliente tal cual (modelos como 'aura pro', 'GA2100', 'f91w'; usos como 'para nadar', 'para correr'); los filtros son opcionales y solo si el cliente los dijo. " +
      "Por defecto devuelve solo productos disponibles para la venta online, ordenados por relevancia. Devuelve product_id y variant_id que debes usar en catalog_product, cart_update y en `cards`.",
    input_schema: obj({
      query: { type: "string", description: "Texto del cliente: modelo, uso, tipo de producto." },
      category: { type: "string", enum: ["reloj", "banda", "audifonos", "bocina", "termo", "bascula", "calculadora", "piano", "otro"] },
      line: { type: "string", description: "Línea o familia: AURA, VIVA, G-Shock, Baby-G, Edifice, Vintage…" },
      gender: { type: "string", enum: ["caballero", "dama", "ninos", "unisex"] },
      color: { type: "string", description: "Color en español (negro, azul, dorado…)." },
      water_min_m: { type: "integer", description: "Resistencia al agua mínima en metros (piscina o natación ligera = 50, snorkel = 100, buceo = 200)." },
      price_max_usd: { type: "number" },
      include_unavailable: { type: "boolean", description: "true solo para confirmar que algo está agotado." },
    }, ["query"]),
  },
  {
    name: "catalog_product",
    description:
      "Detalle de un producto del catálogo: la descripción completa de la página del producto (material, capacidad, horas frío/caliente, medidas, beneficios), especificaciones, colores y precios de cada variante, disponibilidad y (en Casio) otros colores del mismo modelo. " +
      "Úsala cuando el cliente pregunta por características, materiales, compatibilidad o colores de un producto concreto, y SIEMPRE antes de negar una característica: si el cliente cita la web, lee la descripción completa antes de contradecirlo.",
    input_schema: obj({ product_id: { type: "string" } }, ["product_id"]),
  },
  {
    name: "cart_view",
    description: "Muestra el carrito de esta conversación (lo que el cliente fue agregando con los botones o por texto), con precio y stock verificados en vivo.",
    input_schema: obj({}),
  },
  {
    name: "cart_update",
    description:
      "Agrega, cambia la cantidad o quita productos del carrito cuando el cliente lo pide por texto (\"agrégame también la bocina azul\", \"quita el negro\", \"ponme 2\"). " +
      "mode add suma la cantidad; mode set la fija (0 = quitar). variant_id tal como salió de catalog_search, catalog_product o cart_view. Máximo 10 por producto.",
    input_schema: obj({
      items: {
        type: "array",
        items: obj({ variant_id: { type: "string" }, qty: { type: "integer" } }, ["variant_id", "qty"]),
      },
      mode: { type: "string", enum: ["add", "set"] },
    }, ["items", "mode"]),
  },
  {
    name: "cart_checkout",
    description:
      "Cuando el cliente quiere pagar. Primero pregúntale cómo va a pagar y llama con ese método: " +
      "pago_movil, transferencia_bs, cashea, efectivo_usd, zelle (también Venmo o Banesco Panamá) o deposito_usd → pasa la conversación a un asesor, que cierra el pago (la herramienta hace el traspaso); " +
      "debito_inmediato o tarjeta_nacional → link directo al pago en bolívares de la tienda; " +
      "paypal o tarjeta_usd → link del pago en divisas con sus datos ya llenos (pide antes correo, nombre, apellido y teléfono, y la dirección si es envío). " +
      "Si el cliente eligió productos que aún no están en el carrito, agrégalos antes con cart_update. Verifica el carrito en vivo.",
    input_schema: obj({
      metodo: {
        type: "string",
        enum: ["pago_movil", "transferencia_bs", "cashea", "debito_inmediato", "tarjeta_nacional", "efectivo_usd", "paypal", "zelle", "tarjeta_usd", "deposito_usd"],
      },
      cliente: obj({
        email: { type: "string", description: "Correo tal como lo escribió el cliente" },
        nombre: { type: "string" },
        apellido: { type: "string" },
        telefono: { type: "string" },
        direccion: { type: "string", description: "Dirección de envío que escribió el cliente (calle o avenida, edificio o casa), copiada tal cual. Obligatoria si es envío" },
        direccion2: { type: "string", description: "Piso, apartamento, punto de referencia" },
        ciudad: { type: "string" },
        estado: { type: "string", description: "Estado de Venezuela, por ejemplo Miranda o Distrito Capital" },
        codigo_postal: { type: "string", description: "Solo si el cliente lo dio; nunca lo inventes" },
      }, [], "Datos que el cliente escribió en la conversación, copiados tal cual (no los repitas en tu mensaje)."),
    }, ["metodo"]),
  },
  {
    name: "odoo_identify",
    description:
      "Solo WhatsApp: identifica al cliente por su número de WhatsApp (verificado por Meta) en el sistema de pedidos. " +
      "Úsala cuando el cliente pregunta por SUS pedidos, entregas o garantías y aún no está identificado. No recibe parámetros.",
    input_schema: obj({}),
  },
  {
    name: "odoo_orders",
    description: "Lista los pedidos recientes del cliente ya identificado (estado y fecha; montos solo con verificación de nivel 2).",
    input_schema: obj({}),
  },
  {
    name: "odoo_order_by_ref",
    description:
      "Busca un pedido por su número: SCU…, SCA…, S…, número de orden de Cashea (9 dígitos, a veces con -628/-638), el código de envío de Cashea (CS- seguido de muchos dígitos) u 'Orden 12345-001-0001' de tienda. " +
      "Con el número basta para buscar: llámala apenas el cliente dé el número, antes de pedir cualquier otro dato. Si lo encuentra trae estado, productos comprados (producto, color, cantidad) y despacho (agencia y guía); " +
      "montos, factura y datos personales requieren verificar con request_identity. Si no lo encuentra, te lo dice.",
    input_schema: obj({ order_ref: { type: "string" } }, ["order_ref"]),
  },
  {
    name: "odoo_dispatch",
    description: "Despacho de un pedido por su número (mismos formatos que odoo_order_by_ref): agencia (MRW, ZOOM, Tealca, Yummy, mensajero), número de guía, estado del envío y fecha de salida.",
    input_schema: obj({ order_ref: { type: "string" } }, ["order_ref"]),
  },
  {
    name: "odoo_invoice_status",
    description: "Facturación de un pedido (facturado o no, número de factura, estado de pago). Requiere verificación de nivel 2 de ese pedido.",
    input_schema: obj({ order_ref: { type: "string" } }, ["order_ref"]),
  },
  {
    name: "cashea_order_status",
    description:
      "Estado de una orden en Cashea (abierta, en proceso, cancelada; por entregar o entregada), canal y productos. odoo_order_by_ref ya la consulta sola cuando el número de Cashea " +
      "no está en nuestro registro: úsala solo si el cliente da un número de Cashea fuera de esa consulta. No trae montos ni datos del comprador.",
    input_schema: obj({ order_id: { type: "string" } }, ["order_id"]),
  },
  {
    name: "odoo_warranty",
    description:
      "Movimientos de garantía del cliente identificado: cuándo se recibió su equipo en garantía y cuándo se le reenvió. " +
      "No hay diagnóstico ni número de caso: para cualquier otra cosa de una garantía, traspasa a una persona.",
    input_schema: obj({}),
  },
  {
    name: "kb_search",
    description:
      "Busca en la base de conocimiento oficial: políticas de garantía y devoluciones, envíos y tiempos, métodos de pago (Pago Móvil, Cashea…), tiendas y horarios, " +
      "guías de uso y solución de problemas (no carga, no conecta, sincronizar). Úsala para toda pregunta que no sea de catálogo ni de un pedido. Si no encuentra la respuesta, no improvises.",
    input_schema: obj({
      query: { type: "string" },
      vertical: { type: "string", enum: ["ventas", "pedidos", "garantias", "info"] },
    }, ["query"]),
  },
  {
    name: "kb_send_asset",
    description: "Adjunta al mensaje un video, imagen o PDF de la base de conocimiento (solo un asset_id que haya devuelto kb_search en este turno).",
    input_schema: obj({ asset_id: { type: "string" } }, ["asset_id"]),
  },
  {
    name: "request_identity",
    description:
      "Verificación de nivel 2: número de pedido + últimos 4 dígitos de la cédula o RIF del titular. Solo hace falta para información sensible de un pedido ya encontrado (montos, factura, datos personales); nunca antes de buscar el pedido. " +
      "Llámala sin parámetros para saber qué pedir; llámala con ambos datos cuando el cliente los dé. No repitas la cédula en tu respuesta.",
    input_schema: obj({
      order_ref: { type: "string" },
      doc_last4: { type: "string", description: "Exactamente 4 dígitos." },
    }),
  },
  {
    name: "handoff_to_human",
    description:
      "Pasa la conversación a una persona del equipo. Úsala cuando el cliente lo pide, está molesto o reclama, abre un reclamo de garantía, reporta un pago no reflejado, pide cambio o cancelación, " +
      "los datos de un pedido contradicen lo que un asesor le dijo en un caso reciente (difiere_de_asesor: pon las dos versiones en el resumen), busca un repuesto o servicio técnico (correa, pila, carcasa, reparación, ajuste), pide compra al mayor o descuentos especiales, pregunta si un producto está en una tienda física (disponibilidad_tienda), muestra intención clara de comprar (quiere_comprar; solo pedir información, precio o fotos de un producto no lo es), la identidad no se pudo verificar tras 2 intentos, o no tienes la respuesta en la base de conocimiento. " +
      "Llamarla traspasa de verdad la conversación (una persona la toma; tú sigues cubriendo hasta que responda): nunca la llames si no hace falta traspasar.",
    input_schema: obj({
      reason: { type: "string", enum: MODEL_HANDOFF_REASONS },
      summary: { type: "string", description: "Resumen para el asesor: qué quiere el cliente, datos ya recogidos y qué falta." },
    }, ["reason", "summary"]),
  },
  {
    name: "business_hours",
    description: "Horario de atención de las personas del equipo (asesores), si hay alguien ahora y cuándo vuelven a atender. Úsala si el cliente pregunta el horario de atención o cuándo le responde una persona.",
    input_schema: obj({}),
  },
  {
    name: "set_stage",
    description: "Mueve la conversación a una etapa del embudo de su vertical (p. ej. ventas.link_sent). Úsala solo cuando la etapa cambie.",
    input_schema: obj({ stage: { type: "string", enum: STAGE_ENUM } }, ["stage"]),
  },
].map((t) => ({ ...t, strict: true })) as Anthropic.Tool[];

/** Odoo saved the order as pickup at the office («Entrega en Oficina», tipo «Oficina»): there is no guide to give
 *  (PEN-15743, 9 conversations 10–14 dic). Nova sent «todavía no tiene número de guía»; the team asks instead. */
const OFFICE_PICKUP_RE = /\b(?:entrega|retiro)\s+en\s+(?:la\s+)?oficina\b/i;
export const isOfficePickup = (x: { agency?: string | null; category?: string | null }) =>
  OFFICE_PICKUP_RE.test(x.agency ?? "") || /^\s*oficina\s*$/i.test(x.category ?? "");
/** The team's message for those orders, sent as is (Elillis, Cubitt, 14-dic-2026). Brands without one: Nova says it in a line. */
export const OFFICE_PICKUP_MESSAGES: Record<string, string> = {
  "VE:cubitt": `¡Hola! ✨ Esperamos que se encuentre excelente. Le saluda el Team Cubitt 🎧⚡

Vemos que su pedido quedó registrado como retiro en oficina, pero queremos confirmarlo para brindarle la mejor atención. ¿Prefiere Delivery en Caracas o Envío Nacional?

🚚 Si se encuentra en Caracas (¡Delivery GRATIS!):

Agendamos envíos de lunes a viernes hasta las 4:00 p.m., con un tiempo estimado de 24 a 48 horas hábiles.

📌 Dirección exacta por escrito

📍 Ubicación GPS

📞 Número de contacto

📦 Si prefiere Envío Nacional (¡Envío GRATIS por MRW!):

Los pedidos tienen un tiempo estimado de salida de 3 a 5 días hábiles (no se cuentan fines de semana). Solo necesitamos el código de la agencia MRW de su preferencia para procesar la guía de inmediato. (Si no conoce el código, nos puede indicar la zona o nombre de la agencia y con gusto le ayudamos).

Quedamos muy atentos a su respuesta para poner en marcha su paquete. ¡Muchas gracias por elegir Cubitt! 🙌`,
};
/** Text that marks the message as already sent in the conversation. */
export const OFFICE_PICKUP_MARK = "quedó registrado como retiro en oficina";

// ── per-turn state ─────────────────────────────────────────────────────────

export class TurnState {
  identity: IdentityState;
  products = new Map<string, CatalogItem>(); // product_id (numeric) → item seen this turn
  kbHits = new Map<string, KbHit>();
  assets: KbAssetRef[] = [];
  /** Dispatches with a label photo seen this turn; attached when the reply gives their guide (pickLabels). */
  labelCandidates: Array<LabelRef & { numbers: string[] }> = [];
  cartLinks: string[] = [];
  cartCheckout: CartCheckout | null = null;
  cartChanged = false; // cart_update changed something this turn: the reply carries the cart summary + link
  addressNudged = false;
  evidence: string[] = []; // JSON of every tool result this turn (verifiers read it)
  handoff: { reason: HandoffReason; summary: string } | null = null;
  ignoredHandoff = false;
  /** An order of this turn is saved as office pickup (PEN-15743): the engine sends the team's message and hands off. */
  officePickup: { orderRef: string | null } | null = null;
  stage: { vertical: Vertical; key: string } | null = null;
  logs: ToolCallLog[] = [];
  guardNotes: string[] = []; // vigilante events from tools (copied to guardFlags)
  fx: { rate: number; validOn: string; source: string } | null | undefined = undefined;

  constructor(identity: IdentityState) {
    this.identity = structuredClone(identity);
  }
}

/** Handoff calls whose own summary says no handoff is needed. */
const HANDOFF_WORD = String.raw`(?:traspas\w*|pasar\w*|personas?|asesor\w*|humano\w*|derivar\w*|escalar\w*)`;
const NOOP_BEFORE = new RegExp(
  String.raw`\b(?:no se necesita|no hace falta|no requiere|no es necesario|no amerita|no aplica|todavia no|aun no)\b[^.;:]{0,25}\b` + HANDOFF_WORD,
);
const NOOP_AFTER = new RegExp(HANDOFF_WORD + String.raw`[^.;:]{0,15}\b(?:no necesario|innecesario|no requerido|no aplica)\b`);
const NOOP_PLAIN = /\b(?:sin traspaso|solo se consulta|solo para consultar|es una prueba|llamada de prueba|no se usa)\b/;

/**
 * A "probe" call ("no se necesita traspaso todavía"): the model checks the tool without meaning it.
 * Only phrases about the handoff itself count: "envío aún no despachado" or "aún no se pidió la cédula"
 * in a real summary are not probes (conv 1237, 1241: the customer accepted a person and got none).
 */
export function isNoopHandoff(reason: string, summary: string): boolean {
  if (reason === "pide_persona") return false;
  const f = summary.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  return NOOP_PLAIN.test(f) || NOOP_BEFORE.test(f) || NOOP_AFTER.test(f) || (reason === "otro" && f.trim().length < 15);
}

/** Words a customer uses when they want a person (wider than asksForPerson: here it only has to back a handoff). */
const PERSON_WORDS = /\b(asesor\w*|humano|persona|alguien|agente|operador\w*|representante|vendedor\w*|ejecutiv\w*|encargad\w*|gerente|supervisor\w*|llam(?:ar|ada|en|eme)\w*|atencion al cliente)\b/;
/** Nova offered a person ("¿quieres que te pase con una persona del equipo?"). */
const PERSON_OFFER = /\b(te paso|pasarte|te pase|te comunico|comunicarte|te transfiero|transferirte)\b[^.?!]{0,40}\b(persona|asesor\w*|alguien|equipo)\b|\b(persona|asesor\w*) del equipo\b/;

/**
 * pide_persona needs the customer to have asked for a person, or to have said yes to Nova's offer: 3 of the 85
 * conversations waiting on 7-dic were handed off as «pide_persona» with summaries like «aún no pidió traspaso».
 */
export function customerWantsPerson(input: Pick<TurnInput, "inbound" | "history">): boolean {
  const now = input.inbound.map((m) => m.text ?? "").join("\n");
  const recent = input.history.filter((h) => h.author === "customer").slice(-6).map((h) => h.text);
  if ([now, ...recent].some((t) => asksForPerson(t) || PERSON_WORDS.test(foldText(t)))) return true;
  const lastTeam = [...input.history].reverse().find((h) => h.author !== "customer");
  return !!lastTeam && PERSON_OFFER.test(foldText(lastTeam.text)) && !!now.trim() && !/^\s*(no|nop|nel|todavia no|aun no)\b/.test(foldText(now));
}

export const productIdOf = (gid: string) => gid.split("/").pop() ?? gid;
const productGid = (id: string) => (id.startsWith("gid://") ? id : `gid://shopify/Product/${id.replace(/\D/g, "")}`);
const round2 = (n: number) => Math.round(n * 100) / 100;

/** "Bs 70.896,62 a tasa BCV del 04/12/2026" (Venezuelan format; date = fecha valor of the rate). */
export function bsLabel(amount: number, validOn: string): string {
  // manual format (no ICU dependency in the Edge runtime)
  const [int, dec] = amount.toFixed(2).split(".");
  const n = `${int.replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${dec}`;
  const [y, m, d] = validOn.slice(0, 10).split("-");
  return `Bs ${n} a tasa BCV del ${d}/${m}/${y}`;
}

type ToolResult = Record<string, unknown>;

export class ToolExecutor {
  constructor(private input: TurnInput, private ports: AgentPorts, private state: TurnState) {}

  private async fx() {
    if (this.state.fx === undefined) this.state.fx = (await this.ports.fx?.rate(this.input.country).catch(() => null)) ?? null;
    return this.state.fx;
  }

  private async bsRef(usd: number) {
    const fx = await this.fx();
    return fx ? { ref_bs: round2(usd * fx.rate), tasa: fx.rate, tasa_fecha: fx.validOn, ref_bs_texto: bsLabel(round2(usd * fx.rate), fx.validOn) } : {};
  }

  /** Runs one tool call. Never throws: errors become is_error results the model can react to. */
  async run(name: string, args: Record<string, any>): Promise<{ content: string; isError: boolean }> {
    const t0 = performance.now();
    let result: ToolResult;
    let ok = true;
    let orderLookup: ToolCallLog["orderLookup"];
    try {
      const r = await this.dispatch(name, args ?? {});
      result = r.result;
      orderLookup = r.orderLookup;
    } catch (e) {
      ok = false;
      result = { error: "No se pudo consultar en este momento.", detalle: String((e as Error).message ?? e).slice(0, 160) };
    }
    const content = JSON.stringify(result);
    this.state.evidence.push(content);
    this.state.logs.push({
      tool: name,
      args: maskArgs(args),
      ok,
      latencyMs: Math.round(performance.now() - t0),
      // 2.000, not 300: the auditor (watchdog_audit.ts) reads this, and with 300 it never saw the dispatch data and flagged
      // ~20 correct «Enviado» answers a day as contradictions (7-dic).
      summary: truncateGraphemes(content, 2000),
      ...(orderLookup ? { orderLookup } : {}),
    });
    return { content, isError: !ok };
  }

  private async dispatch(name: string, a: Record<string, any>): Promise<{ result: ToolResult; orderLookup?: ToolCallLog["orderLookup"] }> {
    switch (name) {
      case "catalog_search":
        return { result: await this.catalogSearch(a) };
      case "catalog_product":
        return { result: await this.catalogProduct(String(a.product_id ?? "")) };
      case "cart_view":
        return { result: await this.cartViewTool() };
      case "cart_update":
        return { result: await this.cartUpdateTool(Array.isArray(a.items) ? a.items : [], a.mode === "set" ? "set" : "add") };
      case "cart_checkout":
        return { result: await this.cartCheckoutTool(String(a.metodo ?? ""), a.cliente && typeof a.cliente === "object" ? a.cliente : {}) };
      case "odoo_identify":
        return { result: await this.identify() };
      case "odoo_orders":
        return await this.orders();
      case "odoo_order_by_ref":
        return await this.orderByRef(String(a.order_ref ?? ""));
      case "odoo_dispatch":
        return await this.dispatchTool(String(a.order_ref ?? ""));
      case "odoo_invoice_status":
        return await this.invoice(String(a.order_ref ?? ""));
      case "odoo_warranty":
        return { result: await this.warranty() };
      case "cashea_order_status":
        return { result: await this.casheaStatus(String(a.order_id ?? "")) };
      case "kb_search":
        return { result: await this.kbSearch(String(a.query ?? ""), a.vertical ?? null) };
      case "kb_send_asset":
        return { result: this.sendAsset(String(a.asset_id ?? "")) };
      case "request_identity":
        return await this.requestIdentity(a.order_ref ?? null, a.doc_last4 ?? null);
      case "handoff_to_human":
        return { result: this.handoffTool(a.reason, String(a.summary ?? "")) };
      case "set_stage":
        return { result: this.setStage(String(a.stage ?? "")) };
      case "business_hours":
        return { result: this.hoursTool() };
      default:
        throw new Error(`unknown tool ${name}`);
    }
  }

  // ── catalog ──

  /** Odoo ONLINE free stock by SKU, loaded once per turn for the products the catalog returned (13-dic-2026). */
  private odooFree = new Map<string, number>();

  /** Odoo is the source of truth of the stock (Gabriel, 13-dic-2026): before Nova reads the catalog results, the free
   *  stock of each variant in the ONLINE warehouse replaces the store's flag. On any failure the store's value stays
   *  (it is synced from Odoo: 100 of 100 variants matched on 13-dic). */
  private async loadOdooStock(items: CatalogItem[], max = 6) {
    const commerce = this.ports.commerce;
    if (!commerce?.freeQtyOnline || this.input.country !== "VE") return;
    const skus = [...new Set(items.flatMap((i) => i.variants.slice(0, max).map((v) => v.sku ?? "")).filter((s) => s && !this.odooFree.has(s)))];
    if (!skus.length) return;
    try {
      const got = await Promise.race([
        commerce.freeQtyOnline(skus),
        new Promise<null>((r) => setTimeout(() => r(null), 4000)),
      ]);
      if (!got) return;
      for (const s of skus) this.odooFree.set(s, got.get(s) ?? NaN); // NaN = Odoo does not know the SKU: keep the store's value
    } catch {
      // keep the store's value
    }
  }

  private availabilityOf(v: CatalogItem["variants"][number]): "agotado" | "pocas_unidades" | "disponible" {
    const free = v.sku ? this.odooFree.get(v.sku) : undefined;
    if (free === undefined || Number.isNaN(free)) return !v.available ? "agotado" : v.lowStock ? "pocas_unidades" : "disponible";
    if (free <= 0) return "agotado";
    return free <= this.ports.catalog.store.lowStockMax ? "pocas_unidades" : "disponible";
  }

  private async variantView(item: CatalogItem, max = 6) {
    const out = [];
    for (const v of item.variants.slice(0, max)) {
      out.push({
        variant_id: String(v.legacyId),
        color: v.colorEs ? (v.colorOriginal && v.colorOriginal !== v.colorEs && v.colorOriginal !== "Default Title" ? `${v.colorEs} (${v.colorOriginal})` : v.colorEs) : (v.colorOriginal === "Default Title" ? null : v.colorOriginal),
        precio_usd: v.priceUsd,
        ...(v.compareAtUsd ? { antes_usd: v.compareAtUsd } : {}),
        disponibilidad: this.availabilityOf(v),
        ...(await this.bsRef(v.priceUsd)),
      });
    }
    return out;
  }

  private remember(item: CatalogItem) {
    this.state.products.set(productIdOf(item.productGid), item);
  }

  private async itemSummary(item: CatalogItem) {
    this.remember(item);
    const water = waterLabelEs(item.specs.water);
    return {
      product_id: productIdOf(item.productGid),
      nombre: cardName(item),
      tipo: item.productType,
      linea: item.line,
      ...(item.gender ? { genero: item.gender } : {}),
      ...(water ? { agua: water } : {}),
      specs: specBullets(item).slice(0, 3),
      ...(item.detail ? { descripcion: shortDetail(item.detail) } : {}),
      ...compatView(item),
      variantes: await this.variantView(item),
      ...(item.variants.length > 6 ? { mas_variantes: item.variants.length - 6 } : {}),
    };
  }

  private async catalogSearch(a: Record<string, any>): Promise<ToolResult> {
    const filters = {
      brand: this.input.brand,
      q: String(a.query ?? ""),
      category: a.category && a.category !== "otro" ? a.category : undefined,
      line: a.line || undefined,
      gender: a.gender || undefined,
      color: a.color || undefined,
      wrMin: typeof a.water_min_m === "number" ? a.water_min_m : undefined,
      priceMax: typeof a.price_max_usd === "number" ? a.price_max_usd : undefined,
      onlyAvailable: a.include_unavailable !== true,
      limit: 5,
    };
    const items = await this.ports.catalog.search(filters);
    if (!items.length && filters.onlyAvailable) {
      // Sold out is not "we don't sell it": Nova said "no tenemos pesas" while the scale was only out of stock (6-dic).
      const soldOut = await this.ports.catalog.search({ ...filters, onlyAvailable: false });
      if (soldOut.length) {
        await this.loadOdooStock(soldOut);
        return {
          resultados: await Promise.all(soldOut.map((i) => this.itemSummary(i))),
          nota: "Estos productos sí son de la tienda, pero ahora están agotados. No digas que no los vendemos: di que están agotados por ahora y ofrece pasarlo con una persona del equipo para confirmar la reposición (no ofrezcas avisarle: no hay aviso automático). No envíes tarjeta ni link de compra.",
        };
      }
    }
    if (!items.length) {
      return {
        resultados: [],
        nota: "Sin productos disponibles con esos criterios. No inventes: ofrece alternativas buscando con menos filtros o pregunta qué prefiere.",
      };
    }
    await this.loadOdooStock(items);
    const resultados = await Promise.all(items.map(async (i) => {
      const enLaFicha = detailMatches(i, filters.q);
      return enLaFicha.length ? { ...(await this.itemSummary(i)), en_la_ficha: enLaFicha } : await this.itemSummary(i);
    }));
    return { resultados };
  }

  private async catalogProduct(productId: string): Promise<ToolResult> {
    const item = this.state.products.get(productId.replace(/\D/g, "")) ?? (await this.ports.catalog.product(productGid(productId)));
    if (!item) return { error: "Producto no encontrado en el catálogo." };
    await this.loadOdooStock([item]);
    const base = await this.itemSummary(item);
    const siblings = this.input.brand === "casio" ? await this.ports.catalog.siblings(item.productGid) : [];
    const accessories = await this.compatibleAccessories(item);
    siblings.forEach((s) => this.remember(s));
    await this.loadOdooStock(siblings.slice(0, 6), 1);
    return {
      ...base,
      specs: specBullets(item),
      // Full product page text (6-dic): material, hours hot/cold, capacity… Without it Nova denied facts the page states.
      ...(item.detail ? { descripcion: item.detail } : {}),
      ...(item.specs.caseMm ? { caja: item.specs.caseMm } : {}),
      ...(accessories.length ? { accesorios_compatibles: accessories } : {}),
      otros_colores: await Promise.all(siblings.slice(0, 6).map(async (s) => ({
        product_id: productIdOf(s.productGid),
        nombre: cardName(s),
        variantes: await this.variantView(s, 1),
      }))),
    };
  }

  /** Accessories of the store whose description lists this model (adaptador, pedal, base…). */
  private async compatibleAccessories(item: CatalogItem) {
    if (!item.modelNorm || compatibilityOf(item).codes.length) return []; // an accessory itself: no list
    const code = item.variants[0]?.sku ?? item.modelNorm;
    const found = await this.ports.catalog.search({ brand: this.input.brand, q: code, onlyAvailable: false, limit: 10 });
    const fits = found.filter((x) => x.productGid !== item.productGid && fitsModel(compatibilityOf(x), item.modelNorm!));
    fits.forEach((x) => this.remember(x));
    return fits.map((x) => ({
      product_id: productIdOf(x.productGid),
      nombre: cardName(x),
      precio_usd: x.variants[0]?.priceUsd ?? null,
      disponible: x.variants.some((v) => this.availabilityOf(v) !== "agotado"),
    }));
  }

  private async findVariant(productId: string, variantId: string) {
    const pid = productId.replace(/\D/g, "");
    const item = this.state.products.get(pid) ?? (await this.ports.catalog.product(productGid(pid)));
    if (!item) return null;
    this.remember(item);
    const v = item.variants.find((x) => String(x.legacyId) === variantId.replace(/\D/g, ""));
    return v ? { item, v } : null;
  }

  // ── cart (conversation_cart_items; Shopify read only, the link is a storefront cart permalink) ──

  private cartLines(view: CartView) {
    return view.items.map((i) => ({
      variant_id: String(i.legacy_id),
      nombre: [i.title, i.variant_title].filter(Boolean).join(" · "),
      cantidad: i.qty,
      precio_usd: i.price_usd,
      disponible: i.available,
    }));
  }

  private async cartViewTool(): Promise<ToolResult> {
    if (!this.ports.cart) return { error: "El carrito no está disponible en este canal." };
    const v = await this.ports.cart.view(true);
    if (!v.items.length) return { carrito: "vacío" };
    return {
      items: this.cartLines(v),
      subtotal_usd: v.subtotal_usd,
      ...(v.bs_label ? { ref_bs_texto: v.bs_label } : {}),
      ...(v.unavailable.length ? { agotados: v.unavailable } : {}),
    };
  }

  private async cartUpdateTool(items: Array<Record<string, any>>, mode: "add" | "set"): Promise<ToolResult> {
    if (!this.ports.cart) return { error: "El carrito no está disponible en este canal." };
    if (!items.length) return { error: "Indica al menos un producto." };
    const done: string[] = [];
    const errors: string[] = [];
    for (const it of items.slice(0, 5)) {
      const digits = String(it.variant_id ?? "").replace(/\D/g, "");
      if (!digits) {
        errors.push(`variant_id inválido: ${it.variant_id}`);
        continue;
      }
      const qty = Math.min(Math.max(mode === "add" ? 1 : 0, Math.trunc(Number(it.qty) || 0)), 10);
      const r = await this.ports.cart.change(`gid://shopify/ProductVariant/${digits}`, qty, mode);
      if (r.ok) done.push(digits);
      else errors.push(r.error === "variant_not_found" ? `La variante ${digits} no existe en esta tienda; búscala con catalog_search.` : `No se pudo actualizar ${digits}.`);
    }
    const v = await this.ports.cart.view(false);
    if (done.length) this.state.cartChanged = true;
    return {
      ok: done.length > 0,
      ...(errors.length ? { errores: errors } : {}),
      items: this.cartLines(v),
      subtotal_usd: v.subtotal_usd,
      instruccion: "Confirma en una línea lo que cambió y pregunta si quiere algo más o pasar al pago. Debajo de tu mensaje sale solo el resumen del carrito con el link para verlo: no escribas el link.",
    };
  }

  private async cartCheckoutTool(metodo: string, cliente: Record<string, any>): Promise<ToolResult> {
    if (!this.ports.cart) return { error: "El carrito no está disponible en este canal." };
    const v = await this.ports.cart.view(true);
    if (!v.items.length) return { error: "El carrito está vacío. Agrega los productos con cart_update primero." };
    if (!v.checkout_url) return { error: "Todo lo del carrito está agotado ahora mismo.", agotados: v.unavailable, instruccion: "Ofrece alternativas disponibles con catalog_search." };
    const ok = v.items.filter((i) => i.available);
    const base = {
      items: this.cartLines({ ...v, items: ok }),
      subtotal_usd: v.subtotal_usd,
      ...(v.bs_label ? { ref_bs_texto: v.bs_label } : {}),
      ...(v.unavailable.length ? { agotados_excluidos: v.unavailable } : {}),
    };
    const m = PAY_METHODS[metodo];
    if (!m) {
      return {
        ...base,
        falta: "metodo",
        instruccion: "Antes del link pregúntale cómo quiere pagar: en bolívares (Pago Móvil, transferencia, débito inmediato, tarjeta nacional o Cashea) o en divisas (PayPal, Zelle, efectivo… según la tienda). Luego vuelve a llamar cart_checkout con ese método.",
      };
    }
    if (m.onlyBrand && m.onlyBrand !== this.input.brand) {
      return { ...base, error: "metodo_no_disponible", instruccion: "Ese método no está en esta tienda. Ofrece los que sí: tarjeta nacional o débito inmediato en bolívares, o PayPal y Zelle en divisas (según kb_search)." };
    }
    const lines = ok.map((i) => `${i.qty} × ${[i.title, i.variant_title].filter(Boolean).join(" · ")}`).join("; ");

    if (m.route === "asesor") {
      const datos = Object.entries(cliente).filter(([, x]) => typeof x === "string" && x.trim()).map(([k, x]) => `${k}: ${truncateGraphemes(String(x).trim(), 120)}`).join(", ");
      const summary = `Pago asistido (${m.label}). Carrito: ${lines}. Subtotal ${v.subtotal_usd} USD${v.bs_label ? ` (${v.bs_label})` : ""}.${datos ? ` Datos del cliente: ${datos}.` : ""} ${m.advisor}`;
      const h = this.handoffTool("pago_asistido", summary);
      return { ...base, ...h, metodo: m.label, instruccion: `${m.customer} ${String(h.instruccion ?? "")}`.trim() };
    }

    let url: string | null = null;
    let note: string;
    if (m.route === "bs") {
      url = v.bs_checkout_url ?? null;
      note = `Pagas en bolívares con ${m.label}: en el link completas tus datos y el pago.`;
    } else {
      const said = customerTextForVerify(this.input);
      const pre = {
        email: String(cliente.email ?? "").trim() || lastMatch(said, /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g),
        first_name: String(cliente.nombre ?? "").trim(),
        last_name: String(cliente.apellido ?? "").trim(),
        phone: String(cliente.telefono ?? "").trim() || lastMatch(said, /(?:\+?58[\s-]?)?0?4\d{2}[\s.-]?\d{3}[\s.-]?\d{4}/g),
        address1: String(cliente.direccion ?? "").trim(),
        address2: String(cliente.direccion2 ?? "").trim(),
        city: String(cliente.ciudad ?? "").trim(),
        province: String(cliente.estado ?? "").trim(),
        zip: /^\d{4}$/.test(String(cliente.codigo_postal ?? "").trim()) ? String(cliente.codigo_postal).trim() : "", // VE postal codes are 4 digits; the model once put part of the address here
      };
      const faltan = [
        ...(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(pre.email) ? [] : ["correo"]),
        ...(pre.first_name ? [] : ["nombre"]),
        ...(pre.last_name ? [] : ["apellido"]),
        ...(pre.phone.replace(/\D/g, "").length >= 10 ? [] : ["teléfono"]),
      ];
      // The customer wrote an address but the model left it out (seen 6-dic): ask the model, not the customer
      if (!faltan.length && !pre.address1 && /\b(av(enida)?\.?|calle|urb(anizaci[oó]n)?\.?|edif(icio)?\.?|sector|casa|quinta|carrera|direcci[oó]n)\s/i.test(said) && !this.state.addressNudged) {
        this.state.addressNudged = true;
        return { ...base, falta_en_cliente: "direccion", instruccion: "El cliente ya escribió su dirección de envío en la conversación: vuelve a llamar cart_checkout con cliente.direccion (y direccion2 si dio piso o referencia) copiada tal cual, sin preguntarle de nuevo." };
      }
      if (faltan.length) {
        return {
          ...base,
          faltan,
          instruccion: `Para dejarle el pago en divisas listo, pídele en un solo mensaje: ${faltan.join(", ")}${pre.address1 ? "" : ", y si es envío, la dirección con ciudad y estado"}. Cuando responda, vuelve a llamar cart_checkout con metodo y cliente.`,
        };
      }
      url = v.usd_checkout ? v.usd_checkout(pre) : null;
      note = `Pagas en divisas con ${m.label}: tus datos ya van cargados; revísalos, elige el envío y completa el pago.${m.after ? ` ${m.after}` : ""}`;
    }
    if (!url) return { ...base, error: "No pude armar el link de pago.", instruccion: "Pasa a una persona (error_sistema) para cerrar la compra." };
    this.state.cartLinks.push(url);
    this.state.cartCheckout = {
      url,
      items: ok.map((i) => ({ variant_gid: i.variant_gid, title: i.title, variant_title: i.variant_title, qty: i.qty, price_usd: i.price_usd, image_url: i.image_url })),
      subtotal_usd: v.subtotal_usd,
      bs_label: v.bs_label,
      unavailable: v.unavailable,
      payment_note: note,
      stage: "checkout",
    };
    return {
      ...base,
      link_adjunto: true,
      metodo: m.label,
      pago: note,
      nota: "El envío se calcula al pagar.",
      instruccion: "Confirma el pedido en pocas líneas (productos, subtotal y la frase de pago). El link se adjunta solo al final de tu mensaje: no lo escribas. No repitas los datos personales del cliente. Si hubo agotados, dilo y ofrece una alternativa.",
    };
  }

  /** Builds the cards the model chose, only from products seen in this turn, re-checked live. */
  async buildCards(chosen: Array<{ productId: string; variantId: string }>, flags: string[]): Promise<ProductCard[]> {
    const cards: ProductCard[] = [];
    for (const c of chosen.slice(0, 3)) {
      const pid = c.productId.replace(/\D/g, "");
      const item = this.state.products.get(pid);
      const v = item?.variants.find((x) => String(x.legacyId) === c.variantId.replace(/\D/g, ""));
      if (!item || !v) {
        flags.push("card_unknown_product");
        continue;
      }
      const live = await this.ports.catalog.liveCheck?.(v.variantGid).catch(() => null);
      if (live ? !live.sellable : !v.available) {
        flags.push("card_unavailable");
        continue;
      }
      const price = live?.priceUsd ?? v.priceUsd;
      const fx = await this.fx();
      const img = jpegImageUrl(v.imageUrl ?? item.imageUrl);
      const water = waterLabelEs(item.specs.water);
      cards.push({
        productId: pid,
        variantId: String(v.legacyId),
        variantGid: v.variantGid,
        name: cardName(item, v),
        colorEs: v.colorEs,
        priceUsd: price,
        compareAtUsd: live ? live.compareAtUsd : v.compareAtUsd,
        bsRef: fx ? { amount: round2(price * fx.rate), rate: fx.rate, validOn: fx.validOn, source: fx.source } : null,
        specs: [...(water && item.brand === "casio" ? [water] : []), ...specBullets(item)].slice(0, 3),
        availability: (live ? live.lowStock : v.lowStock) ? "pocas_unidades" : "disponible",
        imageUrl: img?.url ?? null,
        imageNeedsFlatten: img?.needsFlatten ?? false,
        url: productLink(this.ports.catalog.store, item.handle, this.input.conversationId, v.legacyId),
      });
    }
    return cards;
  }

  // ── orders (Odoo) ──

  private needCommerce() {
    if (!this.ports.commerce) throw new Error("La consulta de pedidos no está disponible en este país.");
    return this.ports.commerce;
  }

  /**
   * full = verified (order + last 4 of the ID, or an advisor) → amounts and invoices.
   * status = the customer gave the order number (or WhatsApp identified the owner) → state, dispatch, agency, tracking
   * ("pedido conocido", Gabriel 5-dic-2026). Never amounts, invoices or personal data.
   */
  private access(order: OrderRecord): "full" | "status" {
    const id = this.state.identity;
    if (id.verifiedRefs.includes(order.ref)) return "full";
    if (id.humanVerified && order.partnerId && id.partnerIds.includes(order.partnerId)) return "full";
    return "status";
  }

  private orderView(o: OrderRecord, access: "full" | "status") {
    return {
      pedido: o.ref,
      fecha: o.date,
      estado: o.stateEs,
      ...(access === "full" ? { monto_total: o.amountTotal, moneda: o.currency, facturacion: o.invoiceStatusEs } : {}),
      // seen 6-dic: asked "¿ya tiene factura?", Nova answered "sí" with no number nor payment state
      ...(access === "full" && (o.invoiceStatus === "invoiced" || o.invoiceStatus === "upselling")
        ? { factura_detalle: "si el cliente pregunta por la factura, llama odoo_invoice_status y dale número, fecha y estado de pago" }
        : {}),
    };
  }

  private verifyInstruction(): ToolResult {
    return {
      acceso: "requiere_verificacion",
      instruccion:
        "Para esto hace falta verificar: pide el número de pedido (si no lo dio) y los últimos 4 dígitos de la cédula o RIF del titular, y llama a request_identity con ambos. Si el cliente solo quiere el estado o el despacho, búscalo con odoo_order_by_ref usando el número de pedido.",
    };
  }

  private async identify(): Promise<ToolResult> {
    const phone = this.input.channel === "whatsapp" ? this.input.contact.channelPhoneE164 : null;
    if (!phone) {
      return { resultado: "no_disponible", instruccion: "En este canal no hay teléfono verificado. Usa request_identity (pedido + últimos 4 de la cédula)." };
    }
    const commerce = this.needCommerce();
    const r = await commerce.identifyByPhone(phone);
    this.state.identity.phoneChecked = true;
    if (r.status === "unique" && r.partnerId) {
      this.state.identity.level = Math.max(this.state.identity.level, 1) as 1 | 2;
      if (!this.state.identity.partnerIds.includes(r.partnerId)) this.state.identity.partnerIds.push(r.partnerId);
      return { resultado: "identificado", nombre: r.nameMasked, nivel: this.state.identity.level };
    }
    return {
      resultado: r.status === "multiple" ? "varios_contactos" : "no_encontrado",
      instruccion: "No se puede identificar solo con el número. Pide número de pedido + últimos 4 de la cédula y usa request_identity.",
    };
  }

  private async orders(): Promise<{ result: ToolResult; orderLookup?: ToolCallLog["orderLookup"] }> {
    const id = this.state.identity;
    if (id.level < 1 || !id.partnerIds.length) return { result: this.verifyInstruction() };
    const list = await this.needCommerce().ordersForPartners(id.partnerIds, 5);
    const orderLookup = { query: { by: "partner" }, identityLevel: id.level, found: list.length > 0 };
    if (!list.length) return { result: { pedidos: [], nota: "Sin pedidos asociados a este contacto. Pide el número de pedido." }, orderLookup };
    return { result: { pedidos: list.map((o) => this.orderView(o, this.access(o) === "full" ? "full" : "status")) }, orderLookup };
  }

  /**
   * Odoo order by customer-facing number. A Cashea number of a web purchase is not in Odoo (web orders have no
   * csh_order_id): the Shopify order note has it, and its SCU/SCA name is the Odoo order (conv 1251, 6-dic).
   */
  private async findOrder(parsed: { kind: string; ref: string }): Promise<OrderRecord | null> {
    const commerce = this.needCommerce();
    const order = await commerce.findOrderByRef(parsed.ref);
    if (order || parsed.kind !== "cashea" || !this.ports.webOrders) return order;
    const name = await this.ports.webOrders.nameByCasheaId(parsed.ref).catch(() => null);
    const web = name ? await commerce.findOrderByRef(name) : null;
    if (!web) return null;
    this.state.guardNotes.push("pedido_web_por_cashea");
    return { ...web, casheaRef: parsed.ref };
  }

  /** The order number is enough to look an order up (Gabriel 5-dic-2026): search first, verify only for sensitive data. */
  private async loadOrder(ref: string) {
    const parsed = parseOrderRef(ref);
    if (!parsed) {
      return { error: { error: "Número de pedido con formato no reconocido (ejemplos: SCU30123, SCA9200, S75151, el número de orden de Cashea de 9 dígitos o el código CS-… de Cashea). Pide que lo revise." } as ToolResult };
    }
    const order = await this.findOrder(parsed);
    const access = order ? this.access(order) : null;
    // Vigilante (guard.ts): order numbers are sequential; past the cap a new unverified number needs verification,
    // and the answer is the same whether the order exists or not (no enumeration of other customers' orders).
    const id = this.state.identity;
    const seen = id.lookedUpRefs ?? [];
    // an order an advisor assigned to the conversation (0453) does not count against the cap
    const linked = (this.input.linkedOrders ?? []).some((r) => parseOrderRef(r)?.ref === parsed.ref);
    if (access !== "full" && !linked && !seen.includes(parsed.ref) && seen.length >= MAX_UNVERIFIED_ORDER_LOOKUPS) {
      this.state.guardNotes.push("vigilante:order_lookup_cap");
      return {
        error: {
          acceso: "requiere_verificacion",
          motivo: "limite_de_consultas",
          instruccion:
            `En esta conversación ya se consultaron ${seen.length} pedidos distintos sin verificar. Para este número pide los últimos 4 dígitos de la cédula o RIF del titular y usa request_identity con el número de pedido. ` +
            "No digas si el pedido existe ni des su estado antes de verificar.",
        } as ToolResult,
      };
    }
    if (!order) return { notFound: true as const, ref: parsed.ref, kind: parsed.kind };
    if (access === "status" && !linked && !seen.includes(parsed.ref)) id.lookedUpRefs = [...seen, parsed.ref];
    return { order, access: access! };
  }

  /**
   * Read-only check in Cashea for an order that is not in Odoo (nor in a web order note): the local copy (0459) first,
   * then the API's newest pages. Products and channel help the customer recognise it; no buyer data.
   */
  private async casheaStatus(orderId: string): Promise<ToolResult> {
    const id = orderId.replace(/\D/g, "");
    if (id.length < 8 || id.length > 10) return { error: "Número de orden de Cashea no válido (son 9 dígitos)." };
    const r: CasheaOrderStatus = this.ports.cashea
      ? await this.ports.cashea.find(id).catch((): CasheaOrderStatus => ({ found: false, scanned: 0, error: "http" }))
      : await casheaOrderStatus(id, this.input.country, this.input.brand);
    if (r.error && !r.found) {
      return { disponible: false, instruccion: "No se pudo consultar Cashea ahora. Sigue como si el pedido no apareciera: pide que verifique el número o traspasa si ya fue el segundo intento." };
    }
    if (!r.found) {
      return { resultado: "no_encontrada_en_cashea", nota: "Tampoco está en Cashea. Pide que verifique el número; si a la segunda tampoco aparece, traspasa (pedido_no_encontrado)." };
    }
    return {
      resultado: "orden_cashea_encontrada",
      orden_cashea: id,
      estado: CASHEA_STATUS_ES[r.status ?? ""] ?? r.status ?? "sin estado",
      entrega: CASHEA_DELIVERY_ES[r.deliveryStatus ?? ""] ?? r.deliveryStatus ?? "sin dato",
      canal: casheaChannelEs(r.channel),
      ...(r.store ? { tienda: r.store } : {}),
      fecha: r.createdAt ?? null,
      ...(r.products?.length ? { productos: r.products.map((p) => `${p.qty > 1 ? `${p.qty} × ` : ""}${p.name}`) } : {}),
      ...(r.status === "CANCELLED" ? anulacionView(r.cancellation) : {}),
      // one note per situation: a delivered or in-store order is not "being processed" (7-dic review)
      nota: r.status === "CANCELLED"
        ? `La orden fue anulada en Cashea${casheaCancelledByEs(r.cancellation) ? ` (la anuló ${casheaCancelledByEs(r.cancellation)})` : ""}. Puedes decírselo así; no des el motivo interno. ` +
          "Si el cliente tiene dudas sobre la anulación o un reembolso, traspasa (cambio_o_cancelacion) sin prometer nada."
        : r.deliveryStatus === "DELIVERED"
        ? "Cashea la marca como entregada. Dilo así. Si el cliente dice que no la recibió o falta algo, traspasa (pedido_no_encontrado) con el número, sin prometer nada."
        : r.channel === "IN_STORE"
        ? "Es una compra hecha en una tienda física con Cashea: no lleva envío ni guía. Si tiene una duda sobre ella, traspasa (otro) con el número."
        : "La orden existe en Cashea pero todavía no aparece en nuestro registro de pedidos, así que no hay despacho ni guía que dar. Dile el estado de Cashea y que el equipo la está procesando; " +
          "si el cliente insiste o es de hace más de 2 días, traspasa (pedido_no_encontrado) con el número. Si quiere cancelar o cambiar, traspasa (cambio_o_cancelacion).",
    };
  }

  /** Not in Odoo nor in a web order note: a Cashea number is checked in Cashea before saying it does not exist (7-dic). */
  private async notFound(ref: string, kind: string | undefined) {
    if (kind === "cashea") {
      const c = await this.casheaStatus(ref);
      if (c.resultado === "orden_cashea_encontrada") return { result: c, orderLookup: this.lookupLog(ref, false) };
      // Cashea could not be checked: never say the order is not in Cashea (7-dic review)
      if (c.disponible === false) {
        return {
          result: { ...this.notFoundResult(ref), cashea: "no se pudo consultar ahora", instruccion: "No aparece en nuestro registro y Cashea no respondió: no digas que no existe en Cashea. Pide que verifique el número; si ya es el segundo intento o insiste, traspasa (pedido_no_encontrado) con el número." },
          orderLookup: this.lookupLog(ref, false),
        };
      }
    }
    return { result: this.notFoundResult(ref), orderLookup: this.lookupLog(ref, false) };
  }

  private notFoundResult(ref: string): ToolResult {
    const id = this.state.identity;
    id.lookupMisses = (id.lookupMisses ?? 0) + 1;
    return {
      resultado: "no_encontrado",
      pedido_buscado: ref,
      intentos: id.lookupMisses,
      instruccion: id.lookupMisses >= 2
        ? "Tampoco aparece. Dilo con amabilidad y traspasa con handoff_to_human (pedido_no_encontrado), con los números que dio el cliente en el resumen."
        : "No aparece con ese número (ni en Cashea, si es de Cashea). Dilo con amabilidad y pide que lo verifique (SCU…, SCA…, S… o el número de orden de Cashea). No pidas la cédula para buscarlo.",
    };
  }

  private statusNote(access: "full" | "status") {
    return access === "full"
      ? {}
      : {
        acceso: "pedido_conocido",
        nota: "Puedes dar estado, despacho, agencia y guía. Para montos, factura o datos personales pide los últimos 4 dígitos de la cédula o RIF del titular y usa request_identity. " +
          "Si quiere cancelar o cambiar el pedido: explica que lo gestiona un asesor, pide el motivo si no lo dio y traspasa (cambio_o_cancelacion), sin prometer reembolso ni anulación. " +
          "Si solo quiere cambiar cómo o dónde lo recibe (delivery o envío nacional, otra agencia, ciudad o dirección), es cambio_entrega; no le ofrezcas retirarlo en una oficina, sede o tienda.",
      };
  }

  private lookupLog(ref: string, found: boolean) {
    return { query: { ref }, identityLevel: this.state.identity.level, found };
  }

  private async orderByRef(ref: string) {
    const r = await this.loadOrder(ref);
    if ("error" in r && r.error) return { result: r.error };
    if ("notFound" in r) return await this.notFound(r.ref!, r.kind);
    const { order, access } = r as { order: OrderRecord; access: "full" | "status" };
    const d = await this.needCommerce().dispatchForOrder(order);
    return {
      result: {
        ...this.orderView(order, access),
        ...(await this.orderProducts(order)),
        ...(await this.casheaOrigin(order)),
        despacho: await this.dispatchView(d, order, await this.purchaseDate(order)),
        ...this.statusNote(access),
      },
      orderLookup: this.lookupLog(order.ref, true),
    };
  }

  private async dispatchTool(ref: string) {
    const r = await this.loadOrder(ref);
    if ("error" in r && r.error) return { result: r.error };
    if ("notFound" in r) return await this.notFound(r.ref!, r.kind);
    const { order } = r as { order: OrderRecord };
    const d = await this.needCommerce().dispatchForOrder(order);
    return {
      result: { pedido: order.ref, ...(await this.casheaOrigin(order)), despacho: await this.dispatchView(d, order, await this.purchaseDate(order)) },
      orderLookup: this.lookupLog(order.ref, true),
    };
  }

  /**
   * What the customer bought, named like the store (product + color) from the SKU on the Odoo line (conv 1266, 7-dic:
   * «¿de qué color son los audífonos de mi pedido?»; Nova had no products, searched the catalog and offered them for sale).
   * No prices: amounts still need request_identity. A line not in the catalog keeps Odoo's text.
   */
  private async orderProducts(order: OrderRecord): Promise<Record<string, unknown>> {
    const lines = await (this.ports.commerce?.orderLines?.(order) ?? Promise.resolve([])).catch(() => null);
    if (!lines?.length) return {};
    const productos = await Promise.all(lines.slice(0, 15).map(async (l) => {
      const hit = l.code ? await this.ports.catalog.bySku?.(l.code).catch(() => null) : null;
      const v = hit?.variant;
      const original = v?.colorOriginal && v.colorOriginal !== "Default Title" ? v.colorOriginal : null;
      const color = original ? (v?.colorEs && v.colorEs.toLowerCase() !== original.toLowerCase() ? `${original} (${v.colorEs})` : original) : null;
      return {
        producto: hit ? hit.item.title : l.name,
        ...(color ? { color } : {}),
        cantidad: l.qty,
        ...(l.code ? { codigo: l.code } : {}),
      };
    }));
    return {
      productos,
      nota_productos:
        "Esto es lo que el cliente YA compró en este pedido. Si pregunta qué compró, el modelo o el color, respóndele con esto (el color en español entre paréntesis describe el tono). " +
        "Es postventa, no una venta: no le ofrezcas comprarlo, no busques en el catálogo ni mandes ficha, precio o carrito, salvo que pida comprar algo nuevo.",
      ...(lines.length > 15 ? { mas_productos: lines.length - 15 } : {}),
    };
  }

  private casheaRows = new Map<string, Promise<CasheaMirrorInfo | null>>();
  /** The Cashea mirror row of an order (once per turn). */
  private casheaRow(ref: string | undefined): Promise<CasheaMirrorInfo | null> {
    if (!ref || !this.ports.cashea?.info) return Promise.resolve(null);
    if (!this.casheaRows.has(ref)) this.casheaRows.set(ref, this.ports.cashea.info(ref).catch(() => null));
    return this.casheaRows.get(ref)!;
  }

  /** When the customer bought: Cashea's purchase date (Odoo's date_order can be days later: S72647 Odoo 6-dic, Cashea 29-nov). */
  private async purchaseDate(order: OrderRecord): Promise<string | null> {
    const row = await this.casheaRow(order.casheaRef);
    return row?.createdAt ?? order.date;
  }

  /** Where a Cashea order was bought: the app and the web store have different exit times and pickup rules (conv 1248, 1274). */
  private async casheaOrigin(order: OrderRecord): Promise<Record<string, unknown>> {
    if (!order.casheaRef) return {};
    const row = await this.casheaRow(order.casheaRef);
    const ch = row?.channel ?? (await this.ports.cashea?.channel?.(order.casheaRef).catch(() => null)) ?? null;
    const label = casheaChannelEs(ch);
    // Both brands have the section «Envíos y delivery de compras en la app de Cashea» (Casio's added 7-dic: same times as Cubitt, Gabriel).
    // The times go in the note itself: with only the section name Nova told 20 customers to «revisar la sección» instead
    // of giving the time (7-dic, #1376), and in #1408 used the web store's 24–72 h. Same times for Cubitt and Casio (KB envio-cashea).
    const nota = ch === "IN_APP"
      ? "Compra hecha en la app de Cashea. Plazos de la app (no los de la tienda en línea): sale del almacén en 3 a 5 días hábiles (puede variar según el volumen); " +
        "la guía se activa de 24 a 72 horas después de que el paquete llega a la agencia y la entrega tarda de 3 a 5 días hábiles según la distancia; " +
        "delivery solo en Caracas de 9:30 a. m. a 3:00 p. m., con motorizado que asigna Cashea; retiro solo en la sede de Boleíta. " +
        "Da el plazo que aplique directamente: no le pidas al cliente que revise una sección ni nombres secciones de la base de conocimiento. " +
        "Di en tu respuesta que es una compra hecha en la app de Cashea: los turnos siguientes no ven esta nota y tienen que saber que aplican los plazos de la app."
      : ch === "WEB_CHECKOUT"
      ? "Compra en la tienda en línea pagada con Cashea: aplican los tiempos de envío de la tienda en línea."
      : null;
    // 351 Cashea app orders in 30 days chose «acordar con la tienda» (7 of them waiting on 7-dic): how and where they get it is open.
    const tipo = row?.deliveryType ? CASHEA_DELIVERY_TYPE_ES[row.deliveryType] ?? null : null;
    const notaEntrega = row?.deliveryType === "AGREE_WITH_STORE"
      ? "En Cashea el cliente eligió acordar la entrega con la tienda: la forma y el lugar de entrega no están definidos todavía. " +
        "Si pregunta cómo o dónde lo recibe, o quiere definirlo o cambiarlo, pide lo que falte (retiro o delivery, ciudad, agencia u oficina, dirección) y traspasa (cambio_entrega) con esos datos."
      : null;
    // Odoo and Cashea disagree on cancellation (S71859, S74582: cancelled in Odoo, still active in Cashea, the customer
    // keeps paying installments). Only with a fresh mirror row (synced < 3 h): an old row is not the truth.
    const fresh = !!row?.syncedAt && this.input.now.getTime() - Date.parse(row.syncedAt) < 3 * 3_600_000;
    const odooCancelled = order.state === "cancel";
    const casheaCancelled = row?.status === "CANCELLED";
    const mismatch = fresh && !!row?.status && odooCancelled !== casheaCancelled;
    if (mismatch) this.state.guardNotes.push("cashea_estado_distinto");
    const anulada = fresh && casheaCancelled && !mismatch;
    return {
      orden_cashea: order.casheaRef,
      ...(label ? { compra_cashea: label } : {}),
      ...(row?.createdAt ? { fecha_compra_cashea: row.createdAt.slice(0, 10) } : {}),
      ...(tipo ? { entrega_elegida_en_cashea: tipo } : {}),
      ...(nota ? { nota_cashea: nota } : {}),
      ...(notaEntrega ? { nota_entrega_cashea: notaEntrega } : {}),
      ...(anulada
        ? {
          ...anulacionView(row?.cancellation),
          nota_anulacion: `La orden fue anulada en Cashea${casheaCancelledByEs(row?.cancellation) ? ` (la anuló ${casheaCancelledByEs(row?.cancellation)})` : ""}. ` +
            "Puedes decírselo así; no des el motivo interno. Si tiene dudas sobre la anulación o un reembolso, traspasa (cambio_o_cancelacion) sin prometer nada.",
        }
        : {}),
      ...(mismatch
        ? {
          nota_estado:
            "El estado del pedido no coincide entre nuestro registro y Cashea (uno lo tiene cancelado y el otro no). No le digas al cliente que está cancelado ni que sigue activo: " +
            "dile que el equipo tiene que revisar el estado de su pedido y traspasa (pedido_atrasado) con el número del pedido, anotando la diferencia en el resumen.",
        }
        : {}),
    };
  }

  private async invoice(ref: string) {
    const parsed = parseOrderRef(ref);
    if (!parsed) return { result: { error: "Número de pedido con formato no reconocido." } };
    const id = this.state.identity;
    if (!id.verifiedRefs.length && !(id.humanVerified && id.partnerIds.length)) {
      return { result: this.verifyInstruction(), orderLookup: this.lookupLog(parsed.ref, false) };
    }
    const order = await this.findOrder(parsed);
    if (!order) return { result: this.notFoundResult(parsed.ref), orderLookup: this.lookupLog(parsed.ref, false) };
    if (this.access(order) !== "full") return { result: this.verifyInstruction(), orderLookup: this.lookupLog(parsed.ref, false) };
    const inv = await this.needCommerce().invoiceStatus(order);
    return {
      result: {
        pedido: order.ref,
        facturacion: inv.statusEs,
        facturas: inv.invoices.map((i) => ({ numero: i.number, fecha: i.date, pago: i.paymentStateEs })),
        nota: "El PDF de la factura no se envía por este canal. Solo si el cliente pide el PDF, llama handoff_to_human (no prometas que alguien escribirá sin llamarlo); si no lo pidió, no lo menciones.",
      },
      orderLookup: this.lookupLog(order.ref, true),
    };
  }

  private async warranty(): Promise<ToolResult> {
    const id = this.state.identity;
    if (id.level < 1 || !id.partnerIds.length) return this.verifyInstruction();
    const moves = await this.needCommerce().warrantyMoves(id.partnerIds);
    if (!moves.length) return { movimientos: [], nota: "No hay movimientos de garantía registrados para este cliente." };
    return {
      movimientos: moves.map((m) => ({
        tipo: m.type === "received" ? "equipo recibido en garantía" : m.type === "returned" ? "equipo reenviado al cliente" : "despacho de soporte",
        fecha: m.date,
        estado: m.state,
        ...(m.agency ? { agencia: m.agency } : {}),
        ...(m.trackingCode ? { guia: m.trackingCode } : {}),
      })),
      nota: "No hay diagnóstico ni número de caso en el sistema. Para cualquier otra pregunta de la garantía, traspasa.",
    };
  }

  private async requestIdentity(orderRef: string | null, last4: string | null) {
    const id = this.state.identity;
    if (id.failedAttempts >= 3) {
      return { result: { resultado: "bloqueado", instruccion: "Demasiados intentos. Traspasa con handoff_to_human (identidad_no_verificada)." } };
    }
    const parsed = parseOrderRef(orderRef ?? "");
    const digits = String(last4 ?? "").replace(/\D/g, "");
    if (!parsed || digits.length !== 4) {
      const falta = [!parsed ? "número de pedido (SCU…, SCA…, S… o el número de orden de Cashea)" : null, digits.length !== 4 ? "últimos 4 dígitos de la cédula o RIF del titular" : null].filter(Boolean);
      return { result: { resultado: "faltan_datos", pide: falta, intentos_fallidos: id.failedAttempts } };
    }
    const commerce = this.needCommerce();
    const order = await this.findOrder(parsed);
    const ok = order ? await commerce.verifyDocLast4(order, digits) : false;
    const orderLookup = { query: { ref: parsed.ref, factor: "doc_last4" }, identityLevel: id.level, found: !!order };
    if (!order || !ok) {
      id.failedAttempts++;
      const handoff = id.failedAttempts >= 2;
      return {
        result: {
          resultado: "no_coincide",
          intentos_fallidos: id.failedAttempts,
          instruccion: handoff
            ? "No se pudo verificar tras 2 intentos. Traspasa con handoff_to_human (identidad_no_verificada) sin dar más detalles."
            : "Los datos no coinciden. Pide que revise el número de pedido y los últimos 4 dígitos. No digas cuál de los dos falló.",
        },
        orderLookup,
      };
    }
    id.level = 2;
    if (!id.verifiedRefs.includes(order.ref)) id.verifiedRefs.push(order.ref);
    if (order.partnerId && !id.partnerIds.includes(order.partnerId)) id.partnerIds.push(order.partnerId);
    const d = await commerce.dispatchForOrder(order);
    return {
      result: { resultado: "verificado", ...this.orderView(order, "full"), ...(await this.casheaOrigin(order)), despacho: await this.dispatchView(d, order, await this.purchaseDate(order)) },
      orderLookup,
    };
  }

  /** Dispatch rows for the model. Cashea: the MRW number is read from the label photo (Odoo keeps the Cashea code). */
  private async dispatchView(
    d: Awaited<ReturnType<NonNullable<AgentPorts["commerce"]>["dispatchForOrder"]>>,
    order?: OrderRecord,
    purchasedAt?: string | null,
  ) {
    // Past 5 business days since the purchase without leaving: a person follows it up (pedido_atrasado, 7-dic review: 36 of
    // 85 waiting were orders stuck in logistics). The clock starts at the purchase (Cashea date when there is one).
    const since = purchasedAt ?? order?.date ?? null;
    const late = since ? businessDaysSince(since, this.input.now) > 5 : false;
    const LATE_NOTE = "Lleva más de 5 días hábiles desde la compra sin salir. Dilo así, sin dar nuevos plazos ni decir que sale pronto, y traspasa con handoff_to_human (pedido_atrasado) con el número del pedido.";
    if (d.dispatches.length) {
      return await Promise.all(d.dispatches.slice(0, 3).map(async (x) => {
        const cashea = !!x.trackingCode && /^CS-/i.test(x.trackingCode);
        // Free text typed in Odoo's «Guía» ("audifonos", "dia lunes", an agency office): not a tracking number (conv 1246).
        const bogus = !!x.trackingCode && !cashea && !plausibleTracking(x.trackingCode);
        let mrw: string | null = null;
        if (x.labelAtUtc && this.ports.labels && (cashea || bogus || !x.trackingCode)) {
          mrw = await this.ports.labels.trackingNumber({ id: x.id, labelAtUtc: x.labelAtUtc }).catch(() => null);
        }
        const guia = mrw ?? (cashea || bogus ? null : x.trackingCode);
        const already = (this.input.sentLabels ?? []).includes(x.id);
        // a label already sent is not attached again (pickLabels): point to the earlier photo, do not promise a new one
        const photoWhere = already ? "en la foto de la guía que ya se le envió en esta conversación" : "en la foto de la guía que se adjunta";
        const pending = !x.status || x.status === "Pendiente";
        // «Interno Sebastian | Delivery»: our own rider; Nova said «agencia Interno Sebastian» and invented a «cambio a delivery» (#1290, 1428, 1275)
        const ownRider = /^interno\b/i.test(x.agency ?? "") || (x.category === "Delivery" && !x.agency);
        // PEN-15630: the carrier printed on the label wins over Odoo's «Agencia» (changed from MRW to Zoom, Odoo kept MRW)
        let labelCarrier: string | null = null;
        if (x.labelAtUtc && !ownRider && this.ports.labels?.carrier) {
          labelCarrier = await this.ports.labels.carrier({ id: x.id, labelAtUtc: x.labelAtUtc }).catch(() => null);
        }
        const { agency, fromLabel } = agencyFromLabel(x.agency, labelCarrier);
        const casheaMrw = !fromLabel && /\bmrw\s+cashea\b/i.test(x.agency ?? "");
        const office = isOfficePickup(x) && pending && !x.labelAt;
        if (office) this.state.officePickup = { orderRef: order?.ref ?? null };
        if (x.labelAtUtc) {
          this.state.labelCandidates.push({
            dispatchId: x.id,
            labelAtUtc: x.labelAtUtc,
            agency,
            tracking: guia ?? (bogus ? null : x.trackingCode),
            numbers: [guia, bogus ? null : x.trackingCode].filter((n): n is string => !!n),
          });
        }
        return {
          agencia: ownRider ? "delivery con nuestro motorizado" : agency,
          tipo: x.category,
          guia,
          ...(cashea ? { codigo_cashea: x.trackingCode } : {}),
          estado_envio: x.status,
          fecha_registro: x.date,
          // written out with weekday and 12-h time: the model got both wrong from "2026-12-01 16:08" (conv 1178, 1263)
          ...(x.labelAt ? { fecha_salida: x.labelAtUtc ? salidaText(x.labelAtUtc) : x.labelAt } : {}),
          ...(x.labelAt
            ? { foto_guia: already ? "ya se le envió en esta conversación" : "se adjunta sola al mensaje en el que des la guía" }
            : {}),
          nota: [
            STATUS_NOTE[x.status ?? ""] ?? null,
            fromLabel
              ? `La guía impresa es de ${agency}: el envío va por ${agency}. Di ${agency} y no nombres otra agencia; si el cliente pidió cambiar a ${agency}, ese cambio ya está hecho, no lo traspases por eso.`
              : null,
            ownRider
              ? "Es un delivery con motorizado propio, no un envío por agencia: di «nuestro motorizado» (no digas «agencia» ni nombres del personal) y no hables de un cambio a delivery: ya es delivery."
              : x.category === "Delivery"
              ? `Es un delivery (${x.agency}), no un envío por agencia de encomiendas.`
              : null,
            casheaMrw
              ? "MRW CASHEA es el envío nacional por MRW de las compras con Cashea, que el cliente retira en la oficina de MRW que eligió: «retiro en agencia MRW» y «envío nacional MRW Cashea» son lo mismo, no una contradicción."
              : null,
            office
              ? "La entrega quedó registrada como retiro en oficina: no es un envío por agencia y no lleva guía. No hables de la guía (no digas que no tiene o que todavía no tiene guía) ni des plazos de envío, de salida o de la app de Cashea: di solo que su pedido quedó registrado como retiro en oficina y que una persona del equipo confirmará con él si prefiere delivery en Caracas o envío nacional, y traspasa con handoff_to_human (cambio_entrega) con el número del pedido."
              : null,
            late && pending && !x.labelAt && !office ? LATE_NOTE : null,
            x.labelAt ? "La fecha en que salió es fecha_salida (cuando se cargó la guía); fecha_registro es solo cuando se registró el despacho." : null,
            // a live probe (7-dic) told the customer to track with the CS code: say what it is not, every time
            cashea
              ? `codigo_cashea es la referencia de Cashea: no sirve para rastrear en MRW ni en ninguna agencia; nunca digas que con él puede rastrear.${guia ? " El número de rastreo de MRW es guia." : ""}`
              : null,
            // label uploaded but unreadable: the number is on the photo (sent with this reply, or earlier in the chat)
            cashea && !guia && x.labelAt ? `No se pudo leer el número de MRW: da codigo_cashea como referencia de Cashea y di que el número de rastreo de MRW está ${photoWhere}.` : null,
            // no label yet (conv 1183, 6-dic): there is no photo and no MRW number; do not promise either.
            // Only while pending: «En ruta», «Entregado» or «Devuelto» without a label did leave (7-dic review).
            !guia && !x.labelAt && pending && CARRIER_RE.test(x.agency ?? "")
              ? "Todavía no se ha cargado la guía de envío: el despacho está registrado y en preparación, aún no salió. Dilo así, sin número de guía y sin hablar de una foto; el número de rastreo estará disponible cuando salga. No digas que «no tenemos» la guía."
              : null,
            cashea && !guia && !x.labelAt && !pending
              ? "El número de rastreo de MRW no está cargado: da codigo_cashea como referencia de Cashea; si pide la guía de MRW, ofrece pasarlo con una persona del equipo (handoff_to_human)."
              : null,
            bogus && !guia && x.labelAt ? `El número de guía no se pudo leer: di que el número de rastreo está ${photoWhere}.` : null,
            bogus && !guia && !x.labelAt && !pending ? "El número de guía no está disponible: si lo pide, ofrece pasarlo con una persona del equipo (handoff_to_human)." : null,
          ].filter(Boolean).join(" ") || undefined,
        };
      }));
    }
    if (d.pickings.length) {
      const p = d.pickings[0];
      // «salida anulada» reached customers in 8 conversations (7-dic): internal wording; it goes to a person.
      if (p.state === "cancel") {
        return [{
          estado_envio: "con una novedad en la salida del almacén que tiene que revisar el equipo",
          nota: "No le digas al cliente «salida anulada», «anulado» ni «cancelado»: es un dato interno. Dile que su despacho tiene una novedad que revisa el equipo, sin dar plazos, y traspasa con handoff_to_human (pedido_atrasado) con el número del pedido.",
        }];
      }
      const done = p.state === "done";
      return [{ estado_envio: done ? "despachado desde el almacén" : "en preparación", fecha: p.doneDate ?? p.scheduledDate, ...(!done && late ? { nota: LATE_NOTE } : {}) }];
    }
    // An unconfirmed order (Odoo draft/sent) is not «en preparación»: Nova said «está por confirmar… así que está en
    // preparación» in 10 conversations on 7-dic (#1333, 1343, 1351…). Past 5 business days it goes to a person.
    if (order && (order.state === "draft" || order.state === "sent")) {
      return [{
        estado_envio: "pendiente de confirmación: el pedido todavía no está confirmado, así que no ha pasado a preparación ni tiene despacho",
        nota: late
          ? "Lleva más de 5 días hábiles sin confirmar. Dilo así, sin decir que está en preparación ni dar plazos de salida, y traspasa con handoff_to_human (pedido_atrasado) con el número del pedido."
          : "Dilo así: pendiente de confirmación. No digas que está en preparación ni prometas fecha de salida.",
      }];
    }
    if (order && order.state === "cancel") return [{ estado_envio: "sin despacho (pedido cancelado)" }];
    return [{ estado_envio: "aún sin despacho registrado (en preparación)", ...(late ? { nota: LATE_NOTE } : {}) }];
  }

  // ── KB ──

  private async kbSearch(query: string, vertical: Vertical | null): Promise<ToolResult> {
    const hits = await this.ports.kb.search(query, { country: this.input.country, brand: this.input.brand, vertical, limit: 4 });
    if (!hits.length) {
      return { resultados: [], nota: "La base de conocimiento no tiene esto. No improvises: dilo y ofrece pasar con una persona (kb_sin_respuesta)." };
    }
    hits.forEach((h) => this.state.kbHits.set(h.id, h));
    return {
      resultados: hits.map((h) => ({
        id: h.id,
        documento: h.documentTitle,
        seccion: h.heading,
        texto: h.body.slice(0, 900),
        ...(h.assets?.length ? { recursos: h.assets.map((a) => ({ asset_id: a.id, tipo: a.kind, titulo: a.title })) } : {}),
      })),
    };
  }

  private sendAsset(assetId: string): ToolResult {
    for (const h of this.state.kbHits.values()) {
      const a = h.assets?.find((x) => x.id === assetId);
      if (a) {
        if (!this.state.assets.some((x) => x.id === a.id)) this.state.assets.push(a);
        return { ok: true, adjunto: a.title };
      }
    }
    return { error: "Ese recurso no salió de kb_search en este turno." };
  }

  // ── conversation control ──

  private hoursTool(): ToolResult {
    if (!this.input.humanHours) return { horario_atencion: null, instruccion: "No hay horario cargado; ofrece pasar con una persona sin dar horarios." };
    return {
      horario_atencion: this.input.humanHours,
      hay_personas_ahora: this.input.humanAvailableNow ?? null,
      proxima_atencion: this.input.humanNextOpen ?? null,
      dias_especiales: this.input.humanHolidays?.length ? this.input.humanHolidays : undefined,
    };
  }

  private handoffTool(reason: unknown, summary: string): ToolResult {
    const r = (HANDOFF_REASONS as readonly string[]).includes(String(reason)) ? (reason as HandoffReason) : "otro";
    // A "probe" call ("no se necesita traspaso todavía") must not move the conversation to people (seen 5-dic).
    if (isNoopHandoff(r, summary)) {
      this.state.ignoredHandoff = true;
      return { ok: false, traspaso: "no realizado", instruccion: "No hace falta traspasar: sigue atendiendo tú y no menciones a personas del equipo." };
    }
    if (r === "pide_persona" && !customerWantsPerson(this.input)) {
      this.state.ignoredHandoff = true;
      this.state.guardNotes.push("pide_persona_sin_pedirlo");
      return {
        ok: false,
        traspaso: "no realizado",
        instruccion: "El cliente no pidió hablar con una persona (pide_persona es solo para eso, o si aceptó tu oferta). " +
          "Si hay otro motivo real de la lista (reclamo, cambio o cancelación, cambio de entrega, pedido atrasado, pago no reflejado, sin respuesta en la base de conocimiento…), " +
          "llama handoff_to_human con ese motivo; si no, sigue atendiendo tú y no menciones a personas del equipo.",
      };
    }
    // A manual payment already handed over with the cart (pago_asistido) keeps its richer summary (PEN-15739).
    if (!(this.state.handoff?.reason === "pago_asistido" && SALES_INTEREST_MOTIVE[r])) {
      this.state.handoff = { reason: r, summary: truncateGraphemes(summary, 1200) };
    }
    const closed = this.input.humanAvailableNow === false && !!this.input.humanHours;
    return {
      ok: true,
      dentro_del_horario: this.input.humanAvailableNow ?? null,
      horario_atencion: this.input.humanHours ?? null,
      proxima_atencion: closed ? this.input.humanNextOpen ?? null : null,
      instruccion: closed
        ? `Ahora estamos fuera del horario de atención. Dile que una persona del equipo le responderá por aquí ${this.input.humanNextOpen ?? "en el próximo horario de atención"} y menciona el horario (${this.input.humanHours}). No inventes otro horario.`
        : "Dile que lo pasas con una persona del equipo que te escribirá por aquí. No prometas tiempos.",
    };
  }

  private setStage(stage: string): ToolResult {
    if (!STAGE_ENUM.includes(stage)) return { error: "Etapa no válida." };
    const [v, k] = stage.split(".");
    this.state.stage = { vertical: v as Vertical, key: k };
    return { ok: true };
  }
}

const SALIDA_FMT = new Intl.DateTimeFormat("es-VE", {
  timeZone: "America/Caracas", weekday: "long", day: "numeric", month: "long", year: "numeric",
  hour: "numeric", minute: "2-digit", hour12: true,
});
/** "martes, 1 de diciembre de 2026, 4:08 p. m." (Caracas time). */
export function salidaText(utcIso: string): string {
  const d = new Date(utcIso);
  return Number.isNaN(d.getTime()) ? utcIso : SALIDA_FMT.format(d);
}

/** Letters and digits only, upper case: "CS-0015 5266" and "cs0015 5266" compare equal. */
const normCode = (x: string) => x.toUpperCase().replace(/[^0-9A-Z]/g, "");

/**
 * Label photos to attach: a dispatch looked up this turn whose guide number (MRW or Cashea code) is in the reply,
 * or the only one when the reply talks about the guide without the number. Never one already sent recently.
 */
/**
 * Who cancelled a Cashea order and why (Gabriel, msg 5042). The advisor reads the tool result; Nova only says who, in
 * plain words (el cliente, Cashea, la tienda), never the reason, which is internal («Corrección del monto de la orden»).
 */
function anulacionView(c: import("../cashea.ts").CasheaCancellation | null | undefined): Record<string, unknown> {
  if (!c) return {};
  const quien = casheaCancelledByEs(c);
  return {
    anulada_en_cashea: {
      ...(quien ? { quien } : {}),
      ...(c.reason ? { motivo_interno_no_citar: c.reason } : {}),
      ...(c.at ? { fecha: c.at.slice(0, 10) } : {}),
    },
  };
}

/** Delivery type chosen in the Cashea app (cashea_orders.delivery_type). */
const CASHEA_DELIVERY_TYPE_ES: Record<string, string> = {
  SHIPMENT: "envío",
  AGREE_WITH_STORE: "acordar la entrega con la tienda",
  MMC_IN_STORE: "retiro en tienda",
};

/** Courier agencies that print a tracking label (internal deliveries and apps have none). */

/** Odoo tracking status → what Nova may say (Odoo since 1-nov: Pendiente 2114, Enviado 11040, En ruta 6, Entregado 32, Devuelto 2). */
const STATUS_NOTE: Record<string, string> = {
  Enviado: "Salió por la agencia; no digas que ya llegó.",
  "En ruta": "Salió y va en camino con la agencia; no digas que ya llegó.",
  Entregado: "La agencia lo marcó como entregado.",
  Devuelto: "La agencia lo devolvió: dilo sin inventar el motivo y traspasa con handoff_to_human (pedido_atrasado) con el número del pedido; no prometas un reenvío.",
};

/** A real tracking number has a run of digits (MRW: 15). Odoo's «Guía» sometimes holds free text: "audifonos", "dia lunes". */
export function plausibleTracking(code: string | null | undefined): boolean {
  return /\d{6,}/.test(String(code ?? "").replace(/[\s.-]/g, ""));
}

export function pickLabels(text: string, candidates: Array<LabelRef & { numbers: string[] }>, sent: number[] = []): LabelRef[] {
  const fresh = candidates.filter((c, i) => !sent.includes(c.dispatchId) && candidates.findIndex((x) => x.dispatchId === c.dispatchId) === i);
  if (!fresh.length) return [];
  const t = normCode(text);
  const byNumber = fresh.filter((c) => c.numbers.some((n) => normCode(n).length >= 6 && t.includes(normCode(n))));
  const picked = byNumber.length ? byNumber : fresh.length === 1 && /\bgu[ií]as?\b/i.test(text) ? fresh : [];
  return picked.slice(0, 2).map(({ numbers: _n, ...ref }) => ref);
}

function maskArgs(a: Record<string, any>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(a ?? {}) };
  if ("doc_last4" in out) out.doc_last4 = out.doc_last4 ? "****" : null;
  if (out.cliente && typeof out.cliente === "object") {
    // tool_calls keeps which fields came, not the customer's data (it stays in the conversation itself)
    out.cliente = Object.fromEntries(Object.entries(out.cliente as Record<string, unknown>).map(([k, v]) => [k, v ? "(dado)" : v]));
  }
  return out;
}

/** Last match of a pattern in the customer's text (fallback when the model leaves a field out). */
function lastMatch(text: string, re: RegExp): string {
  const all = [...text.matchAll(re)];
  return all.length ? all[all.length - 1][0].trim() : "";
}

/** "compatible_con" for accessories (models listed in the store's own description). */
function compatView(item: CatalogItem): { compatible_con?: string[]; compatible_con_series?: string[] } {
  const c = compatibilityOf(item);
  return {
    ...(c.codes.length ? { compatible_con: c.codes.slice(0, 80) } : {}),
    ...(c.series.length ? { compatible_con_series: c.series } : {}),
  };
}

/** First ~280 characters of the product page text, cut at a word, for search results (catalog_product has it all). */
function shortDetail(detail: string): string {
  const flat = detail.replace(/\s+/g, " ").trim();
  if (flat.length <= 280) return flat;
  const cut = flat.slice(0, 280);
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), 200)) + "…";
}

/** Business days (Mon–Fri) from an order date (YYYY-MM-DD or ISO) to now, Caracas calendar. */
export function businessDaysSince(date: string, now: Date): number {
  const day = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const start = day(new Date(Date.parse(date.length === 10 ? `${date}T12:00:00Z` : date) - 4 * 3_600_000));
  const end = day(new Date(now.getTime() - 4 * 3_600_000));
  let n = 0;
  for (let t = start.getTime() + 86_400_000; t <= end.getTime(); t += 86_400_000) {
    const wd = new Date(t).getUTCDay();
    if (wd !== 0 && wd !== 6) n++;
  }
  return n;
}
