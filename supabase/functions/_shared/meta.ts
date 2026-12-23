// Meta (WhatsApp Cloud API + Instagram Messaging): webhook signature, event processing and outbox sending.
// Tokens are read from the Edge Function secret NAMED in channel_accounts.token_secret_name (never stored in tables).
// Until the tokens exist, inbound events are stored and processed (text) and outbound sends fail with a clear error.
import { BUCKET, processUrlMedia, processWhatsAppMedia, signedReadUrls, type WaMediaKind, wakeAgentNow } from "./media.ts";
import { cartChange, cartEvent } from "./cart.ts";
import { rpc, serviceClient } from "./supa.ts";
import { activeConversationId, isActiveConversationConflict } from "./active_conversation.ts";
import { findIdentity, isWaUserId, waRecipient, type WaIdentity, waSender } from "./wa_identity.ts";

const GRAPH = "https://graph.facebook.com/v23.0";

/**
 * Two Meta apps post to this webhook (15-dic): «Kenex Platform» (WhatsApp, META_APP_SECRET) and «Kenex Inbox»
 * (Instagram only, META_IG_APP_SECRET). A body is valid if it is signed by either.
 */
export async function validMetaSignature(rawBody: string, header: string | null): Promise<boolean> {
  for (const name of ["META_APP_SECRET", "META_IG_APP_SECRET"]) {
    const secret = Deno.env.get(name);
    if (secret && await signedWith(secret, rawBody, header)) return true;
  }
  return false;
}

async function signedWith(secret: string, rawBody: string, header: string | null): Promise<boolean> {
  if (!header?.startsWith("sha256=")) return false;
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

/**
 * Instagram through Facebook Login (app «Kenex Inbox»): sending and the User Profile API take the PAGE token, which the
 * system user token of the account gives (GET /{page-id}?fields=access_token). channel_accounts.config.page_id = the
 * Facebook Page the Instagram account is connected to. Cached 30 min per instance.
 */
const pageTokens = new Map<string, { pageId: string; token: string; at: number }>();
async function igPage(account: { id: string; token_secret_name: string | null; config?: any }): Promise<{ pageId: string; token: string }> {
  const hit = pageTokens.get(account.id);
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit;
  let config = account.config;
  if (config === undefined) {
    const { data } = await serviceClient().from("channel_accounts").select("config").eq("id", account.id).single();
    config = data?.config;
  }
  const pageId = String(config?.page_id ?? "");
  const sys = tokenFor(account);
  if (!pageId || !sys) throw new Error("Instagram sin página o sin token configurado");
  const j = await fetch(`${GRAPH}/${pageId}?fields=access_token`, { headers: { Authorization: `Bearer ${sys}` }, signal: AbortSignal.timeout(15_000) }).then((r) => r.json());
  if (!j?.access_token) throw new Error(`Instagram token de página: ${j?.error?.message ?? "sin token"}`);
  const v = { pageId, token: String(j.access_token), at: Date.now() };
  pageTokens.set(account.id, v);
  return v;
}

/** Name of an Instagram customer (Business Asset User Profile Access): "Name (@username)", or "@username". */
async function igProfileName(account: any, igsid: string): Promise<string | null> {
  const { token } = await igPage(account);
  const j = await fetch(`${GRAPH}/${igsid}?fields=name,username`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) }).then((r) => r.json());
  if (j?.error) throw new Error(j.error.message);
  const user = j?.username ? `@${j.username}` : null;
  return j?.name ? (user ? `${j.name} (${user})` : j.name) : user;
}

/** Instagram attachment type → message kind. Shares, reels, story mentions and stickers become text with their link. */
export function igKind(type: string | undefined): "text" | "image" | "video" | "audio" | "document" {
  return type === "image" ? "image" : type === "video" ? "video" : type === "audio" ? "audio" : type === "file" ? "document" : "text";
}

