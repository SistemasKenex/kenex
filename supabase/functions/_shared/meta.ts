// Meta (WhatsApp Cloud API + Instagram Messaging): webhook signature, event processing and outbox sending.
// Tokens are read from the Edge Function secret NAMED in channel_accounts.token_secret_name (never stored in tables).
// Until the tokens exist, inbound events are stored and processed (text) and outbound sends fail with a clear error.
import { processWhatsAppMedia, signedReadUrls, type WaMediaKind, wakeAgentNow } from "./media.ts";
import { cartChange, cartEvent } from "./cart.ts";
import { rpc, serviceClient } from "./supa.ts";
import { activeConversationId, isActiveConversationConflict } from "./active_conversation.ts";

const GRAPH = "https://graph.facebook.com/v23.0";

export async function validMetaSignature(rawBody: string, header: string | null): Promise<boolean> {
  const secret = Deno.env.get("META_APP_SECRET");
  if (!secret || !header?.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody)));
  const hex = [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
  const got = header.slice(7);
  if (got.length !== hex.length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

/** Text of a product card for channels without native cards: title, USD price, Bs reference (if any), link. */
function cardCaption(c: any): string {
  return [c?.title, c?.price_usd != null ? `${c.price_usd} USD` : null, c?.bs_label ?? null, c?.url].filter(Boolean).join("\n");
}

/** WhatsApp bold is *one* asterisk: the model sometimes writes **markdown** (31 of 4.837 replies, 8-dic). */
export function toWhatsAppText(text: string): string {
  return text.replace(/\*\*([^*\n]+?)\*\*/g, "*$1*").replace(/__([^_\n]+?)__/g, "_$1_");
}
/** Instagram shows no formatting: markdown bold becomes plain text. */
export function toPlainText(text: string): string {
  return text.replace(/\*\*([^*\n]+?)\*\*/g, "$1");
}

/**
 * What a WhatsApp message says when it is not text: a location, a shared contact or a sticker reach the inbox and Nova as
 * readable text (they used to arrive as «[location]»). Reactions return null: they are not a message to answer.
 */
export function waMessageText(m: any): string | null {
  if (m.type === "reaction") return null;
  if (m.type === "location" && m.location) {
    const l = m.location;
    const where = [l.name, l.address].filter(Boolean).join(", ");
    return `📍 Ubicación compartida${where ? `: ${where}` : ""}\nhttps://maps.google.com/?q=${l.latitude},${l.longitude}`;
  }
  if (m.type === "contacts" && Array.isArray(m.contacts)) {
    return m.contacts.map((c: any) => `👤 Contacto compartido: ${c.name?.formatted_name ?? ""} ${(c.phones ?? []).map((ph: any) => ph.phone).join(", ")}`.trim()).join("\n");
  }
  if (m.type === "sticker") return "[sticker]";
  if (m.type === "unsupported" || m.type === "system") return null;
  return m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? m.image?.caption ?? m.video?.caption ??
    m.document?.caption ?? null;
}

function tokenFor(account: { token_secret_name: string | null }): string | null {
  return account.token_secret_name ? Deno.env.get(account.token_secret_name) ?? null : null;
}

async function findOrCreateConversation(account: any, externalId: string, name: string | null, phoneE164: string | null) {
  const db = serviceClient();
  const { data: inbox } = await db.from("inboxes").select("id,country,brand").eq("channel_account_id", account.id).eq("active", true).limit(1).maybeSingle();
  if (!inbox) throw new Error(`no inbox for channel account ${account.id}`);
  let contactId: string;
  const { data: ident } = await db.from("contact_identities").select("contact_id").eq("channel_account_id", account.id).eq("external_id", externalId).maybeSingle();
  if (ident) contactId = ident.contact_id;
  else {
    // the same number may already be a contact (web chat, Odoo link, an earlier channel): reuse it so history, orders
    // and identity stay in one place instead of a duplicate per channel
    const { data: same } = phoneE164
      ? await db.from("contacts").select("id").eq("country", inbox.country).eq("phone_e164", phoneE164).is("merged_into", null)
        .order("created_at", { ascending: true }).limit(1).maybeSingle()
      : { data: null };
    if (same) contactId = same.id;
    else {
      const { data: ct, error } = await db.from("contacts").insert({ country: inbox.country, name, phone_e164: phoneE164, attrs: { source: account.kind } }).select("id").single();
      if (error) throw new Error(`contact insert: ${error.message}`);
      contactId = ct.id;
    }
    const { error: e2 } = await db.from("contact_identities").insert({ contact_id: contactId, channel_account_id: account.id, external_id: externalId, verified_level: account.kind === "whatsapp" ? 1 : 0 });
    if (e2 && !/duplicate/.test(e2.message)) throw new Error(`identity insert: ${e2.message}`);
  }
  const open = await activeConversationId(db, contactId, inbox.id);
  if (open) return { conversationId: open, inbox };
  // 0507: the customer already has an open conversation of this brand in another channel (web chat): it continues there,
  // now answering through this channel, instead of a second conversation for the same person
  const { data: other } = await db.rpc("motor_contact_open_conversation", { p_contact_id: contactId, p_brand: inbox.brand, p_country: inbox.country });
  if (other) {
    await db.rpc("motor_conversation_use_channel", { p_conversation_id: other, p_inbox_id: inbox.id, p_channel_kind: account.kind, p_reason: "inbound" });
    return { conversationId: other as string, inbox };
  }
  // 0557: the customer's latest case of this brand was resolved within reopen_same_case_hours (default 24), or it is the
  // 0492 case (reply to a shipping notice within 15 days): that closed conversation reopens (motor_ingest moves it to the
  // first stage and picks the advisor), answering through this channel, instead of a new one
  const { data: back } = await db.rpc("motor_returning_conversation", { p_contact_id: contactId, p_brand: inbox.brand, p_country: inbox.country });
  if (back) {
    await db.rpc("motor_conversation_use_channel", { p_conversation_id: back, p_inbox_id: inbox.id, p_channel_kind: account.kind, p_reason: "inbound" });
    return { conversationId: back as string, inbox };
  }
  const { data: conv, error } = await db.from("conversations").insert({
    country: inbox.country, brand: inbox.brand, inbox_id: inbox.id, contact_id: contactId, channel_kind: account.kind, handled_by: "ai",
  }).select("id").single();
  if (error) {
    // 0559: another message of this customer created it a moment ago: continue in that one
    const won = isActiveConversationConflict(error) ? await activeConversationId(db, contactId, inbox.id) : null;
    if (won) return { conversationId: won, inbox };
    throw new Error(`conversation insert: ${error.message}`);
  }
  return { conversationId: conv.id as string, inbox };
}

/** Processes one stored webhook body (idempotent: inbound dedupe is in motor_ingest). */
export async function processMetaBody(body: any): Promise<number> {
  const db = serviceClient();
  let n = 0;
  for (const entry of body?.entry ?? []) {
    // WhatsApp
    for (const change of entry.changes ?? []) {
      const v = change.value ?? {};
      // template review / quality / category changes (0488)
      if (["message_template_status_update", "message_template_quality_update", "template_category_update"].includes(change.field) && v.message_template_id) {
        await rpc("motor_template_event", { p_meta_id: String(v.message_template_id), p_field: change.field, p_value: v }).catch((e) => console.error("template event:", (e as Error).message));
        continue;
      }
      const phoneNumberId = v.metadata?.phone_number_id;
      if (phoneNumberId && Array.isArray(v.messages)) {
        const { data: account } = await db.from("channel_accounts").select("id,kind,token_secret_name").eq("kind", "whatsapp").eq("external_id", phoneNumberId).maybeSingle();
        if (!account) continue;
        for (const m of v.messages) {
          // 0548: a reaction lands on the message it reacts to (an empty emoji removes it), like WhatsApp
          if (m.type === "reaction") {
            if (m.reaction?.message_id) await rpc("motor_message_reaction", { p_wamid: String(m.reaction.message_id), p_emoji: String(m.reaction.emoji ?? "") }).catch((e) => console.error("reaction:", (e as Error).message));
            continue;
          }
          if (m.type === "unsupported" || m.type === "system") continue;
          const waId = String(m.from);
          const name = v.contacts?.find((c: any) => c.wa_id === waId)?.profile?.name ?? null;
          const { conversationId, inbox } = await findOrCreateConversation(account, waId, name, `+${waId.replace(/\D/g, "")}`);
          // "Agregar al carrito" reply button of a product card → cart_add (dedupe by wamid in the event ingest)
          const replyId: string = m.interactive?.button_reply?.id ?? "";
          if (replyId.startsWith("cart_add:")) {
            const gid = replyId.slice("cart_add:".length);
            const variant = await rpc<any>("motor_cart_variant", { p_conversation_id: conversationId, p_variant_gid: gid });
            if (variant) {
              const ev = await cartEvent(conversationId, `wa:${phoneNumberId}`, m.id, "add", gid, 1, variant);
              if (!ev.duplicate) await cartChange(conversationId, gid, 1, "add", "contact");
              n++;
              continue;
            }
          }
          const kind = m.type === "text" || m.type === "button" || m.type === "interactive" ? "text" : m.type === "audio" ? "audio" : m.type === "image" ? "image" : m.type === "video" ? "video" : m.type === "document" ? "document" : "text";
          const text = waMessageText(m) ?? (kind === "text" ? `[${m.type}]` : null);
          // 0548: the customer answered a specific message: keep a snapshot of it (inbox quote, Nova context)
          const replyTo = m.context?.id ? await rpc<any>("motor_reply_ref", { p_conversation_id: conversationId, p_wamid: String(m.context.id) }).catch(() => ({ wamid: String(m.context.id) })) : null;
          const r = await rpc<any>("motor_ingest", {
            p_conversation_id: conversationId, p_source: `wa:${phoneNumberId}`, p_external_key: m.id, p_kind: kind, p_body: text,
            p_payload: {
              wa_type: m.type, media_id: m.audio?.id ?? m.image?.id ?? m.video?.id ?? m.document?.id ?? null,
              mime: m.audio?.mime_type ?? m.image?.mime_type ?? m.video?.mime_type ?? m.document?.mime_type ?? null,
              ...(m.document?.filename ? { filename: String(m.document.filename).slice(0, 200) } : {}),
              ...(replyTo ? { reply_to: replyTo } : {}),
            },
            p_client_msg_id: null, p_external_id: m.id,
          });
          // voice notes and images: same path as the web chat (Storage + media row + transcription; images go to the model).
          // Videos and documents (9-dic): stored too, so the advisor can open them; the model only sees "[video]"/"[documento]".
          const waMedia = kind === "audio" ? m.audio : kind === "image" ? m.image : kind === "video" ? m.video : kind === "document" ? m.document : null;
          if (!r.duplicate && waMedia?.id) {
            const out = await processWhatsAppMedia({
              token: tokenFor(account), graph: GRAPH, mediaId: waMedia.id, mime: waMedia.mime_type ?? (kind === "audio" ? "audio/ogg" : kind === "image" ? "image/jpeg" : ""),
              kind: kind as WaMediaKind, conversationId, country: inbox.country, messageId: r.message_id, fileName: m.document?.filename ?? null,
            }).catch((e) => { console.error("wa media:", e.message); return null; });
            if (out && (r.ai_active ?? r.handled_by === "ai")) await wakeAgentNow(conversationId, r.due_at).catch(() => {});
          }
          n++;
        }
      }
      if (Array.isArray(v.statuses)) {
        for (const s of v.statuses) {
          const since = new Date(Date.now() - 7 * 86400_000).toISOString();
          await db.from("messages").update({ delivery_status: s.status }).eq("external_id", s.id).gte("created_at", since);
          // campaign recipients (0488): the wamid of a template sent by the runner
          const err = s.errors?.[0];
          // PEN-15652 (10-dic): keep Meta's reason on the message, so the inbox can say why it was not delivered
          if (s.status === "failed" && err) {
            await rpc("motor_message_delivery_error", {
              p_wamid: s.id, p_since: since,
              p_error: { code: err.code ?? null, title: err.title ?? err.message ?? null, details: err.error_data?.details ?? null },
            }).catch((e) => console.error("delivery error:", (e as Error).message));
          }
          await rpc("motor_campaign_status", {
            p_wamid: s.id, p_status: s.status, p_ts: s.timestamp ? new Date(Number(s.timestamp) * 1000).toISOString() : null,
            p_error_code: err?.code ?? null, p_error: err ? (err.error_data?.details ?? err.message ?? err.title ?? null) : null,
            p_pricing_category: s.pricing?.category ?? null, p_billable: s.pricing?.billable ?? null,
          }).catch((e) => console.error("campaign status:", (e as Error).message));
        }
      }
    }
    // Instagram
    for (const ev of entry.messaging ?? []) {
      if (!ev.message || ev.message.is_echo) continue;
      const { data: account } = await db.from("channel_accounts").select("id,kind,token_secret_name").eq("kind", "instagram").eq("external_id", String(entry.id)).maybeSingle();
      if (!account) continue;
      const { conversationId } = await findOrCreateConversation(account, String(ev.sender.id), null, null);
      await rpc("motor_ingest", {
        p_conversation_id: conversationId, p_source: `ig:${entry.id}`, p_external_key: ev.message.mid, p_kind: ev.message.text ? "text" : "image",
        p_body: ev.message.text ?? null, p_payload: { attachments: ev.message.attachments ?? null }, p_client_msg_id: null, p_external_id: ev.message.mid,
      });
      n++;
    }
  }
  return n;
}

/** Videos/documents customers sent before 9-dic were never downloaded: fetch them now from WhatsApp (media ids live ~30 days). */
export async function backfillWhatsAppMedia(days = 25, limit = 40): Promise<{ checked: number; stored: number; failed: number }> {
  const db = serviceClient();
  const { data: msgs, error } = await db.from("messages").select("id,conversation_id,country,kind,payload,created_at")
    .in("kind", ["video", "document"]).eq("direction", "in").gte("created_at", new Date(Date.now() - days * 86400_000).toISOString())
    .order("created_at", { ascending: false }).limit(500);
  if (error) throw new Error(`backfill messages: ${error.message}`);
  const ids = (msgs ?? []).map((m) => m.id);
  const have = new Set<string>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data } = await db.from("media").select("message_id").in("message_id", ids.slice(i, i + 100));
    for (const r of data ?? []) have.add(r.message_id as string);
  }
  const todo = (msgs ?? []).filter((m) => !have.has(m.id) && m.payload?.media_id).slice(0, limit);
  let stored = 0, failed = 0;
  const tokens = new Map<string, string | null>();
  for (const m of todo) {
    const { data: conv } = await db.from("conversations").select("inbox_id").eq("id", m.conversation_id).single();
    const { data: inbox } = await db.from("inboxes").select("channel_account_id").eq("id", conv!.inbox_id).single();
    if (!tokens.has(inbox!.channel_account_id)) {
      const { data: acc } = await db.from("channel_accounts").select("id,kind,token_secret_name").eq("id", inbox!.channel_account_id).single();
      tokens.set(inbox!.channel_account_id, acc?.kind === "whatsapp" ? tokenFor(acc) : null);
    }
    const token = tokens.get(inbox!.channel_account_id) ?? null;
    if (!token) { failed++; continue; }
    await processWhatsAppMedia({
      token, graph: GRAPH, mediaId: String(m.payload.media_id), mime: String(m.payload.mime ?? ""), kind: m.kind as WaMediaKind,
      conversationId: m.conversation_id, country: m.country, messageId: m.id, fileName: m.payload.filename ?? null,
    }).catch(() => null);
    const { data: md } = await db.from("media").select("storage_path").eq("message_id", m.id).maybeSingle();
    if (md?.storage_path) stored++; else failed++;
  }
  return { checked: todo.length, stored, failed };
}

