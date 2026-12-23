// WhatsApp templates and campaigns (0487–0488, PLAN §6b): sync templates from Meta, build the send payload of a template,
// submit a new template for review, and the campaign runner (cron through guardian {action:"campaigns"}).
import { serviceClient, rpc } from "./supa.ts";
import type { WaInbox } from "./wa_conversation.ts";
import { waRecipient } from "./wa_identity.ts";

export const GRAPH = "https://graph.facebook.com/v23.0";

type Account = { id: string; country: string; brand: string | null; external_id: string; waba_id: string | null; token_secret_name: string | null; status: string };
export type Card = { header_format: "image" | "video"; media_url: string | null; body_text: string | null; buttons: any[] };
export type Tpl = {
  id: string; name: string; language: string; parameter_format: string; header_format: string; header_text: string | null;
  header_media_path: string | null; body_text: string; buttons: any[]; channel_account_id: string;
  template_type?: string | null; cards?: Card[] | null; lto?: { text?: string; has_expiration?: boolean } | null;
};
export const TPL_SELECT = "id,name,language,parameter_format,header_format,header_text,header_media_path,body_text,buttons,channel_account_id,template_type,cards,lto";

const lower = (s: unknown) => (typeof s === "string" ? s.toLowerCase() : null);
export function tokenOf(a: { token_secret_name: string | null }): string {
  const t = a.token_secret_name ? Deno.env.get(a.token_secret_name) : null;
  if (!t) throw new Error("El número de WhatsApp no tiene token configurado");
  return t;
}

