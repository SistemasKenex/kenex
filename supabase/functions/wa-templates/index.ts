// WhatsApp templates from the panel (0487–0488). Deployed WITH JWT verification; permissions from my_permissions (caller JWT).
//   {action:"sync", country?}                                  → plantillas.view: pull every template of the numbers from Meta
//   {action:"submit", country?, channel_account_id, template}  → plantillas.create: new template to Meta for review
//   {action:"delete", id}                                      → plantillas.delete: delete it in Meta (and here)
//   {action:"test", id, phone, variables}                      → plantillas.create or campanas.create: one test send to a number
//   {action:"send_conversation", conversation_id, id, variables, phone?} → plantillas.send: template from any conversation to the
//     lead's WhatsApp or another number; from web chat (or another number) it goes to / opens that number's WhatsApp conversation (0494)
//   {action:"send_new", id, phone, name, vertical, order?:{ref, odoo_order_id}, variables} → plantillas.send + conversaciones.create:
//     new lead from scratch or from an order, assigned to the advisor (9-dic)
import { json, preflight } from "../_shared/http.ts";
import { serviceClient, userClient } from "../_shared/supa.ts";
import { ensureWaConversation, waDigits } from "../_shared/wa_conversation.ts";
import { deleteTemplate, missingVars, type NewButton, type NewTemplate, placeholders, render, sendTemplate, submitTemplate, syncTemplates, TPL_SELECT, type Tpl } from "../_shared/campaigns.ts";

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TPL_COLS = `${TPL_SELECT},country,brand,category,status,meta_template_id`;