export async function processPendingWebhooks(limit = 20): Promise<number> {
  const rows = await rpc<any[]>("motor_webhook_pending", { p_limit: limit });
  let n = 0;
  for (const ev of rows ?? []) {
    try {
      n += await processMetaBody(ev.body);
      await rpc("motor_webhook_done", { p_id: ev.id, p_error: null });
    } catch (e) {
      await rpc("motor_webhook_done", { p_id: ev.id, p_error: String((e as Error).message).slice(0, 500) });
    }
  }
  return n;
}

/** Sends pending outbox rows (WhatsApp/Instagram). */
/** Sends pending outbox rows to Meta. 0525: `messageIds` claims only those messages (send-message: the advisor's own);
 *  conversations go out 4 at a time (each one in order) instead of one row at a time, and every Meta call has a 20 s timeout so a hung request cannot
 *  freeze the batch. */
export async function flushOutbox(limit = 20, opts: { messageIds?: string[]; debug?: boolean } = {}): Promise<{ sent: number; failed: number; timings?: unknown[] }> {
  const rows = opts.messageIds?.length
    ? await rpc<any[]>("motor_outbox_claim_messages", { p_message_ids: opts.messageIds })
    : await rpc<any[]>("motor_outbox_claim", { p_limit: limit });
  let sent = 0, failed = 0;
  // one queue per conversation, in creation order, so the bubbles of a reply arrive in order; up to 4 conversations at a time
  const byConv = new Map<string, any[]>();
  for (const o of [...(rows ?? [])].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))) {
    byConv.set(o.conversation_id, [...(byConv.get(o.conversation_id) ?? []), o]);
  }
  const queues = [...byConv.values()];
  // recipient and channel account of the whole batch in one round trip
  const targets = new Map<string, Target>();
  if (rows?.length) {
    const { data: ts, error: te } = await serviceClient().rpc("motor_outbox_targets", { p_ids: rows.map((o: any) => o.id) });
    if (te) console.error("outbox targets:", te.message);
    for (const t of (ts ?? []) as Target[]) targets.set(t.outbox_id, t);
  }
  const worker = async () => {
    for (let q = queues.shift(); q; q = queues.shift()) {
      for (const o of q) {
        const r = await sendOutboxRow(o, targets.get(o.id));
        if (r) sent++; else failed++;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, queues.length) }, worker));
  const done = pendingDone;
  pendingDone = [];
  await Promise.all(done);
  return { sent, failed, ...(opts.debug ? { timings: (rows ?? []).map((o: any) => o.__t) } : {}) };
}

