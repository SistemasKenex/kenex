// Meta webhook (WhatsApp Cloud API + Instagram). GET = verification; POST = signature check (X-Hub-Signature-256
// with META_APP_SECRET), write-ahead of the raw body, 200 immediately, processing after the response
// (and again by the sweep if this instance dies). Inbound dedupe by wamid/mid happens in motor_ingest.
import { background, json } from "../_shared/http.ts";
import { processMetaBody, validMetaSignature } from "../_shared/meta.ts";
import { rpc } from "../_shared/supa.ts";

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === "GET") {
    const verify = Deno.env.get("META_VERIFY_TOKEN");
    if (!verify) return new Response("webhook not configured", { status: 503 });
    if (url.searchParams.get("hub.mode") === "subscribe" && url.searchParams.get("hub.verify_token") === verify) {
      return new Response(url.searchParams.get("hub.challenge") ?? "", { status: 200 });
    }
    return new Response("forbidden", { status: 403 });
  }
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
  const raw = await req.text();
  if (!Deno.env.get("META_APP_SECRET")) return new Response("webhook not configured", { status: 503 });
  if (!(await validMetaSignature(raw, req.headers.get("x-hub-signature-256")))) return new Response("bad signature", { status: 401 });
  let body: any;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response("bad json", { status: 400 });
  }
  const id = await rpc<string>("motor_webhook_store", { p_source: "meta", p_body: body });
  background((async () => {
    try {
      await processMetaBody(body);
      await rpc("motor_webhook_done", { p_id: id, p_error: null });
    } catch (e) {
      await rpc("motor_webhook_done", { p_id: id, p_error: String((e as Error).message).slice(0, 500) });
    }
  })());
  return json(req, { ok: true });
});
