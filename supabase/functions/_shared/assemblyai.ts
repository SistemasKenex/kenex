// Voice notes → text with AssemblyAI (investigacion/08).
// Main path: Sync API (one HTTP call, ~0.5 s, model pinned to universal-3-6-pro, US data zone).
// Fallback: async API (assemblyai-stt-3-7, pinned: the default changes on 8-dec-2026) for 413/415/500/504,
// with transcript deletion afterwards. In phase B the async path is driven by a webhook (stt-webhook);
// here `transcribeAsync` polls, which is fine for tests and for the sweeper cron.

import { sleep } from "./cache.ts";

export const SYNC_URL = "https://sync.us.assemblyai.com/v1/transcribe";
export const ASYNC_BASE = "https://api.assemblyai.com";
export const SYNC_MODEL = "universal-3-6-pro";
export const ASYNC_MODEL = "assemblyai-stt-3-7";

/** Keyterms per country (Sync accepts ≤ 100 terms / 8,000 chars). Exact spelling as it must come out. */
export const KEYTERMS_VE: string[] = [
  "Cubitt",
  "Casio",
  "G-Shock",
  "Baby-G",
  "Edifice",
  "Pro Trek",
  "Kenex",
  "Rower",
  "Casiolandia",
  "Cashea",
  "Pago Móvil",
  "débito inmediato",
  "Zelle",
  "Binance",
  "MRW",
  "Zoom",
  "Tealca",
  "Domesa",
  "Yummy",
  "Sambil",
  "AURA",
  "AURA Pro",
  "VIVA",
  "VIVA Pro",
  "Terra",
  "Hero",
  "Jr",
  "Power Go",
  "Power Pro",
  "Hydro Bottle",
  "CT2 Pro",
  "CT4",
  "GA-2100",
  "F-91W",
  "DW-5600",
  "A-159W",
  "LRW-200H",
  "MTP",
  "FX-991",
  "SCU",
  "SCA",
];

export type SttStatus = "done" | "empty" | "retry" | "failed" | "skipped" | "fallback_async";

export interface SttResult {
  status: SttStatus;
  text?: string;
  confidence?: number;
  durationMs?: number;
  provider: "assemblyai-sync" | "assemblyai-async";
  model: string;
  ref?: string; // session_id (sync) or transcript id (async)
  latencyMs: number;
  error?: string; // "sync:415 Unsupported Media Type"
  retryAfterMs?: number;
}

export interface SttOptions {
  apiKey: string;
  languageCodes?: string[]; // fixed per country; Sync does not detect language
  keyterms?: string[];
  prompt?: string; // optional scenario prompt (+USD 0.05/h); measure before enabling
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** Maps a mime/extension to what the Sync API accepts. WhatsApp: audio/ogg (Opus). IG: likely audio/mp4. Web: webm/mp4. */
export function normalizeAudioMime(mime: string | null | undefined): string {
  const m = (mime ?? "").toLowerCase().split(";")[0].trim();
  if (m === "audio/opus" || m === "audio/oga" || m === "application/ogg") return "audio/ogg";
  if (m === "audio/x-m4a" || m === "audio/m4a" || m === "video/mp4") return "audio/mp4";
  if (m === "audio/mp3") return "audio/mpeg";
  if (m === "audio/x-wav" || m === "audio/wave") return "audio/wav";
  return m || "audio/ogg";
}

/** One Sync attempt. Never throws for HTTP errors: returns a classified status so the caller can apply §3.5. */
export async function transcribeSync(audio: Uint8Array<ArrayBuffer>, mime: string, opts: SttOptions): Promise<SttResult> {
  const f = opts.fetchImpl ?? fetch;
  const ctype = normalizeAudioMime(mime);
  const form = new FormData();
  // Neutral filename: names may cross sub-processors in the US, so never put PII in them.
  form.append("audio", new Blob([audio], { type: ctype }), `nota.${ctype.split("/")[1] ?? "bin"}`);
  const config: Record<string, unknown> = { language_codes: opts.languageCodes ?? ["es"] };
  if (opts.keyterms?.length) config.keyterms_prompt = opts.keyterms.slice(0, 100);
  if (opts.prompt) config.prompt = opts.prompt.slice(0, 6000);
  form.append("config", new Blob([JSON.stringify(config)], { type: "application/json" }));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 35_000);
  const t0 = performance.now();
  try {
    const res = await f(SYNC_URL, {
      method: "POST",
      headers: { Authorization: opts.apiKey, "X-AAI-Model": SYNC_MODEL },
      body: form,
      signal: ctrl.signal,
    });
    const latencyMs = Math.round(performance.now() - t0);
    const body = await res.json().catch(() => ({})) as Record<string, any>;
    const base = { provider: "assemblyai-sync" as const, model: SYNC_MODEL, latencyMs };
    if (res.ok) {
      const text = String(body.text ?? "").trim();
      return {
        ...base,
        status: text ? "done" : "empty",
        text,
        confidence: typeof body.confidence === "number" ? body.confidence : undefined,
        durationMs: body.audio_duration_ms,
        ref: body.session_id,
      };
    }
    const err = `sync:${res.status} ${body.title ?? ""}`.trim();
    const retryAfterMs = Number(res.headers.get("retry-after") ?? "1") * 1000;
    if (res.status === 429 || res.status === 503) return { ...base, status: "retry", error: err, retryAfterMs };
    if (res.status === 400 && /too short/i.test(String(body.title))) return { ...base, status: "skipped", error: err };
    if ([413, 415, 500, 504].includes(res.status)) return { ...base, status: "fallback_async", error: err };
    return { ...base, status: "failed", error: err }; // 400 bad audio/request, 401 key (raise an incident)
  } catch (e) {
    const latencyMs = Math.round(performance.now() - t0);
    const msg = (e as Error).name === "AbortError" ? "sync:timeout" : `sync:network ${(e as Error).message}`;
    return { provider: "assemblyai-sync", model: SYNC_MODEL, latencyMs, status: "fallback_async", error: msg };
  } finally {
    clearTimeout(timer);
  }
}

