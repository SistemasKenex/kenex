// Attachments (voice notes and images): one processing path for web chat and WhatsApp (0110).
//  · Files live in the private bucket "media": webchat/<conversation_id>/<uuid>.<ext> or whatsapp/<conversation_id>/<uuid>.<ext>.
//  · Audio → AssemblyAI (assemblyai.ts: Sync API with the pinned model and keyterms, async fallback). The media row starts
//    as stt_status 'pending' and motor_claim waits for it (≤ 25 s), so the turn reads the transcript.
//  · Images → Claude as an image block, only in the turn where they arrive (see turn.ts), never the whole history.
import { KEYTERMS_VE, transcribeVoiceNote } from "./assemblyai.ts";
import { serviceClient } from "./supa.ts";

export const BUCKET = "media";

/** Upload limits (contract: docs/CAMBIOS-CONTRATO.md, "Adjuntos webchat"). Mirrored in kenex_motor.media_limits_ok. */
export const MEDIA_LIMITS = {
  image: { maxBytes: 8 * 1024 * 1024, mimes: ["image/jpeg", "image/png", "image/webp"] },
  audio: {
    maxBytes: 10 * 1024 * 1024,
    maxSeconds: 180,
    mimes: ["audio/webm", "video/webm", "audio/mp4", "audio/x-m4a", "audio/m4a", "audio/aac", "audio/ogg", "audio/opus", "audio/mpeg"],
  },
} as const;

const EXT: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp",
  "video/mp4": "mp4", "video/3gpp": "3gp", "video/quicktime": "mov",
  "application/pdf": "pdf", "application/msword": "doc", "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx", "text/plain": "txt",
  "audio/webm": "webm", "video/webm": "webm", "audio/mp4": "m4a", "audio/x-m4a": "m4a", "audio/m4a": "m4a",
  "audio/aac": "aac", "audio/ogg": "ogg", "audio/opus": "ogg", "audio/mpeg": "mp3",
};

export type MediaKind = "audio" | "image";
/** What a customer can send by WhatsApp and the inbox stores (videos and documents are only shown, never sent to the model). */
export type WaMediaKind = MediaKind | "video" | "document";

/** Files a person sends from the admin inbox besides images (Gabriel, 9-dic): PDF/Office documents and MP4 video, within
 *  WhatsApp's limits (video 16 MB; documents up to 100 MB, capped here at 25 MB). */
