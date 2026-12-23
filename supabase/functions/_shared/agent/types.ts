// Agent turn contract. The engine is pure with respect to storage: it receives everything it needs in
// TurnInput + ports, and returns a TurnResult that the caller (Edge Function `agent-turn`, phase B)
// persists (ai_runs, tool_calls, order_lookups, messages, handoffs, stage_events) inside its claim.

import type { Brand, CatalogFilters, CatalogItem } from "../catalog.ts";
import type { Announcement } from "./announcements.ts";
import type { OdooCommerce } from "../odoo.ts";
import type { CheckoutPrefill, LiveVariant, StoreConfig } from "../shopify.ts";

export type Channel = "whatsapp" | "instagram" | "webchat";
export type Vertical = "ventas" | "pedidos" | "garantias" | "info";

/** Stage keys per vertical = pipeline_stages.key seeded by the DB team (0050_seed_ve.sql). */
export const STAGES: Record<Vertical, readonly string[]> = {
  ventas: ["new", "advising", "proposal_sent", "link_sent", "won", "lost"],
  pedidos: ["inquiry", "verifying_identity", "answered", "escalated", "resolved"],
  garantias: ["request", "collecting_data", "in_review", "approved_awaiting_device", "device_received", "replacement_sent", "closed_approved", "closed_rejected"],
  info: ["inquiry", "answered"],
};

/** Stages the AI may set. Won/lost come from order rules; warranty review/closing and "resolved" are human decisions. */
export const AI_STAGES: Record<Vertical, readonly string[]> = {
  ventas: ["new", "advising", "proposal_sent", "link_sent"],
  pedidos: ["inquiry", "verifying_identity", "answered", "escalated"],
  garantias: ["request", "collecting_data"],
  info: ["inquiry", "answered"],
};

/** Intent taxonomy v1 (PLAN §3.4). */
export const INTENTS = [
  "ventas.recomendacion",
  "ventas.precio",
  "ventas.disponibilidad",
  "ventas.compatibilidad",
  "ventas.metodos_pago",
  "ventas.mayor", // 9-dic: more than 20 units of one SKU → label «Al mayor» and the wholesale advisor
  "pedido.estado",
  "pedido.factura",
  "pedido.cambio",
  "garantia.requisitos",
  "garantia.estado",
  "garantia.reclamo",
  "garantia.servicio", // PEN-15676: parts and repairs outside the catalog → label «Repuestos y servicio»
  "info.tiendas",
  "info.horarios",
  "info.envios",
  "info.general",
  "otro",
] as const;
export type Intent = typeof INTENTS[number];

/** Handoff triggers (PLAN §5.2 + §4). */
export const HANDOFF_REASONS = [
  "pide_persona",
  "enojo_reclamo",
  "garantia_reclamo",
  "repuesto_o_servicio", // PEN-15676: Casio straps, batteries, cases, repairs and adjustments → the service team (garantías queue)
  "difiere_de_asesor", // PEN-15685: order data (Odoo/Shopify/Cashea) differs from what an advisor told the customer in a recent case
  "pago_no_reflejado",
  "cambio_o_cancelacion",
  "pedido_no_encontrado",
  "pedido_atrasado", // found, but unconfirmed or without exit past its time (7-dic: 27 handoffs were mislabeled «no encontrado»)
  "cambio_entrega", // change of delivery mode or destination of an order (7-dic review: 7 waiting, mixed into cambio_o_cancelacion)
  "identidad_no_verificada",
  "venta_especial", // corporate / wholesale / special discount / unpublished payment method
  "disponibilidad_tienda", // PEN-15739: asks whether a product is in a physical store → the sales advisor of the flow
  "quiere_comprar", // PEN-15739: clear intent to buy → the sales advisor of the flow (only asking about a product is not)
  "pago_asistido", // Pago Móvil, transferencia, Cashea or cash in USD: an advisor closes the payment (Gabriel, 6-dic)
  "kb_sin_respuesta",
  "fuera_de_alcance_repetido",
  "verificador_bloqueo",
  "nota_de_voz_ininteligible",
  "refusal",
  "error_sistema",
  "otro",
] as const;
export type HandoffReason = typeof HANDOFF_REASONS[number];