async function graph(path: string, token: string, init: RequestInit = {}): Promise<any> {
  const res = await fetch(path.startsWith("http") ? path : `${GRAPH}/${path}`, {
    ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = j?.error ?? {};
    const err = new Error(e.error_user_msg || e.message || `Meta ${res.status}`) as Error & { code?: number; subcode?: number };
    err.code = e.code; err.subcode = e.error_subcode;
    throw err;
  }
  return j;
}

function buttonFromMeta(x: any) {
  return {
    type: lower(x.type), text: String(x.text ?? (x.type === "COPY_CODE" ? "Copiar código" : "")).slice(0, 25),
    ...(x.url ? { url: x.url } : {}), ...(x.phone_number ? { phone_number: x.phone_number } : {}), ...(x.example ? { example: x.example } : {}),
  };
}

/** Template of Meta → wa_templates row. */
function rowFromMeta(a: Account, t: any) {
  const comps: any[] = t.components ?? [];
  const h = comps.find((c) => c.type === "HEADER");
  const b = comps.find((c) => c.type === "BODY") ?? {};
  const f = comps.find((c) => c.type === "FOOTER");
  const bt = comps.find((c) => c.type === "BUTTONS");
  const carousel = comps.find((c) => c.type === "CAROUSEL");
  const lto = comps.find((c) => c.type === "LIMITED_TIME_OFFER");
  const status = lower(t.status) ?? "pending";
  return {
    country: a.country, brand: a.brand, channel_account_id: a.id, name: t.name, language: t.language,
    category: ["marketing", "utility", "authentication"].includes(lower(t.category) ?? "") ? lower(t.category) : "marketing",
    category_current: ["marketing", "utility", "authentication"].includes(lower(t.category) ?? "") ? lower(t.category) : null,
    sub_category: t.sub_category ?? null,
    template_type: carousel ? "media_carousel" : lto ? "lto" : (bt?.buttons ?? []).some((x: any) => x.type === "COPY_CODE") ? "coupon" : "standard",
    cards: carousel ? (carousel.cards ?? []).map((cd: any) => {
      const cc: any[] = cd.components ?? [];
      const ch = cc.find((c) => c.type === "HEADER");
      return {
        header_format: lower(ch?.format) === "video" ? "video" : "image", media_url: ch?.example?.header_handle?.[0] ?? null,
        body_text: cc.find((c) => c.type === "BODY")?.text ?? null, buttons: (cc.find((c) => c.type === "BUTTONS")?.buttons ?? []).map(buttonFromMeta),
      };
    }) : null,
    parameter_format: lower(t.parameter_format) === "named" ? "named" : "positional",
    header_format: h ? (lower(h.format) ?? "text") : "none",
    header_text: h?.format === "TEXT" ? String(h.text ?? "").slice(0, 60) : null,
    header_example: h?.example ?? null,
    body_text: String(b.text ?? "").slice(0, 1024),
    body_examples: b.example ?? null,
    footer_text: f?.text ? String(f.text).slice(0, 60) : null,
    buttons: (bt?.buttons ?? []).map(buttonFromMeta),
    lto: lto ? { text: lto.limited_time_offer?.text ?? null, has_expiration: !!lto.limited_time_offer?.has_expiration } : null,
    components: comps,
    meta_template_id: String(t.id),
    status: ["draft", "pending", "approved", "rejected", "paused", "disabled", "in_appeal", "pending_deletion", "deleted", "archived", "limit_exceeded"].includes(status) ? status : "pending",
    quality_rating: ["green", "yellow", "red"].includes(lower(t.quality_score?.score) ?? "") ? lower(t.quality_score.score) : "unknown",
    rejected_reason: t.rejected_reason && t.rejected_reason !== "NONE" ? t.rejected_reason : null,
    last_synced_at: new Date().toISOString(),
  };
}

/** Pulls every template of the WhatsApp numbers (all, or the ones of a country) into wa_templates. */
export async function syncTemplates(country?: string | null): Promise<Record<string, unknown>> {
  const db = serviceClient();
  let q = db.from("channel_accounts").select("id,country,brand,external_id,waba_id,token_secret_name,status").eq("kind", "whatsapp").not("waba_id", "is", null);
  if (country) q = q.eq("country", country);
  const { data: accounts } = await q;
  const report: Record<string, unknown> = {};
  for (const a of (accounts ?? []) as Account[]) {
    try {
      const token = tokenOf(a);
      const seen = new Set<string>();
      let url: string | null = `${a.waba_id}/message_templates?fields=id,name,status,category,sub_category,language,components,quality_score,rejected_reason,parameter_format&limit=100`;
      let n = 0, changed = 0;
      while (url) {
        const page: any = await graph(url, token);
        for (const t of page.data ?? []) {
          const row = rowFromMeta(a, t);
          seen.add(row.meta_template_id);
          const { data: before } = await db.from("wa_templates").select("id,status,quality_rating,category_current").eq("channel_account_id", a.id)
            .eq("name", row.name).eq("language", row.language).maybeSingle();
          const { data: saved, error } = await db.from("wa_templates").upsert(
            { ...row, decided_at: before && before.status !== row.status && ["approved", "rejected"].includes(row.status) ? new Date().toISOString() : undefined },
            { onConflict: "channel_account_id,name,language" }).select("id").single();
          if (error) { report[`${a.brand}:${row.name}`] = error.message; continue; }
          if (before && (before.status !== row.status || before.quality_rating !== row.quality_rating || before.category_current !== row.category_current)) {
            changed++;
            await db.from("wa_template_events").insert({
              template_id: saved!.id, kind: before.status !== row.status ? "status" : before.quality_rating !== row.quality_rating ? "quality" : "category",
              payload: { from: before, to: { status: row.status, quality_rating: row.quality_rating, category: row.category_current }, source: "sync" },
            });
          }
          n++;
        }
        url = page.paging?.next ?? null;
      }
      // gone from Meta (deleted there)
      const { data: mine } = await db.from("wa_templates").select("id,meta_template_id,status").eq("channel_account_id", a.id).not("meta_template_id", "is", null).neq("status", "deleted");
      for (const m of mine ?? []) {
        if (!seen.has(m.meta_template_id)) await db.from("wa_templates").update({ status: "deleted", last_synced_at: new Date().toISOString() }).eq("id", m.id);
      }
      report[a.brand ?? a.id] = { templates: n, changed };
    } catch (e) {
      report[a.brand ?? a.id] = `error: ${(e as Error).message}`;
    }
  }
  return report;
}

/** Placeholders of a text in order: positional → "1","2"…; named → the names. */
export function placeholders(text: string | null | undefined): string[] {
  const out: string[] = [];
  for (const m of String(text ?? "").matchAll(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi)) if (!out.includes(m[1])) out.push(m[1]);
  return out.every((x) => /^\d+$/.test(x)) ? out.sort((a, b) => Number(a) - Number(b)) : out;
}

export function render(text: string | null | undefined, vars: Record<string, string>): string {
  return String(text ?? "").replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (_, k) => vars[k] ?? `{{${k}}}`);
}