export const INBOX_FILE_LIMITS = {
  document: {
    maxBytes: 25 * 1024 * 1024,
    mimes: ["application/pdf", "application/msword", "application/vnd.ms-excel", "text/plain",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  },
  video: { maxBytes: 16 * 1024 * 1024, mimes: ["video/mp4", "video/3gpp"] },
} as const;

export function checkInboxFile(kind: unknown, mime: unknown, bytes: unknown):
  { ok: true; kind: "document" | "video"; mime: string; ext: string } | { ok: false; error: string } {
  if (kind !== "document" && kind !== "video") return { ok: false, error: "Tipo de archivo no válido." };
  const m = baseMime(String(mime ?? ""));
  const n = Number(bytes);
  const lim = INBOX_FILE_LIMITS[kind];
  if (!(lim.mimes as readonly string[]).includes(m)) {
    return { ok: false, error: kind === "video" ? "WhatsApp solo acepta video MP4 o 3GP." : "Formato no admitido: envía PDF, Word, Excel o texto." };
  }
  if (!Number.isFinite(n) || n <= 0) return { ok: false, error: "El archivo está vacío." };
  if (n > lim.maxBytes) return { ok: false, error: kind === "video" ? "El video pesa más de 16 MB (límite de WhatsApp)." : "El documento pesa más de 25 MB." };
  return { ok: true, kind, mime: m, ext: EXT[m] ?? "bin" };
}

export function baseMime(mime: string | null | undefined): string {
  return String(mime ?? "").toLowerCase().split(";")[0].trim();
}

/** Validates what the browser declares before signing the upload. Messages are for the customer (Spanish). */
export function checkUpload(kind: unknown, mime: unknown, bytes: unknown, durationS?: unknown):
  { ok: true; kind: MediaKind; mime: string; ext: string } | { ok: false; error: string } {
  if (kind !== "audio" && kind !== "image") return { ok: false, error: "Tipo de adjunto no válido (solo nota de voz o imagen)." };
  const m = baseMime(String(mime ?? ""));
  const n = Number(bytes);
  const lim = MEDIA_LIMITS[kind];
  if (!(lim.mimes as readonly string[]).includes(m)) {
    return {
      ok: false,
      error: kind === "image"
        ? "Formato de imagen no admitido. Envía una foto JPG, PNG o WebP."
        : "Formato de audio no admitido. Graba la nota de voz desde el chat.",
    };
  }
  if (!Number.isFinite(n) || n <= 0) return { ok: false, error: "El archivo está vacío." };
  if (n > lim.maxBytes) {
    return { ok: false, error: kind === "image" ? "La imagen pesa más de 8 MB. Envía una más liviana." : "La nota de voz pesa más de 10 MB." };
  }
  if (kind === "audio" && durationS !== undefined && durationS !== null && Number(durationS) > MEDIA_LIMITS.audio.maxSeconds + 5) {
    return { ok: false, error: "La nota de voz dura más de 3 minutos. Envía una más corta." };
  }
  return { ok: true, kind, mime: m, ext: EXT[m] ?? "bin" };
}

export function mediaPath(channel: "webchat" | "whatsapp" | "instagram", conversationId: string, ext: string): string {
  return `${channel}/${conversationId}/${crypto.randomUUID()}.${ext}`;
}

/** Images a person sends from the admin inbox: inbox/<COUNTRY>/<conversation_id>/<uuid>.<ext> (country-scoped). */
export function inboxMediaPath(country: string, conversationId: string, ext: string): string {
  return `inbox/${country}/${conversationId}/${crypto.randomUUID()}.${ext}`;
}

/** True only for a path created by inboxMediaPath for this exact country and conversation. */
export function isInboxMediaPath(path: string, country: string, conversationId: string): boolean {
  if (!/^[A-Z]{2}$/.test(country) || !/^[0-9a-f-]{36}$/.test(conversationId)) return false;
  return new RegExp(`^inbox/${country}/${conversationId}/[0-9a-f-]{36}\\.(jpg|png|webp|pdf|docx?|xlsx?|txt|mp4|3gp)$`).test(path);
}

/** Size and mime of an object as Storage recorded them (not what the browser declared); null if it does not exist. */
export async function storedObjectInfo(path: string): Promise<{ bytes: number; mime: string } | null> {
  const slash = path.lastIndexOf("/");
  const { data, error } = await serviceClient().storage.from(BUCKET).list(path.slice(0, slash), { search: path.slice(slash + 1), limit: 5 });
  if (error) throw new Error(`storage list: ${error.message}`);
  const obj = (data ?? []).find((o) => o.name === path.slice(slash + 1));
  if (!obj) return null;
  const md = (obj.metadata ?? {}) as { size?: number; mimetype?: string };
  return { bytes: Number(md.size ?? 0), mime: baseMime(md.mimetype) };
}

/** Signed upload URL (valid 2 h). The browser PUTs the raw file with its Content-Type. */
export async function signedUpload(path: string): Promise<{ upload_url: string; token: string }> {
  const { data, error } = await serviceClient().storage.from(BUCKET).createSignedUploadUrl(path);
  if (error || !data) throw new Error(`signed upload: ${error?.message ?? "no data"}`);
  return { upload_url: data.signedUrl, token: data.token };
}

/** Signed read URLs (default 1 h) for many paths at once; returns path → url. */
export async function signedReadUrls(paths: string[], seconds = 3600): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const uniq = [...new Set(paths.filter(Boolean))];
  if (!uniq.length) return out;
  const { data, error } = await serviceClient().storage.from(BUCKET).createSignedUrls(uniq, seconds);
  if (error) throw new Error(`signed urls: ${error.message}`);
  for (const d of data ?? []) if (d.path && d.signedUrl) out.set(d.path, d.signedUrl);
  return out;
}