/** PEN-15739: sales-interest handoffs, with the motive the advisor reads first in the handoff summary. */
export const SALES_INTEREST_MOTIVE: Partial<Record<HandoffReason, string>> = {
  disponibilidad_tienda: "Pregunta disponibilidad en tienda",
  quiere_comprar: "Quiere comprar",
};

export interface IdentityState {
  /** 0 = unknown · 1 = WhatsApp number matches exactly one Odoo contact · 2 = order + last 4 of the ID verified. */
  level: 0 | 1 | 2;
  partnerIds: number[];
  verifiedRefs: string[];
  failedAttempts: number;
  phoneChecked?: boolean;
  /** Order numbers looked up this conversation that did not exist (2 → person, pedido_no_encontrado). */
  lookupMisses?: number;
  /** Distinct orders looked up by number without verification (status access); capped (guard.ts). */
  lookedUpRefs?: string[];
  /** An advisor verified this customer in the admin (conversations.identity_level = 2 set by a person): full access
   *  to orders and invoices of partnerIds (the contact's Odoo partner). */
  humanVerified?: boolean;
}

export interface HistoryItem {
  author: "customer" | "agent" | "human";
  text: string;
  at?: string;
}

export interface InboundItem {
  kind: "text" | "audio" | "image" | "other" | "cart"; // cart = the customer used the cart buttons (event message)
  text?: string; // text body, or the transcript of a voice note
  stt?: { status: string; confidence?: number; durationMs?: number };
  at?: string;
}

export interface TurnInput {
  conversationId: string;
  country: string;
  brand: Brand;
  channel: Channel;
  now: Date;
  timezone: string;
  contact: {
    name?: string | null;
    /** Only when the channel proves it (WhatsApp wa_id). Never a number the customer typed. */
    channelPhoneE164?: string | null;
    memory?: string | null; // contact_memory.summary (≤ 400 tokens)
  };
  identity: IdentityState;
  stage?: { vertical?: Vertical | null; key?: string | null } | null;
  history: HistoryItem[];
  inbound: InboundItem[];
  humanHours?: string | null; // "lunes a viernes de 9:00 a. m. a 5:00 p. m.; sábados …" (business_hours, 0107)
  humanAvailableNow?: boolean | null; // inside service hours now
  humanNextOpen?: string | null; // "el lunes 7 de diciembre a partir de las 9:00 a. m." (null when open)
  /** Already handed off to a person who has not replied yet: the AI keeps answering meanwhile (0430). */
  waitingForHuman?: boolean;
  humanHolidays?: string[]; // upcoming days without service or with their own hours
  /** Current conversation cart (conversation_cart_items), mirror prices. */
  cart?: Array<{ title: string; variant_title: string | null; qty: number; price_usd: number | null; variant_gid: string }>;
  campaign?: string | null; // campaign the customer is replying to
  /** Exact tokens the agent must never output (e.g. discount codes read by catalog-sync). */
  forbiddenTokens?: string[];
  announcements?: Announcement[]; // Novedades (0441): promotions, events, situations with dates
  /** Odoo orders an advisor assigned to this conversation by hand (0453): known without asking the number. */
  linkedOrders?: string[];
  /** What advisors told this customer in their recent cases (motor_context.recent_cases, 0558), newest case first. */
  recentCases?: Array<{ number: number; date: string; intent?: string | null; vertical?: string | null; status?: string | null; advisorMessages: Array<{ at: string; text: string }> }>;
  /** Customer images for this turn only (Claude image blocks; base64 from Storage or a signed URL). */
  images?: Array<{
    source: { type: "base64"; media_type: "image/jpeg" | "image/png" | "image/webp"; data: string } | { type: "url"; url: string };
    label: string;
  }>;
  /** Voice notes in a row (current batch included) that could not be understood. 2 → person. */
  voiceFailuresInRow?: number;
  /** Odoo dispatch ids whose label photo was already sent in this conversation recently (not sent again). */
  sentLabels?: number[];
}

