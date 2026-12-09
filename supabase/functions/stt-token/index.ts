// Live dictation in the inbox composer (Gabriel, 7-dic: the advisor talks, the text appears as they speak, only the
// text is sent). The browser streams microphone PCM straight to AssemblyAI Real-time STT; this function only mints a
// short-lived temporary token so the API key never reaches the browser.
//
// Docs (8-dic-2026): https://www.assemblyai.com/docs/temporary-tokens.md (POST token.assemblyai.com/v1/token,
// product "streaming", expires_in_seconds 1–600, max_session_duration_seconds ≥ 60, `access` narrows the token) and
// https://www.assemblyai.com/docs/streaming/message-sequence.md (wss://streaming.assemblyai.com/v3/ws?token=…).
// Billing is per open session ($0.30/h for assemblyai-stt-3-7-realtime): the token caps every session at 5 minutes
// so a tab that never sends Terminate cannot bill the 3-hour server maximum.
//
// Contract: POST {} with the user's JWT → { token, expires_in, url, params } (params = query string for the socket).
import { json, preflight } from "../_shared/http.ts";
import { KEYTERMS_VE } from "../_shared/assemblyai.ts";
import { serviceClient, userClient } from "../_shared/supa.ts";

const TOKEN_URL = "https://token.assemblyai.com/v1/token";
const WS_URL = "wss://streaming.assemblyai.com/v3/ws";
const MODEL = "assemblyai-stt-3-7-realtime"; // dictation/notetaking model; the -agent variant is for voice bots
const MAX_SESSION_S = 300;
// brands and logistics words advisors dictate most (the docs recommend a short keyterm list, max 100)
const KEYTERMS = KEYTERMS_VE.filter((t) => t.length > 2).slice(0, 40);

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json(req, { error: "Método no permitido" }, 405);
  const db = userClient(req);
  if (!db) return json(req, { error: "Inicia sesión" }, 401);
  const { data: auth } = await db.auth.getUser();
  const uid = auth?.user?.id;
  if (!uid) return json(req, { error: "Sesión inválida" }, 401);

  // only active team members who answer customers (not the campaigns role)
  const svc = serviceClient();
  const [{ data: prof }, { data: mem }] = await Promise.all([
    svc.from("profiles").select("active,is_platform_admin").eq("id", uid).maybeSingle(),
    svc.from("memberships").select("role").eq("user_id", uid).eq("active", true).in("role", ["admin", "supervisor", "agent"]).limit(1),
  ]);
  if (!prof?.active || (!mem?.length && !prof.is_platform_admin)) return json(req, { error: "Tu usuario no puede dictar mensajes" }, 403);

  const key = Deno.env.get("ASSEMBLYAI_API_KEY");
  if (!key) return json(req, { error: "El dictado por voz no está configurado" }, 503);

  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { Authorization: key, "Content-Type": "application/json" },
    body: JSON.stringify({
      product: "streaming",
      expires_in_seconds: 60,
      max_session_duration_seconds: MAX_SESSION_S,
      access: { tts: { enabled: false }, speech_to_speech: { enabled: false }, llm_gateway: { enabled: false } },
    }),
  }).catch((e) => {
    console.error("stt-token fetch:", e instanceof Error ? e.message : e);
    return null;
  });
  if (!res || !res.ok) {
    console.error("stt-token status:", res?.status, res ? (await res.text()).slice(0, 200) : "");
    return json(req, { error: "No se pudo iniciar el dictado. Intenta de nuevo." }, 502);
  }
  const { token } = await res.json() as { token?: string };
  if (!token) return json(req, { error: "No se pudo iniciar el dictado. Intenta de nuevo." }, 502);

  const params = {
    sample_rate: "16000",
    encoding: "pcm_s16le",
    speech_model: MODEL,
    language_codes: JSON.stringify(["es"]),
    keyterms_prompt: JSON.stringify(KEYTERMS),
  };
  return json(req, { token, expires_in: 60, max_session_seconds: MAX_SESSION_S, url: WS_URL, params });
});
