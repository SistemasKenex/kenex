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
import { type CatalogItem, cardName, waterLabelEs } from "../catalog.ts";
import { type OrderRecord, parseOrderRef } from "../odoo.ts";
import { cartLink, jpegImageUrl, productLink } from "../shopify.ts";
import { STAGE_ENUM } from "./output.ts";
import {
  type AgentPorts,
  HANDOFF_REASONS,
  type HandoffReason,
  type IdentityState,
  type KbAssetRef,
  type KbHit,
  type ProductCard,
  type ToolCallLog,
  type TurnInput,
  type Vertical,
} from "./types.ts";

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object" as const,
  additionalProperties: false,
  properties,
  required,
});

export const TOOL_DEFINITIONS: Anthropic.Tool[] = [
  {
    name: "catalog_search",
    description:
      "Busca productos en el catálogo de la tienda de esta marca (espejo de Shopify). Úsala SIEMPRE antes de mencionar un producto, precio, color o disponibilidad. " +
      "Pasa en `query` las palabras del cliente tal cual (modelos como 'aura pro', 'GA2100', 'f91w'; usos como 'para nadar', 'para correr'); los filtros son opcionales y solo si el cliente los dijo. " +
      "Por defecto devuelve solo productos disponibles para la venta online, ordenados por relevancia. Devuelve product_id y variant_id que debes usar en catalog_product, catalog_cart_link y en `cards`.",
    input_schema: obj({
      query: { type: "string", description: "Texto del cliente: modelo, uso, tipo de producto." },
      category: { type: "string", enum: ["reloj", "banda", "audifonos", "bocina", "termo", "calculadora", "piano", "otro"] },
      line: { type: "string", description: "Línea o familia: AURA, VIVA, G-Shock, Baby-G, Edifice, Vintage…" },
      gender: { type: "string", enum: ["caballero", "dama", "ninos", "unisex"] },
      color: { type: "string", description: "Color en español (negro, azul, dorado…)." },
      water_min_m: { type: "integer", description: "Resistencia al agua mínima en metros (nadar = 100, bucear = 200)." },
      price_max_usd: { type: "number" },
      include_unavailable: { type: "boolean", description: "true solo para confirmar que algo está agotado." },
    }, ["query"]),
  },
  {
    name: "catalog_product",
    description:
      "Detalle de un producto del catálogo: especificaciones, colores y precios de cada variante, disponibilidad y (en Casio) otros colores del mismo modelo. " +
      "Úsala cuando el cliente pregunta por características, compatibilidad o colores de un producto concreto.",
    input_schema: obj({ product_id: { type: "string" } }, ["product_id"]),
  },
  {
    name: "catalog_cart_link",
    description:
      "Arma el link de compra (carrito prellenado con seguimiento) cuando el cliente ya eligió producto y color y quiere comprar. " +
      "Verifica disponibilidad y precio en vivo. Usa exactamente el link que devuelve; nunca escribas links a mano.",
    input_schema: obj({
      items: {
        type: "array",
        items: obj({ product_id: { type: "string" }, variant_id: { type: "string" }, qty: { type: "integer" } }, ["product_id", "variant_id", "qty"]),
      },
    }, ["items"]),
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
      "Estado de un pedido por su número (SCU…, SCA…, S…, o 'Orden 12345-001-0001' de tienda). " +
      "Si el cliente no está verificado para ese pedido, la herramienta te dirá qué pedir; nunca digas si el pedido existe antes de verificar.",
    input_schema: obj({ order_ref: { type: "string" } }, ["order_ref"]),
  },
  {
    name: "odoo_dispatch",
    description: "Despacho de un pedido: agencia (MRW, ZOOM, Tealca, Yummy, mensajero), número de guía, estado del envío y fecha de salida.",
    input_schema: obj({ order_ref: { type: "string" } }, ["order_ref"]),
  },
  {
    name: "odoo_invoice_status",
    description: "Facturación de un pedido (facturado o no, número de factura, estado de pago). Requiere verificación de nivel 2 de ese pedido.",
    input_schema: obj({ order_ref: { type: "string" } }, ["order_ref"]),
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
      "Verificación de nivel 2: número de pedido + últimos 4 dígitos de la cédula o RIF del titular. Obligatoria en web e Instagram para cualquier dato de pedido, y en WhatsApp para montos y facturas o si el número no identifica al cliente. " +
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
      "pide compra al mayor o descuentos especiales, la identidad no se pudo verificar tras 2 intentos, o no tienes la respuesta en la base de conocimiento.",
    input_schema: obj({
      reason: { type: "string", enum: [...HANDOFF_REASONS] },
      summary: { type: "string", description: "Resumen para el asesor: qué quiere el cliente, datos ya recogidos y qué falta." },
    }, ["reason", "summary"]),
  },
  {
    name: "set_stage",
    description: "Mueve la conversación a una etapa del embudo de su vertical (p. ej. ventas.link_sent). Úsala solo cuando la etapa cambie.",
    input_schema: obj({ stage: { type: "string", enum: STAGE_ENUM } }, ["stage"]),
  },
].map((t) => ({ ...t, strict: true })) as Anthropic.Tool[];

