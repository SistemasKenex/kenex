// Agent turn contract. The engine is pure with respect to storage: it receives everything it needs in
// TurnInput + ports, and returns a TurnResult that the caller (Edge Function `agent-turn`, phase B)
// persists (ai_runs, tool_calls, order_lookups, messages, handoffs, stage_events) inside its claim.

import type { Brand, CatalogFilters, CatalogItem } from "../catalog.ts";
import type { OdooCommerce } from "../odoo.ts";
import type { LiveVariant, StoreConfig } from "../shopify.ts";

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
  "pedido.estado",
  "pedido.factura",
  "pedido.cambio",
  "garantia.requisitos",
  "garantia.estado",
  "garantia.reclamo",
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
  "pago_no_reflejado",
  "cambio_o_cancelacion",
  "pedido_no_encontrado",
  "identidad_no_verificada",
  "venta_especial", // corporate / wholesale / special discount / unpublished payment method
  "kb_sin_respuesta",
  "fuera_de_alcance_repetido",
  "verificador_bloqueo",
  "nota_de_voz_ininteligible",
  "refusal",
  "error_sistema",
  "otro",
] as const;
export type HandoffReason = typeof HANDOFF_REASONS[number];

export interface IdentityState {
  /** 0 = unknown · 1 = WhatsApp number matches exactly one Odoo contact · 2 = order + last 4 of the ID verified. */
  level: 0 | 1 | 2;
  partnerIds: number[];
  verifiedRefs: string[];
  failedAttempts: number;
  phoneChecked?: boolean;
}

export interface HistoryItem {
  author: "customer" | "agent" | "human";
  text: string;
  at?: string;
}

export interface InboundItem {
  kind: "text" | "audio" | "image" | "other";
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
  humanHours?: string | null; // "lunes a viernes de 8:00 a. m. a 5:00 p. m."
  humanAvailableNow?: boolean | null;
  campaign?: string | null; // campaign the customer is replying to
  /** Exact tokens the agent must never output (e.g. discount codes read by catalog-sync). */
  forbiddenTokens?: string[];
}

export interface ProductCard {
  productId: string;
  variantId: string; // legacy numeric id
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
  reply: { text: string; cards: ProductCard[]; assets: KbAssetRef[] } | null;
  noReplyReason?: string;
  vertical: Vertical;
  intent: Intent;
  stage: { vertical: Vertical; key: string } | null;
  products: string[];
  orderRefs: string[];
  handoff: { reason: HandoffReason; summary: string } | null;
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
}

export type CommercePort = Pick<
  OdooCommerce,
  "identifyByPhone" | "ordersForPartners" | "findOrderByRef" | "verifyDocLast4" | "dispatchForOrder" | "invoiceStatus" | "warrantyMoves"
>;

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
