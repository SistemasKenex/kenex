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

import Anthropic from "npm:@anthropic-ai/sdk@1.17.0";
import { type AgentOutput, OUTPUT_SCHEMA, OutputParseError, parseAgentOutput } from "./output.ts";
import { addUsage, callCostUsd, emptyUsage } from "./pricing.ts";
import { buildSystem, buildUserMessage, customerTextForVerify, polishReply } from "./prompt.ts";
import { TOOL_DEFINITIONS, ToolExecutor, TurnState } from "./tools.ts";
import type { AgentEngine, AgentPorts, AgentProfile, HandoffReason, TurnInput, TurnResult, UsageTotals } from "./types.ts";
import { verifyReply } from "./verify.ts";
import { STORES } from "../shopify.ts";

export const MAX_TOOL_ROUNDS = 4;
const MAX_TOKENS = 4000;
/** Tools that change identity run first and one at a time; the rest of the round runs in parallel. */
const SEQUENTIAL_TOOLS = new Set(["odoo_identify", "request_identity"]);

export const SAFE_FALLBACK_TEXT =
  "Déjame confirmar ese dato con una persona del equipo; te escribirá por aquí en cuanto esté disponible.";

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
    const system = buildSystem(input, profile);
    const messages: any[] = [{ role: "user", content: buildUserMessage(input) }];
    let usage: UsageTotals = emptyUsage();
    let costUsd = 0;
    let modelCalls = 0;
    const guardFlags: string[] = [];

    const call = async (msgs: any[], allowTools: boolean) => {
      const body: Record<string, unknown> = {
        model: profile.model,
        max_tokens: MAX_TOKENS,
        system,
        tools: TOOL_DEFINITIONS,
        tool_choice: allowTools ? { type: "auto" } : { type: "none" },
        messages: msgs,
        thinking: { type: "adaptive" },
        output_config: { effort: profile.effort, format: { type: "json_schema", schema: OUTPUT_SCHEMA } },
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
    const loop = async (msgs: any[], rounds: number): Promise<LoopResult> => {
      for (let round = 0; ; round++) {
        const resp = await call(msgs, round < rounds);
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
      guardFlags,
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
      reply: { text: SAFE_FALLBACK_TEXT, cards: [], assets: [] },
      vertical: input.stage?.vertical ?? "info",
      intent: "otro",
      stage: null,
      products: [],
      orderRefs: [],
      handoff: { reason, summary },
      stopReason,
      error,
    });

    const lastCustomer = input.inbound.map((m) => m.text ?? `[${m.kind}]`).join(" / ").slice(0, 400);

    let output: AgentOutput;
    let stopReason = "";
    try {
      let r = await loop(messages, MAX_TOOL_ROUNDS);
      stopReason = r.stopReason;
      if (r.stopReason === "refusal") {
        return holding("refusal", `El modelo se negó a responder. Último mensaje: ${lastCustomer}`, "handoff", r.stopReason);
      }
      try {
        if (r.text === null) throw new OutputParseError(`stop_reason ${r.stopReason}`);
        output = parseAgentOutput(r.text);
      } catch (e) {
        if (!(e instanceof OutputParseError) || r.stopReason === "max_tokens") throw e;
        // Seen on Haiku at low effort: it skips thinking, jumps to the JSON and leaves `text` empty instead of
        // calling a tool first. One nudge with tools still allowed fixes it.
        guardFlags.push("retry:empty_or_invalid_output");
        const retry = withSystem(messages,
            "Tu respuesta final llegó vacía o inválida. Si necesitas datos (catálogo, pedido, base de conocimiento), llama ahora a la herramienta adecuada; " +
            "después devuelve el JSON completo con el texto para el cliente en `text`.");
        r = await loop(retry, 2);
        stopReason = r.stopReason;
        if (r.stopReason === "refusal") {
          return holding("refusal", `El modelo se negó a responder. Último mensaje: ${lastCustomer}`, "handoff", r.stopReason);
        }
        if (r.text === null) throw new OutputParseError(`stop_reason ${r.stopReason}`);
        output = parseAgentOutput(r.text);
        messages.splice(0, messages.length, ...retry); // later rewrites build on this branch
      }

      // Deterministic verification, one rewrite.
      const verifyCtx = {
        channel: input.channel,
        evidence: state.evidence,
        customerText: customerTextForVerify(input),
        now: input.now,
        timezone: input.timezone,
        forbiddenTokens: input.forbiddenTokens,
        allowedLinks: [STORES[`${input.country}:${input.brand}`]?.publicUrl].filter(Boolean) as string[],
        get toolsUsed() {
          return state.logs.length;
        },
      };
      let check = output.mode === "reply" ? verifyReply(output.text, verifyCtx) : { ok: true, flags: [], details: [] };
      if (!check.ok) {
        guardFlags.push(...check.flags.map((f) => `rewrite:${f}`));
        const retry = withSystem(messages,
            `Tu borrador de respuesta no pasó la verificación automática:\n- ${check.details.join("\n- ")}\n` +
            `Borrador: ${JSON.stringify(output.text).slice(0, 1500)}\n` +
            "Corrige solo eso. Si necesitas un dato, consulta la herramienta; si no lo tienes, no lo menciones. Devuelve el JSON completo.");
        r = await loop(retry, 1);
        stopReason = r.stopReason;
        if (r.stopReason === "refusal") {
          return holding("refusal", `El modelo se negó a responder. Último mensaje: ${lastCustomer}`, "handoff", r.stopReason);
        }
        if (r.text === null) throw new OutputParseError(`stop_reason ${r.stopReason}`);
        output = parseAgentOutput(r.text);
        check = output.mode === "reply" ? verifyReply(output.text, verifyCtx) : { ok: true, flags: [], details: [] };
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
        error: msg.slice(0, 500),
      };
    }

    // Cards: only products seen this turn, re-checked live.
    const cards = output.mode === "reply" ? await exec.buildCards(output.cards, guardFlags) : [];

    // Handoff: tool call wins (it carries the model's summary at the moment of decision); the output flag also counts.
    let handoff = state.handoff ?? (output.handoff.needed ? { reason: output.handoff.reason, summary: output.handoff.summary } : null);
    if (!handoff && state.identity.failedAttempts >= 2 && state.identity.failedAttempts > input.identity.failedAttempts) {
      handoff = { reason: "identidad_no_verificada", summary: `Verificación de identidad fallida ${state.identity.failedAttempts} veces.` };
      guardFlags.push("forced_handoff_identity");
    }

    const stage = output.stage ?? state.stage;
    return {
      ...base(),
      outcome: output.mode === "no_reply" ? (handoff ? "handoff" : "silent") : handoff ? "handoff" : "answered",
      reply: output.mode === "reply" ? { text: polishReply(output.text, input, profile.personaName?.trim() || "Nova"), cards, assets: state.assets } : null,
      noReplyReason: output.mode === "no_reply" ? output.noReplyReason : undefined,
      vertical: output.vertical,
      intent: output.intent,
      stage,
      products: output.products,
      orderRefs: output.orderRefs,
      handoff,
      stopReason,
    };
  }
}
