// Turn engine on Claude Haiku 5.5 (Messages API, manual tool loop).
//
// One turn = one fresh request chain: [system (cached prefix)] + one user message with context, history and
// the new messages. The tool loop runs at most MAX_TOOL_ROUNDS rounds (parallel tool calls inside a round);
// the last call forbids tools so the model must answer. The final answer is structured JSON
// (output_config.format), parsed fail-closed, then checked by deterministic verifiers. One rewrite is
// allowed (a mid-conversation system message with the problems found); if it still fails, the customer
// gets a safe holding message and the conversation goes to a person.
//
// Haiku 5.5 notes: thinking is adaptive (on by default) with effort set in output_config; no temperature,
// no prefill, no budget_tokens; refusals have no server-side fallback (we hand off); assistant content is
// passed back unchanged (thinking blocks included); forced tool_choice is avoided because it skips thinking.

import { allowedPromoCodes, announcementEvidence } from "./announcements.ts";
import Anthropic from "npm:@anthropic-ai/sdk@1.17.0";
import { type AgentOutput, OUTPUT_SCHEMA, OutputParseError, parseAgentOutput } from "./output.ts";
import { addUsage, callCostUsd, emptyUsage } from "./pricing.ts";
import { asksForPerson, declaresWholesale, buildSystem, buildUserMessage, customerAsked, customerTextForVerify, priorTeamTextForVerify, inboundText, isGreetingOnly, earbudsCleaningDue, earbudsImageModel, mentionsWarrantyClaim, mentionsHandoff, polishReply, SYSTEM_BASE_TEXT } from "./prompt.ts";
import { asksCompanyData, claimsCompanyRole, COMPANY_DATA_DECLINE } from "./guard.ts";
import { OFFICE_PICKUP_MARK, OFFICE_PICKUP_MESSAGES, pickLabels, TOOL_DEFINITIONS, ToolExecutor, TurnState } from "./tools.ts";
import type { AgentEngine, AgentPorts, AgentProfile, CartCheckout, CartPort, HandoffReason, TurnInput, TurnResult, UsageTotals } from "./types.ts";
import { SALES_INTEREST_MOTIVE } from "./types.ts";
import { PICKUP_FLAGS, stripPickup } from "./pickup.ts";
import { stripTeamMentions, verifyReply } from "./verify.ts";
import { STORES } from "../shopify.ts";
import { truncateGraphemes } from "../text.ts";

export const MAX_TOOL_ROUNDS = 4;
/** Handoff reasons that always reach a person, even if the model's final output forgets to say so. */
const MUST_HANDOFF = new Set<string>(["pide_persona", "enojo_reclamo", "garantia_reclamo", "pago_no_reflejado", "cambio_o_cancelacion", "identidad_no_verificada", "nota_de_voz_ininteligible", "pago_asistido"]);
const MAX_TOKENS = 4000;

/** Tools that change identity run first and one at a time; the rest of the round runs in parallel. */
const SEQUENTIAL_TOOLS = new Set(["odoo_identify", "request_identity"]);

export const SAFE_FALLBACK_TEXT =
  "Déjame confirmar ese dato con una persona del equipo; te escribirá por aquí en cuanto esté disponible.";
/** Same, when a person was already notified and has not written yet (Gabriel, 6-dic: say the advisor is on it). */
export const SAFE_FALLBACK_WAITING_TEXT =
  "Ese dato te lo confirma el asesor, que ya fue avisado y te escribirá por aquí en cuanto esté disponible. Mientras tanto, si tienes otra pregunta, aquí estoy.";

export interface HaikuEngineOptions {
  client?: Anthropic;
  apiKey?: string;
  timeoutMs?: number;
  /** Called with every request body (tests / payload diffing). Never log it in production: it has PII. */
  onRequest?: (body: Record<string, unknown>) => void;
}

interface LoopResult {
  text: string | null;
  stopReason: string;
}

