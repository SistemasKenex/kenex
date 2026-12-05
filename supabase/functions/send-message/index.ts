// A person sends a message from the admin inbox. JWT of the user; RLS decides whether they can see the
// conversation and write in it. Webchat: the insert is the delivery (the customer polls). WhatsApp/Instagram:
// same insert as write-ahead + Graph API send when the channel token exists; otherwise a clear error.
import { json, preflight } from "../_shared/http.ts";
import { flushOutbox } from "../_shared/meta.ts";
import { serviceClient, userClient } from "../_shared/supa.ts";

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json(req, { error: "Método no permitido" }, 405);
  const db = userClient(req);
  if (!db) return json(req, { error: "Inicia sesión" }, 401);
  const { data: auth } = await db.auth.getUser();
  if (!auth?.user) return json(req, { error: "Sesión inválida" }, 401);
  const body = await req.json().catch(() => ({}));
  const convId = String(body.conversation_id ?? "");
  const text = String(body.text ?? "").trim();
  const clientMsgId = body.client_msg_id ? String(body.client_msg_id).slice(0, 100) : crypto.randomUUID();
  if (!convId || !text) return json(req, { error: "Faltan la conversación o el texto" }, 400);
  if (text.length > 4000) return json(req, { error: "El mensaje es muy largo (máximo 4.000 caracteres)." }, 413);

  // RLS: if the user cannot see it, this returns nothing.
  const { data: conv } = await db.from("conversations").select("id,country,channel_kind,inbox_id").eq("id", convId).maybeSingle();
  if (!conv) return json(req, { error: "No tienes acceso a esta conversación" }, 403);

  // idempotency (the unique index includes created_at, so check first)
  const { data: dup } = await db.from("messages").select("id,created_at").eq("conversation_id", convId).eq("client_msg_id", clientMsgId).limit(1).maybeSingle();
  if (dup) return json(req, { message: dup, duplicate: true });

  let channelReady = true;
  if (conv.channel_kind !== "webchat") {
    const svc = serviceClient();
    const { data: inbox } = await svc.from("inboxes").select("channel_account_id").eq("id", conv.inbox_id).single();
    const { data: acc } = await svc.from("channel_accounts").select("status,token_secret_name").eq("id", inbox!.channel_account_id).single();
    channelReady = !!(acc && acc.status === "active" && acc.token_secret_name && Deno.env.get(acc.token_secret_name));
    if (!channelReady) {
      return json(req, { error: `El canal ${conv.channel_kind === "whatsapp" ? "WhatsApp" : "Instagram"} aún no tiene el token de Meta configurado; no se puede enviar todavía.` }, 409);
    }
  }

  const { data: msg, error } = await db.from("messages").insert({
    conversation_id: convId,
    country: conv.country,
    direction: "out",
    author_type: "user",
    author_id: auth.user.id,
    kind: "text",
    body: text,
    client_msg_id: clientMsgId,
    delivery_status: conv.channel_kind === "webchat" ? "delivered" : "pending",
  }).select("id,created_at").single();
  if (error) return json(req, { error: `No se pudo guardar el mensaje: ${error.message}` }, 403);

  if (conv.channel_kind !== "webchat") {
    const svc = serviceClient();
    const { error: e2 } = await svc.schema("public").rpc("motor_outbox_enqueue", {
      p_conversation_id: convId, p_message_id: msg.id, p_message_created_at: msg.created_at, p_channel_kind: conv.channel_kind,
      p_payload: { kind: "text", body: text },
    });
    if (e2) return json(req, { error: `Mensaje guardado, pero no se pudo encolar el envío: ${e2.message}` }, 500);
    const r = await flushOutbox(5);
    if (r.failed) return json(req, { message: msg, warning: "El envío a Meta falló; se reintentará." }, 202);
  }
  return json(req, { message: msg });
});
