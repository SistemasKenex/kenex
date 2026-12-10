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
//  · document/video (9-dic): upload_url with kind:'document'|'video'; then {conversation_id, client_msg_id, kind, storage_path,
//                file_name?, text?}. WhatsApp only.
import { asyncIfAsked } from "../_shared/async_call.ts";
import { background, hasInternalSecret, json, preflight } from "../_shared/http.ts";
import { flushOutbox } from "../_shared/meta.ts";
import { checkInboxFile, checkUpload, INBOX_FILE_LIMITS, inboxMediaPath, isInboxMediaPath, MEDIA_LIMITS, signedUpload, storedObjectInfo } from "../_shared/media.ts";
import { serviceClient, userClient } from "../_shared/supa.ts";

const MAX_TEXT = 4000;
const MAX_CAPTION = 1000; // WhatsApp caption limit is 1,024

// 0526: calls from the database answer at once and run in the background (see _shared/async_call.ts)
const serve = (h: (req: Request) => Promise<Response>) =>
  Deno.serve(async (req) => (await asyncIfAsked(req, h, undefined, 60)) ?? h(req));

serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json(req, { error: "Método no permitido" }, 405);
  // 0525: the sweep (every 10 s) drains the outbox here, apart from the AI turns, so nothing waits behind them
  if (hasInternalSecret(req)) {
    const b = await req.clone().json().catch(() => ({}));
    if (b.flush) return json(req, await flushOutbox(Math.min(Number(b.limit ?? 30), 60), { debug: !!b.debug }));
  }
  const db = userClient(req);
  if (!db) return json(req, { error: "Inicia sesión" }, 401);
  const { data: auth } = await db.auth.getUser();
  if (!auth?.user) return json(req, { error: "Sesión inválida" }, 401);
  const body = await req.json().catch(() => ({}));
  const convId = String(body.conversation_id ?? "");
  if (!convId) return json(req, { error: "Falta la conversación" }, 400);

  // RLS: if the user cannot see it, this returns nothing.
  let { data: conv } = await db.from("conversations").select("id,country,channel_kind,inbox_id,window_expires_at").eq("id", convId).maybeSingle();
  if (!conv) return json(req, { error: "No tienes acceso a esta conversación" }, 403);
  // 0507: the advisor picks another channel this customer already used (WhatsApp / web chat); from now on it answers there
  if (body.action !== "upload_url" && typeof body.via === "string" && body.via && body.via !== conv.channel_kind) {
    const { error: ve } = await db.rpc("conversation_use_channel", { p_conversation_id: convId, p_channel_kind: body.via });
    if (ve) return json(req, { error: ve.message }, 400);
    ({ data: conv } = await db.from("conversations").select("id,country,channel_kind,inbox_id,window_expires_at").eq("id", convId).maybeSingle());
    if (!conv) return json(req, { error: "No tienes acceso a esta conversación" }, 403);
  }

  if (body.action === "upload_url") {
    const fileKind = body.kind === "document" || body.kind === "video" ? body.kind : "image";
    if (fileKind !== "image" && conv.channel_kind !== "whatsapp") return json(req, { error: "Los documentos y videos solo se envían por WhatsApp." }, 400);
    const chk = fileKind === "image" ? checkUpload("image", body.mime, body.bytes) : checkInboxFile(fileKind, body.mime, body.bytes);
    if (!chk.ok) return json(req, { error: chk.error }, 400);
    const path = inboxMediaPath(conv.country, conv.id, chk.ext);
    try {
      const up = await signedUpload(path);
      return json(req, { upload_url: up.upload_url, storage_path: path, content_type: chk.mime, expires_in: 7200 });
    } catch (e) {
      console.error("send-message upload_url:", e instanceof Error ? e.message : e);
      return json(req, { error: "No se pudo preparar la subida del archivo. Intenta de nuevo." }, 500);
    }
  }

  const isImage = body.kind === "image";
  const isFile = body.kind === "document" || body.kind === "video";
  if (body.kind !== undefined && body.kind !== "text" && !isImage && !isFile) return json(req, { error: "Tipo de mensaje no válido" }, 400);
  if (isFile && conv.channel_kind !== "whatsapp") return json(req, { error: "Los documentos y videos solo se envían por WhatsApp." }, 400);
  const fileName = isFile ? String(body.file_name ?? "").replace(/[\\/\r\n]/g, " ").trim().slice(0, 200) || null : null;
  const text = String(body.text ?? "").trim();
  const clientMsgId = body.client_msg_id ? String(body.client_msg_id).slice(0, 100) : crypto.randomUUID();
  if (!isImage && !isFile && !text) return json(req, { error: "Falta el texto" }, 400);
  if (text.length > (isImage || isFile ? MAX_CAPTION : MAX_TEXT)) {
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
  if (isFile) {
    const kind = body.kind as "document" | "video";
    const path = String(body.storage_path ?? "");
    if (!isInboxMediaPath(path, conv.country, conv.id)) return json(req, { error: "Ese archivo no pertenece a esta conversación." }, 400);
    const info = await storedObjectInfo(path).catch(() => null);
    if (!info) return json(req, { error: "El archivo no terminó de subir. Intenta de nuevo." }, 409);
    if (!(INBOX_FILE_LIMITS[kind].mimes as readonly string[]).includes(info.mime)) return json(req, { error: "Formato de archivo no admitido." }, 400);
    if (info.bytes <= 0) return json(req, { error: "El archivo está vacío." }, 400);
    if (info.bytes > INBOX_FILE_LIMITS[kind].maxBytes) return json(req, { error: "El archivo pesa más de lo que permite WhatsApp." }, 413);
    image = { path, ...info };
  }
  const msgKind = isImage ? "image" : isFile ? String(body.kind) : "text";

  // 0548: reply quoting a message of this conversation (RLS: only one the advisor sees). WhatsApp needs its wamid.
  let replyTo: Record<string, unknown> | null = null;
  if (body.reply_to) {
    const { data: q } = await db.from("messages").select("id,external_id").eq("conversation_id", convId).eq("id", String(body.reply_to)).maybeSingle();
    if (!q) return json(req, { error: "El mensaje que quieres responder ya no está en esta conversación." }, 400);
    if (conv.channel_kind === "whatsapp" && !q.external_id) return json(req, { error: "Ese mensaje no se puede citar en WhatsApp; envía la respuesta sin citar." }, 400);
    if (q.external_id) {
      const { data: snap } = await serviceClient().rpc("motor_reply_ref", { p_conversation_id: convId, p_wamid: q.external_id });
      replyTo = (snap as Record<string, unknown> | null) ?? { wamid: q.external_id, id: q.id };
    } else replyTo = { id: q.id };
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
    kind: msgKind,
    body: text || null,
    payload: image || replyTo
      ? { ...(image ? { media: { mime: image.mime, bytes: image.bytes }, ...(fileName ? { filename: fileName } : {}) } : {}), ...(replyTo ? { reply_to: replyTo } : {}) }
      : undefined,
    client_msg_id: clientMsgId,
    delivery_status: conv.channel_kind === "webchat" ? "delivered" : "pending",
  }).select("id,created_at").single();
  if (error) return json(req, { error: `No se pudo guardar el mensaje: ${error.message}` }, 403);

  if (image) {
    // Same media row as customer images, so the inbox (RLS media_select) and the public chat poll render it.
    const { error: me } = await serviceClient().from("media").insert({
      message_id: msg.id, conversation_id: convId, country: conv.country, kind: msgKind, source: "inbox",
      storage_path: image.path, mime: image.mime, bytes: image.bytes,
    });
    if (me) {
      console.error("send-message media insert:", me.message);
      return json(req, { error: "El archivo se guardó a medias; avisa a soporte." }, 500);
    }
  }

  if (conv.channel_kind !== "webchat") {
    const svc = serviceClient();
    const { error: e2 } = await svc.schema("public").rpc("motor_outbox_enqueue", {
      p_conversation_id: convId, p_message_id: msg.id, p_message_created_at: msg.created_at, p_channel_kind: conv.channel_kind,
      // storage_path, not a URL: flushOutbox signs it at send time so retries never carry an expired link
      p_payload: {
        ...(image ? { kind: msgKind, body: text || null, payload: { storage_path: image.path, ...(fileName ? { filename: fileName } : {}) } } : { kind: "text", body: text }),
        ...(replyTo?.wamid ? { reply_wamid: replyTo.wamid } : {}),
      },
    });
    if (e2) return json(req, { error: `Mensaje guardado, pero no se pudo encolar el envío: ${e2.message}` }, 500);
    // 0525: send only this message, after answering (the advisor no longer waits for the queue); the status arrives by realtime
    background(flushOutbox(1, { messageIds: [msg.id] }));
  }
  return json(req, { message: msg });
});