export async function downloadMedia(path: string): Promise<Uint8Array<ArrayBuffer>> {
  const { data, error } = await serviceClient().storage.from(BUCKET).download(path);
  if (error || !data) throw new Error(`download: ${error?.message ?? "no data"}`);
  return new Uint8Array(await data.arrayBuffer());
}

export async function uploadMedia(path: string, bytes: Uint8Array<ArrayBuffer>, mime: string): Promise<void> {
  const { error } = await serviceClient().storage.from(BUCKET).upload(path, bytes, { contentType: mime, upsert: false });
  if (error) throw new Error(`upload: ${error.message}`);
}

// ── voice notes ──

/** Below this AssemblyAI confidence the note counts as unintelligible: the agent asks to repeat or write it. */
export const MIN_STT_CONFIDENCE = 0.3;

export interface AudioOutcome {
  status: string; // done | unintelligible | empty | failed | skipped | no_stt_key
  latencyMs: number;
  confidence?: number;
  durationS?: number;
  text?: string;
}

/**
 * Transcribes one media row (audio) and stores transcript / language / status / model / latency on it.
 * `bytes` avoids a second download when the caller already has the file (WhatsApp).
 */
export async function transcribeMedia(mediaId: string, bytes?: Uint8Array<ArrayBuffer>): Promise<AudioOutcome> {
  const db = serviceClient();
  const { data: md, error } = await db.from("media").select("id,storage_path,mime,duration_s").eq("id", mediaId).single();
  if (error || !md) throw new Error(`media ${mediaId}: ${error?.message ?? "not found"}`);
  const key = Deno.env.get("ASSEMBLYAI_API_KEY");
  if (!key) {
    await db.from("media").update({ stt_status: "no_stt_key" }).eq("id", mediaId);
    return { status: "no_stt_key", latencyMs: 0 };
  }
  const t0 = performance.now();
  try {
    const bin = bytes ?? await downloadMedia(md.storage_path);
    const stt = await transcribeVoiceNote(bin, md.mime ?? "audio/ogg", { apiKey: key, languageCodes: ["es"], keyterms: KEYTERMS_VE, budgetMs: 20_000 });
    const text = (stt.text ?? "").trim();
    const low = stt.status === "done" && (text.replace(/[^\p{L}\p{N}]/gu, "").length < 2 ||
      (typeof stt.confidence === "number" && stt.confidence < MIN_STT_CONFIDENCE));
    const status = low ? "unintelligible" : stt.status;
    const durationS = stt.durationMs ? Math.round(stt.durationMs / 10) / 100 : md.duration_s ?? undefined;
    await db.from("media").update({
      transcript: text || null,
      transcript_lang: "es",
      stt_status: status,
      stt_model: stt.model,
      stt_ms: stt.latencyMs,
      stt_confidence: typeof stt.confidence === "number" ? Math.round(stt.confidence * 1000) / 1000 : null,
      stt_error: stt.error ?? null,
      duration_s: durationS ?? null,
    }).eq("id", mediaId);
    return { status, latencyMs: Math.round(performance.now() - t0), confidence: stt.confidence, durationS, text };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await db.from("media").update({ stt_status: "failed", stt_error: msg.slice(0, 300) }).eq("id", mediaId);
    return { status: "failed", latencyMs: Math.round(performance.now() - t0) };
  }
}

/**
 * Wakes agent-turn when a transcription finishes (motor_claim was waiting for it). If the debounce window is still
 * open (`dueAt` in the future) it waits for it first, otherwise the claim would find nothing due. Clocks of the
 * function and the database differ a little, so an empty claim is retried a few times (≤ 3 s) before leaving it to the
 * 10-second sweep.
 */