async function can(db: NonNullable<ReturnType<typeof userClient>>, country: string, module: string, action: string): Promise<boolean> {
  const { data } = await db.rpc("my_permissions", { p_country: country });
  const d = data as { all?: boolean; perms?: Record<string, Record<string, boolean>> } | null;
  return Boolean(d?.all) || Boolean(d?.perms?.[module]?.[action]);
}
async function need(db: NonNullable<ReturnType<typeof userClient>>, country: string, module: string, actions: string[]) {
  for (const a of actions) if (await can(db, country, module, a)) return;
  throw new HttpError(403, "Tu rol no tiene permiso para esto.");
}
function cleanVars(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (v && typeof v === "object") for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (/^[a-z0-9_]{1,40}$/i.test(k)) out[k] = String(x ?? "").slice(0, 1000);
  return out;
}
const MEDIA_PREFIX = `${(Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "")}/storage/v1/object/public/campaign-media/`;
const s = (v: unknown, max = 2000) => String(v ?? "").trim().slice(0, max);
function checkBody(text: string, where: string, max: number) {
  if (!text) throw new HttpError(400, `${where}: el texto es obligatorio`);
  if (text.length > max) throw new HttpError(400, `${where}: máximo ${max} caracteres`);
  const keys = placeholders(text);
  if (keys.some((k) => !/^\d+$/.test(k))) throw new HttpError(400, `${where}: usa variables numeradas {{1}}, {{2}}…`);
  if (keys.some((k, i) => Number(k) !== i + 1)) throw new HttpError(400, `${where}: las variables van en orden y sin saltos`);
  if (/^\s*\{\{|\}\}[\s.!]*$/.test(text)) throw new HttpError(400, `${where}: Meta rechaza un texto que empieza o termina con una variable`);
}
function checkButtons(list: unknown, allowed: string[], max: number, where: string, couponMax = 20): NewButton[] {
  const bs = (Array.isArray(list) ? list : []).slice(0, 10).map((b: any) => ({
    type: b.type, text: s(b.text, 25), ...(b.url ? { url: s(b.url, 2000) } : {}), ...(b.phone_number ? { phone_number: s(b.phone_number, 20).replace(/[^\d+]/g, "") } : {}),
    ...(b.example ? { example: s(b.example, 200) } : {}),
  })) as NewButton[];
  if (bs.length > max) throw new HttpError(400, `${where}: máximo ${max} botones`);
  for (const b of bs) {
    if (!allowed.includes(b.type)) throw new HttpError(400, `${where}: botón no permitido aquí`);
    if (b.type !== "copy_code" && !b.text) throw new HttpError(400, `${where}: falta el texto de un botón`);
    if (b.type === "url" && !/^https:\/\/\S+$/.test(b.url ?? "")) throw new HttpError(400, `${where}: el enlace debe empezar por https://`);
    if (b.type === "url" && /\{\{/.test(b.url ?? "") && !/\{\{1\}\}$/.test(b.url ?? "")) throw new HttpError(400, `${where}: la variable del enlace va al final ({{1}})`);
    if (b.type === "phone_number" && !/^\+[1-9]\d{7,14}$/.test(b.phone_number ?? "")) throw new HttpError(400, `${where}: teléfono con código de país (+58…)`);
    if (b.type === "copy_code" && (!b.example || b.example.length > couponMax || /\s/.test(b.example))) throw new HttpError(400, `${where}: el código de ejemplo va sin espacios y hasta ${couponMax} caracteres`);
  }
  const n = (k: string) => bs.filter((b) => b.type === k).length;
  if (n("url") > 2 || n("phone_number") > 1 || n("copy_code") > 1) throw new HttpError(400, `${where}: máximo 2 enlaces, 1 teléfono y 1 cupón`);
  // quick replies together: Meta rejects them mixed between the other buttons
  const qr = bs.map((b) => b.type === "quick_reply");
  if (qr.filter((x, i) => i > 0 && x !== qr[i - 1]).length > 1) throw new HttpError(400, `${where}: agrupa los botones de respuesta (todos al principio o todos al final)`);
  return bs;
}
function validateNew(t: any): NewTemplate {
  const name = s(t.name, 512);
  if (!/^[a-z0-9_]{1,512}$/.test(name)) throw new HttpError(400, "El nombre va en minúsculas, sin espacios ni tildes (ej.: promo_navidad_2026)");
  const type = ["standard", "media_carousel", "lto"].includes(t.template_type) ? t.template_type : "standard";
  const category = type !== "standard" ? "marketing" : ["marketing", "utility"].includes(t.category) ? t.category : "marketing";
  const language = /^[a-z]{2}(_[A-Z]{2})?$/.test(String(t.language ?? "")) ? t.language : "es_ES";
  const hf = ["none", "text", "image", "video", "document", "location"].includes(t.header_format) ? t.header_format : "none";
  if (type === "lto" && !["none", "image", "video"].includes(hf)) throw new HttpError(400, "La oferta por tiempo limitado lleva imagen, video o nada en el encabezado");
  if (type === "media_carousel" && hf !== "none") throw new HttpError(400, "En el carrusel la imagen va en cada tarjeta, no en el encabezado");
  const headerText = hf === "text" ? s(t.header_text, 60) : null;
  if (hf === "text" && !headerText) throw new HttpError(400, "Escribe el encabezado");
  if (headerText && placeholders(headerText).length > 1) throw new HttpError(400, "El encabezado admite una sola variable");
  const media = ["image", "video", "document"].includes(hf) ? s(t.header_media_url) : null;
  if (media !== null && !media.startsWith(MEDIA_PREFIX)) throw new HttpError(400, "Sube el archivo del encabezado");
  const body = s(t.body_text, 1100);
  checkBody(body, "Texto", type === "lto" ? 600 : 1024);
  const lto = type === "lto" ? { text: s(t.lto?.text, 16), has_expiration: !!t.lto?.has_expiration } : null;
  if (lto && !lto.text) throw new HttpError(400, "Escribe el texto de la oferta (hasta 16 caracteres)");
  const buttons = type === "lto"
    ? checkButtons(t.buttons, ["copy_code", "url"], 2, "Botones", 15)
    : type === "media_carousel" ? checkButtons(t.buttons, [], 0, "Botones")
    : checkButtons(t.buttons, ["quick_reply", "url", "phone_number", "copy_code"], 10, "Botones");
  if (type === "lto" && !buttons.some((b) => b.type === "url")) throw new HttpError(400, "La oferta por tiempo limitado necesita un botón de enlace");
  if (type === "lto" && buttons[0]?.type === "url" && buttons.length === 2) buttons.reverse(); // copy code goes first
  let cards: NewTemplate["cards"] = undefined;
  if (type === "media_carousel") {
    const raw: any[] = Array.isArray(t.cards) ? t.cards : [];
    if (raw.length < 2 || raw.length > 10) throw new HttpError(400, "El carrusel lleva de 2 a 10 tarjetas");
    cards = raw.map((c, i) => {
      const url = s(c.media_url);
      if (!url.startsWith(MEDIA_PREFIX)) throw new HttpError(400, `Tarjeta ${i + 1}: sube la imagen`);
      const cb = s(c.body_text, 200) || null;
      if (cb) checkBody(cb, `Tarjeta ${i + 1}`, 160);
      return { header_format: c.header_format === "video" ? "video" : "image", media_url: url, body_text: cb, body_examples: Array.isArray(c.body_examples) ? c.body_examples.map(String) : [],
               buttons: checkButtons(c.buttons, ["quick_reply", "url", "phone_number"], 2, `Tarjeta ${i + 1}`) };
    });
    const sig = (c: any) => `${c.header_format}|${!!c.body_text}|${c.buttons.map((b: NewButton) => b.type).join(",")}`;
    if (new Set(cards.map(sig)).size > 1) throw new HttpError(400, "Todas las tarjetas deben tener lo mismo: tipo de imagen, texto (todas o ninguna) y los mismos botones");
  }
  const ex = Array.isArray(t.body_examples) ? t.body_examples.map((x: unknown) => s(x, 200)) : [];
  if (placeholders(body).some((_, i) => !ex[i])) throw new HttpError(400, "Pon un ejemplo de cada variable (Meta lo pide para revisar)");
  return {
    name, language, category, template_type: type, header_format: hf, header_text: headerText, header_example: s(t.header_example, 60) || null, header_media_url: media,
    body_text: body, body_examples: ex, footer_text: type === "lto" ? null : s(t.footer_text, 60) || null, buttons, lto, cards,
  };
}

Deno.serve(async (req) => {
  const pf = preflight(req);
  if (pf) return pf;
  if (req.method !== "POST") return json(req, { error: "method not allowed" }, 405);
  const db = userClient(req);
  if (!db) return json(req, { error: "Inicia sesión" }, 401);
  const { data: u } = await db.auth.getUser();
  if (!u?.user) return json(req, { error: "Inicia sesión" }, 401);
  const uid = u.user.id;
  const svc = serviceClient();
  const body = await req.json().catch(() => ({}));
  try {
    const country = typeof body.country === "string" && /^[A-Z]{2}$/.test(body.country) ? body.country : "VE";

    if (body.action === "sync") {
      await need(db, country, "plantillas", ["view", "create"]);
      return json(req, { synced: await syncTemplates(country) });
    }

    if (body.action === "submit") {
      await need(db, country, "plantillas", ["create"]);
      if (!UUID.test(String(body.channel_account_id ?? ""))) throw new HttpError(400, "Elige el número de WhatsApp");
      const { data: account } = await svc.from("channel_accounts").select("id,country,brand,external_id,waba_id,token_secret_name,status")
        .eq("id", body.channel_account_id).eq("kind", "whatsapp").eq("country", country).maybeSingle();
      if (!account?.waba_id) throw new HttpError(400, "Ese número no tiene cuenta de WhatsApp Business");
      const t = validateNew(body.template ?? {});
      const { data: dup } = await svc.from("wa_templates").select("id").eq("channel_account_id", account.id).eq("name", t.name).eq("language", t.language).maybeSingle();
      if (dup) throw new HttpError(409, "Ya existe una plantilla con ese nombre e idioma en ese número");
      const res = await submitTemplate(account, t);
      const btn = (b: NewButton) => ({ type: b.type, text: (b.type === "copy_code" ? "Copiar código" : String(b.text ?? "")).slice(0, 25), ...(b.url ? { url: b.url } : {}), ...(b.phone_number ? { phone_number: b.phone_number } : {}), ...(b.example ? { example: b.example } : {}) });
      const { data: row, error } = await svc.from("wa_templates").insert({
        country, brand: account.brand, channel_account_id: account.id, name: t.name, language: t.language, category: t.category, category_current: res.category,
        template_type: t.template_type, header_format: t.header_format, header_text: t.header_format === "text" ? t.header_text : null,
        header_media_path: ["image", "video", "document"].includes(t.header_format) ? t.header_media_url : null, header_media_handle: res.handles.header ?? null,
        body_text: t.body_text, body_examples: t.body_examples?.length ? { body_text: [t.body_examples] } : null, footer_text: t.template_type === "lto" ? null : t.footer_text || null,
        buttons: (t.buttons ?? []).map(btn), lto: t.lto ?? null,
        cards: t.template_type === "media_carousel" ? (t.cards ?? []).map((c) => ({ header_format: c.header_format, media_url: c.media_url, body_text: c.body_text || null, buttons: (c.buttons ?? []).map(btn) })) : null,
        components: res.components, meta_template_id: res.id, status: res.status, submitted_at: new Date().toISOString(), created_by: uid,
      }).select("id,status").single();
      if (error) throw new Error(error.message);
      await svc.from("audit_log").insert({ actor_id: uid, action: "template.submit", entity: "wa_template", entity_id: row.id, detail: { name: t.name, brand: account.brand, type: t.template_type } });
      return json(req, row);
    }

    if (body.action === "delete") {
      const { data: t } = await svc.from("wa_templates").select(TPL_COLS).eq("id", body.id).maybeSingle();
      if (!t) throw new HttpError(404, "Esa plantilla ya no existe");
      await need(db, t.country, "plantillas", ["delete"]);
      const { count } = await svc.from("campaigns").select("id", { count: "exact", head: true }).eq("template_id", t.id).in("status", ["pending_approval", "scheduled", "sending", "paused"]);
      if (count) throw new HttpError(409, "Una campaña activa usa esta plantilla");
      const { data: account } = await svc.from("channel_accounts").select("id,country,brand,external_id,waba_id,token_secret_name,status").eq("id", t.channel_account_id).single();
      if (t.meta_template_id) await deleteTemplate(account!, t.name, t.meta_template_id);
      await svc.from("wa_templates").update({ status: "deleted" }).eq("id", t.id);
      await svc.from("audit_log").insert({ actor_id: uid, action: "template.delete", entity: "wa_template", entity_id: t.id, detail: { name: t.name } });
      return json(req, { ok: true });
    }

    if (body.action === "test") {
      const { data: t } = await svc.from("wa_templates").select(TPL_COLS).eq("id", body.id).maybeSingle();
      if (!t) throw new HttpError(404, "Esa plantilla ya no existe");
      if (!(await can(db, t.country, "plantillas", "create")) && !(await can(db, t.country, "campanas", "create"))) throw new HttpError(403, "Tu rol no envía pruebas");
      if (t.status !== "approved") throw new HttpError(400, "Solo se prueban plantillas aprobadas por Meta");
      const phone = String(body.phone ?? "").replace(/[^\d+]/g, "");
      if (!/^\+?[1-9]\d{7,14}$/.test(phone)) throw new HttpError(400, "Número inválido: escríbelo con código de país (+58…)");
      const vars = cleanVars(body.variables);
      const miss = missingVars(t as Tpl, vars);
      if (miss.length) throw new HttpError(400, `Falta: ${miss.join(", ")}`);
      const { data: account } = await svc.from("channel_accounts").select("external_id,token_secret_name").eq("id", t.channel_account_id).single();
      const wamid = await sendTemplate(account!, phone, t as Tpl, vars);
      await svc.from("audit_log").insert({ actor_id: uid, action: "template.test", entity: "wa_template", entity_id: t.id, detail: { name: t.name, to: phone.slice(0, -4) + "****" } });
      return json(req, { ok: true, wamid });
    }

    // 9-dic: new lead from scratch (Inbox «Nuevo lead») or from an order without a conversation (Pedidos). Name + phone →
    // contact + WhatsApp conversation assigned to the advisor, opened with an approved template (WhatsApp only lets a
    // business write first with a template).
    if (body.action === "send_new") {
      if (!UUID.test(String(body.id ?? ""))) throw new HttpError(400, "Elige una plantilla");
      const { data: t } = await svc.from("wa_templates").select(TPL_COLS).eq("id", body.id).maybeSingle();
      if (!t) throw new HttpError(404, "Esa plantilla ya no existe");
      await need(db, t.country, "plantillas", ["send"]);
      await need(db, t.country, "conversaciones", ["create"]);
      if (t.status !== "approved") throw new HttpError(400, "La plantilla no está aprobada por Meta");
      const waId = waDigits(body.phone);
      if (!waId) throw new HttpError(400, "Ese número no es válido (+58 412 1234567)");
      const name = s(body.name, 120) || null;
      const vertical = ["ventas", "pedidos", "garantias", "info"].includes(body.vertical) ? body.vertical : "ventas";
      const order = body.order && typeof body.order === "object" && s(body.order.ref, 60)
        ? { ref: s(body.order.ref, 60), odoo_order_id: Number.isInteger(body.order.odoo_order_id) ? body.order.odoo_order_id : null }
        : null;
      const vars = cleanVars(body.variables);
      const miss = missingVars(t as Tpl, vars);
      if (miss.length) throw new HttpError(400, `Falta: ${miss.join(", ")}`);
      const [{ data: account }, { data: inbox }] = await Promise.all([
        svc.from("channel_accounts").select("id,external_id,token_secret_name,status").eq("id", t.channel_account_id).single(),
        svc.from("inboxes").select("id,country,brand").eq("channel_account_id", t.channel_account_id).eq("active", true).limit(1).single(),
      ]);
      if (!account || account.status !== "active" || !inbox) throw new HttpError(409, "El número de WhatsApp de la marca no está activo");
      const r = await ensureWaConversation(account.id, inbox, waId, {
        vertical, assignee: uid, contactName: name,
        summary: order ? `Lead creado desde el pedido ${order.ref}` : "Lead creado por el asesor",
      });
      // an existing contact without a name takes the one typed here
      if (name) await svc.from("contacts").update({ name }).eq("id", r.contactId).is("name", null);
      // an open conversation of that number nobody has: it becomes the advisor's (someone else's stays theirs)
      if (!r.created) {
        await svc.from("conversations").update({ assignee_user_id: uid, handled_by: "human", assigned_at: new Date().toISOString() })
          .eq("id", r.conversationId).is("assignee_user_id", null);
      }
      const { data: optout } = await svc.from("consents").select("status").eq("contact_id", r.contactId).eq("purpose", "marketing")
        .order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (t.category === "marketing" && optout?.status === "opted_out") throw new HttpError(409, "El cliente se dio de baja de las promociones: usa una plantilla de servicio");
      const wamid = await sendTemplate(account, waId, t as Tpl, vars);
      const text = [t.header_text ? `*${render(t.header_text, vars)}*` : null, render(t.body_text, vars).replace(/\r\n/g, "\n")].filter(Boolean).join("\n");
      const { data: msg, error } = await svc.from("messages").insert({
        conversation_id: r.conversationId, country: t.country, direction: "out", author_type: "user", author_id: uid, kind: "template",
        body: text, payload: { template: t.name, language: t.language, template_id: t.id, variables: vars, new_lead: true, ...(order ? { order: order.ref } : {}) },
        external_id: wamid, delivery_status: "sent",
      }).select("id").single();
      if (error) throw new Error(error.message);
      const { error: ve } = await svc.from("contact_template_vars").upsert({ contact_id: r.contactId, template_id: t.id, vars, updated_by: uid, updated_at: new Date().toISOString() });
      if (ve) console.error("template vars:", ve.message);
      if (order) {
        // looked up by the advisor, not a sale: same source as an order the customer asked about
        const { error: le } = await svc.from("conversation_orders").upsert(
          { conversation_id: r.conversationId, ref: order.ref, odoo_order_id: order.odoo_order_id, summary: { from: "pedidos" }, linked_by: uid, source: "consulta" },
          { onConflict: "conversation_id,ref", ignoreDuplicates: true },
        );
        if (le) console.error("link order:", le.message);
      }
      await svc.from("audit_log").insert({ actor_id: uid, action: "lead.create_template", entity: "conversation", entity_id: r.conversationId,
        detail: { template: t.name, created: r.created, order: order?.ref ?? null, to: `+${waId.slice(0, -4)}****` } });
      const { data: cv } = await svc.from("conversations").select("assignee_user_id").eq("id", r.conversationId).single();
      return json(req, { ok: true, message_id: msg.id, conversation_id: r.conversationId, created: r.created, other_assignee: !!cv?.assignee_user_id && cv.assignee_user_id !== uid });
    }

    if (body.action === "send_conversation") {
      if (!UUID.test(String(body.conversation_id ?? "")) || !UUID.test(String(body.id ?? ""))) throw new HttpError(400, "Datos incompletos");
      // visibility of the conversation through RLS (the caller's own client)
      const { data: conv } = await db.from("conversations").select("id,country,brand,contact_id,inbox_id,channel_kind,vertical,stage_id").eq("id", body.conversation_id).maybeSingle();
      if (!conv) throw new HttpError(404, "No ves esa conversación");
      await need(db, conv.country, "plantillas", ["send"]);
      await need(db, conv.country, "conversaciones", ["edit"]);
      const { data: t } = await svc.from("wa_templates").select(TPL_COLS).eq("id", body.id).maybeSingle();
      if (!t || t.country !== conv.country || (conv.brand && t.brand !== conv.brand)) throw new HttpError(400, "Esa plantilla es de otra marca");
      if (t.status !== "approved") throw new HttpError(400, "La plantilla no está aprobada por Meta");
      const vars = cleanVars(body.variables);
      const miss = missingVars(t as Tpl, vars);
      if (miss.length) throw new HttpError(400, `Falta: ${miss.join(", ")}`);
      const [{ data: account }, { data: inbox }, { data: srcInbox }, { data: contact }] = await Promise.all([
        svc.from("channel_accounts").select("id,external_id,token_secret_name,status").eq("id", t.channel_account_id).single(),
        svc.from("inboxes").select("id,country,brand").eq("channel_account_id", t.channel_account_id).eq("active", true).limit(1).single(),
        svc.from("inboxes").select("channel_account_id").eq("id", conv.inbox_id).single(),
        svc.from("contacts").select("phone_e164,name").eq("id", conv.contact_id).maybeSingle(),
      ]);
      if (!account || account.status !== "active" || !inbox) throw new HttpError(409, "El número de WhatsApp de la marca no está activo");
      let ident: { external_id: string } | null = null;
      if (conv.channel_kind === "whatsapp" && srcInbox?.channel_account_id === t.channel_account_id) {
        const { data } = await svc.from("contact_identities").select("external_id").eq("contact_id", conv.contact_id).eq("channel_account_id", t.channel_account_id).maybeSingle();
        ident = data;
      }
      const waId = body.phone ? waDigits(body.phone) : (ident?.external_id ?? waDigits(contact?.phone_e164));
      if (!waId) throw new HttpError(400, body.phone ? "Ese número no es válido (+58 412 1234567)" : "El lead no tiene número de WhatsApp: escríbelo");
      // same conversation when it is this lead's WhatsApp in this number; otherwise the conversation of that number
      let targetId = conv.id as string;
      let contactId = conv.contact_id as string;
      if (!(ident && ident.external_id === waId)) {
        let stageId: string | null = null;
        if (conv.stage_id) {
          const { data: st } = await svc.from("pipeline_stages").select("id,kind").eq("id", conv.stage_id).maybeSingle();
          if (st?.kind === "open") stageId = st.id;
        }
        const r = await ensureWaConversation(account.id, inbox, waId, {
          vertical: conv.vertical, stageId, assignee: uid, contactName: contact?.name ?? null,
          summary: conv.channel_kind === "webchat" ? "Sigue por WhatsApp desde el chat web" : null,
        });
        targetId = r.conversationId;
        contactId = r.contactId;
      }
      const { data: optout } = await svc.from("consents").select("status").eq("contact_id", contactId).eq("purpose", "marketing")
        .order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (t.category === "marketing" && optout?.status === "opted_out") throw new HttpError(409, "El cliente se dio de baja de las promociones: usa una plantilla de servicio");
      const wamid = await sendTemplate(account, waId, t as Tpl, vars);
      const text = [t.header_text ? `*${render(t.header_text, vars)}*` : null, render(t.body_text, vars).replace(/\r\n/g, "\n")].filter(Boolean).join("\n");
      const { data: msg, error } = await svc.from("messages").insert({
        conversation_id: targetId, country: conv.country, direction: "out", author_type: "user", author_id: uid, kind: "template",
        body: text, payload: { template: t.name, language: t.language, template_id: t.id, variables: vars, ...(targetId !== conv.id ? { from_conversation: conv.id } : {}) },
        external_id: wamid, delivery_status: "sent",
      }).select("id").single();
      if (error) throw new Error(error.message);
      // the values stay in the lead's card (Variables tab), for this lead and for the one who received it
      const now = new Date().toISOString();
      const rows = [...new Set([conv.contact_id as string, contactId])].map((c) => ({ contact_id: c, template_id: t.id, vars, updated_by: uid, updated_at: now }));
      const { error: ve } = await svc.from("contact_template_vars").upsert(rows);
      if (ve) console.error("template vars:", ve.message);
      if (targetId !== conv.id) {
        // orders of the origin follow the lead to WhatsApp; a note in the origin says where it went
        const { data: links } = await svc.from("conversation_orders").select("ref,odoo_order_id,summary").eq("conversation_id", conv.id);
        if (links?.length) {
          const { error: le } = await svc.from("conversation_orders")
            .upsert(links.map((l) => ({ ...l, conversation_id: targetId, linked_by: uid, source: "manual" })), { onConflict: "conversation_id,ref", ignoreDuplicates: true });
          if (le) console.error("copy orders:", le.message);
        }
        const { error: ne } = await svc.from("messages").insert({
          conversation_id: conv.id, country: conv.country, direction: "out", author_type: "user", author_id: uid, kind: "note", is_private: true,
          body: `Plantilla «${t.name}» enviada por WhatsApp al +${waId}. La conversación sigue allí.`, payload: { moved_to: targetId },
        });
        if (ne) console.error("origin note:", ne.message);
      }
      return json(req, { ok: true, message_id: msg.id, conversation_id: targetId, moved: targetId !== conv.id });
    }

    return json(req, { error: "acción desconocida" }, 400);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 502;
    const err = e as Error & { code?: number };
    if (!(e instanceof HttpError)) console.error("wa-templates:", body.action, err.message);
    return json(req, { error: err.message, code: err.code ?? null }, status);
  }
});
