// WhatsApp templates from the panel (0487–0488). Deployed WITH JWT verification; permissions from my_permissions (caller JWT).
//   {action:"sync", country?}                                  → plantillas.view: pull every template of the numbers from Meta
//   {action:"submit", country?, channel_account_id, template}  → plantillas.create: new template to Meta for review
//   {action:"delete", id}                                      → plantillas.delete: delete it in Meta (and here)
//   {action:"test", id, phone, variables}                      → plantillas.create or campanas.create: one test send to a number
//   {action:"send_conversation", conversation_id, id, variables} → plantillas.send: template in a conversation whose 24 h window closed
import { json, preflight } from "../_shared/http.ts";
import { serviceClient, userClient } from "../_shared/supa.ts";
import { deleteTemplate, placeholders, render, sendTemplate, submitTemplate, syncTemplates, type Tpl } from "../_shared/campaigns.ts";

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TPL_COLS = "id,country,brand,name,language,category,parameter_format,header_format,header_text,header_media_path,body_text,buttons,channel_account_id,status,meta_template_id";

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
function missingVars(t: Tpl, vars: Record<string, string>): string[] {
  return placeholders(t.body_text).filter((k) => !String(vars[k] ?? "").trim());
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
      const t = body.template ?? {};
      if (!UUID.test(String(body.channel_account_id ?? ""))) throw new HttpError(400, "Elige el número de WhatsApp");
      const { data: account } = await svc.from("channel_accounts").select("id,country,brand,external_id,waba_id,token_secret_name,status")
        .eq("id", body.channel_account_id).eq("kind", "whatsapp").eq("country", country).maybeSingle();
      if (!account?.waba_id) throw new HttpError(400, "Ese número no tiene cuenta de WhatsApp Business");
      const name = String(t.name ?? "").trim();
      if (!/^[a-z0-9_]{1,512}$/.test(name)) throw new HttpError(400, "El nombre va en minúsculas, sin espacios ni tildes (ej.: promo_navidad_2026)");
      const category = ["marketing", "utility"].includes(t.category) ? t.category : "marketing";
      const language = /^[a-z]{2}(_[A-Z]{2})?$/.test(String(t.language ?? "")) ? t.language : "es_ES";
      const bodyText = String(t.body_text ?? "").trim();
      if (!bodyText || bodyText.length > 1024) throw new HttpError(400, "El texto es obligatorio y llega hasta 1.024 caracteres");
      const keys = placeholders(bodyText);
      if (keys.some((k) => !/^\d+$/.test(k))) throw new HttpError(400, "Usa variables numeradas: {{1}}, {{2}}…");
      if (keys.some((k, i) => Number(k) !== i + 1)) throw new HttpError(400, "Las variables van en orden y sin saltos: {{1}}, {{2}}, {{3}}…");
      if (/^\s*\{\{|\}\}\s*$/.test(bodyText)) throw new HttpError(400, "Meta rechaza un texto que empieza o termina con una variable");
      const buttons = Array.isArray(t.buttons) ? t.buttons.slice(0, 10) : [];
      const { data: dup } = await svc.from("wa_templates").select("id").eq("channel_account_id", account.id).eq("name", name).eq("language", language).maybeSingle();
      if (dup) throw new HttpError(409, "Ya existe una plantilla con ese nombre e idioma en ese número");
      const res = await submitTemplate(account, {
        name, language, category, header_format: t.header_text ? "text" : "none", header_text: t.header_text ? String(t.header_text).slice(0, 60) : null,
        body_text: bodyText, body_examples: Array.isArray(t.body_examples) ? t.body_examples.map(String) : [], footer_text: t.footer_text ? String(t.footer_text).slice(0, 60) : null,
        buttons,
      });
      const { data: row, error } = await svc.from("wa_templates").insert({
        country, brand: account.brand, channel_account_id: account.id, name, language, category, category_current: res.category,
        header_format: t.header_text ? "text" : "none", header_text: t.header_text || null, body_text: bodyText,
        body_examples: t.body_examples ?? null, footer_text: t.footer_text || null,
        buttons: buttons.map((b: any) => ({ type: b.type, text: String(b.text ?? "").slice(0, 25), ...(b.url ? { url: b.url } : {}), ...(b.phone_number ? { phone_number: b.phone_number } : {}) })),
        components: res.components, meta_template_id: res.id, status: res.status, submitted_at: new Date().toISOString(), created_by: uid,
      }).select("id,status").single();
      if (error) throw new Error(error.message);
      await svc.from("audit_log").insert({ actor_id: uid, action: "template.submit", entity: "wa_template", entity_id: row.id, detail: { name, brand: account.brand } });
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
      if (miss.length) throw new HttpError(400, `Faltan variables: ${miss.map((k) => `{{${k}}}`).join(", ")}`);
      const { data: account } = await svc.from("channel_accounts").select("external_id,token_secret_name").eq("id", t.channel_account_id).single();
      const wamid = await sendTemplate(account!, phone, t as Tpl, vars);
      await svc.from("audit_log").insert({ actor_id: uid, action: "template.test", entity: "wa_template", entity_id: t.id, detail: { name: t.name, to: phone.slice(0, -4) + "****" } });
      return json(req, { ok: true, wamid });
    }

    if (body.action === "send_conversation") {
      if (!UUID.test(String(body.conversation_id ?? "")) || !UUID.test(String(body.id ?? ""))) throw new HttpError(400, "Datos incompletos");
      // visibility of the conversation through RLS (the caller's own client)
      const { data: conv } = await db.from("conversations").select("id,country,brand,contact_id,inbox_id,channel_kind").eq("id", body.conversation_id).maybeSingle();
      if (!conv) throw new HttpError(404, "No ves esa conversación");
      if (conv.channel_kind !== "whatsapp") throw new HttpError(400, "Las plantillas son solo de WhatsApp");
      await need(db, conv.country, "plantillas", ["send"]);
      await need(db, conv.country, "conversaciones", ["edit"]);
      const { data: inbox } = await svc.from("inboxes").select("channel_account_id").eq("id", conv.inbox_id).single();
      const { data: t } = await svc.from("wa_templates").select(TPL_COLS).eq("id", body.id).maybeSingle();
      if (!t || t.channel_account_id !== inbox!.channel_account_id) throw new HttpError(400, "Esa plantilla es de otro número");
      if (t.status !== "approved") throw new HttpError(400, "La plantilla no está aprobada por Meta");
      const { data: optout } = await svc.from("consents").select("status").eq("contact_id", conv.contact_id).eq("purpose", "marketing")
        .order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (t.category === "marketing" && optout?.status === "opted_out") throw new HttpError(409, "El cliente se dio de baja de las promociones: usa una plantilla de servicio");
      const vars = cleanVars(body.variables);
      const miss = missingVars(t as Tpl, vars);
      if (miss.length) throw new HttpError(400, `Faltan variables: ${miss.map((k) => `{{${k}}}`).join(", ")}`);
      const [{ data: account }, { data: ident }] = await Promise.all([
        svc.from("channel_accounts").select("id,external_id,token_secret_name,status").eq("id", t.channel_account_id).single(),
        svc.from("contact_identities").select("external_id").eq("contact_id", conv.contact_id).eq("channel_account_id", t.channel_account_id).maybeSingle(),
      ]);
      if (!ident) throw new HttpError(400, "El cliente no tiene WhatsApp en ese número");
      const wamid = await sendTemplate(account!, ident.external_id, t as Tpl, vars);
      const text = [t.header_text ? `*${render(t.header_text, vars)}*` : null, render(t.body_text, vars)].filter(Boolean).join("\n");
      const { data: msg, error } = await svc.from("messages").insert({
        conversation_id: conv.id, country: conv.country, direction: "out", author_type: "user", author_id: uid, kind: "template",
        body: text, payload: { template: t.name, language: t.language, template_id: t.id, variables: vars }, external_id: wamid, delivery_status: "sent",
      }).select("id").single();
      if (error) throw new Error(error.message);
      return json(req, { ok: true, message_id: msg.id });
    }

    return json(req, { error: "acción desconocida" }, 400);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 502;
    const err = e as Error & { code?: number };
    if (!(e instanceof HttpError)) console.error("wa-templates:", body.action, err.message);
    return json(req, { error: err.message, code: err.code ?? null }, status);
  }
});
