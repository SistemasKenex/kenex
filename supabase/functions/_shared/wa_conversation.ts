// WhatsApp conversation for a phone number, used when Kenex writes first with a template (0492 shipping notice, 0494
// template sent from a web-chat lead or to another number). Same contact rules as the webhook (meta.ts): identity of
// that WhatsApp number → contact with the same phone → new contact.
import { serviceClient } from "./supa.ts";
import { activeConversationId, isActiveConversationConflict } from "./active_conversation.ts";

/** «0412-1234567», «4121234567», «+58 412…» → 584121234567 (digits, as WhatsApp uses it). Null when it does not look like a phone. */
export function waDigits(input: unknown): string | null {
  let d = String(input ?? "").replace(/\D/g, "");
  if (/^0\d{10}$/.test(d)) d = `58${d.slice(1)}`;
  else if (/^4\d{9}$/.test(d)) d = `58${d}`;
  return /^[1-9]\d{9,14}$/.test(d) ? d : null;
}

export interface WaInbox {
  id: string;
  country: string;
  brand: string;
}

export interface NewConvOpts {
  /** closed in Información (shipping notice) or open in the given stage/vertical, assigned to the advisor who wrote */
  closed?: boolean;
  vertical?: string | null;
  stageId?: string | null;
  assignee?: string | null;
  summary?: string | null;
  labels?: string[];
  contactName?: string | null;
}

export async function ensureWaConversation(accountId: string, inbox: WaInbox, waId: string, opts: NewConvOpts = {}) {
  const db = serviceClient();
  const phone = `+${waId}`;
  let contactId: string;
  const { data: ident } = await db.from("contact_identities").select("contact_id").eq("channel_account_id", accountId).eq("external_id", waId).maybeSingle();
  if (ident) contactId = ident.contact_id;
  else {
    const { data: same } = await db.from("contacts").select("id").eq("country", inbox.country).eq("phone_e164", phone).is("merged_into", null)
      .order("created_at", { ascending: true }).limit(1).maybeSingle();
    if (same) contactId = same.id;
    else {
      const { data: ct, error } = await db.from("contacts").insert({ country: inbox.country, name: opts.contactName ?? null, phone_e164: phone, attrs: { source: "template" } })
        .select("id").single();
      if (error) throw new Error(`contact: ${error.message}`);
      contactId = ct.id;
    }
    const { error: e2 } = await db.from("contact_identities").insert({ contact_id: contactId, channel_account_id: accountId, external_id: waId, verified_level: 1 });
    if (e2 && !/duplicate/.test(e2.message)) throw new Error(`identity: ${e2.message}`);
  }
  // an open conversation of the customer in this number: the template goes there
  const open = await activeConversationId(db, contactId, inbox.id);
  if (open) return { contactId, conversationId: open, created: false };
  // 0507: an open conversation of the same customer and brand in another channel (web chat): the template goes there and
  // the conversation answers by WhatsApp from now on (one conversation per customer, Gabriel 9-dic)
  const { data: other } = await db.rpc("motor_contact_open_conversation", { p_contact_id: contactId, p_brand: inbox.brand, p_country: inbox.country });
  if (other) {
    await db.rpc("motor_conversation_use_channel", { p_conversation_id: other, p_inbox_id: inbox.id, p_channel_kind: "whatsapp", p_reason: "advisor" });
    return { contactId, conversationId: other as string, created: false };
  }

  const vertical = opts.closed ? "info" : (opts.vertical ?? "info");
  let stageId = opts.closed ? null : (opts.stageId ?? null);
  if (!stageId) {
    const { data: st } = await db.from("pipeline_stages").select("id, kind, position, pipeline:pipelines!inner(country,vertical)")
      .eq("pipeline.country", inbox.country).eq("pipeline.vertical", vertical).eq("active", true)
      .in("kind", opts.closed ? ["closed"] : ["open"]).order("position", { ascending: true }).limit(1).maybeSingle();
    stageId = st?.id ?? null;
  }
  const now = new Date().toISOString();
  const assignee = opts.closed ? null : (opts.assignee ?? null);
  const { data: conv, error } = await db.from("conversations").insert({
    country: inbox.country, brand: inbox.brand, inbox_id: inbox.id, contact_id: contactId, channel_kind: "whatsapp",
    handled_by: opts.closed ? "ai" : "human", assignee_user_id: assignee, assigned_at: assignee ? now : null,
    vertical, stage_id: stageId, stage_entered_at: now, stage_actor: opts.closed ? "rule" : "user",
    status: opts.closed ? "resolved" : "open", resolved_at: opts.closed ? now : null,
    summary: opts.summary ?? null, labels: opts.labels ?? [],
  }).select("id").single();
  if (error) {
    // 0559: a message of the customer created the active conversation a moment ago: the template goes there
    const won = isActiveConversationConflict(error) ? await activeConversationId(db, contactId, inbox.id) : null;
    if (won) return { contactId, conversationId: won, created: false };
    throw new Error(`conversation: ${error.message}`);
  }
  return { contactId, conversationId: conv.id as string, created: true };
}
