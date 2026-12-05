// One agent turn against the database: context → engine → one transactional save (motor_save_turn).
import { HaikuAgentEngine } from "./agent/engine.ts";
import { CtxFxPort, DbCatalogPort, DbKbPort, kbAssetUrl } from "./agent/ports_db.ts";
import type { AgentPorts, AgentProfile, HistoryItem, IdentityState, InboundItem, TurnInput, TurnResult } from "./agent/types.ts";
import type { Brand } from "./catalog.ts";
import { type OdooCommerce, odooFromEnv } from "./odoo.ts";
import { rpc } from "./supa.ts";
import { bsLabel } from "./agent/tools.ts";

let engine: HaikuAgentEngine | null = null;
let odoo: OdooCommerce | null | undefined;

function commerceFor(country: string): OdooCommerce | null {
  if (country !== "VE") return null; // only Venezuela has Odoo connected
  if (odoo === undefined) {
    try {
      odoo = odooFromEnv();
    } catch {
      odoo = null;
    }
  }
  return odoo;
}

const AUTHOR: Record<string, HistoryItem["author"]> = { contact: "customer", ai: "agent", user: "human" };

function messageText(m: any): string {
  if (m.kind === "product_card") {
    const p = m.payload ?? {};
    return `[ficha enviada: ${p.title ?? m.body ?? "producto"}${p.price_usd ? ` · ${p.price_usd} USD` : ""}]`;
  }
  if (m.kind !== "text" && !m.body) return `[${m.kind}]`;
  return m.body ?? "";
}

function normIdentity(raw: any): IdentityState {
  const lv = Number(raw?.level ?? 0);
  return {
    level: (lv === 2 ? 2 : lv === 1 ? 1 : 0),
    partnerIds: Array.isArray(raw?.partnerIds) ? raw.partnerIds.map(Number).filter(Number.isFinite) : [],
    verifiedRefs: Array.isArray(raw?.verifiedRefs) ? raw.verifiedRefs.map(String) : [],
    failedAttempts: Number(raw?.failedAttempts ?? 0) || 0,
    phoneChecked: !!raw?.phoneChecked,
  };
}

/**
 * Rate for the Bs reference (Gabriel: Bs = USD × official BCV rate; docs/FX.md).
 * motor_context.fx = motor_fx_rate(country) = current_fx_rate (highest valid_on <= today in the country's zone),
 * or `next` when settings.fx_use_next_when_published is true. A stale rate (more than 4 days old, the FX
 * team's "desactualizada" threshold) gives no Bs amount: the agent quotes USD only.
 */
export const FX_MAX_DAYS_OLD = 4;
export function usableRate(fx: any): { rate: number; valid_on: string; source: string } | null {
  if (!fx?.rate || !fx?.valid_on) return null;
  if (Number(fx.days_old ?? 0) > FX_MAX_DAYS_OLD) return null;
  return { rate: Number(fx.rate), valid_on: String(fx.valid_on).slice(0, 10), source: fx.source ?? "bcv" };
}

export interface TurnSummary {
  conversationId: string;
  outcome: string;
  latencyMs?: number;
  costUsd?: number;
  handoff?: boolean;
  assignedTo?: string | null;
  skipped?: string;
  error?: string;
}