interface Target { outbox_id: string; account_id: string; kind: string; external_id: string; token_secret_name: string | null; status: string; recipient: string | null }

let pendingDone: Promise<unknown>[] = [];

async function sendOutboxRow(o: any, target?: Target): Promise<boolean> {
  const db = serviceClient();
  const t0 = performance.now();
  const T: Record<string, number> = {};
  o.__t = T;
  const mark = (k: string) => (T[k] = Math.round(performance.now() - t0));
  {
    try {
      let account: { id: string; kind: string; external_id: string; token_secret_name: string | null; status: string };
      let ident: { external_id: string } | null;
      if (target) {
        account = { id: target.account_id, kind: target.kind, external_id: target.external_id, token_secret_name: target.token_secret_name, status: target.status };
        ident = target.recipient ? { external_id: target.recipient } : null;
      } else {
        const { data: conv } = await db.from("conversations").select("contact_id,inbox_id").eq("id", o.conversation_id).single();
        const { data: inbox } = await db.from("inboxes").select("channel_account_id").eq("id", conv!.inbox_id).single();
        const { data: acc } = await db.from("channel_accounts").select("id,kind,external_id,token_secret_name,status").eq("id", inbox!.channel_account_id).single();
        account = acc!;
        const { data: idn } = await db.from("contact_identities").select("external_id").eq("contact_id", conv!.contact_id).eq("channel_account_id", account.id).single();
        ident = idn;
      }
      mark("lookup");
      const token = tokenFor(account!);
      if (!token || account!.status !== "active") throw new Error("Canal de Meta sin token configurado o no activo");
      if (!ident?.external_id) throw new Error("El contacto no tiene identidad en este canal");
      const p = o.payload ?? {};
      // Images sent from the inbox carry a storage path: sign it now (24 h) so a retry never sends an expired link.
      if (p.payload?.storage_path && !p.payload?.url) {
        const url = (await signedReadUrls([p.payload.storage_path], 86400)).get(p.payload.storage_path);
        if (!url) throw new Error("No se pudo firmar la imagen para el envío");
        p.payload = { ...p.payload, url };
      }
      let body: Record<string, unknown>;
      if (account!.kind === "whatsapp") {
        if (p.kind === "product_card" && p.payload?.variant_gid) {
          // interactive card with an "Agregar al carrito" reply button (id cart_add:<variant_gid>); image header when JPEG
          body = {
            messaging_product: "whatsapp", to: ident!.external_id, type: "interactive",
            interactive: {
              type: "button",
              ...(p.payload.image_url && !p.payload.image_needs_flatten ? { header: { type: "image", image: { link: p.payload.image_url } } } : {}),
              body: { text: cardCaption(p.payload).slice(0, 1024) },
              action: { buttons: [{ type: "reply", reply: { id: `cart_add:${p.payload.variant_gid}`.slice(0, 256), title: "Agregar al carrito" } }] },
            },
          };
        } else if (p.kind === "product_card" && p.payload?.image_url && !p.payload?.image_needs_flatten) {
          const cap = cardCaption(p.payload);
          body = { messaging_product: "whatsapp", to: ident!.external_id, type: "image", image: { link: p.payload.image_url, caption: cap } };
        } else if (p.kind === "product_card") {
          body = { messaging_product: "whatsapp", to: ident!.external_id, type: "text", text: { body: toWhatsAppText(cardCaption(p.payload)), preview_url: true } };
        } else if (["video", "image", "document"].includes(p.kind) && p.payload?.url) {
          body = {
            messaging_product: "whatsapp", to: ident!.external_id, type: p.kind,
            [p.kind]: {
              link: p.payload.url, caption: p.body ? toWhatsAppText(p.body) : undefined,
              ...(p.kind === "document" && p.payload.filename ? { filename: String(p.payload.filename).slice(0, 200) } : {}),
            },
          };
        } else {
          const co = p.payload?.cart_checkout;
          const text = co && !String(p.body ?? "").includes(co.url) ? `${p.body ?? ""}\n${co.stage === "cart" ? "Tu carrito: " : ""}${co.url}` : (p.body ?? "");
          body = { messaging_product: "whatsapp", to: ident!.external_id, type: "text", text: { body: toWhatsAppText(text), preview_url: true } };
        }
        // 0548: the advisor answered a specific message → WhatsApp shows it quoted
        if (typeof p.reply_wamid === "string" && p.reply_wamid) body.context = { message_id: p.reply_wamid };
        const res = await fetch(`${GRAPH}/${account!.external_id}/messages`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
        const j = await res.json();
        mark("meta");
        if (!res.ok) throw new Error(`WhatsApp ${res.status}: ${j?.error?.message ?? "error"}`);
        // 0525: recording it costs a round trip (~1–2 s); the next bubble of the conversation does not wait for it
        pendingDone.push(rpc("motor_outbox_done", { p_id: o.id, p_ok: true, p_external_id: j.messages?.[0]?.id ?? null, p_error: null })
          .then(() => void mark("done")).catch((e) => console.error("outbox_done failed:", (e as Error).message)));
      } else {
        const igSend = async (message: Record<string, unknown>) => {
          const res = await fetch(`${GRAPH}/${account!.external_id}/messages`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ recipient: { id: ident!.external_id }, message }), signal: AbortSignal.timeout(20_000) });
          const j = await res.json();
          if (!res.ok) throw new Error(`Instagram ${res.status}: ${j?.error?.message ?? "error"}`);
          return j.message_id ?? null;
        };
        let externalId: string | null;
        if (p.kind === "image" && p.payload?.url) {
          // Instagram attachments carry no caption: image first, then the caption as its own message
          externalId = await igSend({ attachment: { type: "image", payload: { url: p.payload.url } } });
          if (p.body) await igSend({ text: String(p.body).slice(0, 1000) });
        } else {
          const co = p.payload?.cart_checkout;
          const body = toPlainText(p.kind === "product_card" ? cardCaption(p.payload) : (p.body ?? ""));
          const text = co?.url && !body.includes(co.url) ? `${body.slice(0, Math.max(0, 975 - co.url.length))}\n${co.stage === "cart" ? "Tu carrito: " : ""}${co.url}` : body.slice(0, 1000);
          externalId = await igSend({ text });
        }
        await rpc("motor_outbox_done", { p_id: o.id, p_ok: true, p_external_id: externalId, p_error: null });
      }
      return true;
    } catch (e) {
      await rpc("motor_outbox_done", { p_id: o.id, p_ok: false, p_external_id: null, p_error: String((e as Error).message).slice(0, 300) })
        .catch((e2) => console.error("outbox_done failed:", (e2 as Error).message));
      return false;
    }
  }
}