/** Readable text of an Instagram attachment that is not a file the inbox can store. */
export function igAttachmentText(att: any): string | null {
  if (!att) return null;
  const url = att.payload?.url ? `\n${att.payload.url}` : "";
  switch (att.type) {
    case "share": return `🔗 Compartió una publicación${url}`;
    case "ig_reel": case "reel": return `🎬 Compartió un reel${att.payload?.title ? `: ${att.payload.title}` : ""}${url}`;
    case "story_mention": return `📣 Te mencionó en su historia${url}`;
    case "ig_post": return `🔗 Compartió una publicación${att.payload?.title ? `: ${att.payload.title}` : ""}${url}`;
    case "like_heart": return "❤️";
    case "sticker": return "[sticker]";
    default: return `[${att.type ?? "adjunto"}]${url}`;
  }
}

/** The customer unsent an Instagram message: its text and file disappear; payload.unsent marks the bubble. */
async function unsendMessage(mid: string): Promise<void> {
  const db = serviceClient();
  const since = new Date(Date.now() - 30 * 86400_000).toISOString();
  const { data: msgs } = await db.from("messages").select("id,payload").eq("external_id", mid).gte("created_at", since);
  for (const m of msgs ?? []) {
    const { data: files } = await db.from("media").select("id,storage_path").eq("message_id", m.id);
    const paths = (files ?? []).map((f) => f.storage_path).filter(Boolean) as string[];
    if (paths.length) await db.storage.from(BUCKET).remove(paths);
    if (files?.length) await db.from("media").delete().in("id", files.map((f) => f.id));
    await db.from("messages").update({ body: null, kind: "text", payload: { ...(m.payload ?? {}), unsent: true, unsent_at: new Date().toISOString() } })
      .eq("id", m.id).gte("created_at", since);
  }
}

/** Identity already stored for this sender, brought up to date with what WhatsApp shows now (number, user id). */
async function knownIdentity(accountId: string, externalId: string, phoneE164: string | null, waUserId: string | null): Promise<WaIdentity | null> {
  const db = serviceClient();
  const identities = () => db.from("contact_identities").select("id,contact_id,external_id,wa_user_id").eq("channel_account_id", accountId);
  const { data: exact, error } = await identities().eq("external_id", externalId);
  if (error) throw new Error(`identity: ${error.message}`);
  if (!waUserId) return exact[0] ?? null;
  // the usual case (known number, already linked) needs no second query
  if (phoneE164 && exact[0]?.wa_user_id === waUserId) return exact[0];
  const { data: linked, error: e1 } = await identities().eq("wa_user_id", waUserId);
  if (e1) throw new Error(`identity: ${e1.message}`);
  const ident = findIdentity<WaIdentity>([...exact, ...linked], externalId, waUserId);
  if (!ident) return null;
  const patch = {
    ...(ident.wa_user_id !== waUserId ? { wa_user_id: waUserId } : {}),
    ...(phoneE164 && isWaUserId(ident.external_id) ? { external_id: externalId, verified_level: 1 } : {}),
  };
  if (Object.keys(patch).length) {
    const { error: e2 } = await db.from("contact_identities").update(patch).eq("id", ident.id);
    if (e2) throw new Error(`identity update: ${e2.message}`);
    if (patch.external_id) await db.from("contacts").update({ phone_e164: phoneE164 }).eq("id", ident.contact_id).is("phone_e164", null);
  }
  return ident;
}