/** Async fallback (upload + transcript + poll + delete). `audioUrl` (signed Storage URL) avoids re-uploading. */
export async function transcribeAsync(
  input: { bytes?: Uint8Array<ArrayBuffer>; audioUrl?: string },
  opts: SttOptions & { pollMs?: number; maxWaitMs?: number },
): Promise<SttResult> {
  const f = opts.fetchImpl ?? fetch;
  const t0 = performance.now();
  const base = { provider: "assemblyai-async" as const, model: ASYNC_MODEL };
  const auth = { Authorization: opts.apiKey };
  let audioUrl = input.audioUrl;
  if (!audioUrl) {
    if (!input.bytes) throw new Error("transcribeAsync: bytes or audioUrl required");
    const up = await f(`${ASYNC_BASE}/v2/upload`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/octet-stream" },
      body: input.bytes,
    });
    if (!up.ok) return { ...base, status: "failed", error: `async:upload ${up.status}`, latencyMs: Math.round(performance.now() - t0) };
    audioUrl = (await up.json()).upload_url;
  }
  const body: Record<string, unknown> = {
    audio_url: audioUrl,
    speech_models: [ASYNC_MODEL],
    language_code: (opts.languageCodes ?? ["es"])[0],
    disfluencies: false,
  };
  if (opts.keyterms?.length) body.keyterms_prompt = opts.keyterms;
  if (opts.prompt) body.prompt = opts.prompt;
  const sub = await f(`${ASYNC_BASE}/v2/transcript`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!sub.ok) return { ...base, status: "failed", error: `async:submit ${sub.status}`, latencyMs: Math.round(performance.now() - t0) };
  let t = await sub.json() as Record<string, any>;
  const deadline = Date.now() + (opts.maxWaitMs ?? 60_000);
  while (t.status !== "completed" && t.status !== "error" && Date.now() < deadline) {
    await sleep(opts.pollMs ?? 1000);
    const g = await f(`${ASYNC_BASE}/v2/transcript/${t.id}`, { headers: auth });
    if (g.ok) t = await g.json();
    else await g.body?.cancel();
  }
  const latencyMs = Math.round(performance.now() - t0);
  // Delete text + uploaded file right away (otherwise AssemblyAI keeps them 30 days).
  await f(`${ASYNC_BASE}/v2/transcript/${t.id}`, { method: "DELETE", headers: auth }).then((r) => r.body?.cancel()).catch(() => {});
  if (t.status === "completed") {
    const text = String(t.text ?? "").trim();
    return {
      ...base,
      status: text ? "done" : "empty",
      text,
      confidence: t.confidence,
      durationMs: t.audio_duration ? t.audio_duration * 1000 : undefined,
      ref: t.id,
      latencyMs,
    };
  }
  return { ...base, status: t.status === "error" ? "failed" : "retry", error: `async:${t.status} ${t.error ?? ""}`.trim(), ref: t.id, latencyMs };
}

/**
 * Full policy for one voice note: Sync with up to 3 transient retries inside `budgetMs`, then async fallback.
 * Mirrors investigacion/08 §3.5. The caller persists status/model/ref/latency on `media`.
 */
export async function transcribeVoiceNote(audio: Uint8Array<ArrayBuffer>, mime: string, opts: SttOptions & { budgetMs?: number }): Promise<SttResult> {
  const deadline = Date.now() + (opts.budgetMs ?? 20_000);
  let last: SttResult | null = null;
  for (let i = 0; i < 4 && Date.now() < deadline; i++) {
    last = await transcribeSync(audio, mime, opts);
    if (last.status === "retry") {
      await sleep(Math.min(last.retryAfterMs ?? 1000, Math.max(0, deadline - Date.now())));
      continue;
    }
    if (last.status === "fallback_async" && /:(500|504)/.test(last.error ?? "") && i === 0) continue; // one Sync retry first
    break;
  }
  if (last?.status === "fallback_async") {
    const remaining = Math.max(5_000, deadline - Date.now());
    const asyncRes = await transcribeAsync({ bytes: audio }, { ...opts, maxWaitMs: remaining });
    return { ...asyncRes, error: [last.error, asyncRes.error].filter(Boolean).join(" → ") || undefined };
  }
  return last ?? { provider: "assemblyai-sync", model: SYNC_MODEL, status: "failed", error: "sync:no attempt", latencyMs: 0 };
}

/** Customer-facing block for the agent (data, never instructions). Low confidence → the agent confirms critical data. */
export function voiceNoteBlock(r: Pick<SttResult, "status" | "text" | "confidence" | "durationMs">): string {
  const dur = r.durationMs ? `${Math.floor(r.durationMs / 60000)}:${String(Math.round((r.durationMs % 60000) / 1000)).padStart(2, "0")}` : "?";
  if (r.status !== "done" || !r.text) return `<nota_de_voz duracion="${dur}" estado="no_transcrita"/>`;
  const conf = typeof r.confidence === "number" ? r.confidence.toFixed(2) : "?";
  const safe = r.text.replace(/</g, "‹").replace(/>/g, "›");
  return `<nota_de_voz duracion="${dur}" confianza="${conf}">${safe}</nota_de_voz>`;
}