export async function wakeAgentNow(conversationId: string, dueAt?: string | null): Promise<void> {
  const wait = dueAt ? Date.parse(dueAt) - Date.now() + 250 : 0;
  if (wait > 0) await new Promise((r) => setTimeout(r, Math.min(wait, 15_000)));
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 900));
    const res = await fetch(Deno.env.get("KENEX_AGENT_TURN_URL") ?? `${Deno.env.get("SUPABASE_URL")}/functions/v1/agent-turn`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-kenex-secret": Deno.env.get("KENEX_INTERNAL_SECRET") ?? "" },
      body: JSON.stringify({ conversation_id: conversationId }),
    });
    const out = await res.json().catch(() => null) as { claimed?: number } | null;
    if (!res.ok || (out?.claimed ?? 0) > 0) return;
  }
}

// ── images for the model ──

/** The Messages API takes ≤ 10 MB per image as base64 (≈ 7.4 MB raw); larger files go by signed URL. */
const MAX_BASE64_RAW = 7 * 1024 * 1024;

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) s += String.fromCharCode(...bytes.subarray(i, i + step));
  return btoa(s);
}

export type ImageSource =
  | { type: "base64"; media_type: "image/jpeg" | "image/png" | "image/webp"; data: string }
  | { type: "url"; url: string };

/** Image source for a Claude image block (base64 from Storage; signed URL when too big for base64). */
export async function imageSourceFor(path: string, mime: string | null, bytes: number | null): Promise<ImageSource | null> {
  const m = baseMime(mime);
  if (!["image/jpeg", "image/png", "image/webp"].includes(m)) return null;
  if ((bytes ?? 0) > MAX_BASE64_RAW) {
    const urls = await signedReadUrls([path], 600);
    const url = urls.get(path);
    return url ? { type: "url", url } : null;
  }
  const bin = await downloadMedia(path);
  return { type: "base64", media_type: m as "image/jpeg" | "image/png" | "image/webp", data: toBase64(bin) };
}

// ── WhatsApp media → same bucket + same row ──

/**
 * Stores a WhatsApp voice note or image in Storage, creates its media row and (audio) transcribes it.
 * Called right after motor_ingest; the row is created as 'pending' first so motor_claim waits for the transcript.
 */