// ── per-turn state ─────────────────────────────────────────────────────────

export class TurnState {
  identity: IdentityState;
  products = new Map<string, CatalogItem>(); // product_id (numeric) → item seen this turn
  kbHits = new Map<string, KbHit>();
  assets: KbAssetRef[] = [];
  cartLinks: string[] = [];
  evidence: string[] = []; // JSON of every tool result this turn (verifiers read it)
  handoff: { reason: HandoffReason; summary: string } | null = null;
  stage: { vertical: Vertical; key: string } | null = null;
  logs: ToolCallLog[] = [];
  fx: { rate: number; validOn: string; source: string } | null | undefined = undefined;

  constructor(identity: IdentityState) {
    this.identity = structuredClone(identity);
  }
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
      summary: content.slice(0, 300),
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
      case "catalog_cart_link":
        return { result: await this.cartLinkTool(Array.isArray(a.items) ? a.items : []) };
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
      default:
        throw new Error(`unknown tool ${name}`);
    }
  }

  // ── catalog ──

  private async variantView(item: CatalogItem, max = 6) {
    const out = [];
    for (const v of item.variants.slice(0, max)) {
      out.push({
        variant_id: String(v.legacyId),
        color: v.colorEs ? (v.colorOriginal && v.colorOriginal !== v.colorEs && v.colorOriginal !== "Default Title" ? `${v.colorEs} (${v.colorOriginal})` : v.colorEs) : (v.colorOriginal === "Default Title" ? null : v.colorOriginal),
        precio_usd: v.priceUsd,
        ...(v.compareAtUsd ? { antes_usd: v.compareAtUsd } : {}),
        disponibilidad: !v.available ? "agotado" : v.lowStock ? "pocas_unidades" : "disponible",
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
      specs: item.specs.bullets.slice(0, 3),
      variantes: await this.variantView(item),
      ...(item.variants.length > 6 ? { mas_variantes: item.variants.length - 6 } : {}),
    };
  }

  private async catalogSearch(a: Record<string, any>): Promise<ToolResult> {
    const items = await this.ports.catalog.search({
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
    });
    if (!items.length) {
      return {
        resultados: [],
        nota: "Sin productos disponibles con esos criterios. No inventes: ofrece alternativas buscando con menos filtros o pregunta qué prefiere.",
      };
    }
    return { resultados: await Promise.all(items.map((i) => this.itemSummary(i))) };
  }

  private async catalogProduct(productId: string): Promise<ToolResult> {
    const item = this.state.products.get(productId.replace(/\D/g, "")) ?? (await this.ports.catalog.product(productGid(productId)));
    if (!item) return { error: "Producto no encontrado en el catálogo." };
    const base = await this.itemSummary(item);
    const siblings = this.input.brand === "casio" ? await this.ports.catalog.siblings(item.productGid) : [];
    siblings.forEach((s) => this.remember(s));
    return {
      ...base,
      specs: item.specs.bullets,
      ...(item.specs.caseMm ? { caja: item.specs.caseMm } : {}),
      otros_colores: await Promise.all(siblings.slice(0, 6).map(async (s) => ({
        product_id: productIdOf(s.productGid),
        nombre: cardName(s),
        variantes: await this.variantView(s, 1),
      }))),
    };
  }

  private async findVariant(productId: string, variantId: string) {
    const pid = productId.replace(/\D/g, "");
    const item = this.state.products.get(pid) ?? (await this.ports.catalog.product(productGid(pid)));
    if (!item) return null;
    this.remember(item);
    const v = item.variants.find((x) => String(x.legacyId) === variantId.replace(/\D/g, ""));
    return v ? { item, v } : null;
  }

  private async cartLinkTool(items: Array<Record<string, any>>): Promise<ToolResult> {
    if (!items.length) return { error: "Indica al menos un producto." };
    const lines = [];
    const cart = [];
    for (const it of items.slice(0, 5)) {
      const found = await this.findVariant(String(it.product_id ?? ""), String(it.variant_id ?? ""));
      if (!found) return { error: `Variante ${it.variant_id} no encontrada. Búscala primero con catalog_search.` };
      const live = await this.ports.catalog.liveCheck?.(found.v.variantGid).catch(() => null);
      const available = live ? live.sellable : found.v.available;
      const price = live?.priceUsd ?? found.v.priceUsd;
      if (!available) return { error: `${cardName(found.item, found.v)} está agotado ahora mismo. Ofrece otro color o un modelo parecido.` };
      const qty = Math.min(Math.max(1, Number(it.qty) || 1), 10);
      cart.push({ legacyId: found.v.legacyId, qty });
      lines.push({ nombre: cardName(found.item, found.v), cantidad: qty, precio_usd: price });
    }
    const url = cartLink(this.ports.catalog.store, cart, this.input.conversationId);
    this.state.cartLinks.push(url);
    const total = round2(lines.reduce((s, l) => s + l.precio_usd * l.cantidad, 0));
    return { link: url, items: lines, total_usd: total, ...(await this.bsRef(total)), nota: "El envío se calcula en el checkout." };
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
        name: cardName(item, v),
        colorEs: v.colorEs,
        priceUsd: price,
        compareAtUsd: live ? live.compareAtUsd : v.compareAtUsd,
        bsRef: fx ? { amount: round2(price * fx.rate), rate: fx.rate, validOn: fx.validOn, source: fx.source } : null,
        specs: [...(water && item.brand === "casio" ? [water] : []), ...item.specs.bullets].slice(0, 3),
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

  private access(order: OrderRecord): "full" | "status" | "none" {
    const id = this.state.identity;
    if (id.verifiedRefs.includes(order.ref)) return "full";
    if (id.level >= 1 && order.partnerId && id.partnerIds.includes(order.partnerId)) return "status";
    return "none";
  }

  private orderView(o: OrderRecord, access: "full" | "status") {
    return {
      pedido: o.ref,
      fecha: o.date,
      estado: o.stateEs,
      ...(access === "full" ? { monto_total: o.amountTotal, moneda: o.currency, facturacion: o.invoiceStatusEs } : {}),
    };
  }

  private verifyInstruction(): ToolResult {
    return {
      acceso: "requiere_verificacion",
      instruccion:
        "Pide el número de pedido y los últimos 4 dígitos de la cédula o RIF del titular, y llama a request_identity con ambos. No confirmes ni niegues que el pedido exista.",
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

  private async loadOrder(ref: string) {
    const parsed = parseOrderRef(ref);
    if (!parsed) return { error: { error: "Número de pedido con formato no reconocido (ejemplos: SCU30123, SCA9200, S75151)." } as ToolResult };
    // Unverified, no identity at all: do not even look it up (no existence oracle).
    if (this.state.identity.level === 0 && !this.state.identity.verifiedRefs.length) return { needVerify: true as const, ref: parsed.ref };
    const order = await this.needCommerce().findOrderByRef(parsed.ref);
    if (!order) return { notFoundOrNoAccess: true as const, ref: parsed.ref };
    const access = this.access(order);
    if (access === "none") return { notFoundOrNoAccess: true as const, ref: parsed.ref };
    return { order, access };
  }

  private lookupLog(ref: string, found: boolean) {
    return { query: { ref }, identityLevel: this.state.identity.level, found };
  }

  private async orderByRef(ref: string) {
    const r = await this.loadOrder(ref);
    if ("error" in r && r.error) return { result: r.error };
    if ("needVerify" in r || "notFoundOrNoAccess" in r) {
      return { result: this.verifyInstruction(), orderLookup: this.lookupLog((r as any).ref, false) };
    }
    const { order, access } = r as { order: OrderRecord; access: "full" | "status" };
    const d = await this.needCommerce().dispatchForOrder(order);
    return {
      result: { ...this.orderView(order, access), despacho: dispatchView(d) },
      orderLookup: this.lookupLog(order.ref, true),
    };
  }

  private async dispatchTool(ref: string) {
    const r = await this.loadOrder(ref);
    if ("error" in r && r.error) return { result: r.error };
    if ("needVerify" in r || "notFoundOrNoAccess" in r) return { result: this.verifyInstruction(), orderLookup: this.lookupLog((r as any).ref, false) };
    const { order } = r as { order: OrderRecord };
    const d = await this.needCommerce().dispatchForOrder(order);
    return { result: { pedido: order.ref, despacho: dispatchView(d) }, orderLookup: this.lookupLog(order.ref, true) };
  }

  private async invoice(ref: string) {
    const parsed = parseOrderRef(ref);
    if (!parsed) return { result: { error: "Número de pedido con formato no reconocido." } };
    if (!this.state.identity.verifiedRefs.includes(parsed.ref)) {
      return { result: this.verifyInstruction(), orderLookup: this.lookupLog(parsed.ref, false) };
    }
    const order = await this.needCommerce().findOrderByRef(parsed.ref);
    if (!order) return { result: { error: "No se pudo leer el pedido." } };
    const inv = await this.needCommerce().invoiceStatus(order);
    return {
      result: {
        pedido: order.ref,
        facturacion: inv.statusEs,
        facturas: inv.invoices.map((i) => ({ numero: i.number, fecha: i.date, pago: i.paymentStateEs })),
        nota: "El PDF de la factura no se envía por este canal; si lo pide, traspasa a una persona.",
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
      const falta = [!parsed ? "número de pedido (SCU…, SCA… o S…)" : null, digits.length !== 4 ? "últimos 4 dígitos de la cédula o RIF del titular" : null].filter(Boolean);
      return { result: { resultado: "faltan_datos", pide: falta, intentos_fallidos: id.failedAttempts } };
    }
    const commerce = this.needCommerce();
    const order = await commerce.findOrderByRef(parsed.ref);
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
    return { result: { resultado: "verificado", ...this.orderView(order, "full"), despacho: dispatchView(d) }, orderLookup };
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

  private handoffTool(reason: unknown, summary: string): ToolResult {
    const r = (HANDOFF_REASONS as readonly string[]).includes(String(reason)) ? (reason as HandoffReason) : "otro";
    this.state.handoff = { reason: r, summary: summary.slice(0, 1200) };
    return {
      ok: true,
      horario_humano: this.input.humanHours ?? null,
      hay_personas_ahora: this.input.humanAvailableNow ?? null,
      instruccion: this.input.humanAvailableNow === false && this.input.humanHours
        ? "Dile que una persona del equipo te escribirá en el horario indicado (cítalo tal cual)."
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

function dispatchView(d: Awaited<ReturnType<NonNullable<AgentPorts["commerce"]>["dispatchForOrder"]>>) {
  if (d.dispatches.length) {
    return d.dispatches.slice(0, 3).map((x) => ({
      agencia: x.agency,
      tipo: x.category,
      guia: x.trackingCode,
      estado_envio: x.status,
      fecha: x.date,
      nota: x.status === "Enviado" ? "Salió por la agencia; no afirmes que ya fue entregado." : undefined,
    }));
  }
  if (d.pickings.length) {
    const p = d.pickings[0];
    const estado = p.state === "done" ? "despachado desde el almacén" : p.state === "cancel" ? "salida anulada" : "en preparación";
    return [{ estado_envio: estado, fecha: p.doneDate ?? p.scheduledDate }];
  }
  return [{ estado_envio: "aún sin despacho registrado (en preparación)" }];
}

function maskArgs(a: Record<string, any>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(a ?? {}) };
  if ("doc_last4" in out) out.doc_last4 = out.doc_last4 ? "****" : null;
  return out;
}
