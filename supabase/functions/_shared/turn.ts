// One agent turn against the database: context → engine → one transactional save (motor_save_turn).
import { waPhoneE164 } from "./wa_identity.ts";
import { quotePrefix } from "./quote.ts";
import { HaikuAgentEngine } from "./agent/engine.ts";
import { CtxFxPort, DbCartPort, DbCatalogPort, DbCasheaPort, DbKbPort, kbAssetUrl, ShopifyWebOrdersPort, usableRate } from "./agent/ports_db.ts";
import type { AgentPorts, AgentProfile, HistoryItem, IdentityState, InboundItem, TurnInput, TurnResult } from "./agent/types.ts";
import type { Brand } from "./catalog.ts";
import { type OdooCommerce, odooFromEnv } from "./odoo.ts";
import { rpc, serviceClient } from "./supa.ts";
import type { Announcement } from "./agent/announcements.ts";
import { bsLabel } from "./agent/tools.ts";
import { hoursText } from "./agent/hours.ts";
import { imageSourceFor } from "./media.ts";
import { DispatchLabels } from "./dispatch_label.ts";
import { decideWaitTurn } from "./agent/wait_mode.ts";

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

const FAILED_STT = new Set(["unintelligible", "empty", "failed", "skipped", "no_stt_key", "no_channel_token", "missing", "pending"]);

export function voiceFailures(messages: any[], mediaByMsg: Map<string, any>): number {
  let n = 0;
  for (const m of [...messages].reverse()) {
    if (m.direction !== "in" || m.author_type !== "contact") continue;
    if (m.kind !== "audio") break;
    const st = mediaByMsg.get(m.id)?.stt_status ?? "missing";
    if (!FAILED_STT.has(st)) break;
    n++;
  }
  return n;
}

const POINTS_AT_IMAGE = /\b(est[ea]s?|es[ea]s?|la foto|la imagen|la captura|el de la foto|ese modelo|este modelo|ese reloj|este reloj|lo que te mand[eé])\b/i;

async function turnImages(messages: any[], fresh: any[], mediaByMsg: Map<string, any>) {
  const pick: Array<{ md: any; label: string }> = [];
  let n = 0;
  for (const m of fresh) {
    const md = mediaByMsg.get(m.id);
    if (m.kind === "image" && md?.storage_path) pick.push({ md, label: `imagen ${++n} del cliente (este mensaje)` });
  }
  if (!pick.length) {
    const text = fresh.map((m) => m.body ?? "").join(" ");
    const prev = [...messages].reverse().find((m) => !m.is_new && m.direction === "in" && m.kind === "image" && mediaByMsg.get(m.id)?.storage_path);
    if (prev && POINTS_AT_IMAGE.test(text) && Date.now() - Date.parse(prev.created_at) < 30 * 60_000) {
      pick.push({ md: mediaByMsg.get(prev.id), label: "imagen que el cliente envió antes" });
    }
  }
  const out: Array<{ source: any; label: string }> = [];
  for (const p of pick.slice(0, 4)) {
    const source = await imageSourceFor(p.md.storage_path, p.md.mime, p.md.bytes === null ? null : Number(p.md.bytes)).catch((e) => {
      console.error("image source:", e instanceof Error ? e.message : e);
      return null;
    });
    if (source) out.push({ source, label: p.label });
  }
  return out;
}

function messageText(m: any, md?: any): string {
  if (m.kind === "audio" && m.direction === "in") {
    return md?.stt_status === "done" && md?.transcript ? `[nota de voz] ${md.transcript}` : "[nota de voz no entendida]";
  }
  if (m.kind === "image" && m.direction === "in") return `[imagen${m.body ? `: ${m.body}` : ""}]`;
  if (m.kind === "image" && m.payload?.type === "dispatch_label") return `[foto de la guía de envío adjunta: ${m.body ?? ""}]`;
  if (m.kind === "product_card") {
    const p = m.payload ?? {};
    return `[ficha enviada: ${p.title ?? m.body ?? "producto"}${p.price_usd ? ` · ${p.price_usd} USD` : ""}]`;
  }
  if (m.kind === "event" && m.payload?.cart) return `[carrito] ${m.body ?? ""}`;
  if (m.kind !== "text" && !m.body) return `[${m.kind}]`;
  return (m.direction === "in" ? quotePrefix(m.payload) : "") + (m.body ?? "");
}