export async function runConversationTurn(conversationId: string, dueAt: string | null): Promise<TurnSummary> {
  const ctx = await rpc<any>("motor_context", { p_conversation_id: conversationId });
  if (!ctx) {
    await rpc("motor_release", { p_conversation_id: conversationId, p_reason: null });
    return { conversationId, outcome: "skipped", skipped: "not_found" };
  }
  const conv = ctx.conversation;
  const messages: any[] = ctx.messages ?? [];
  const fresh = messages.filter((m) => m.is_new);
  if (!fresh.length) {
    await rpc("motor_release", { p_conversation_id: conversationId, p_reason: null });
    return { conversationId, outcome: "skipped", skipped: "no_new_messages" };
  }

  const base = { conversation_id: conversationId, due_at: dueAt, odoo_connection_id: ctx.odoo_connection_id ?? null };

  // Kill switches: global, country, inbox. The conversation goes to people instead.
  const sw = ctx.switches ?? {};
  if (sw.global === false || sw.country === false || ctx.inbox?.ai_mode === "off") {
    const why = sw.global === false ? "global" : sw.country === false ? "país" : "bandeja";
    const saved = await rpc<any>("motor_save_turn", {
      p: {
        ...base,
        run: { model: null, outcome: "silent", guard_flags: [`kill_switch:${why}`], cost_usd: 0 },
        handoff: { reason: "otro", summary: `La IA está apagada (${why}); la conversación pasa a una persona.` },
      },
    });
    return { conversationId, outcome: "silent", skipped: `kill_switch:${why}`, handoff: saved?.handoff, assignedTo: saved?.assigned_to };
  }

  const profileRow = ctx.profile ?? {};
  const settings = profileRow.settings ?? {};
  const profile: AgentProfile = {
    version: profileRow.version ?? 0,
    model: profileRow.model ?? "claude-haiku-5-5",
    effort: (["low", "medium", "high"].includes(settings.effort) ? settings.effort : "low"),
    kbDigest: settings.kb_digest ?? "",
    learnedRules: Array.isArray(settings.learned_rules) ? settings.learned_rules.map(String) : [],
    extraInstructions: profileRow.system_prompt ?? "",
    personaName: settings.persona_name ?? "Nova",
  };

  const mediaByMsg = new Map<string, any>((ctx.media ?? []).map((m: any) => [m.message_id, m]));
  const inbound: InboundItem[] = fresh.map((m) => {
    if (m.kind === "audio") {
      const md = mediaByMsg.get(m.id);
      return { kind: "audio", text: md?.transcript ?? undefined, stt: { status: md?.transcript ? "done" : (md?.stt_status ?? "missing") }, at: m.created_at };
    }
    if (m.kind === "image") return { kind: "image", text: m.body ?? undefined, at: m.created_at };
    if (m.kind !== "text") return { kind: "other", text: m.body ?? m.kind, at: m.created_at };
    return { kind: "text", text: m.body ?? "", at: m.created_at };
  });
  const history: HistoryItem[] = messages.filter((m) => !m.is_new && AUTHOR[m.author_type])
    .map((m) => ({ author: AUTHOR[m.author_type], text: messageText(m), at: m.created_at }));

  const input: TurnInput = {
    conversationId,
    country: conv.country,
    brand: conv.brand as Brand,
    channel: conv.channel,
    now: new Date(),
    timezone: sw.timezone ?? "America/Caracas",
    contact: {
      name: ctx.contact?.name ?? null,
      channelPhoneE164: conv.channel === "whatsapp" && ctx.wa_id ? `+${String(ctx.wa_id).replace(/\D/g, "")}` : null,
      memory: ctx.memory ?? null,
    },
    identity: normIdentity(ctx.state?.identity),
    stage: { vertical: conv.vertical, key: conv.stage_key },
    history,
    inbound,
    humanHours: settings.human_hours ?? null,
    humanAvailableNow: null,
    forbiddenTokens: Array.isArray(ctx.forbidden_tokens) ? ctx.forbidden_tokens.map(String) : [],
  };

  const ports: AgentPorts = {
    catalog: new DbCatalogPort(conv.country, conv.brand),
    commerce: commerceFor(conv.country),
    kb: new DbKbPort(),
    fx: new CtxFxPort(usableRate(ctx.fx)),
  };

  engine ??= new HaikuAgentEngine({ apiKey: Deno.env.get("ANTHROPIC_API_KEY") });
  const r: TurnResult = await engine.runTurn(input, ports, profile);

  const replies: Array<{ kind: string; body: string | null; payload?: unknown }> = [];
  if (r.reply) {
    replies.push({ kind: "text", body: r.reply.text });
    for (const c of r.reply.cards) {
      replies.push({
        kind: "product_card",
        body: c.name,
        payload: {
          title: c.name,
          subtitle: c.specs.slice(0, 2).join(" · ") || null,
          image_url: c.imageUrl,
          image_needs_flatten: c.imageNeedsFlatten,
          price_usd: c.priceUsd,
          compare_at_usd: c.compareAtUsd,
          bs_ref: c.bsRef,
          bs_label: c.bsRef ? bsLabel(c.bsRef.amount, c.bsRef.validOn) : null,
          url: c.url,
          color: c.colorEs,
          available: true,
          low_stock: c.availability === "pocas_unidades",
          specs: c.specs,
          product_id: c.productId,
          variant_id: c.variantId,
        },
      });
    }
    for (const a of r.reply.assets) {
      const signed = await kbAssetUrl(a.id).catch(() => null);
      if (!signed) continue;
      replies.push({
        kind: a.kind === "pdf" ? "document" : a.kind,
        body: signed.caption ?? a.title,
        payload: { url: signed.url, title: signed.title, caption: signed.caption, kb_asset_id: a.id },
      });
    }
  }

  const saved = await rpc<any>("motor_save_turn", {
    p: {
      ...base,
      shadow: ctx.inbox?.ai_mode === "shadow",
      run: {
        model: r.model,
        profile_version: profile.version,
        vertical: r.vertical,
        intent: r.intent,
        stage_key: r.stage?.key ?? null,
        tokens_in: r.usage.inputTokens,
        tokens_cache_read: r.usage.cacheReadTokens,
        tokens_cache_write: r.usage.cacheWrite5mTokens + r.usage.cacheWrite1hTokens,
        tokens_out: r.usage.outputTokens,
        cost_usd: r.costUsd,
        latency_ms: r.latencyMs,
        tools: r.toolCalls.map((t) => t.tool),
        outcome: r.outcome,
        guard_flags: r.guardFlags,
        error: r.error ?? null,
      },
      tool_calls: r.toolCalls.map((t) => ({ tool: t.tool, args: t.args, ok: t.ok, latency_ms: t.latencyMs, summary: t.summary })),
      order_lookups: r.toolCalls.filter((t) => t.orderLookup).map((t) => ({
        query: t.orderLookup!.query,
        identity_level: t.orderLookup!.identityLevel,
        found: t.orderLookup!.found,
      })),
      replies,
      handoff: r.handoff,
      identity: r.identity,
      vertical: r.outcome === "error" ? null : r.vertical,
      intent: r.outcome === "error" ? null : r.intent,
      products: r.products,
      order_refs: r.orderRefs,
      stage: r.stage,
    },
  });
  return {
    conversationId,
    outcome: saved?.outcome ?? r.outcome,
    latencyMs: r.latencyMs,
    costUsd: r.costUsd,
    handoff: saved?.handoff,
    assignedTo: saved?.assigned_to ?? null,
    error: r.error,
  };
}
