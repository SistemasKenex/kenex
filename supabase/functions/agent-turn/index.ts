// Internal (x-kenex-secret): claims due conversations and runs one agent turn each. Called by the
// webchat after the debounce window and by pg_cron (motor_sweep) every 10 s. Also flushes the Meta
// outbox and pending webhook events on sweeps. Deployed with --no-verify-jwt (own secret check).
import { asyncIfAsked } from "../_shared/async_call.ts";
import { hasInternalSecret, json } from "../_shared/http.ts";
import { processPendingWebhooks } from "../_shared/meta.ts";
import { rpc } from "../_shared/supa.ts";
import { truncateGraphemes } from "../_shared/text.ts";
import { runConversationTurn, type TurnSummary } from "../_shared/turn.ts";

async function safeTurn(id: string, due: string | null): Promise<TurnSummary> {
  try {
    return await runConversationTurn(id, due);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("turn failed", id, msg);
    // fail closed: nothing sent; the conversation is retried in 20 s (3 failures → a person takes it)
    await rpc("motor_save_turn", {
      p: { conversation_id: id, due_at: due, run: { model: null, outcome: "error", error: truncateGraphemes(msg, 500), guard_flags: ["exception"] } },
    }).catch(() => rpc("motor_release", { p_conversation_id: id, p_reason: "retry" }).catch(() => {}));
    return { conversationId: id, outcome: "error", error: msg.slice(0, 200) };
  }
}

// 0526: calls from the database answer at once and run in the background (see _shared/async_call.ts)
const serve = (h: (req: Request) => Promise<Response>) =>
  Deno.serve(async (req) => (await asyncIfAsked(req, h, (b) => (b.sweep ? "agent-turn:sweep" : null), 170)) ?? h(req));

serve(async (req) => {
  if (req.method !== "POST") return json(req, { error: "method not allowed" }, 405);
  if (!hasInternalSecret(req)) return json(req, { error: "unauthorized" }, 401);
  const body = await req.json().catch(() => ({}));
  const t0 = performance.now();
  const extra: Record<string, unknown> = {};
  if (body.sweep) {
    extra.webhooks = await processPendingWebhooks(20).catch((e) => `error: ${e.message}`);
  }
  const claimed = await rpc<Array<{ conversation_id: string; due_at: string }>>("motor_claim", {
    p_conversation_id: body.conversation_id ?? null,
    p_limit: body.conversation_id ? 1 : 6,
    p_lock_seconds: 120,
  });
  // 0525: the sweep drains the outbox through send-message ({flush}); here only the replies of these turns go out
  const results = await Promise.all((claimed ?? []).map((c) => safeTurn(c.conversation_id, c.due_at)));
  if (results.some((r) => r.outcome === "answered" || r.outcome === "handoff")) {
    // 0525: the replies go out from a fresh send-message call (this isolate is busy with the AI turns)
    extra.outbox = await rpc("motor_outbox_kick", {}).then(() => "kicked").catch((e) => `error: ${e.message}`);
  }
  return json(req, { claimed: results.length, results, ...extra, ms: Math.round(performance.now() - t0) });
});
