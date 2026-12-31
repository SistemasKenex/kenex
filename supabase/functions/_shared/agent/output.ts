// Structured final output of a turn. Sent as output_config.format (JSON schema, constrained decoding)
// and parsed fail-closed: anything that does not validate becomes "no reply" — nothing reaches the customer.

import { truncateGraphemes } from "../text.ts";
import { AI_STAGES, HANDOFF_REASONS, type HandoffReason, type Intent, INTENTS, type Vertical } from "./types.ts";

export const VERTICALS: Vertical[] = ["ventas", "pedidos", "garantias", "info"];
export const STAGE_ENUM: string[] = VERTICALS.flatMap((v) => AI_STAGES[v].map((k) => `${v}.${k}`));

export const OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["mode", "text", "no_reply_reason", "cards", "vertical", "intent", "stage", "products", "order_refs", "handoff"],
  properties: {
    mode: { type: "string", enum: ["reply", "no_reply"] },
    text: { type: "string", description: "Mensaje para el cliente. Vacío si mode = no_reply." },
    no_reply_reason: { type: "string", description: "Motivo breve si mode = no_reply; vacío si no." },
    cards: {
      type: "array",
      description: "Fichas de producto a enviar (máximo 3), con ids tal como salieron de catalog_search/catalog_product.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["product_id", "variant_id"],
        properties: { product_id: { type: "string" }, variant_id: { type: "string" } },
      },
    },
    vertical: { type: "string", enum: VERTICALS },
    // garantia.servicio is set by the engine with the repuesto_o_servicio handoff, never chosen by the model (PEN-15676)
    intent: { type: "string", enum: INTENTS.filter((i) => i !== "garantia.servicio") },
    stage: { type: "string", enum: STAGE_ENUM },
    products: { type: "array", items: { type: "string" }, description: "Productos o modelos mencionados." },
    order_refs: { type: "array", items: { type: "string" }, description: "Números de pedido mencionados (SCU…, SCA…, S…)." },
    handoff: {
      type: "object",
      additionalProperties: false,
      required: ["needed", "reason", "summary"],
      properties: {
        needed: { type: "boolean" },
        reason: { type: "string", enum: [...HANDOFF_REASONS] },
        summary: { type: "string", description: "Resumen para el asesor humano (2-4 líneas). Vacío si needed = false." },
      },
    },
  },
} as const;

export interface AgentOutput {
  mode: "reply" | "no_reply";
  text: string;
  noReplyReason: string;
  cards: Array<{ productId: string; variantId: string }>;
  vertical: Vertical;
  intent: Intent;
  stage: { vertical: Vertical; key: string };
  products: string[];
  orderRefs: string[];
  handoff: { needed: boolean; reason: HandoffReason; summary: string };
}

export class OutputParseError extends Error {
  constructor(msg: string) {
    super(`agent output rejected: ${msg}`);
    this.name = "OutputParseError";
  }
}

const isStr = (v: unknown): v is string => typeof v === "string";
const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.filter(isStr).map((s) => s.trim()).filter(Boolean).slice(0, 20) : []);

/** Fail-closed parser: throws on anything unexpected. */
export function parseAgentOutput(raw: string): AgentOutput {
  let j: any;
  try {
    j = JSON.parse(raw);
  } catch {
    throw new OutputParseError("not JSON");
  }
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new OutputParseError("not an object");
  if (j.mode !== "reply" && j.mode !== "no_reply") throw new OutputParseError("bad mode");
  if (!isStr(j.text)) throw new OutputParseError("text missing");
  if (!VERTICALS.includes(j.vertical)) throw new OutputParseError("bad vertical");
  if (!(INTENTS as readonly string[]).includes(j.intent)) throw new OutputParseError("bad intent");
  if (!isStr(j.stage) || !STAGE_ENUM.includes(j.stage)) throw new OutputParseError("bad stage");
  const h = j.handoff;
  if (!h || typeof h.needed !== "boolean" || !(HANDOFF_REASONS as readonly string[]).includes(h.reason)) {
    throw new OutputParseError("bad handoff");
  }
  if (j.mode === "reply" && !j.text.trim()) throw new OutputParseError("empty reply");
  const [sv, sk] = (j.stage as string).split(".");
  const cards = Array.isArray(j.cards)
    ? j.cards.filter((c: any) => c && isStr(c.product_id) && isStr(c.variant_id)).slice(0, 3)
      .map((c: any) => ({ productId: c.product_id.trim(), variantId: c.variant_id.trim() }))
    : [];
  return {
    mode: j.mode,
    text: j.text.trim(),
    noReplyReason: isStr(j.no_reply_reason) ? j.no_reply_reason.trim() : "",
    cards,
    vertical: j.vertical,
    intent: j.intent,
    stage: { vertical: sv as Vertical, key: sk },
    products: strArr(j.products),
    orderRefs: strArr(j.order_refs).map((r) => r.toUpperCase().replace(/[\s#-]/g, "")),
    handoff: { needed: h.needed, reason: h.reason, summary: isStr(h.summary) ? truncateGraphemes(h.summary.trim(), 1200) : "" },
  };
}
