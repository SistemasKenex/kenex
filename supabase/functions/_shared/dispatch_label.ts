// Shipping-label photo of an Odoo dispatch (logistics.dispatch.label_image), 0452.
// Gabriel, 6-dic-2026: «así como da el número, que dé la imagen también». Nova attaches the photo of the guide when it
// gives the guide, with no extra identity step (same rule as the number).
//   * Master copy: media/labels/<COUNTRY>/<dispatch_id>-<epoch>.png (admin/supervisor only, app.can_read_media). Downloaded
//     from Odoo once per label upload; a new upload in Odoo (label_image_date changes) refreshes it.
//   * Per conversation: copied to inbox/<COUNTRY>/<conversation_id>/<uuid>.png, so the agents who see the conversation can
//     open it (same path rule as images sent from the inbox) and the public chat can sign it.
//   * MRW CASHEA: Odoo's «Guía» field holds the Cashea code (CS-…); the MRW tracking number is only printed on the label.
//     Claude Haiku reads it once per label (≈ USD 0.0002) and it is cached in dispatch_labels. It must read the same
//     number at the top and at the bottom of the label, or the number is not used.
import Anthropic from "npm:@anthropic-ai/sdk@1.17.0";
import type { OdooCommerce } from "./odoo.ts";
import { serviceClient } from "./supa.ts";
import { CARRIERS } from "./carriers.ts";
import { BUCKET, downloadMedia, inboxMediaPath, toBase64 } from "./media.ts";
import { callCostUsd } from "./agent/pricing.ts";
import type { LabelPort } from "./agent/types.ts";

const OCR_MODEL = "claude-haiku-5-5";
const MAX_LABEL_BYTES = 5 * 1024 * 1024;

interface LabelRow {
  dispatch_id: number;
  country: string;
  label_at: string;
  storage_path: string;
  bytes: number | null;
  tracking_number: string | null;
  ocr_status: "none" | "ok" | "unreadable" | "error";
  carrier: string | null;
  carrier_checked: boolean;
}

/** Carriers a label can show (PEN-15630). MRW labels print no «MRW», only «TRACKING» and the number: a label whose MRW
 *  number was read is MRW. OTRA: another name printed; null: not known. Only a NAMED other carrier (ZOOM, TEALCA, DOMESA)
 *  ever overrides Odoo or holds the MRW notice. */
export const LABEL_CARRIERS = [...CARRIERS, "OTRA"] as const;

/** Agency to tell the customer: the carrier printed on the label when it names another one than Odoo's field (PEN-15630). */
export function agencyFromLabel(odooAgency: string | null, labelCarrier: string | null): { agency: string | null; fromLabel: boolean } {
  if (!labelCarrier || labelCarrier === "OTRA" || labelCarrier === "MRW") return { agency: odooAgency, fromLabel: false };
  if (new RegExp(`\\b${labelCarrier}\\b`, "i").test(odooAgency ?? "")) return { agency: odooAgency, fromLabel: false };
  return { agency: labelCarrier, fromLabel: true };
}

/** Carrier of a label read: MRW when its number was read top and bottom; otherwise the name printed on it. */
export function carrierOf(top: unknown, bottom: unknown, printed: unknown): string | null {
  return agreedTrackingNumber(top, bottom) ? "MRW" : normalizeCarrier(printed);
}

export function normalizeCarrier(v: unknown): string | null {
  const c = String(v ?? "").trim().toUpperCase();
  return (LABEL_CARRIERS as readonly string[]).includes(c) ? c : null;
}

function imageMime(b: Uint8Array): "image/png" | "image/jpeg" | null {
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  return null;
}

const mimeOfPath = (p: string) => (p.endsWith(".jpg") ? "image/jpeg" : "image/png");

/** The tracking number printed twice on the label (top and bottom); null unless both readings agree. */
export function agreedTrackingNumber(top: unknown, bottom: unknown): string | null {
  const a = String(top ?? "").replace(/\D/g, "");
  const b = String(bottom ?? "").replace(/\D/g, "");
  return a && a === b && /^\d{8,20}$/.test(a) ? a : null;
}

async function readTrackingNumber(bytes: Uint8Array, mime: "image/png" | "image/jpeg") {
  const client = new Anthropic({ apiKey: Deno.env.get("ANTHROPIC_API_KEY"), timeout: 20_000, maxRetries: 1 });
  const resp: any = await client.messages.create({
    model: OCR_MODEL,
    max_tokens: 200,
    system: "Lees guías de envío impresas. Copias números exactamente como aparecen, dígito por dígito, sin inventar ni completar.",
    messages: [{
      role: "user",
      content: [
        { type: "image", source: { type: "base64", media_type: mime, data: toBase64(bytes) } },
        {
          type: "text",
          text: "Esta es una guía térmica de envío. Copia el número que sigue a la palabra TRACKING en la parte de arriba " +
            "y el que sigue a TRACKING en la parte de abajo. Si alguno no aparece o no se lee con seguridad, deja ese campo vacío. " +
            "En transportadora pon ZOOM, TEALCA o DOMESA solo si ese nombre está impreso en la guía; MRW si la guía trae " +
            "la palabra TRACKING con su número; OTRA si está impreso el nombre de otra empresa de envíos; vacío si no se sabe.",
        },
      ],
    }],
    output_config: {
      effort: "low",
      format: {
        type: "json_schema",
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["tracking_arriba", "tracking_abajo", "transportadora"],
          properties: { tracking_arriba: { type: "string" }, tracking_abajo: { type: "string" }, transportadora: { type: "string" } },
        },
      },
    },
  } as any);
  const text = (resp.content ?? []).find((b: any) => b.type === "text")?.text ?? "";
  let out: any = {};
  try {
    out = JSON.parse(text);
  } catch { /* unreadable */ }
  return {
    number: agreedTrackingNumber(out.tracking_arriba, out.tracking_abajo),
    carrier: carrierOf(out.tracking_arriba, out.tracking_abajo, out.transportadora),
    cost: callCostUsd(OCR_MODEL, resp.usage),
  };
}