async function findOrCreateConversation(account: any, externalId: string, name: string | null, phoneE164: string | null, opts: { lazyName?: () => Promise<string | null>; waUserId?: string | null } = {}) {
  const db = serviceClient();
  const { data: inbox } = await db.from("inboxes").select("id,country,brand").eq("channel_account_id", account.id).eq("active", true).limit(1).maybeSingle();
  if (!inbox) throw new Error(`no inbox for channel account ${account.id}`);
  let contactId: string;
  const ident = await knownIdentity(account.id, externalId, phoneE164, opts.waUserId ?? null);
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
      // Instagram gives no name in the webhook: ask the User Profile API once, for new contacts only
      if (!name && opts.lazyName) name = await opts.lazyName().catch(() => null);
      const { data: ct, error } = await db.from("contacts").insert({ country: inbox.country, name, phone_e164: phoneE164, attrs: { source: account.kind } }).select("id").single();
      if (error) throw new Error(`contact insert: ${error.message}`);
      contactId = ct.id;
    }
    const { error: e2 } = await db.from("contact_identities").insert({ contact_id: contactId, channel_account_id: account.id, external_id: externalId, wa_user_id: opts.waUserId ?? null, verified_level: account.kind === "whatsapp" && phoneE164 ? 1 : 0 });
    if (e2 && !/duplicate/.test(e2.message)) throw new Error(`identity insert: ${e2.message}`);
    if (e2) {
      // another message of this customer created the identity a moment ago: continue with that contact, not with a second one
      const { data: won } = await db.from("contact_identities").select("contact_id").eq("channel_account_id", account.id).eq("external_id", externalId).single();
      if (won && won.contact_id !== contactId) {
        if (!same) await db.from("contacts").delete().eq("id", contactId);
        contactId = won.contact_id;
      }
    }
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
          // a customer without a visible number changed number: WhatsApp gives the new user id, the contact is the same
          if (m.type === "system" && m.system?.previous_user_id && m.system?.user_id) {
            const { error } = await db.from("contact_identities").update({ external_id: String(m.system.user_id), wa_user_id: String(m.system.user_id) })
              .eq("channel_account_id", account.id).eq("external_id", String(m.system.previous_user_id));
            if (error) console.error("user id change:", error.message);
          }
          if (m.type === "unsupported" || m.type === "system") continue;
          const from = waSender(m, v.contacts);
          const { conversationId, inbox } = await findOrCreateConversation(account, from.externalId, from.name, from.phoneE164, { waUserId: from.userId });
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
    // Instagram (15-dic: media, reactions, unsent messages and the customer's name)
    // Facebook Login delivers entry.messaging; the dashboard samples (and Instagram Login) use entry.changes[].value
    const igEvents = [...(entry.messaging ?? []), ...(body?.object === "instagram"
      ? (entry.changes ?? []).filter((c: any) => c.field === "messages" || c.field === "message_reactions").map((c: any) => c.value ?? {})
      : [])];
    for (const ev of igEvents) {
      if (!ev.message && !ev.reaction) continue;
      if (ev.message?.is_echo) continue;
      const { data: account } = await db.from("channel_accounts").select("id,kind,token_secret_name,config").eq("kind", "instagram").eq("external_id", String(entry.id)).maybeSingle();
      if (!account) continue;
      if (ev.reaction) {
        // an empty emoji (action "unreact") removes it, like WhatsApp
        const emoji = ev.reaction.action === "unreact" ? "" : String(ev.reaction.emoji ?? "❤️");
        if (ev.reaction.mid) await rpc("motor_message_reaction", { p_wamid: String(ev.reaction.mid), p_emoji: emoji }).catch((e) => console.error("ig reaction:", (e as Error).message));
        continue;
      }
      const msg = ev.message;
      // the customer unsent it: the content disappears from Kenex too (text and file), a mark stays in its place
      if (msg.is_deleted) {
        await unsendMessage(String(msg.mid)).catch((e) => console.error("ig unsend:", (e as Error).message));
        n++;
        continue;
      }
      const igsid = String(ev.sender.id);
      const { conversationId, inbox } = await findOrCreateConversation(account, igsid, null, null, { lazyName: () => igProfileName(account, igsid) });
      const att = Array.isArray(msg.attachments) ? msg.attachments[0] : null;
      const kind = igKind(att?.type);
      const text = msg.text ?? igAttachmentText(att);
      const replyTo = msg.reply_to?.mid ? await rpc<any>("motor_reply_ref", { p_conversation_id: conversationId, p_wamid: String(msg.reply_to.mid) }).catch(() => ({ wamid: String(msg.reply_to.mid) })) : null;
      const r = await rpc<any>("motor_ingest", {
        p_conversation_id: conversationId, p_source: `ig:${entry.id}`, p_external_key: msg.mid, p_kind: kind,
        p_body: kind === "text" ? text : (msg.text ?? null),
        p_payload: { ig_type: att?.type ?? "text", ...(replyTo ? { reply_to: replyTo } : {}) },
        p_client_msg_id: null, p_external_id: msg.mid,
      });
      if (!r.duplicate && kind !== "text" && att?.payload?.url) {
        const out = await processUrlMedia({
          url: String(att.payload.url), kind, conversationId, country: inbox.country, messageId: r.message_id, source: "instagram",
        }).catch((e) => { console.error("ig media:", e.message); return null; });
        if (out && (r.ai_active ?? r.handled_by === "ai")) await wakeAgentNow(conversationId, r.due_at).catch(() => {});
      }
      n++;
    }
  }
  return n;
}

