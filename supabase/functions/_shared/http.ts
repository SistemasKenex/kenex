// HTTP helpers shared by the Edge Functions: CORS, JSON responses, internal secret check.

const DEFAULT_ORIGINS = [/^http:\/\/localhost(:\d+)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?$/, /^https:\/\/kenex\.vercel\.app$/, /^https:\/\/kenex-[a-z0-9-]+-kenextrading\.vercel\.app$/];
// Other origins (custom domain, store sites embedding the chat): KENEX_ALLOWED_ORIGINS, comma-separated.

function allowedOrigin(origin: string | null): string | null {
  if (!origin) return null;
  const extra = (Deno.env.get("KENEX_ALLOWED_ORIGINS") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (extra.includes(origin) || DEFAULT_ORIGINS.some((r) => r.test(origin))) return origin;
  return null;
}

export function corsHeaders(req: Request): Record<string, string> {
  const origin = allowedOrigin(req.headers.get("origin"));
  return {
    ...(origin ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {}),
    "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-kenex-secret",
    "Access-Control-Max-Age": "86400",
  };
}

export function preflight(req: Request): Response | null {
  return req.method === "OPTIONS" ? new Response("ok", { headers: corsHeaders(req) }) : null;
}

export function json(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/** Constant-time comparison of the internal secret header. */
export function hasInternalSecret(req: Request): boolean {
  const expected = Deno.env.get("KENEX_INTERNAL_SECRET") ?? "";
  const got = req.headers.get("x-kenex-secret") ?? "";
  if (!expected || got.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function clientIp(req: Request): string {
  return (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || req.headers.get("cf-connecting-ip") || "unknown";
}

/** Runs work after the response (Supabase Edge Runtime); falls back to fire-and-forget locally. */
export function background(p: Promise<unknown>): void {
  const rt = (globalThis as any).EdgeRuntime;
  const safe = p.catch((e) => console.error("background task failed:", e instanceof Error ? e.message : e));
  if (rt?.waitUntil) rt.waitUntil(safe);
}
