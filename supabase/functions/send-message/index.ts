// A person sends a message from the admin inbox. JWT of the user; RLS decides whether they can see the
// conversation and write in it. Webchat: the insert is the delivery (the customer polls). WhatsApp/Instagram:
// same insert as write-ahead + Graph API send when the channel token exists; otherwise a clear error.
//
// Contract (docs/CAMBIOS-CONTRATO.md, "Imágenes desde el inbox"):
//  · text:       {conversation_id, client_msg_id, text}
//  · upload_url: {action:'upload_url', conversation_id, mime, bytes} → {upload_url, storage_path, content_type}
//                (the service role signs only after RLS confirms the user sees the conversation; path is
//                inbox/<COUNTRY>/<conversation_id>/<uuid>.<ext>)
//  · image:      {conversation_id, client_msg_id, kind:'image', storage_path, text?} (text = optional caption)
import { json, preflight } from "../_shared/http.ts";
import { flushOutbox } from "../_shared/meta.ts";
import { checkUpload, inboxMediaPath, isInboxMediaPath, MEDIA_LIMITS, signedUpload, storedObjectInfo } from "../_shared/media.ts";
import { serviceClient, userClient } from "../_shared/supa.ts";

const MAX_TEXT = 4000;
const MAX_CAPTION = 1000; // WhatsApp caption limit is 1,024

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
  if (!convId) return json(req, { error: "Falta la conversación" }, 400);

  // RLS: if the user cannot see it, this returns nothing.
  const { data: conv } = await db.from("conversations").select("id,country,channel_kind,inbox_id,window_expires_at").eq("id", convId).maybeSingle();
  if (!conv) return json(req, { error: "No tienes acceso a esta conversación" }, 403);

  if (body.action === "upload_url") {
    const chk = checkUpload("image", body.mime, body.bytes);
    if (!chk.ok) return json(req, { error: chk.error }, 400);
    const path = inboxMediaPath(conv.country, conv.id, chk.ext);
    try {
      const up = await signedUpload(path);
      return json(req, { upload_url: up.upload_url, storage_path: path, content_type: chk.mime, expires_in: 7200 });
    } catch (e) {
      console.error("send-message upload_url:", e instanceof Error ? e.message : e);
      return json(req, { error: "No se pudo preparar la subida de la imagen. Intenta de nuevo." }, 500);
    }
  }

  const isImage = body.kind === "image";
  if (body.kind !== undefined && body.kind !== "text" && !isImage) return json(req, { error: "Tipo de mensaje no válido" }, 400);
  const text = String(body.text ?? "").trim();
  const clientMsgId = body.client_msg_id ? String(body.client_msg_id).slice(0, 100) : crypto.randomUUID();
  if (!isImage && !text) return json(req, { error: "Falta el texto" }, 400);
  if (text.length > (isImage ? MAX_CAPTION : MAX_TEXT)) {
    return json(req, { error: isImage ? "El comentario de la imagen es muy largo (máximo 1.000 caracteres)." : "El mensaje es muy largo (máximo 4.000 caracteres)." }, 413);
  }

  // idempotency (the unique index includes created_at, so check first)
  const { data: dup } = await db.from("messages").select("id,created_at").eq("conversation_id", convId).eq("client_msg_id", clientMsgId).limit(1).maybeSingle();
  if (dup) return json(req, { message: dup, duplicate: true });

  // Image: the object must exist where upload_url put it, for this country and conversation, within limits.
  let image: { path: string; bytes: number; mime: string } | null = null;
  if (isImage) {
    const path = String(body.storage_path ?? "");
    if (!isInboxMediaPath(path, conv.country, conv.id)) return json(req, { error: "Esa imagen no pertenece a esta conversación." }, 400);
    const info = await storedObjectInfo(path).catch(() => null);
    if (!info) return json(req, { error: "La imagen no terminó de subir. Intenta de nuevo." }, 409);
    if (!(MEDIA_LIMITS.image.mimes as readonly string[]).includes(info.mime)) return json(req, { error: "Formato de imagen no admitido (JPG, PNG o WebP)." }, 400);
    if (info.bytes <= 0) return json(req, { error: "La imagen está vacía." }, 400);
    if (info.bytes > MEDIA_LIMITS.image.maxBytes) return json(req, { error: "La imagen pesa más de 8 MB." }, 413);
    image = { path, ...info };
  }

  // 0494: outside the 24 h window WhatsApp and Instagram only take an approved template (wa-templates); it opens again when the
  // customer writes (window_expires_at = last message of the customer + 24 h, trigger in the database)
  if (conv.channel_kind !== "webchat" && !(conv.window_expires_at && Date.parse(conv.window_expires_at) > Date.now())) {
    return json(req, { error: "La ventana de 24 h está cerrada: solo se puede enviar una plantilla aprobada. Se abre otra vez cuando el cliente escriba." }, 409);
  }

  if (conv.channel_kind !== "webchat") {
    const svc = serviceClient();
    const { data: inbox } = await svc.from("inboxes").select("channel_account_id").eq("id", conv.inbox_id).single();
    const { data: acc } = await svc.from("channel_accounts").select("status,token_secret_name").eq("id", inbox!.channel_account_id).single();
    const channelReady = !!(acc && acc.status === "active" && acc.token_secret_name && Deno.env.get(acc.token_secret_name));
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
    kind: isImage ? "image" : "text",
    body: text || null,
    payload: image ? { media: { mime: image.mime, bytes: image.bytes } } : undefined,
    client_msg_id: clientMsgId,
    delivery_status: conv.channel_kind === "webchat" ? "delivered" : "pending",
  }).select("id,created_at").single();
  if (error) return json(req, { error: `No se pudo guardar el mensaje: ${error.message}` }, 403);

  if (image) {
    // Same media row as customer images, so the inbox (RLS media_select) and the public chat poll render it.
    const { error: me } = await serviceClient().from("media").insert({
      message_id: msg.id, conversation_id: convId, country: conv.country, kind: "image", source: "inbox",
      storage_path: image.path, mime: image.mime, bytes: image.bytes,
    });
    if (me) {
      console.error("send-message media insert:", me.message);
      return json(req, { error: "La imagen se guardó a medias; avisa a soporte." }, 500);
    }
  }

  if (conv.channel_kind !== "webchat") {
    const svc = serviceClient();
    const { error: e2 } = await svc.schema("public").rpc("motor_outbox_enqueue", {
      p_conversation_id: convId, p_message_id: msg.id, p_message_created_at: msg.created_at, p_channel_kind: conv.channel_kind,
      // storage_path, not a URL: flushOutbox signs it at send time so retries never carry an expired link
      p_payload: image ? { kind: "image", body: text || null, payload: { storage_path: image.path } } : { kind: "text", body: text },
    });
    if (e2) return json(req, { error: `Mensaje guardado, pero no se pudo encolar el envío: ${e2.message}` }, 500);
    const r = await flushOutbox(5);
    if (r.failed) return json(req, { message: msg, warning: "El envío a Meta falló; se reintentará." }, 202);
  }
  return json(req, { message: msg });
});