/** Videos/documents customers sent before 9-dic were never downloaded: fetch them now from WhatsApp (media ids live ~30 days). */
export async function backfillWhatsAppMedia(days = 25, limit = 40, messageIds: string[] = []): Promise<{ checked: number; stored: number; failed: number }> {
  const db = serviceClient();
  const wanted = db.from("messages").select("id,conversation_id,country,kind,payload,created_at")
    .eq("direction", "in").gte("created_at", new Date(Date.now() - days * 86400_000).toISOString());
  const { data: msgs, error } = await (messageIds.length ? wanted.in("id", messageIds).in("kind", ["image", "audio", "video", "document"]) : wanted.in("kind", ["video", "document"]))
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
            messaging_product: "whatsapp", ...waRecipient(ident!.external_id), type: "interactive",
            interactive: {
              type: "button",
              ...(p.payload.image_url && !p.payload.image_needs_flatten ? { header: { type: "image", image: { link: p.payload.image_url } } } : {}),
              body: { text: cardCaption(p.payload).slice(0, 1024) },
              action: { buttons: [{ type: "reply", reply: { id: `cart_add:${p.payload.variant_gid}`.slice(0, 256), title: "Agregar al carrito" } }] },
            },
          };
        } else if (p.kind === "product_card" && p.payload?.image_url && !p.payload?.image_needs_flatten) {
          const cap = cardCaption(p.payload);
          body = { messaging_product: "whatsapp", ...waRecipient(ident!.external_id), type: "image", image: { link: p.payload.image_url, caption: cap } };
        } else if (p.kind === "product_card") {
          body = { messaging_product: "whatsapp", ...waRecipient(ident!.external_id), type: "text", text: { body: toWhatsAppText(cardCaption(p.payload)), preview_url: true } };
        } else if (["video", "image", "document"].includes(p.kind) && p.payload?.url) {
          body = {
            messaging_product: "whatsapp", ...waRecipient(ident!.external_id), type: p.kind,
            [p.kind]: {
              link: p.payload.url, caption: p.body ? toWhatsAppText(p.body) : undefined,
              ...(p.kind === "document" && p.payload.filename ? { filename: String(p.payload.filename).slice(0, 200) } : {}),
            },
          };
        } else {
          const co = p.payload?.cart_checkout;
          const text = co && !String(p.body ?? "").includes(co.url) ? `${p.body ?? ""}\n${co.stage === "cart" ? "Tu carrito: " : ""}${co.url}` : (p.body ?? "");
          body = { messaging_product: "whatsapp", ...waRecipient(ident!.external_id), type: "text", text: { body: toWhatsAppText(text), preview_url: true } };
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
        // Facebook Login: the reply goes through the connected Page, with the Page token
        const page = await igPage(account!);
        const igSend = async (message: Record<string, unknown>) => {
          const res = await fetch(`${GRAPH}/${page.pageId}/messages`, { method: "POST", headers: { Authorization: `Bearer ${page.token}`, "Content-Type": "application/json" }, body: JSON.stringify({ recipient: { id: ident!.external_id }, message }), signal: AbortSignal.timeout(20_000) });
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