export class DispatchLabels implements LabelPort {
  constructor(private commerce: Pick<OdooCommerce, "dispatchLabelImage">, private country: string) {}

  /** Cached row for this label upload; downloads it from Odoo (and stores the master copy) when missing or stale. */
  async ensure(d: { id: number; labelAtUtc: string }, opts: { needNumber: boolean; needCarrier?: boolean }): Promise<LabelRow | null> {
    const db = serviceClient();
    const { data: cached } = await db.from("dispatch_labels")
      .select("dispatch_id,country,label_at,storage_path,bytes,tracking_number,ocr_status,carrier,carrier_checked").eq("dispatch_id", d.id).maybeSingle();
    let row = cached as LabelRow | null;
    let bytes: Uint8Array<ArrayBuffer> | null = null;
    if (!row || Date.parse(row.label_at) !== Date.parse(d.labelAtUtc)) {
      bytes = await this.commerce.dispatchLabelImage(d.id);
      const mime = bytes ? imageMime(bytes) : null;
      if (!bytes || !mime || bytes.length > MAX_LABEL_BYTES) return null;
      const path = `labels/${this.country}/${d.id}-${Math.floor(Date.parse(d.labelAtUtc) / 1000)}.${mime === "image/png" ? "png" : "jpg"}`;
      const { error: ue } = await db.storage.from(BUCKET).upload(path, bytes, { contentType: mime, upsert: true });
      if (ue) throw new Error(`label upload: ${ue.message}`);
      row = { dispatch_id: d.id, country: this.country, label_at: d.labelAtUtc, storage_path: path, bytes: bytes.length, tracking_number: null, ocr_status: "none", carrier: null, carrier_checked: false };
      const { error: ie } = await db.from("dispatch_labels").upsert({ ...row, ocr_model: null, ocr_cost_usd: 0, updated_at: new Date().toISOString() });
      if (ie) throw new Error(`label row: ${ie.message}`);
    }
    // one OCR call reads both; a label read before 0544 is read again only for its carrier
    if ((opts.needNumber && row.ocr_status === "none") || (opts.needCarrier && !row.carrier_checked)) {
      bytes ??= await downloadMedia(row.storage_path);
      let upd: Partial<LabelRow> & { ocr_model: string; ocr_cost_usd: number };
      try {
        const r = await readTrackingNumber(bytes, imageMime(bytes) ?? "image/png");
        upd = {
          ...(row.ocr_status === "none" ? { tracking_number: r.number, ocr_status: r.number ? "ok" as const : "unreadable" as const } : {}),
          carrier: r.carrier, carrier_checked: true, ocr_model: OCR_MODEL, ocr_cost_usd: r.cost,
        };
      } catch (e) {
        console.error("label ocr:", e instanceof Error ? e.message : e);
        return row; // transient: try again on the next lookup
      }
      await db.from("dispatch_labels").update({ ...upd, updated_at: new Date().toISOString() }).eq("dispatch_id", d.id);
      row = { ...row, ...upd };
    }
    return row;
  }

  /** Short-lived link to the label photo for the staff (order queue detail, 0473). No OCR. */
  async signedUrl(d: { id: number; labelAtUtc: string }, ttlSeconds = 600): Promise<string | null> {
    const row = await this.ensure(d, { needNumber: false });
    if (!row?.storage_path) return null;
    const { data } = await serviceClient().storage.from(BUCKET).createSignedUrl(row.storage_path, ttlSeconds);
    return data?.signedUrl ?? null;
  }

  async trackingNumber(d: { id: number; labelAtUtc: string }): Promise<string | null> {
    const row = await this.ensure(d, { needNumber: true });
    return row?.tracking_number ?? null;
  }

  /** MRW number and carrier printed on the label, in one read (PEN-15630). */
  async read(d: { id: number; labelAtUtc: string }): Promise<{ number: string | null; carrier: string | null }> {
    const row = await this.ensure(d, { needNumber: true, needCarrier: true });
    return { number: row?.tracking_number ?? null, carrier: row?.carrier ?? null };
  }

  async carrier(d: { id: number; labelAtUtc: string }): Promise<string | null> {
    const row = await this.ensure(d, { needNumber: false, needCarrier: true });
    return row?.carrier ?? null;
  }

  /** Copy for one conversation (inbox/<COUNTRY>/<conversation>/…): what the reply message and the media row point to. */
  async copyForConversation(d: { id: number; labelAtUtc: string }, conversationId: string): Promise<{ path: string; mime: string; bytes: number | null } | null> {
    const row = await this.ensure(d, { needNumber: false });
    if (!row) return null;
    const mime = mimeOfPath(row.storage_path);
    const path = inboxMediaPath(this.country, conversationId, mime === "image/png" ? "png" : "jpg");
    const { error } = await serviceClient().storage.from(BUCKET).copy(row.storage_path, path);
    if (error) throw new Error(`label copy: ${error.message}`);
    return { path, mime, bytes: row.bytes };
  }
}