/** How a sent template reads in the thread: the header in bold, then the body, with the variables filled in. */
export function templateText(t: Pick<Tpl, "header_text" | "body_text">, vars: Record<string, string>): string {
  return [t.header_text ? `*${render(t.header_text, vars)}*` : null, render(t.body_text, vars).replace(/\r\n/g, "\n")].filter(Boolean).join("\n");
}

type SenderAccount = { id: string; external_id: string; token_secret_name: string | null; status: string };
export type TemplateSender = { t: Tpl & { status: string; category: string }; account: SenderAccount; inbox: WaInbox };

/** An approved template with the WhatsApp number that sends it and that number's inbox (automatic notices and
 *  follow-ups send without a person). Throws `notApproved` when Meta has not approved it. */
export async function approvedTemplateSender(db: ReturnType<typeof serviceClient>, templateId: string, notApproved: string): Promise<TemplateSender> {
  const { data: t } = await db.from("wa_templates").select(`${TPL_SELECT},status,category`).eq("id", templateId).single();
  if (!t || t.status !== "approved") throw new Error(notApproved);
  const [{ data: account }, { data: inbox }] = await Promise.all([
    db.from("channel_accounts").select("id,external_id,token_secret_name,status").eq("id", t.channel_account_id).single(),
    db.from("inboxes").select("id,country,brand").eq("channel_account_id", t.channel_account_id).eq("active", true).limit(1).single(),
  ]);
  return { t: t as TemplateSender["t"], account: account as SenderAccount, inbox: inbox as WaInbox };
}

export type VarSpec = { key: string; label: string; kind: "text" | "media" | "coupon" | "datetime" | "number"; optional?: boolean };
/**
 * Every value a send of this template needs. Keys: body "1"/"name"; header_1 (text header var); header_media (link, optional
 * when the template keeps one); location_lat/lng/name/address; button_<i> (dynamic URL suffix); coupon (copy code);
 * lto_expires (offer end); card<c>_<k> (card body var), card<c>_button_<j>, card<c>_media.
 */