/** Shipping-label photo to attach after the reply text (Odoo logistics.dispatch.label_image). */
export interface LabelRef {
  dispatchId: number;
  labelAtUtc: string;
  agency: string | null;
  tracking: string | null;
}

export interface ProductCard {
  productId: string;
  variantId: string; // legacy numeric id
  variantGid: string; // gid://shopify/ProductVariant/… ("Agregar al carrito")
  name: string;
  colorEs: string | null;
  priceUsd: number;
  compareAtUsd: number | null;
  bsRef: { amount: number; rate: number; validOn: string; source: string } | null;
  specs: string[];
  availability: "disponible" | "pocas_unidades";
  imageUrl: string | null; // JPEG (format=pjpg)
  imageNeedsFlatten: boolean; // PNG source (Casio): backend must flatten on white + re-encode
  url: string; // product page with UTM
}

export interface KbHit {
  id: string;
  documentTitle: string;
  heading: string;
  body: string;
  assets?: Array<{ id: string; kind: "video" | "image" | "pdf"; title: string }>;
}

export interface KbAssetRef {
  id: string;
  kind: "video" | "image" | "pdf";
  title: string;
}

export interface ToolCallLog {
  tool: string;
  args: Record<string, unknown>; // PII-masked (doc_last4 → "****")
  ok: boolean;
  latencyMs: number;
  summary: string;
  orderLookup?: { query: Record<string, unknown>; identityLevel: number; found: boolean };
}

export interface UsageTotals {
  inputTokens: number;
  cacheReadTokens: number;
  cacheWrite5mTokens: number;
  cacheWrite1hTokens: number;
  outputTokens: number;
}

export type TurnOutcomeKind = "answered" | "handoff" | "silent" | "blocked" | "error";

export interface TurnResult {
  outcome: TurnOutcomeKind;
  reply: { text: string; cards: ProductCard[]; assets: KbAssetRef[]; cartCheckout?: CartCheckout | null; labels?: LabelRef[] } | null;
  noReplyReason?: string;
  vertical: Vertical;
  intent: Intent;
  stage: { vertical: Vertical; key: string } | null;
  products: string[];
  orderRefs: string[];
  handoff: { reason: HandoffReason; summary: string } | null;
  /** warranty handoff of a customer who said they buy wholesale: motor_save_turn sends it to «Garantías al mayor» with its label (0604) */
  wholesale?: boolean;
  identity: IdentityState;
  guardFlags: string[];
  toolCalls: ToolCallLog[];
  usage: UsageTotals;
  costUsd: number;
  latencyMs: number;
  modelCalls: number;
  model: string;
  stopReason?: string;
  error?: string;
}

// ── ports (phase A: memory/live implementations; phase B: Postgres RPCs) ──

export interface CatalogPort {
  readonly store: StoreConfig;
  search(filters: CatalogFilters): Promise<CatalogItem[]>;
  product(productId: string): Promise<CatalogItem | null>;
  siblings(productId: string): Promise<CatalogItem[]>;
  /** Live Shopify check before sending a card; null = could not check (then the mirror value is used). */
  liveCheck?(variantGid: string): Promise<LiveVariant | null>;
  /** Product and variant of a SKU (the code on Odoo order lines), to name what the customer bought. */
  bySku?(sku: string): Promise<{ item: CatalogItem; variant: import("../catalog.ts").CatalogVariant } | null>;
}

export type CommercePort = Pick<
  OdooCommerce,
  "identifyByPhone" | "ordersForPartners" | "findOrderByRef" | "verifyDocLast4" | "dispatchForOrder" | "invoiceStatus" | "warrantyMoves"
> & Partial<Pick<OdooCommerce, "orderLines" | "freeQtyOnline">>;

/** Reads the tracking number printed on a dispatch's label photo (cached per dispatch). null = no label or unreadable. */
export interface LabelPort {
  trackingNumber(d: { id: number; labelAtUtc: string }): Promise<string | null>;
  /** Carrier printed on the label (MRW, ZOOM, TEALCA, DOMESA, OTRA) or null (PEN-15630). */
  carrier?(d: { id: number; labelAtUtc: string }): Promise<string | null>;
}

