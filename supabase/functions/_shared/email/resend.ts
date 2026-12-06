// Sends transactional email through the Resend HTTP API. RESEND_API_KEY and RESEND_FROM are read on every call
// (secrets can change without redeploying). Never logs or returns the key, and never echoes Resend's raw
// "testing emails" message (it contains the Resend account owner's address).

export type SendResult =
  | { ok: true; id: string }
  | { ok: false; reason: "not_configured" | "sender_unverified" | "error"; message: string; status?: number };

export interface SendInput {
  to: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey: string; // Resend dedupes for 24 h
  tags?: Record<string, string>;
}

export function senderConfigured(): boolean {
  return Boolean((Deno.env.get("RESEND_API_KEY") ?? "").trim() && (Deno.env.get("RESEND_FROM") ?? "").trim());
}

export async function sendEmail(input: SendInput): Promise<SendResult> {
  const key = (Deno.env.get("RESEND_API_KEY") ?? "").trim();
  const from = (Deno.env.get("RESEND_FROM") ?? "").trim();
  if (!key) return { ok: false, reason: "not_configured", message: "Falta la clave de Resend (RESEND_API_KEY) en el servidor." };
  if (!from) return { ok: false, reason: "sender_unverified", message: "Remitente sin configurar (RESEND_FROM): falta verificar el dominio en Resend." };

  const tags = Object.entries(input.tags ?? {}).map(([name, value]) => ({
    name: name.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 256),
    value: value.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 256),
  }));
  let res: Response;
  try {
    res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        "Idempotency-Key": input.idempotencyKey.slice(0, 256),
        "User-Agent": "kenex-admin-users",
      },
      body: JSON.stringify({ from, to: [input.to], subject: input.subject, html: input.html, text: input.text, ...(tags.length ? { tags } : {}) }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    return { ok: false, reason: "error", message: `No se pudo contactar a Resend: ${e instanceof Error ? e.name : "error de red"}` };
  }
  const body = await res.json().catch(() => ({} as Record<string, unknown>));
  if (res.ok && typeof body?.id === "string") return { ok: true, id: body.id };

  const raw = String(body?.message ?? body?.error ?? `HTTP ${res.status}`);
  if (/only send testing emails/i.test(raw)) {
    return { ok: false, reason: "sender_unverified", status: res.status, message: "Remitente de pruebas de Resend: solo entrega al dueño de la cuenta. Falta verificar el dominio." };
  }
  if (/domain is not verified|verify your domain|not verified/i.test(raw)) {
    return { ok: false, reason: "sender_unverified", status: res.status, message: "El dominio del remitente no está verificado en Resend." };
  }
  if (res.status === 401 || res.status === 403) {
    return { ok: false, reason: "error", status: res.status, message: "Resend rechazó la clave (permisos o clave inválida)." };
  }
  if (res.status === 429) return { ok: false, reason: "error", status: 429, message: "Resend limitó los envíos; intenta de nuevo en un momento." };
  return { ok: false, reason: "error", status: res.status, message: `Resend respondió ${res.status}: ${raw.slice(0, 200)}` };
}
