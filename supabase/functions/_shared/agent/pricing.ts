// Token cost per model (USD per million tokens). Source: claude-api skill, cached 2026-11-03
// (Claude Haiku 5.5: $0.10 in / $0.50 out for prompts ≤ 100K tokens, $0.50 / $2.50 above;
// cache read 0.1× input, 5-minute cache write 1.25×, 1-hour cache write 2×). Re-verify against the
// official pricing page before quoting a budget.

import type { UsageTotals } from "./types.ts";

interface RateCard {
  input: number;
  output: number;
}
interface ModelPricing {
  tiers: Array<{ maxPromptTokens: number; rates: RateCard }>;
}

export const PRICING: Record<string, ModelPricing> = {
  "claude-haiku-5-5": {
    tiers: [
      { maxPromptTokens: 100_000, rates: { input: 0.10, output: 0.50 } },
      { maxPromptTokens: Infinity, rates: { input: 0.50, output: 2.50 } },
    ],
  },
};

export interface CallUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_creation?: { ephemeral_5m_input_tokens?: number | null; ephemeral_1h_input_tokens?: number | null } | null;
}

/** Cost of ONE API call (the rate card is chosen per request by its prompt length). */
export function callCostUsd(model: string, u: CallUsage): number {
  const p = PRICING[model];
  if (!p) throw new Error(`no pricing for ${model}`);
  const read = u.cache_read_input_tokens ?? 0;
  const w1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  const w5m = u.cache_creation?.ephemeral_5m_input_tokens ?? Math.max(0, (u.cache_creation_input_tokens ?? 0) - w1h);
  const prompt = u.input_tokens + read + w5m + w1h;
  const { rates } = p.tiers.find((t) => prompt <= t.maxPromptTokens)!;
  const perTok = (usd: number) => usd / 1_000_000;
  return u.input_tokens * perTok(rates.input) +
    read * perTok(rates.input) * 0.1 +
    w5m * perTok(rates.input) * 1.25 +
    w1h * perTok(rates.input) * 2 +
    u.output_tokens * perTok(rates.output);
}

export function addUsage(total: UsageTotals, u: CallUsage): UsageTotals {
  const w1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  const w5m = u.cache_creation?.ephemeral_5m_input_tokens ?? Math.max(0, (u.cache_creation_input_tokens ?? 0) - w1h);
  return {
    inputTokens: total.inputTokens + u.input_tokens,
    cacheReadTokens: total.cacheReadTokens + (u.cache_read_input_tokens ?? 0),
    cacheWrite5mTokens: total.cacheWrite5mTokens + w5m,
    cacheWrite1hTokens: total.cacheWrite1hTokens + w1h,
    outputTokens: total.outputTokens + u.output_tokens,
  };
}

export const emptyUsage = (): UsageTotals => ({ inputTokens: 0, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, outputTokens: 0 });