/** Appends a mid-conversation system message (it must follow a user turn; consecutive ones are merged). */
function withSystem(msgs: any[], text: string): any[] {
  const last = msgs.at(-1);
  if (last?.role === "system") return [...msgs.slice(0, -1), { role: "system", content: `${last.content}

${text}` }];
  return [...msgs, { role: "system", content: text }];
}

/**
 * products[] of the structured output may only name catalog products seen this turn (or already in the cart);
 * anything else ("Cashea", "Pago Móvil") is dropped (seen in production, 5-dic).
 */
export function catalogProductsOnly(products: string[], state: TurnState, input: TurnInput): string[] {
  const fold = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  const known = [
    ...[...state.products.values()].map((i) => fold(i.title)),
    ...(input.cart ?? []).map((c) => fold(c.title)),
    // cards sent earlier in the conversation ("[ficha enviada: AURA Pro 2 · negro · 173 USD]")
    ...input.history.map((h) => /^\[ficha enviada: ([^·\]]+)/.exec(h.text)?.[1] ?? "").map(fold),
  ].filter(Boolean);
  const out: string[] = [];
  for (const p of products ?? []) {
    const f = fold(String(p));
    if (f.length < 3) continue;
    if (known.some((k) => k === f || k.includes(f) || f.includes(k)) && !out.includes(p)) out.push(p);
  }
  return out.slice(0, 10);
}

export class HaikuAgentEngine implements AgentEngine {
  private client: Anthropic;

  constructor(private opts: HaikuEngineOptions = {}) {
    this.client = opts.client ??
      new Anthropic({ apiKey: opts.apiKey, timeout: opts.timeoutMs ?? 45_000, maxRetries: 2 });
  }