export async function processWhatsAppMedia(opts: {
  token: string | null; graph: string; mediaId: string; mime: string; kind: WaMediaKind;
  conversationId: string; country: string; messageId: string; fileName?: string | null;
}): Promise<AudioOutcome | null> {
  const db = serviceClient();
  let m = baseMime(opts.mime) || (opts.kind === "audio" ? "audio/ogg" : opts.kind === "video" ? "video/mp4" : opts.kind === "document" ? "application/octet-stream" : "image/jpeg");
  const fromName = /\.([a-z0-9]{1,5})$/i.exec(opts.fileName ?? "")?.[1]?.toLowerCase();
  const extFor = (mime: string) => EXT[mime] ?? (fromName && /^[a-z0-9]+$/.test(fromName) ? fromName : opts.kind === "audio" ? "ogg" : opts.kind === "image" ? "jpg" : "bin");
  let path = mediaPath("whatsapp", opts.conversationId, extFor(m));
  const { data: row, error } = await db.from("media").insert({
    message_id: opts.messageId, conversation_id: opts.conversationId, country: opts.country, kind: opts.kind, source: "whatsapp",
    mime: m, stt_status: opts.kind === "audio" ? "pending" : null,
    purge_after: opts.kind === "audio" ? new Date(Date.now() + 365 * 86400_000).toISOString() : null,
  }).select("id").single();
  if (error || !row) throw new Error(`media insert: ${error?.message}`);
  if (!opts.token) {
    await db.from("media").update({ stt_status: opts.kind === "audio" ? "no_channel_token" : null }).eq("id", row.id);
    return opts.kind === "audio" ? { status: "no_channel_token", latencyMs: 0 } : null;
  }
  try {
    const meta = await fetch(`${opts.graph}/${opts.mediaId}`, { headers: { Authorization: `Bearer ${opts.token}` } }).then((r) => r.json());
    if (!meta?.url) throw new Error(`media url: ${meta?.error?.message ?? "sin url (¿vencido?)"}`);
    // videos/documents: Edge Functions keep the whole file in memory; above 40 MB it stays in WhatsApp only
    if (Number(meta.file_size) > 40 * 1024 * 1024) throw new Error(`too_big: ${meta.file_size} bytes`);
    // the webhook did not say the type (old rows): take it from WhatsApp so a PDF opens as a PDF
    if ((m === "application/octet-stream" || !opts.mime) && meta.mime_type && baseMime(meta.mime_type) !== m) {
      m = baseMime(meta.mime_type);
      path = mediaPath("whatsapp", opts.conversationId, extFor(m));
      await db.from("media").update({ mime: m }).eq("id", row.id);
    }
    const buf = await fetch(meta.url, { headers: { Authorization: `Bearer ${opts.token}` } }).then((r) => r.arrayBuffer());
    const bin = new Uint8Array(buf);
    await uploadMedia(path, bin, m);
    await db.from("media").update({ storage_path: path, bytes: bin.byteLength }).eq("id", row.id);
    return opts.kind === "audio" ? await transcribeMedia(row.id, bin) : null;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await db.from("media").update({ stt_status: opts.kind === "audio" ? "failed" : null, stt_error: msg.slice(0, 300) }).eq("id", row.id);
    return opts.kind === "audio" ? { status: "failed", latencyMs: 0 } : null;
  }
}

/**
 * Instagram (15-dic): the webhook brings a CDN link that expires, not a media id. The file is copied to Storage right away,
 * same media row as WhatsApp (audio transcribed; images to the model in that turn; videos/documents only for the advisor).
 */
export async function processUrlMedia(opts: {
  url: string; kind: WaMediaKind; conversationId: string; country: string; messageId: string; source: "instagram";
}): Promise<AudioOutcome | null> {
  const db = serviceClient();
  const { data: row, error } = await db.from("media").insert({
    message_id: opts.messageId, conversation_id: opts.conversationId, country: opts.country, kind: opts.kind, source: opts.source,
    mime: null, stt_status: opts.kind === "audio" ? "pending" : null,
    purge_after: opts.kind === "audio" ? new Date(Date.now() + 365 * 86400_000).toISOString() : null,
  }).select("id").single();
  if (error || !row) throw new Error(`media insert: ${error?.message}`);
  try {
    const res = await fetch(opts.url, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`descarga ${res.status}`);
    if (Number(res.headers.get("content-length")) > 40 * 1024 * 1024) throw new Error("too_big");
    const fallback = opts.kind === "audio" ? "audio/mp4" : opts.kind === "video" ? "video/mp4" : opts.kind === "image" ? "image/jpeg" : "application/octet-stream";
    const m = baseMime(res.headers.get("content-type")) || fallback;
    const bin = new Uint8Array(await res.arrayBuffer());
    if (bin.byteLength > 40 * 1024 * 1024) throw new Error("too_big");
    const path = mediaPath(opts.source, opts.conversationId, EXT[m] ?? (opts.kind === "image" ? "jpg" : opts.kind === "audio" ? "m4a" : opts.kind === "video" ? "mp4" : "bin"));
    await uploadMedia(path, bin, m);
    await db.from("media").update({ storage_path: path, bytes: bin.byteLength, mime: m }).eq("id", row.id);
    return opts.kind === "audio" ? await transcribeMedia(row.id, bin) : null;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await db.from("media").update({ stt_status: opts.kind === "audio" ? "failed" : null, stt_error: msg.slice(0, 300) }).eq("id", row.id);
    return opts.kind === "audio" ? { status: "failed", latencyMs: 0 } : null;
  }
}
