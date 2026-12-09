// 0526: calls from the database (motor_call → pg_net) answer at once and do the work in the background.
// pg_net sends its queue in batches and waits for the slowest call of a batch before sending the next one: one sync
// of 60–120 s held every other call (outbox drain, AI turns, crons) for up to a minute. motor_call marks its calls with
// `x-kenex-async: 1`; manual calls without the header still run synchronously and return the result.
// `lockKey` keeps two runs of the same job from overlapping (the batch wait used to serialize them by accident).
import { background, hasInternalSecret, json } from "./http.ts";
import { rpc } from "./supa.ts";

export async function asyncIfAsked(
  req: Request,
  handle: (req: Request) => Promise<Response>,
  lockKey?: (body: Record<string, unknown>) => string | null,
  lockSeconds = 400,
): Promise<Response | null> {
  if (req.headers.get("x-kenex-async") !== "1" || !hasInternalSecret(req)) return null;
  const text = await req.text();
  let body: Record<string, unknown> = {};
  try { body = text ? JSON.parse(text) : {}; } catch { /* the handler answers bad JSON */ }
  const lock = lockKey ? lockKey(body) : null;
  if (lock) {
    const ok = await rpc<boolean>("motor_lock_try", { p_name: lock, p_seconds: lockSeconds }).catch(() => true);
    if (!ok) return json(req, { skipped: "busy", lock }, 200);
  }
  const headers = new Headers(req.headers);
  headers.delete("x-kenex-async");
  const inner = new Request(req.url, { method: req.method, headers, body: text });
  background((async () => {
    try {
      const r = await handle(inner);
      if (r.status >= 400) console.error(`async ${new URL(req.url).pathname} ${r.status}:`, (await r.text()).slice(0, 300));
    } finally {
      if (lock) await rpc("motor_lock_release", { p_name: lock }).catch(() => undefined);
    }
  })());
  return json(req, { accepted: true, ...(lock ? { lock } : {}) }, 202);
}