  async runTurn(input: TurnInput, ports: AgentPorts, profile: AgentProfile): Promise<TurnResult> {
    const t0 = performance.now();
    const state = new TurnState(input.identity);
    const exec = new ToolExecutor(input, ports, state);
    // service hours come from the database context: the agent may cite them (verifiers read evidence)
    if (input.humanHours) {
      state.evidence.push(JSON.stringify({ horario_atencion: input.humanHours, proxima_atencion: input.humanNextOpen ?? null }));
    }
    // Novedades (0441): their dates, amounts and published codes may be cited
    const novedades = announcementEvidence(input.announcements, input.brand, input.now, input.timezone);
    if (novedades) state.evidence.push(novedades);
    // the current cart (from the database) may be cited too
    if (input.cart?.length) state.evidence.push(JSON.stringify({ carrito: input.cart }));
    const system = buildSystem(input, profile);
    // Images first, each with its label, then the turn text (images before text work best).
    const userText = buildUserMessage(input);
    const messages: any[] = [{
      role: "user",
      content: input.images?.length
        ? [
          ...input.images.flatMap((im) => [{ type: "text", text: `[${im.label}]` }, { type: "image", source: im.source }]),
          { type: "text", text: userText },
        ]
        : userText,
    }];
    let usage: UsageTotals = emptyUsage();
    let costUsd = 0;
    let modelCalls = 0;
    const guardFlags: string[] = [];

    const call = async (msgs: any[], allowTools: boolean, effort: AgentProfile["effort"] = profile.effort) => {
      const body: Record<string, unknown> = {
        model: profile.model,
        max_tokens: MAX_TOKENS,
        system,
        tools: TOOL_DEFINITIONS,
        tool_choice: allowTools ? { type: "auto" } : { type: "none" },
        messages: msgs,
        thinking: { type: "adaptive" },
        output_config: { effort, format: { type: "json_schema", schema: OUTPUT_SCHEMA } },
        cache_control: { type: "ephemeral" }, // automatic breakpoint on the growing tail (tool loop)
        metadata: { user_id: input.conversationId },
      };
      this.opts.onRequest?.(body);
      const resp: any = await this.client.messages.create(body as any);
      modelCalls++;
      usage = addUsage(usage, resp.usage);
      costUsd += callCostUsd(profile.model, resp.usage);
      return resp;
    };

    /** Runs the tool loop on `msgs` (mutated) and returns the final text block. */
    const loop = async (msgs: any[], rounds: number, effort?: AgentProfile["effort"]): Promise<LoopResult> => {
      for (let round = 0; ; round++) {
        const resp = await call(msgs, round < rounds, effort);
        if (resp.stop_reason === "tool_use" && round < rounds) {
          msgs.push({ role: "assistant", content: resp.content });
          const uses = resp.content.filter((b: any) => b.type === "tool_use");
          const results = new Map<string, { content: string; isError: boolean }>();
          for (const u of uses.filter((u: any) => SEQUENTIAL_TOOLS.has(u.name))) results.set(u.id, await exec.run(u.name, u.input));
          await Promise.all(
            uses.filter((u: any) => !SEQUENTIAL_TOOLS.has(u.name)).map(async (u: any) => results.set(u.id, await exec.run(u.name, u.input))),
          );
          msgs.push({
            role: "user",
            content: uses.map((u: any) => ({
              type: "tool_result",
              tool_use_id: u.id,
              content: results.get(u.id)!.content,
              ...(results.get(u.id)!.isError ? { is_error: true } : {}),
            })),
          });
          continue;
        }
        const text = resp.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
        return { text: resp.stop_reason === "end_turn" ? text : null, stopReason: resp.stop_reason };
      }
    };

    const base = (): Omit<TurnResult, "outcome" | "reply" | "vertical" | "intent" | "stage" | "products" | "orderRefs" | "handoff"> => ({
      identity: state.identity,
      guardFlags: [...guardFlags, ...new Set(state.guardNotes)],
      toolCalls: state.logs,
      usage,
      costUsd: Math.round(costUsd * 1e6) / 1e6,
      latencyMs: Math.round(performance.now() - t0),
      modelCalls,
      model: profile.model,
    });

    const holding = (reason: HandoffReason, summary: string, outcome: TurnResult["outcome"], stopReason?: string, error?: string): TurnResult => ({
      ...base(),
      outcome,
      reply: { text: input.waitingForHuman ? SAFE_FALLBACK_WAITING_TEXT : SAFE_FALLBACK_TEXT, cards: [], assets: [] },
      vertical: input.stage?.vertical ?? "info",
      intent: "otro",
      stage: null,
      products: [],
      orderRefs: [],
      handoff: { reason, summary },
      stopReason,
      error,
    });

    const lastCustomer = truncateGraphemes(input.inbound.map((m) => m.text ?? `[${m.kind}]`).join(" / "), 400);

    let output: AgentOutput;
    // Earbuds: the cleaning of the charging contacts goes first, once (Gabriel, 26-dic).
    const warrantyClaim = mentionsWarrantyClaim(inboundText(input)) && !earbudsCleaningDue(input);
    // Vigilante (guard.ts): company data asked / company role claimed are logged on the run (ai_runs.guard_flags).
    const companyDataAsked = asksCompanyData(inboundText(input));
    if (companyDataAsked) guardFlags.push("vigilante:company_data_asked");
    if (claimsCompanyRole(inboundText(input))) guardFlags.push("vigilante:role_claim");
    let stopReason = "";
    try {
      let r = await loop(messages, MAX_TOOL_ROUNDS);
      stopReason = r.stopReason;
      if (r.stopReason === "refusal") {
        return holding("refusal", `El modelo se negó a responder. Último mensaje: ${lastCustomer}`, "handoff", r.stopReason);
      }
      // A reply must answer: empty text, or only a greeting when the customer asked something, is invalid.
      const asked = customerAsked(input);
      const parse = (res: LoopResult): AgentOutput => {
        if (res.text === null) throw new OutputParseError(`stop_reason ${res.stopReason}`);
        const o = parseAgentOutput(res.text);
        if (o.mode === "reply" && asked && isGreetingOnly(o.text)) throw new OutputParseError("greeting only");
        return o;
      };
      try {
        output = parse(r);
      } catch (e) {
        if (!(e instanceof OutputParseError) || r.stopReason === "max_tokens") throw e;
        // Seen on Haiku at low effort: it skips thinking, jumps to the JSON and leaves `text` empty (or just a
        // greeting) instead of calling a tool first. First nudge: tools allowed. Second nudge (seen in production,
        // 5-dic): quote the customer's message, name the tools and raise the effort one step.
        guardFlags.push("retry:empty_or_invalid_output");
        let retry = withSystem(messages,
            "Tu respuesta final llegó vacía o inválida. Si necesitas datos (catálogo, pedido, base de conocimiento), llama ahora a la herramienta adecuada; " +
            "después devuelve el JSON completo con el texto para el cliente en `text`.");
        r = await loop(retry, 2);
        stopReason = r.stopReason;
        if (r.stopReason === "refusal") {
          return holding("refusal", `El modelo se negó a responder. Último mensaje: ${lastCustomer}`, "handoff", r.stopReason);
        }
        try {
          output = parse(r);
        } catch (e2) {
          if (!(e2 instanceof OutputParseError) || r.stopReason === "max_tokens") throw e2;
          guardFlags.push("retry2:empty_or_invalid_output");
          retry = withSystem(messages,
              `Tu respuesta final volvió a llegar vacía o sin contenido. El cliente escribió: «${lastCustomer}». ` +
              "Respóndele eso ahora en `text` (no lo dejes vacío ni respondas solo con un saludo). " +
              "Para productos, precios o disponibilidad usa catalog_search; para métodos de pago, envíos, garantía o políticas usa kb_search; " +
              "si de verdad no hay dato, dilo en una frase y ofrece la alternativa más útil.");
          r = await loop(retry, 2, profile.effort === "low" ? "medium" : profile.effort);
          stopReason = r.stopReason;
          if (r.stopReason === "refusal") {
            return holding("refusal", `El modelo se negó a responder. Último mensaje: ${lastCustomer}`, "handoff", r.stopReason);
          }
          output = parse(r);
        }
        messages.splice(0, messages.length, ...retry); // later rewrites build on this branch
      }

      // Deterministic verification, one rewrite.
      const verifyCtx = {
        channel: input.channel,
        evidence: state.evidence,
        customerText: customerTextForVerify(input),
        priorTeamText: priorTeamTextForVerify(input),
        now: input.now,
        timezone: input.timezone,
        forbiddenTokens: input.forbiddenTokens,
        allowedCodes: allowedPromoCodes(input.announcements, input.brand, input.now, input.timezone),
        companyDataAsked,
        systemText: SYSTEM_BASE_TEXT(),
        // store home + links in the full text of KB sections read this turn (the tool result only carries 900 characters)
        get allowedLinks() {
          const kb = [...state.kbHits.values()].flatMap((h) => [...h.body.matchAll(/https?:\/\/[^\s)>\]"'*]+/gi)].map((m) => m[0].replace(/[.,;:!?]+$/, "")));
          return [STORES[`${input.country}:${input.brand}`]?.publicUrl, ...kb].filter(Boolean) as string[];
        },
        get toolsUsed() {
          return state.logs.length;
        },
        get catalogSearched() {
          return state.logs.some((l) => l.tool === "catalog_search");
        },
        get handoffActive() {
          return state.handoff !== null || output?.handoff?.needed === true || warrantyClaim || input.waitingForHuman === true;
        },
      };
      let check = output.mode === "reply" ? verifyReply(output.text, verifyCtx) : { ok: true, flags: [], details: [] };
      if (!check.ok) {
        guardFlags.push(...check.flags.map((f) => `rewrite:${f}`));
        const retry = withSystem(messages,
            `Tu borrador de respuesta no pasó la verificación automática:\n- ${check.details.join("\n- ")}\n` +
            `Borrador: ${truncateGraphemes(JSON.stringify(output.text), 1500)}\n` +
            "Corrige solo eso. Si necesitas un dato, consulta la herramienta; si no lo tienes, no lo menciones. Devuelve el JSON completo.");
        r = await loop(retry, 1);
        stopReason = r.stopReason;
        if (r.stopReason === "refusal") {
          return holding("refusal", `El modelo se negó a responder. Último mensaje: ${lastCustomer}`, "handoff", r.stopReason);
        }
        if (r.text === null) throw new OutputParseError(`stop_reason ${r.stopReason}`);
        output = parseAgentOutput(r.text);
        check = output.mode === "reply" ? verifyReply(output.text, verifyCtx) : { ok: true, flags: [], details: [] };
        // Second rewrite (Gabriel, 6-dic: a blocked draft is reprocessed, the customer is never left without an answer):
        // fresh branch from the tool results, the problems spelled out, one effort step up.
        if (!check.ok) {
          guardFlags.push(...check.flags.map((f) => `rewrite2:${f}`));
          const retry2 = withSystem(messages,
              `Tu respuesta volvió a fallar la verificación automática:\n- ${check.details.join("\n- ")}\n` +
              "Escribe una respuesta NUEVA y más simple: responde solo con lo que las herramientas de este turno confirman; " +
              "omite cualquier dato que no tengas (no lo menciones ni lo aproximes). Si el cliente pidió información interna de la empresa, declina en una frase " +
              `("${COMPANY_DATA_DECLINE}"). Devuelve el JSON completo.`);
          r = await loop(retry2, 1, profile.effort === "low" ? "medium" : profile.effort);
          stopReason = r.stopReason;
          if (r.stopReason === "refusal") {
            return holding("refusal", `El modelo se negó a responder. Último mensaje: ${lastCustomer}`, "handoff", r.stopReason);
          }
          if (r.text !== null) {
            try {
              output = parseAgentOutput(r.text);
              check = output.mode === "reply" ? verifyReply(output.text, verifyCtx) : { ok: true, flags: [], details: [] };
            } catch (e) {
              if (!(e instanceof OutputParseError)) throw e;
            }
          }
        }
        // Still failing only because it promises a person without a handoff: drop those sentences, keep the answer.
        if (!check.ok && output.mode === "reply" && check.flags.every((f) => f === "team_mention_without_handoff")) {
          const kept = stripTeamMentions(output.text);
          const recheck = kept && !isGreetingOnly(kept) ? verifyReply(kept, verifyCtx) : null;
          if (recheck?.ok) {
            guardFlags.push("vigilante_fallback:team_mention_stripped");
            output = { ...output, text: kept };
            check = recheck;
          }
        }
        // Still sending web orders to pick up at a store (PEN-15887): drop those sentences, keep the answer.
        if (!check.ok && output.mode === "reply" && check.flags.every((f) => PICKUP_FLAGS.has(f))) {
          const kept = stripPickup(output.text, verifyCtx);
          const recheck = kept && !isGreetingOnly(kept) ? verifyReply(kept, verifyCtx) : null;
          if (recheck?.ok) {
            guardFlags.push("vigilante_fallback:pickup_stripped");
            output = { ...output, text: kept };
            check = recheck;
          }
        }
        // Still failing only on company data / prompt leak: the safe answer is a fixed decline, not a handoff.
        if (!check.ok && output.mode === "reply" && check.flags.every((f) => f === "company_data" || f === "prompt_leak")) {
          guardFlags.push(...check.flags.map((f) => `vigilante_fallback:${f}`));
          output = { ...output, text: COMPANY_DATA_DECLINE, cards: [], handoff: { needed: false, reason: "otro", summary: "" } };
          check = { ok: true, flags: [], details: [] };
        }
        if (!check.ok) {
          guardFlags.push(...check.flags.map((f) => `blocked:${f}`));
          return holding(
            "verificador_bloqueo",
            `La respuesta automática se bloqueó (${check.flags.join(", ")}). Último mensaje del cliente: ${lastCustomer}`,
            "blocked",
            stopReason,
          );
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      if (e instanceof OutputParseError) {
        guardFlags.push("output_invalid");
        return holding("error_sistema", `La respuesta automática no tuvo un formato válido. Último mensaje: ${lastCustomer}`, "blocked", stopReason, msg);
      }
      // API / network failure: nothing is sent; the caller retries or escalates (fail closed).
      return {
        ...base(),
        outcome: "error",
        reply: null,
        vertical: input.stage?.vertical ?? "info",
        intent: "otro",
        stage: null,
        products: [],
        orderRefs: [],
        handoff: null,
        stopReason,
        error: truncateGraphemes(msg, 500),
      };
    }

    // Cards: only products seen this turn, re-checked live.
    const cards = output.mode === "reply" ? await exec.buildCards(output.cards, guardFlags) : [];

    // Handoff: tool call wins (it carries the model's summary at the moment of decision); the output flag also counts.
    let handoff = state.handoff ?? (output.handoff.needed ? { reason: output.handoff.reason, summary: output.handoff.summary } : null);
    // A handoff tool call the model itself contradicts (needed = false and the customer is not told) is a stray call
    // (seen 5-dic: "No se usa. Solo se consulta catálogo."). Kept only for reasons that must reach a person.
    if (state.handoff && !output.handoff.needed && output.mode === "reply" && !mentionsHandoff(output.text) &&
        !MUST_HANDOFF.has(state.handoff.reason)) {
      guardFlags.push(`ignored_stray_handoff:${state.handoff.reason}`);
      state.handoff = null;
      handoff = null;
    }
    if (!handoff && state.identity.failedAttempts >= 2 && state.identity.failedAttempts > input.identity.failedAttempts) {
      handoff = { reason: "identidad_no_verificada", summary: `Verificación de identidad fallida ${state.identity.failedAttempts} veces.` };
      guardFlags.push("forced_handoff_identity");
    }

    let voiceForced = false;
    // Second voice note in a row that could not be understood: a person takes over (Gabriel, 5-dic).
    if (!handoff && output.mode === "reply" && (input.voiceFailuresInRow ?? 0) >= 2) {
      handoff = { reason: "nota_de_voz_ininteligible", summary: `El cliente envió ${input.voiceFailuresInRow} notas de voz seguidas que no se pudieron entender.` };
      guardFlags.push("forced_handoff_voice");
      voiceForced = true;
    }

    // Warranty claims always go to a person (Gabriel): enforce it if the model did not hand off.
    let replyText = output.mode === "reply" ? output.text : "";
    let vertical = output.vertical;
    // Order handoffs land in the "Pedidos y postventa" queue (motor_save_turn picks the queue by vertical).
    if (handoff && ["cambio_o_cancelacion", "cambio_entrega", "pago_no_reflejado", "pedido_no_encontrado", "pedido_atrasado"].includes(handoff.reason)) vertical = "pedidos";
    // Parts and repairs (PEN-15676) are handled by the service team, which lives in the «Garantías» queue.
    if (handoff?.reason === "repuesto_o_servicio") vertical = "garantias";
    // An order saved as office pickup (PEN-15743): the team's own message, once per conversation, and a person confirms
    // delivery in Caracas or national shipping. Sent as is (not polished): it is the team's approved text.
    let fixedReply = false;
    // Another reason for a person (a claim, asking for someone) keeps its own handoff and reply.
    if (state.officePickup && output.mode === "reply" && (!handoff || ["cambio_entrega", "pedido_atrasado"].includes(handoff.reason))) {
      const message = OFFICE_PICKUP_MESSAGES[`${input.country}:${input.brand}`];
      const sent = input.history.some((h) => h.author !== "customer" && h.text.includes(OFFICE_PICKUP_MARK));
      if (message && !sent) {
        replyText = message;
        fixedReply = true;
        guardFlags.push("office_pickup_message");
      }
      if (handoff?.reason !== "cambio_entrega") {
        const ref = state.officePickup.orderRef;
        handoff = {
          reason: "cambio_entrega",
          summary: `${ref ? `Pedido ${ref}` : "El pedido"} quedó registrado como retiro en oficina: confirmar con el cliente si prefiere delivery en Caracas o envío nacional por MRW.${handoff ? ` ${handoff.summary}` : ""}`,
        };
        guardFlags.push("forced_handoff_office_pickup");
      }
      vertical = "pedidos";
    }
    // Wholesale warranties have their own person (PEN-15838): any warranty matter of a wholesale customer is handed off.
    const saysWholesale = [...input.history.filter((h) => h.author === "customer").map((h) => h.text), inboundText(input)].some(declaresWholesale);
    if (!handoff && output.mode === "reply" && (warrantyClaim || (saysWholesale && vertical === "garantias"))) {
      handoff = { reason: "garantia_reclamo", summary: `El cliente pide garantía, cambio o reporta un defecto. Último mensaje: ${lastCustomer}` };
      guardFlags.push("forced_handoff_warranty");
      vertical = "garantias";
      const closed = input.humanAvailableNow === false && input.humanHours;
      const when = input.humanNextOpen ?? "en el próximo horario de atención";
      // the model often already wrote the handoff sentence: do not repeat it (seen in production, 5-dic)
      const already = mentionsHandoff(replyText);
      const tellsWhen = /horario|lunes|martes|miércoles|jueves|viernes|sábado|mañana|a partir de/i.test(replyText);
      if (!already) {
        replyText += closed
          ? `\n\nTe paso con una persona del equipo de garantías, que te responderá por aquí ${when}. Nuestro horario de atención: ${input.humanHours}.`
          : "\n\nTe paso con una persona del equipo de garantías, que te escribirá por aquí.";
      } else if (closed && !tellsWhen) {
        replyText += `\n\nTe responderá por aquí ${when}. Nuestro horario de atención: ${input.humanHours}.`;
      }
    }

    // Earbuds cleaning: the model says «te envío la imagen» and sometimes forgets to attach it (seen in the 26-dic test).
    const guide = output.mode === "reply" && !handoff ? earbudsImageModel(input) : null;
    const guideImage = guide ? [...state.kbHits.values()].flatMap((h) => h.assets ?? []).find((a) => a.kind === "image" && a.title.endsWith(guide)) : undefined;
    if (guideImage && !state.assets.some((a) => a.id === guideImage.id)) state.assets.push(guideImage);

    // The customer asked for a person and the model did not hand off (seen in production 6-dic): enforce it.
    if (!handoff && output.mode === "reply" && !input.waitingForHuman && asksForPerson(inboundText(input))) {
      handoff = { reason: "pide_persona", summary: `El cliente pide hablar con una persona. Último mensaje: ${lastCustomer}` };
      guardFlags.push("forced_handoff_person");
      if (!mentionsHandoff(replyText)) {
        const closed = input.humanAvailableNow === false && input.humanHours;
        const line = closed
          ? `Te paso con una persona del equipo, que te responderá por aquí ${input.humanNextOpen ?? "en el próximo horario de atención"}. Mientras tanto, también puedo ayudarte yo.`
          : "Claro, te paso con una persona del equipo, que te escribirá por aquí. Mientras tanto, también puedo ayudarte yo.";
        // a greeting + generic offer is replaced; anything substantive is kept
        replyText = /en qu[eé] te puedo ayudar|qu[eé] est[aá]s buscando|c[oó]mo te puedo ayudar/i.test(replyText) && replyText.length < 400
          ? line
          : `${replyText}\n\n${line}`;
      }
    }

    if (voiceForced && !mentionsHandoff(replyText)) {
      const closed = input.humanAvailableNow === false && input.humanHours;
      replyText += closed
        ? `\n\nTe paso con una persona del equipo, que te responderá por aquí ${input.humanNextOpen ?? "en el próximo horario de atención"}. Mientras tanto, también puedes escribirme.`
        : "\n\nTe paso con una persona del equipo, que te escribirá por aquí. Mientras tanto, también puedes escribirme.";
    }

    // Store availability and clear purchase intent (PEN-15739) go to the sales advisor of the flow, like special sales:
    // the «Ventas» queue, with the motive first in the summary and the customer told an advisor takes it.
    const salesMotive = handoff ? SALES_INTEREST_MOTIVE[handoff.reason] : undefined;
    if (handoff && salesMotive && output.mode === "reply") {
      vertical = "ventas";
      if (!handoff.summary.startsWith(`${salesMotive}:`)) handoff = { ...handoff, summary: truncateGraphemes(`${salesMotive}: ${handoff.summary}`, 1200) };
      if (!mentionsHandoff(replyText)) {
        replyText += "\n\nTe paso con un asesor de ventas, que te escribirá por aquí para ayudarte.";
        guardFlags.push("appended_sales_advisor");
      }
    }

    // Any handoff out of service hours: the customer must hear when a person answers (seen 5-dic when the handoff came
    // only from the output flag, without the tool's out-of-hours instruction).
    if (handoff && output.mode === "reply" && input.humanAvailableNow === false && input.humanHours &&
        !/horario|lunes|martes|miércoles|jueves|viernes|sábado|domingo|mañana|a partir de/i.test(replyText)) {
      replyText += `\n\nTe responderá por aquí ${input.humanNextOpen ?? "en el próximo horario de atención"}. Nuestro horario de atención: ${input.humanHours}.`;
      guardFlags.push("appended_next_open");
    }

    // The cart changed this turn (cart_update or the card buttons): the reply carries the cart summary with the link
    // to the store's cart page, so the customer sees it grow (Gabriel, 6-dic-2026). A payment link this turn wins.
    if (output.mode === "reply" && !state.cartCheckout && ports.cart && (state.cartChanged || input.inbound.some((m) => m.kind === "cart"))) {
      state.cartCheckout = await cartSummary(ports.cart).catch(() => null);
    }

    // Every reason counts (a wholesale customer with a warranty may just ask for a person); parts stay with the service team.
    const wholesale = saysWholesale && !!handoff && handoff.reason !== "repuesto_o_servicio" &&
      (vertical === "garantias" || (handoff.reason === "garantia_reclamo" && !output.intent.startsWith("pedido.")));
    if (handoff && wholesale) handoff = { ...handoff, summary: truncateGraphemes(`Cliente al mayor. ${handoff.summary}`, 1200) };

    const stage = output.stage ?? state.stage;
    return {
      ...base(),
      outcome: output.mode === "no_reply" ? (handoff ? "handoff" : "silent") : handoff ? "handoff" : "answered",
      reply: output.mode === "reply"
        ? {
          text: fixedReply ? replyText : polishReply(replyText, input, profile.personaName?.trim() || "Nova"),
          cards,
          assets: state.assets,
          cartCheckout: state.cartCheckout,
          labels: pickLabels(replyText, state.labelCandidates, input.sentLabels), // shipping-label photo (0452)
        }
        : null,
      noReplyReason: output.mode === "no_reply" ? output.noReplyReason : undefined,
      vertical,
      intent: guardFlags.includes("forced_handoff_warranty") ? "garantia.reclamo" : handoff?.reason === "repuesto_o_servicio" ? "garantia.servicio" : output.intent === "garantia.servicio" ? "garantia.requisitos" : output.intent,
      stage,
      products: catalogProductsOnly(output.products, state, input),
      orderRefs: output.orderRefs,
      handoff,
      wholesale,
      stopReason,
    };
  }
}

/** Summary of the current cart for the reply (available items; null when there is nothing to link). */
export async function cartSummary(cart: CartPort): Promise<CartCheckout | null> {
  const v = await cart.view(false);
  const ok = v.items.filter((i) => i.available);
  if (!ok.length || !v.checkout_url) return null;
  return {
    url: v.checkout_url,
    items: ok.map((i) => ({ variant_gid: i.variant_gid, title: i.title, variant_title: i.variant_title, qty: i.qty, price_usd: i.price_usd, image_url: i.image_url })),
    subtotal_usd: v.subtotal_usd,
    bs_label: v.bs_label,
    unavailable: v.unavailable,
    payment_note: null,
    stage: "cart",
  };
}
