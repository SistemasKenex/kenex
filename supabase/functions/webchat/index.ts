// Public web chat (deployed with --no-verify-jwt). POST {action:'start'|'send'|'poll', ...}.
// The browser never touches tables: everything goes through security-definer RPCs with the service role.
import { background, clientIp, hasInternalSecret, json, preflight, sha256Hex } from "../_shared/http.ts";
import { rpc } from "../_shared/supa.ts";

const MAX_TEXT = 2000;

function newToken(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function sessionError(req: Request, r: any): Response | null {
  if (r?.error === "session_not_found") return json(req, { error: "Sesión no encontrada. Empieza un chat nuevo." }, 401);
  if (r?.error === "session_expired") return json(req, { error: "La sesión venció. Empieza un chat nuevo." }, 410);
  return null;
}

/** Wakes agent-turn once the debounce window closes (if more messages arrive, a later wake-up wins the claim). */
function wakeAgent(conversationId: string, debounceMs: number) {
  background((async () => {
    await new Promise((r) => setTimeout(r, Math.max(0, debounceMs) + 150));
    await fetch(Deno.env.get("KENEX_AGENT_TURN_URL") ?? `${Deno.env.get("SUPABASE_URL")}/functions/v1/agent-turn`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-kenex-secret": Deno.env.get("KENEX_INTERNAL_SECRET") ?? "" },
      body: JSON.stringify({ conversation_id: conversationId }),
    });
  })());
}

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json(req, { error: "Método no permitido" }, 405);
  let body: any;
  try {
    body = await req.json();
  } catch {
    return json(req, { error: "JSON inválido" }, 400);
  }
  const ip = clientIp(req);
  try {
    switch (body?.action) {
      case "start": {
        if (!(await rpc<boolean>("motor_rate_hit", { p_key: `wc-start:${ip}`, p_window_s: 3600, p_max: 20 }))) {
          return json(req, { error: "Demasiados chats nuevos desde esta conexión. Intenta más tarde." }, 429);
        }
        const slug = String(body.slug ?? "").toLowerCase().slice(0, 64);
        if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(slug)) return json(req, { error: "Chat no encontrado" }, 404);
        const token = newToken();
        const r = await rpc<any>("motor_webchat_start", {
          p_slug: slug,
          p_token_hash: await sha256Hex(token),
          p_name: typeof body.name === "string" ? body.name.slice(0, 80) : null,
          p_phone: typeof body.phone === "string" ? body.phone.slice(0, 30) : null,
          p_user_agent: req.headers.get("user-agent"),
          p_test: body.test === true && hasInternalSecret(req), // test data only from our own scripts
        });
        if (r?.error) return json(req, { error: "Este chat no está disponible en este momento." }, 404);
        return json(req, { session_token: token, conversation_id: r.conversation_id, welcome: r.welcome, brand: r.brand, title: r.title });
      }
      case "send": {
        const token = String(body.session_token ?? "");
        const text = String(body.text ?? "").trim();
        const clientMsgId = String(body.client_msg_id ?? "").slice(0, 100);
        if (!token || !clientMsgId) return json(req, { error: "Faltan datos" }, 400);
        if (!text) return json(req, { error: "Mensaje vacío" }, 400);
        if (text.length > MAX_TEXT) return json(req, { error: `El mensaje es muy largo (máximo ${MAX_TEXT} caracteres).` }, 413);
        const hash = await sha256Hex(token);
        const okSess = await rpc<boolean>("motor_rate_hit", { p_key: `wc-send:${hash.slice(0, 16)}`, p_window_s: 60, p_max: 20 });
        const okIp = await rpc<boolean>("motor_rate_hit", { p_key: `wc-send-ip:${ip}`, p_window_s: 60, p_max: 60 });
        if (!okSess || !okIp) return json(req, { error: "Vas muy rápido. Espera unos segundos." }, 429);
        const r = await rpc<any>("motor_webchat_send", { p_token_hash: hash, p_client_msg_id: clientMsgId, p_text: text });
        const se = sessionError(req, r);
        if (se) return se;
        if (!r.duplicate && r.handled_by === "ai") wakeAgent(r.conversation_id, Number(r.debounce_ms ?? 2000));
        return json(req, { message: r.message ?? null, duplicate: !!r.duplicate });
      }
      case "poll": {
        const token = String(body.session_token ?? "");
        if (!token) return json(req, { error: "Faltan datos" }, 400);
        const hash = await sha256Hex(token);
        if (!(await rpc<boolean>("motor_rate_hit", { p_key: `wc-poll:${hash.slice(0, 16)}`, p_window_s: 60, p_max: 120 }))) {
          return json(req, { error: "Demasiadas consultas" }, 429);
        }
        const r = await rpc<any>("motor_webchat_poll", { p_token_hash: hash, p_after: body.after ? String(body.after) : null, p_limit: 50 });
        const se = sessionError(req, r);
        if (se) return se;
        return json(req, { messages: r.messages ?? [], typing: !!r.typing });
      }
      default:
        return json(req, { error: "Acción no válida" }, 400);
    }
  } catch (e) {
    console.error("webchat error:", e instanceof Error ? e.message : e);
    return json(req, { error: "El chat no está disponible en este momento. Intenta de nuevo." }, 500);
  }
});
