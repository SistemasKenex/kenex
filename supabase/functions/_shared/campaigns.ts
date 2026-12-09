// WhatsApp templates and campaigns (0487–0488, PLAN §6b): sync templates from Meta, build the send payload of a template,
// submit a new template for review, and the campaign runner (cron through guardian {action:"campaigns"}).
import { serviceClient, rpc } from "./supa.ts";

export const GRAPH = "https://graph.facebook.com/v23.0";

type Account = { id: string; country: string; brand: string | null; external_id: string; waba_id: string | null; token_secret_name: string | null; status: string };
export type Tpl = {
  id: string; name: string; language: string; parameter_format: string; header_format: string; header_text: string | null;
  header_media_path: string | null; body_text: string; buttons: any[]; channel_account_id: string;
};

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

/** Template of Meta → wa_templates row. */
function rowFromMeta(a: Account, t: any) {
  const comps: any[] = t.components ?? [];
  const h = comps.find((c) => c.type === "HEADER");
  const b = comps.find((c) => c.type === "BODY") ?? {};
  const f = comps.find((c) => c.type === "FOOTER");
  const bt = comps.find((c) => c.type === "BUTTONS");
  const carousel = comps.find((c) => c.type === "CAROUSEL");
  const status = lower(t.status) ?? "pending";
  return {
    country: a.country, brand: a.brand, channel_account_id: a.id, name: t.name, language: t.language,
    category: ["marketing", "utility", "authentication"].includes(lower(t.category) ?? "") ? lower(t.category) : "marketing",
    category_current: ["marketing", "utility", "authentication"].includes(lower(t.category) ?? "") ? lower(t.category) : null,
    sub_category: t.sub_category ?? null,
    template_type: carousel ? "media_carousel" : "standard",
    cards: carousel ? carousel.cards ?? null : null,
    parameter_format: lower(t.parameter_format) === "named" ? "named" : "positional",
    header_format: h ? (lower(h.format) ?? "text") : "none",
    header_text: h?.format === "TEXT" ? String(h.text ?? "").slice(0, 60) : null,
    header_example: h?.example ?? null,
    body_text: String(b.text ?? "").slice(0, 1024),
    body_examples: b.example ?? null,
    footer_text: f?.text ? String(f.text).slice(0, 60) : null,
    buttons: (bt?.buttons ?? []).map((x: any) => ({
      type: lower(x.type), text: String(x.text ?? "").slice(0, 25),
      ...(x.url ? { url: x.url } : {}), ...(x.phone_number ? { phone_number: x.phone_number } : {}), ...(x.example ? { example: x.example } : {}),
    })),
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

/** components of a template message. vars: body keys ("1"/"name"), header_1 (text header), header_media (link), button_<i>. */
export function sendComponents(t: Tpl, vars: Record<string, string>): any[] {
  const named = t.parameter_format === "named";
  const param = (k: string, v: string) => ({ type: "text", text: String(v ?? "").slice(0, 1000) || "-", ...(named ? { parameter_name: k } : {}) });
  const comps: any[] = [];
  if (t.header_format === "text" && placeholders(t.header_text).length) {
    const k = placeholders(t.header_text)[0];
    comps.push({ type: "header", parameters: [param(k, vars[`header_${k}`] ?? vars.header_1 ?? "")] });
  } else if (["image", "video", "document"].includes(t.header_format)) {
    const link = vars.header_media || t.header_media_path;
    if (!link) throw Object.assign(new Error("La plantilla lleva imagen o archivo en el encabezado: falta el enlace"), { code: 132012 });
    comps.push({ type: "header", parameters: [{ type: t.header_format, [t.header_format]: { link } }] });
  }
  const keys = placeholders(t.body_text);
  if (keys.length) comps.push({ type: "body", parameters: keys.map((k) => param(k, vars[k] ?? "")) });
  (t.buttons ?? []).forEach((b: any, i: number) => {
    if (b.type === "url" && /\{\{/.test(b.url ?? "")) {
      comps.push({ type: "button", sub_type: "url", index: String(i), parameters: [{ type: "text", text: vars[`button_${i}`] ?? "" }] });
    }
  });
  return comps;
}

export async function sendTemplate(account: { external_id: string; token_secret_name: string | null }, to: string, t: Tpl, vars: Record<string, string>): Promise<string> {
  const token = tokenOf(account);
  const j = await graph(`${account.external_id}/messages`, token, {
    method: "POST",
    body: JSON.stringify({
      messaging_product: "whatsapp", recipient_type: "individual", to: to.replace(/\D/g, ""), type: "template",
      template: { name: t.name, language: { code: t.language }, components: sendComponents(t, vars) },
    }),
  });
  const id = j.messages?.[0]?.id;
  if (!id) throw new Error("Meta no devolvió el id del mensaje");
  return id;
}

/** New template → Meta for review. Returns the Meta id and status. */
export async function submitTemplate(account: Account, t: {
  name: string; language: string; category: string; header_format: string; header_text?: string | null; header_handle?: string | null;
  body_text: string; body_examples?: string[]; footer_text?: string | null; buttons?: any[]; header_example?: string | null;
}): Promise<{ id: string; status: string; category: string; components: any[] }> {
  const comps: any[] = [];
  if (t.header_format === "text" && t.header_text) {
    comps.push({ type: "HEADER", format: "TEXT", text: t.header_text, ...(placeholders(t.header_text).length ? { example: { header_text: [t.header_example ?? "Ejemplo"] } } : {}) });
  } else if (["image", "video", "document"].includes(t.header_format)) {
    if (!t.header_handle) throw new Error("Falta subir la imagen de ejemplo del encabezado");
    comps.push({ type: "HEADER", format: t.header_format.toUpperCase(), example: { header_handle: [t.header_handle] } });
  }
  const keys = placeholders(t.body_text);
  comps.push({ type: "BODY", text: t.body_text, ...(keys.length ? { example: { body_text: [keys.map((_, i) => t.body_examples?.[i] || `ejemplo${i + 1}`)] } } : {}) });
  if (t.footer_text) comps.push({ type: "FOOTER", text: t.footer_text });
  if (t.buttons?.length) {
    comps.push({
      type: "BUTTONS",
      buttons: t.buttons.map((b) => b.type === "url"
        ? { type: "URL", text: b.text, url: b.url, ...(/\{\{/.test(b.url) ? { example: [b.example || b.url.replace(/\{\{.*?\}\}/g, "ejemplo")] } : {}) }
        : b.type === "phone_number" ? { type: "PHONE_NUMBER", text: b.text, phone_number: b.phone_number }
        : { type: "QUICK_REPLY", text: b.text }),
    });
  }
  const j = await graph(`${account.waba_id}/message_templates`, tokenOf(account), {
    method: "POST",
    body: JSON.stringify({ name: t.name, language: t.language, category: t.category.toUpperCase(), components: comps }),
  });
  return { id: String(j.id), status: lower(j.status) ?? "pending", category: lower(j.category) ?? t.category, components: comps };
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
              db.from("wa_templates").select("id,name,language,parameter_format,header_format,header_text,header_media_path,body_text,buttons,channel_account_id").eq("id", c!.template_id).single(),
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