export function requiredVars(t: Tpl): VarSpec[] {
  const out: VarSpec[] = [];
  if (t.header_format === "text") for (const k of placeholders(t.header_text)) out.push({ key: `header_${k}`, label: `Encabezado {{${k}}}`, kind: "text" });
  if (["image", "video", "document"].includes(t.header_format)) {
    out.push({ key: "header_media", label: t.header_format === "image" ? "Imagen del encabezado" : t.header_format === "video" ? "Video del encabezado" : "Documento del encabezado", kind: "media", optional: !!t.header_media_path });
  }
  if (t.header_format === "location") {
    out.push({ key: "location_lat", label: "Latitud", kind: "number" }, { key: "location_lng", label: "Longitud", kind: "number" },
      { key: "location_name", label: "Nombre del lugar", kind: "text" }, { key: "location_address", label: "Dirección", kind: "text" });
  }
  for (const k of placeholders(t.body_text)) out.push({ key: k, label: `Variable {{${k}}}`, kind: "text" });
  if (t.lto?.has_expiration) out.push({ key: "lto_expires", label: "La oferta vence", kind: "datetime" });
  (t.buttons ?? []).forEach((b: any, i: number) => {
    if (b.type === "url" && /\{\{/.test(b.url ?? "")) out.push({ key: `button_${i}`, label: `Final del enlace «${b.text}»`, kind: "text" });
    if (b.type === "copy_code") out.push({ key: "coupon", label: "Código del cupón", kind: "coupon" });
  });
  (t.cards ?? []).forEach((c, ci) => {
    out.push({ key: `card${ci}_media`, label: `Tarjeta ${ci + 1}: ${c.header_format === "video" ? "video" : "imagen"}`, kind: "media", optional: !!c.media_url });
    for (const k of placeholders(c.body_text)) out.push({ key: `card${ci}_${k}`, label: `Tarjeta ${ci + 1}: {{${k}}}`, kind: "text" });
    (c.buttons ?? []).forEach((b: any, j: number) => {
      if (b.type === "url" && /\{\{/.test(b.url ?? "")) out.push({ key: `card${ci}_button_${j}`, label: `Tarjeta ${ci + 1}: final del enlace «${b.text}»`, kind: "text" });
    });
  });
  return out;
}
export function missingVars(t: Tpl, vars: Record<string, string>): string[] {
  return requiredVars(t).filter((v) => !v.optional && !String(vars[v.key] ?? "").trim()).map((v) => v.label);
}

/** components of a template message, from the values of requiredVars. */
export function sendComponents(t: Tpl, vars: Record<string, string>): any[] {
  const named = t.parameter_format === "named";
  const param = (k: string, v: string) => ({ type: "text", text: String(v ?? "").slice(0, 1000) || "-", ...(named ? { parameter_name: k } : {}) });
  const comps: any[] = [];
  if (t.header_format === "text" && placeholders(t.header_text).length) {
    const k = placeholders(t.header_text)[0];
    comps.push({ type: "header", parameters: [param(k, vars[`header_${k}`] ?? "")] });
  } else if (["image", "video", "document"].includes(t.header_format)) {
    const link = vars.header_media || t.header_media_path;
    if (!link) throw Object.assign(new Error("La plantilla lleva imagen o archivo en el encabezado: falta el enlace"), { code: 132012 });
    comps.push({ type: "header", parameters: [{ type: t.header_format, [t.header_format]: { link, ...(t.header_format === "document" ? { filename: decodeURIComponent(link.split("/").pop()?.split("?")[0] ?? "documento.pdf") } : {}) } }] });
  } else if (t.header_format === "location") {
    comps.push({ type: "header", parameters: [{ type: "location", location: {
      latitude: Number(vars.location_lat), longitude: Number(vars.location_lng), name: vars.location_name ?? "", address: vars.location_address ?? "",
    } }] });
  }
  const keys = placeholders(t.body_text);
  if (keys.length) comps.push({ type: "body", parameters: keys.map((k) => param(k, vars[k] ?? "")) });
  if (t.lto?.has_expiration && vars.lto_expires) {
    const ms = /^\d+$/.test(vars.lto_expires) ? Number(vars.lto_expires) : Date.parse(vars.lto_expires);
    comps.push({ type: "limited_time_offer", parameters: [{ type: "limited_time_offer", limited_time_offer: { expiration_time_ms: ms } }] });
  }
  (t.buttons ?? []).forEach((b: any, i: number) => {
    if (b.type === "url" && /\{\{/.test(b.url ?? "")) {
      comps.push({ type: "button", sub_type: "url", index: String(i), parameters: [{ type: "text", text: vars[`button_${i}`] ?? "" }] });
    } else if (b.type === "copy_code") {
      comps.push({ type: "button", sub_type: "copy_code", index: String(i), parameters: [{ type: "coupon_code", coupon_code: String(vars.coupon ?? "").slice(0, 20) }] });
    }
  });
  if (t.cards?.length) {
    comps.push({
      type: "carousel",
      cards: t.cards.map((c, ci) => {
        const link = vars[`card${ci}_media`] || c.media_url;
        if (!link) throw Object.assign(new Error(`Falta la imagen de la tarjeta ${ci + 1}`), { code: 132012 });
        const cc: any[] = [{ type: "header", parameters: [{ type: c.header_format, [c.header_format]: { link } }] }];
        const ck = placeholders(c.body_text);
        if (ck.length) cc.push({ type: "body", parameters: ck.map((k) => param(k, vars[`card${ci}_${k}`] ?? "")) });
        (c.buttons ?? []).forEach((b: any, j: number) => {
          if (b.type === "quick_reply") cc.push({ type: "button", sub_type: "quick_reply", index: String(j), parameters: [{ type: "payload", payload: `card${ci}:${b.text}`.slice(0, 128) }] });
          else if (b.type === "url" && /\{\{/.test(b.url ?? "")) cc.push({ type: "button", sub_type: "url", index: String(j), parameters: [{ type: "text", text: vars[`card${ci}_button_${j}`] ?? "" }] });
        });
        return { card_index: ci, components: cc };
      }),
    });
  }
  return comps;
}

export async function sendTemplate(account: { external_id: string; token_secret_name: string | null }, to: string, t: Tpl, vars: Record<string, string>): Promise<string> {
  const token = tokenOf(account);
  const j = await graph(`${account.external_id}/messages`, token, {
    method: "POST",
    body: JSON.stringify({
      messaging_product: "whatsapp", recipient_type: "individual", ...waRecipient(to), type: "template",
      template: { name: t.name, language: { code: t.language }, components: sendComponents(t, vars) },
    }),
  });
  const id = j.messages?.[0]?.id;
  if (!id) throw new Error("Meta no devolvió el id del mensaje");
  return id;
}

let appIdCache: string | null = null;
/** App of the system user token (Resumable Upload needs it). META_APP_ID wins when set. */
async function appId(token: string): Promise<string> {
  if (appIdCache) return appIdCache;
  appIdCache = Deno.env.get("META_APP_ID") ?? (await graph(`debug_token?input_token=${encodeURIComponent(token)}`, token)).data?.app_id ?? null;
  if (!appIdCache) throw new Error("No se pudo saber la app de Meta para subir la imagen de ejemplo");
  return appIdCache;
}
/** Example media of a new template → Resumable Upload API → header_handle. */
export async function uploadHandle(token: string, url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`No se pudo leer el archivo de ejemplo (${res.status})`);
  const mime = (res.headers.get("content-type") ?? "image/jpeg").split(";")[0];
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > 16 * 1024 * 1024) throw new Error("El archivo pasa de 16 MB");
  const name = decodeURIComponent(url.split("/").pop()?.split("?")[0] ?? "ejemplo");
  const session = await graph(`${await appId(token)}/uploads?file_name=${encodeURIComponent(name)}&file_length=${bytes.byteLength}&file_type=${encodeURIComponent(mime)}`, token, { method: "POST" });
  const up = await fetch(`${GRAPH}/${session.id}`, { method: "POST", headers: { Authorization: `OAuth ${token}`, file_offset: "0" }, body: bytes });
  const j = await up.json().catch(() => ({}));
  if (!up.ok || !j.h) throw new Error(j?.error?.message ?? "Meta no aceptó el archivo de ejemplo");
  return j.h as string;
}

export type NewButton = { type: "quick_reply" | "url" | "phone_number" | "copy_code"; text?: string; url?: string; phone_number?: string; example?: string };
export type NewTemplate = {
  name: string; language: string; category: string; template_type: "standard" | "media_carousel" | "lto";
  header_format: "none" | "text" | "image" | "video" | "document" | "location"; header_text?: string | null; header_example?: string | null; header_media_url?: string | null;
  body_text: string; body_examples?: string[]; footer_text?: string | null; buttons?: NewButton[];
  lto?: { text: string; has_expiration: boolean } | null;
  cards?: { header_format: "image" | "video"; media_url: string; body_text?: string | null; body_examples?: string[]; buttons?: NewButton[] }[];
};
function metaButton(b: NewButton) {
  if (b.type === "url") return { type: "URL", text: b.text, url: b.url, ...(/\{\{/.test(b.url ?? "") ? { example: [b.example || (b.url ?? "").replace(/\{\{.*?\}\}/g, "ejemplo")] } : {}) };
  if (b.type === "phone_number") return { type: "PHONE_NUMBER", text: b.text, phone_number: b.phone_number };
  if (b.type === "copy_code") return { type: "COPY_CODE", example: b.example || "CUPON10" };
  return { type: "QUICK_REPLY", text: b.text };
}
const bodyComp = (text: string, ex?: string[]) => {
  const keys = placeholders(text);
  return { type: "BODY", text, ...(keys.length ? { example: { body_text: [keys.map((_, i) => ex?.[i] || `ejemplo${i + 1}`)] } } : {}) };
};

/** New template → Meta for review. Returns the Meta id, status and the components sent. */
export async function submitTemplate(account: Account, t: NewTemplate): Promise<{ id: string; status: string; category: string; components: any[]; handles: Record<string, string> }> {
  const token = tokenOf(account);
  const handles: Record<string, string> = {};
  const comps: any[] = [];
  if (t.header_format === "text" && t.header_text) {
    comps.push({ type: "HEADER", format: "TEXT", text: t.header_text, ...(placeholders(t.header_text).length ? { example: { header_text: [t.header_example || "Ejemplo"] } } : {}) });
  } else if (["image", "video", "document"].includes(t.header_format)) {
    if (!t.header_media_url) throw new Error("Falta el archivo de ejemplo del encabezado");
    handles.header = await uploadHandle(token, t.header_media_url);
    comps.push({ type: "HEADER", format: t.header_format.toUpperCase(), example: { header_handle: [handles.header] } });
  } else if (t.header_format === "location") {
    comps.push({ type: "HEADER", format: "LOCATION" });
  }
  if (t.template_type === "lto" && t.lto) comps.push({ type: "LIMITED_TIME_OFFER", limited_time_offer: { text: t.lto.text, has_expiration: t.lto.has_expiration } });
  comps.push(bodyComp(t.body_text, t.body_examples));
  if (t.footer_text && t.template_type !== "lto") comps.push({ type: "FOOTER", text: t.footer_text });
  if (t.buttons?.length) comps.push({ type: "BUTTONS", buttons: t.buttons.map(metaButton) });
  if (t.template_type === "media_carousel") {
    const cards = [];
    for (const [i, c] of (t.cards ?? []).entries()) {
      handles[`card${i}`] = await uploadHandle(token, c.media_url);
      const cc: any[] = [{ type: "HEADER", format: c.header_format.toUpperCase(), example: { header_handle: [handles[`card${i}`]] } }];
      if (c.body_text) cc.push(bodyComp(c.body_text, c.body_examples));
      if (c.buttons?.length) cc.push({ type: "BUTTONS", buttons: c.buttons.map(metaButton) });
      cards.push({ components: cc });
    }
    comps.push({ type: "CAROUSEL", cards });
  }
  const j = await graph(`${account.waba_id}/message_templates`, token, {
    method: "POST",
    body: JSON.stringify({ name: t.name, language: t.language, category: t.category.toUpperCase(), components: comps }),
  });
  return { id: String(j.id), status: lower(j.status) ?? "pending", category: lower(j.category) ?? t.category, components: comps, handles };
}

export async function deleteTemplate(account: Account, name: string, metaId: string | null): Promise<void> {
  await graph(`${account.waba_id}/message_templates?name=${encodeURIComponent(name)}${metaId ? `&hsm_id=${metaId}` : ""}`, tokenOf(account), { method: "DELETE" });
}

/** Campaign runner: claims queued recipients of campaigns that are sending and sends them, inside the time budget. */
export async function runCampaigns(budgetMs = 50_000): Promise<Record<string, number>> {
  const db = serviceClient();
  const t0 = Date.now();
  const tpls = new Map<string, { t: Tpl; account: any }>();
  let sent = 0, failed = 0, rounds = 0;
  while (Date.now() - t0 < budgetMs) {
    const rows = await rpc<any[]>("motor_campaign_claim", { p_limit: 60 });
    rounds++;
    if (!rows?.length) break;
    for (let i = 0; i < rows.length; i += 15) {
      const chunk = rows.slice(i, i + 15);
      const started = Date.now();
      await Promise.all(chunk.map(async (r) => {
        try {
          let entry = tpls.get(r.campaign_id);
          if (!entry) {
            const { data: c } = await db.from("campaigns").select("template_id,channel_account_id").eq("id", r.campaign_id).single();
            const [{ data: t }, { data: account }] = await Promise.all([
              db.from("wa_templates").select(TPL_SELECT).eq("id", c!.template_id).single(),
              db.from("channel_accounts").select("external_id,token_secret_name,status").eq("id", c!.channel_account_id).single(),
            ]);
            entry = { t: t as Tpl, account };
            tpls.set(r.campaign_id, entry);
          }
          if (entry.account.status !== "active") throw Object.assign(new Error("El número de WhatsApp no está activo"), { code: 131031 });
          const wamid = await sendTemplate(entry.account, r.wa_id, entry.t, r.variables ?? {});
          await rpc("motor_campaign_sent", { p_recipient: r.recipient_id, p_wamid: wamid, p_error_code: null, p_error: null });
          sent++;
        } catch (e) {
          failed++;
          const err = e as Error & { code?: number };
          await rpc("motor_campaign_sent", { p_recipient: r.recipient_id, p_wamid: null, p_error_code: err.code ?? null, p_error: err.message.slice(0, 300) }).catch(() => {});
        }
      }));
      // ~15 messages per second per runner: far under the 80 mps of a Cloud API number
      const wait = 1000 - (Date.now() - started);
      if (wait > 0) await new Promise((res) => setTimeout(res, wait));
      if (Date.now() - t0 > budgetMs) break;
    }
  }
  return { sent, failed, rounds };
}