/** Web orders (Shopify, read only): the Cashea number of a web purchase only lives in the order note (conv 1251, 6-dic). */
export interface WebOrdersPort {
  /** Order name (SCU…/SCA…) whose note carries this Cashea order id, or null. */
  nameByCasheaId(casheaId: string): Promise<string | null>;
}

/** Cashea orders (read only): the local copy first (0459), then the API's newest pages. */
export interface CasheaPort {
  find(orderId: string): Promise<import("../cashea.ts").CasheaOrderStatus>;
  /** IN_APP | WEB_CHECKOUT | IN_STORE | REMOTE from the local mirror only (no API call); null if unknown. */
  channel?(orderId: string): Promise<string | null>;
  /** The mirror row (no API call): channel, purchase date, delivery type, status and when it was last synced. */
  info?(orderId: string): Promise<CasheaMirrorInfo | null>;
}

export interface CasheaMirrorInfo {
  channel: string | null;
  createdAt: string;
  deliveryType: string | null; // SHIPMENT | AGREE_WITH_STORE | MMC_IN_STORE
  status: string | null; // OPEN | IN_PROGRESS | CANCELLED (+ others the API may add)
  deliveryStatus: string | null; // TO_DELIVER | DELIVERED
  syncedAt: string | null;
  cancellation?: import("../cashea.ts").CasheaCancellation | null;
}

export interface KbPort {
  search(query: string, opts: { country: string; brand: Brand; vertical?: Vertical | null; limit?: number }): Promise<KbHit[]>;
}

export interface FxPort {
  /** Official rate of the day (fx_rates). null → the agent quotes USD only. */
  rate(country: string): Promise<{ rate: number; validOn: string; source: string } | null>;
}

export interface AgentPorts {
  catalog: CatalogPort;
  commerce: CommercePort | null; // null when the country has no ERP connected
  kb: KbPort;
  fx?: FxPort;
  cart?: CartPort;
  labels?: LabelPort;
  webOrders?: WebOrdersPort;
  cashea?: CasheaPort;
}

export interface CartLine {
  variant_gid: string;
  legacy_id: number;
  title: string;
  variant_title: string | null;
  image_url: string | null;
  qty: number;
  price_usd: number | null;
  available: boolean;
  checked_live?: boolean;
}

export interface CartView {
  items: CartLine[];
  subtotal_usd: number; // available items only
  bs_label: string | null; // "Bs X a tasa BCV del dd/mm/aaaa"
  checkout_url: string | null; // storefront permalink to the store's cart page (available items only)
  bs_checkout_url?: string | null; // straight to the store's bolívares checkout (débito inmediato / tarjeta nacional)
  usd_checkout?: ((c: CheckoutPrefill) => string) | null; // Shopify (divisas) checkout pre-filled with the customer's data
  unavailable: string[]; // sold-out items excluded from the link
  payment_note: string | null;
}

export interface CartCheckout {
  url: string;
  items: Array<{ variant_gid: string; title: string; variant_title: string | null; qty: number; price_usd: number | null; image_url: string | null }>;
  subtotal_usd: number;
  bs_label: string | null;
  unavailable: string[];
  payment_note: string | null;
  /** cart = summary attached after the cart changed (link to the store's cart page); checkout = payment link. */
  stage?: "cart" | "checkout";
}

export interface CartPort {
  view(live: boolean): Promise<CartView>;
  change(variantGid: string, qty: number, mode: "add" | "set"): Promise<{ ok: boolean; error?: string; view?: CartView }>;
}

/** Stable prefix pieces, versioned in ai_profiles (country × brand). */
export interface AgentProfile {
  version: number;
  model: string;
  effort: "low" | "medium" | "high";
  kbDigest: string; // tone + key policies, short
  learnedRules: string[]; // approved learned_rules (behaviour, never data)
  extraInstructions?: string; // ai_profiles.system_prompt (admin-editable)
  personaName?: string; // ai_profiles.settings.persona_name (default "Nova")
}

export interface AgentEngine {
  runTurn(input: TurnInput, ports: AgentPorts, profile: AgentProfile): Promise<TurnResult>;
}