function normIdentity(raw: any): IdentityState {
  const lv = Number(raw?.level ?? 0);
  return {
    level: (lv === 2 ? 2 : lv === 1 ? 1 : 0),
    partnerIds: Array.isArray(raw?.partnerIds) ? raw.partnerIds.map(Number).filter(Number.isFinite) : [],
    verifiedRefs: Array.isArray(raw?.verifiedRefs) ? raw.verifiedRefs.map(String) : [],
    failedAttempts: Number(raw?.failedAttempts ?? 0) || 0,
    phoneChecked: !!raw?.phoneChecked,
    humanVerified: !!raw?.humanVerified,
    lookupMisses: Number(raw?.lookupMisses ?? 0) || 0,
    lookedUpRefs: Array.isArray(raw?.lookedUpRefs) ? raw.lookedUpRefs.map(String).slice(0, 20) : [],
  };
}

/**
 * conversations.identity_level = 2 above what the motor itself verified = an advisor verified the customer in the
 * admin. The flag is kept in the motor state so later turns keep it.
 */
export function withHumanVerification(id: IdentityState, convLevel: unknown, odooPartnerId: unknown): IdentityState {
  if (!id.humanVerified && Number(convLevel) >= 2 && id.level < 2) id.humanVerified = true;
  if (!id.humanVerified) return id;
  const pid = Number(odooPartnerId);
  return {
    ...id,
    level: 2,
    partnerIds: Number.isFinite(pid) && pid > 0 && !id.partnerIds.includes(pid) ? [...id.partnerIds, pid] : id.partnerIds,
  };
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

/** Novedades (0441) of the country for this brand or both: current and upcoming, plus the ones that ended or were
 *  turned off in the last 45 days (Nova says they no longer apply). A failure never blocks the turn. */
/** Orders tied to this customer (0453 by an advisor; 0455/0563 detected by their data): those of this conversation
 *  first, then those of the contact's other conversations of the last 30 days. Caso #6126 (11-dic): the order of a sale
 *  closed by an advisor two days earlier lived in another conversation and Nova asked the customer for the number again.
 *  Gabriel (11-dic): Nova uses the detected ones too, whatever matched. 'consulta' rows are not proof and stay out.
 *  A failure never blocks the turn. */
async function loadLinkedOrders(conversationId: string): Promise<string[]> {
  try {
    const db = serviceClient();
    const { data: conv } = await db.from("conversations").select("contact_id").eq("id", conversationId).maybeSingle();
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const { data: convs } = conv?.contact_id
      ? await db.from("conversations").select("id").eq("contact_id", conv.contact_id).gte("created_at", since).order("created_at", { ascending: false }).limit(30)
      : { data: [] };
    const ids = [...new Set([conversationId, ...(convs ?? []).map((c: any) => String(c.id))])];
    const { data, error } = await db.from("conversation_orders").select("ref,conversation_id,linked_at").in("conversation_id", ids).in("source", ["manual", "auto"]).order("linked_at", { ascending: false }).limit(20);
    if (error) throw error;
    const rows = (data ?? []).sort((a: any, b: any) => Number(b.conversation_id === conversationId) - Number(a.conversation_id === conversationId));
    return [...new Set(rows.map((r: any) => String(r.ref)))].slice(0, 5);
  } catch (e) {
    console.warn("órdenes asignadas no disponibles:", (e as Error).message);
    return [];
  }
}

async function loadAnnouncements(country: string, brand: string): Promise<Announcement[]> {
  try {
    const from = new Date(Date.now() - 45 * 86400000).toISOString().slice(0, 10);
    const until = new Date(Date.now() + 120 * 86400000).toISOString().slice(0, 10);
    const { data, error } = await serviceClient()
      .from("announcements")
      .select("kind,title,details,brand,starts_on,ends_on,active,updated_at")
      .eq("country", country)
      .lte("starts_on", until)
      .or(`ends_on.is.null,ends_on.gte.${from}`)
      .order("starts_on", { ascending: false })
      .limit(40);
    if (error) throw error;
    return (data ?? [])
      // turned off long ago: drop it even if its dates are recent
      .filter((r: any) => (!r.brand || r.brand === brand) && (r.active || r.updated_at >= `${from}T00:00:00`))
      .map((r: any) => ({ kind: r.kind, title: r.title, details: r.details, brand: r.brand, startsOn: r.starts_on, endsOn: r.ends_on, active: r.active }));
  } catch (e) {
    console.warn("novedades no disponibles:", (e as Error).message);
    return [];
  }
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

  // seen_until (0458): the last inbound this run reads; anything sent while the model thinks stays new for the next turn.
  const seenUntil = fresh.map((m) => String(m.created_at)).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) ?? null;
  const base = { conversation_id: conversationId, due_at: dueAt, odoo_connection_id: ctx.odoo_connection_id ?? null, seen_until: seenUntil };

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

  // Spend caps (0447): daily AI budget of the country and AI turns per conversation in 24 h. Past either, no model call:
  // the conversation goes to people. A failed check never blocks the turn (the caps guard against abuse, not routine).
  let cap: { flag: string; summary: string } | null = null;
  try {
    const b = await rpc<any>("motor_ai_budget", { p_conversation_id: conversationId });
    if (b?.over_budget) cap = { flag: "presupuesto_diario", summary: `Se alcanzó el presupuesto diario de la IA (US$ ${b.budget_usd}); la conversación pasa a una persona.` };
    else if (b?.over_conv_cap) cap = { flag: "limite_turnos", summary: `La IA ya respondió ${b.conv_turns_24h} veces en esta conversación en 24 h (límite ${b.conv_cap}); pasa a una persona.` };
  } catch (e) {
    console.warn("motor_ai_budget no disponible:", (e as Error).message);
  }
  if (cap) {
    const saved = await rpc<any>("motor_save_turn", {
      p: { ...base, run: { model: null, outcome: "silent", guard_flags: [cap.flag], cost_usd: 0 }, handoff: { reason: "otro", summary: cap.summary } },
    });
    return { conversationId, outcome: "silent", skipped: cap.flag, handoff: saved?.handoff, assignedTo: saved?.assigned_to };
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
      const status = md?.stt_status ?? "missing";
      return {
        kind: "audio",
        text: status === "done" ? (md?.transcript ?? undefined) : undefined,
        stt: { status, confidence: md?.stt_confidence === null || md?.stt_confidence === undefined ? undefined : Number(md.stt_confidence),
               durationMs: md?.duration_s ? Number(md.duration_s) * 1000 : undefined },
        at: m.created_at,
      };
    }
    if (m.kind === "event" && m.payload?.cart) return { kind: "cart", text: m.body ?? "", at: m.created_at };
    if (m.kind === "image") return { kind: "image", text: m.body ?? undefined, at: m.created_at };
    if (m.kind !== "text") return { kind: "other", text: m.body ?? m.kind, at: m.created_at };
    return { kind: "text", text: quotePrefix(m.payload) + (m.body ?? ""), at: m.created_at };
  });
  // Wait mode (0554): handed off / taken and the person has not written yet. Nova answers nothing here: no model call.
  // Out of hours she says once per closed period when the team attends; new case data becomes one private note.
  if (conv.handled_by === "human" && !conv.human_replied_at) {
    const hrs = hoursText(ctx.hours ?? null, new Date());
    const shadow = ctx.inbox?.ai_mode === "shadow";
    const decision = decideWaitTurn({
      inbound,
      humanHours: hrs?.schedule ?? null,
      humanAvailableNow: hrs ? hrs.openNow : null,
      humanNextOpen: hrs?.nextOpen ?? null,
      periodKey: ctx.hours?.next_open_local ?? null,
      noticedPeriods: messages.filter((m) => m.payload?.type === "ooh_notice").map((m) => String(m.payload.period ?? "")),
    });
    const saved = await rpc<any>("motor_save_turn", {
      p: {
        ...base,
        wait_mode: true,
        shadow,
        run: { model: null, outcome: decision.reply && !shadow ? "answered" : "silent", guard_flags: ["wait_mode"], cost_usd: 0 },
        replies: decision.reply && !shadow ? [{ kind: "text", body: decision.reply.text, payload: decision.reply.payload }] : [],
        note: decision.note ? { body: decision.note } : null,
      },
    });
    return { conversationId, outcome: saved?.outcome ?? "silent", skipped: "wait_mode", assignedTo: saved?.assigned_to ?? null };
  }

  // The satisfaction survey (0448) and outbound automatic templates (0618, e.g. "*Orden recibida* ... pedido Cashea 276039279")
  // are system messages: Nova sees both so a reply like "9" or "Hola quiero escoger colores" right after makes sense.
  const isCsat = (m: any) => m.author_type === "system" && m.direction === "out" && m.payload?.type === "csat";
  const isSystemTemplate = (m: any) => m.author_type === "system" && m.direction === "out" && m.kind === "template";
  const history: HistoryItem[] = messages.filter((m) => !m.is_new && (AUTHOR[m.author_type] || isCsat(m) || isSystemTemplate(m)))
    .map((m) => isCsat(m)
      ? { author: "agent" as const, text: `[encuesta de satisfacción automática] ${m.body ?? ""}`, at: m.created_at }
      : isSystemTemplate(m)
      ? { author: "agent" as const, text: `[aviso automático enviado al cliente] ${m.body ?? ""}`, at: m.created_at }
      : { author: AUTHOR[m.author_type], text: messageText(m, mediaByMsg.get(m.id)), at: m.created_at });

  // Images go to the model only in the turn where they arrive (cost), plus the last earlier one when the customer
  // points at it ("¿y ese cuánto cuesta?") within 30 minutes.
  const images = await turnImages(messages, fresh, mediaByMsg);
  // voice notes that could not be understood, in a row (current batch included): 2 → person (nota_de_voz_ininteligible)
  const voiceFailuresInRow = voiceFailures(messages, mediaByMsg);

  // service hours of people (business_hours, 0107); assignment keeps using each advisor's shifts
  const hours = hoursText(ctx.hours ?? null, new Date());
  const announcements = await loadAnnouncements(conv.country, conv.brand);
  const linkedOrders = await loadLinkedOrders(conversationId);

  const input: TurnInput = {
    conversationId,
    country: conv.country,
    brand: conv.brand as Brand,
    channel: conv.channel,
    now: new Date(),
    timezone: sw.timezone ?? "America/Caracas",
    contact: {
      name: ctx.contact?.name ?? null,
      channelPhoneE164: conv.channel === "whatsapp" ? waPhoneE164(ctx.wa_id) : null,
      memory: ctx.memory ?? null,
    },
    identity: withHumanVerification(normIdentity(ctx.state?.identity), conv.identity_level, ctx.contact?.odoo_partner_id),
    stage: { vertical: conv.vertical, key: conv.stage_key },
    history,
    inbound,
    humanHours: hours?.schedule ?? null,
    humanAvailableNow: hours ? hours.openNow : null,
    humanNextOpen: hours?.nextOpen ?? null,
    humanHolidays: hours?.holidays ?? [],
    cart: (Array.isArray(ctx.cart) ? ctx.cart : []).map((c: any) => ({
      title: c.product_title, variant_title: c.variant_title ?? null, qty: Number(c.qty),
      price_usd: c.price_usd === null ? null : Number(c.price_usd), variant_gid: c.variant_gid,
    })),
    forbiddenTokens: Array.isArray(ctx.forbidden_tokens) ? ctx.forbidden_tokens.map(String) : [],
    announcements,
    linkedOrders,
    recentCases: (Array.isArray(ctx.recent_cases) ? ctx.recent_cases : []).map((c: any) => ({
      number: Number(c.number), date: String(c.created_at ?? ""), intent: c.intent ?? null, vertical: c.vertical ?? null, status: c.status ?? null,
      advisorMessages: (Array.isArray(c.advisor_messages) ? c.advisor_messages : []).map((m: any) => ({ at: String(m.at ?? ""), text: String(m.text ?? "") })),
    })),
    images: images.map((i) => ({ source: i.source, label: i.label })),
    voiceFailuresInRow,
    // handed off, nobody answered yet: wait mode above returns first (0554); kept for the engine's own guards
    waitingForHuman: conv.handled_by === "human" && !conv.human_replied_at,
    // shipping-label photos already sent in the last 6 h (0452): not attached again
    sentLabels: messages
      .filter((m) => m.payload?.type === "dispatch_label" && Date.now() - new Date(m.created_at).getTime() < 6 * 3600_000)
      .map((m) => Number(m.payload.dispatch_id)).filter((n) => Number.isFinite(n)),
  };

  const commerce = commerceFor(conv.country);
  const labels = commerce ? new DispatchLabels(commerce, conv.country) : null;
  const ports: AgentPorts = {
    catalog: new DbCatalogPort(conv.country, conv.brand),
    commerce,
    ...(labels ? { labels } : {}),
    kb: new DbKbPort(),
    fx: new CtxFxPort(usableRate(ctx.fx)),
    cart: new DbCartPort(conversationId, conv.country, conv.brand),
    webOrders: new ShopifyWebOrdersPort(conv.country, conv.brand),
    cashea: new DbCasheaPort(conv.country, conv.brand),
  };

  engine ??= new HaikuAgentEngine({ apiKey: Deno.env.get("ANTHROPIC_API_KEY") });
  const r: TurnResult = await engine.runTurn(input, ports, profile);

  const replies: Array<{ kind: string; body: string | null; payload?: unknown }> = [];
  if (r.reply) {
    const co = r.reply.cartCheckout;
    replies.push(co
      ? { kind: "text", body: r.reply.text, payload: { cart_checkout: { url: co.url, items: co.items, subtotal_usd: co.subtotal_usd, bs_label: co.bs_label, unavailable: co.unavailable, payment_note: co.payment_note, stage: co.stage ?? "checkout" } } }
      : { kind: "text", body: r.reply.text });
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
          variant_gid: c.variantGid,
          legacy_id: Number(c.variantId),
        },
      });
    }
    // photo of the shipping guide, right after the text that gives it (0452); shadow mode only suggests text
    for (const l of (labels && ctx.inbox?.ai_mode !== "shadow" ? r.reply.labels ?? [] : [])) {
      const copy = await labels!.copyForConversation({ id: l.dispatchId, labelAtUtc: l.labelAtUtc }, conversationId).catch((e) => {
        console.error("label copy:", e instanceof Error ? e.message : e);
        return null;
      });
      if (!copy) continue;
      replies.push({
        kind: "image",
        body: `Guía de envío${l.agency ? ` ${l.agency}` : ""}${l.tracking ? ` · ${l.tracking}` : ""}`,
        payload: { type: "dispatch_label", dispatch_id: l.dispatchId, storage_path: copy.path, media: { mime: copy.mime, bytes: copy.bytes } },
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
      handoff: r.handoff && images.length
        ? { ...r.handoff, summary: `${r.handoff.summary}\nFotos del cliente en la conversación: ${images.map((i) => i.label).join("; ")}.`.slice(0, 1500) }
        : r.handoff,
      wholesale: r.wholesale ?? false,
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
