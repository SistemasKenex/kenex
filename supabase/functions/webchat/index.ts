// Public web chat (deployed with --no-verify-jwt). POST {action:'start'|'send'|'poll'|'upload_url'|'cart_add'|'cart_set_qty'|'cart_get', ...}.
// Attachments (voice notes, images): contract in docs/CAMBIOS-CONTRATO.md, section "Adjuntos webchat".
// The browser never touches tables: everything goes through security-definer RPCs with the service role.
import { background, clientIp, hasInternalSecret, json, preflight, sha256Hex } from "../_shared/http.ts";
import { cartChange, cartEvent, cartView } from "../_shared/cart.ts";
import type { CartView } from "../_shared/agent/types.ts";
import { rpc, serviceClient } from "../_shared/supa.ts";
import { checkUpload, mediaPath, signedReadUrls, signedUpload, transcribeMedia, wakeAgentNow } from "../_shared/media.ts";

const MAX_TEXT = 2000;

function newToken(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function sessionError(req: Request, r: any): Response | null {
  if (r?.error === "session_not_found") return json(req, { error: "Sesión no encontrada. Empieza un chat nuevo." }, 401);
  if (r?.error === "session_expired") return json(req, { error: "La sesión venció. Empieza un chat nuevo." }, 410);
  return null;
}

/** Wakes agent-turn once the debounce window closes (if more messages arrive, a later wake-up wins the claim). */
function wakeAgent(conversationId: string, debounceMs: number) {
  background((async () => {
    await new Promise((r) => setTimeout(r, Math.max(0, debounceMs) + 150));
    await fetch(Deno.env.get("KENEX_AGENT_TURN_URL") ?? `${Deno.env.get("SUPABASE_URL")}/functions/v1/agent-turn`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-kenex-secret": Deno.env.get("KENEX_INTERNAL_SECRET") ?? "" },
      body: JSON.stringify({ conversation_id: conversationId }),
    });
  })());
}

const MEDIA_ERRORS: Record<string, string> = {
  bad_kind: "Tipo de adjunto no válido (solo nota de voz o imagen).",
  bad_path: "Ese archivo no pertenece a este chat.",
  not_uploaded: "El archivo no terminó de subir. Intenta de nuevo.",
  limits_mime: "Formato no admitido. Imágenes JPG, PNG o WebP; notas de voz grabadas desde el chat.",
  limits_size: "El archivo es muy pesado (imagen máximo 8 MB, nota de voz máximo 10 MB).",
  limits_duration: "La nota de voz dura más de 3 minutos. Envía una más corta.",
  limits_empty: "El archivo está vacío.",
};

/** Poll messages: media → payload.media_url (signed, 1 h), mime, duration_s, transcript; storage_path is not exposed. */
async function withMediaUrls(messages: any[]): Promise<any[]> {
  const paths = messages.map((m) => m.media?.storage_path).filter(Boolean);
  if (!paths.length) return messages.map(({ media: _m, ...rest }) => rest);
  const urls = await signedReadUrls(paths, 3600);
  return messages.map(({ media, ...m }) => {
    if (!media?.storage_path) return m;
    return {
      ...m,
      payload: {
        ...(m.payload ?? {}),
        media_url: urls.get(media.storage_path) ?? null,
        mime: media.mime ?? null,
        bytes: media.bytes ?? null,
        duration_s: media.duration_s === null || media.duration_s === undefined ? null : Number(media.duration_s),
        transcript: media.transcript ?? null,
        stt_status: media.stt_status ?? null,
      },
    };
  });
}

/** Public shape of the cart (contract in docs/CAMBIOS-CONTRATO.md, section Carrito). */
function cartOut(v: CartView) {
  return {
    items: v.items.map((i) => ({
      variant_gid: i.variant_gid, title: i.title, variant_title: i.variant_title, image_url: i.image_url,
      qty: i.qty, price_usd: i.price_usd, available: i.available,
    })),
    subtotal_usd: v.subtotal_usd,
    bs_label: v.bs_label,
    checkout_url: v.checkout_url,
    unavailable: v.unavailable,
    payment_note: v.payment_note,
  };
}

async function cartSession(req: Request, token: string) {
  const hash = await sha256Hex(token);
  if (!(await rpc<boolean>("motor_rate_hit", { p_key: `wc-cart:${hash.slice(0, 16)}`, p_window_s: 60, p_max: 40 }))) {
    return { res: json(req, { error: "Vas muy rápido. Espera unos segundos." }, 429) };
  }
  const s = await rpc<any>("motor_webchat_session", { p_token_hash: hash });
  const se = sessionError(req, s);
  if (se) return { res: se };
  const { data: conv } = await serviceClient().from("conversations").select("id,country,brand").eq("id", s.conversation_id).single();
  return { s, conv: conv as { id: string; country: string; brand: string } };
}

/** Message rate limits of the public chat (0447 audit: lower so a script cannot drive the AI bill up): per session
 *  12/min and 150/h, per IP 120/min (several customers can share a carrier IP, so the IP cap stays loose). The IP comes
 *  from the platform (X-Forwarded-For is overwritten upstream; checked 6-dic-2026). */
async function sendAllowed(hash: string, ip: string): Promise<boolean> {
  const k = hash.slice(0, 16);
  const [m, h, i] = await Promise.all([
    rpc<boolean>("motor_rate_hit", { p_key: `wc-send:${k}`, p_window_s: 60, p_max: 12 }),
    rpc<boolean>("motor_rate_hit", { p_key: `wc-send-h:${k}`, p_window_s: 3600, p_max: 150 }),
    rpc<boolean>("motor_rate_hit", { p_key: `wc-send-ip:${ip}`, p_window_s: 60, p_max: 120 }),
  ]);
  return m && h && i;
}

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  if (req.method !== "POST") return json(req, { error: "Método no permitido" }, 405);
  let body: any;
  try {
    body = await req.json();
  } catch {
    return json(req, { error: "JSON inválido" }, 400);
  }
  const ip = clientIp(req);
  try {
    switch (body?.action) {
      case "start": {
        if (!(await rpc<boolean>("motor_rate_hit", { p_key: `wc-start:${ip}`, p_window_s: 3600, p_max: 60 }))) {
          return json(req, { error: "Demasiados chats nuevos desde esta conexión. Intenta más tarde." }, 429);
        }
        const slug = String(body.slug ?? "").toLowerCase().slice(0, 64);
        if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(slug)) return json(req, { error: "Chat no encontrado" }, 404);
        const token = newToken();
        const r = await rpc<any>("motor_webchat_start", {
          p_slug: slug,
          p_token_hash: await sha256Hex(token),
          p_name: typeof body.name === "string" ? body.name.slice(0, 80) : null,
          p_phone: typeof body.phone === "string" ? body.phone.slice(0, 30) : null,
          p_user_agent: req.headers.get("user-agent"),
          p_test: body.test === true && hasInternalSecret(req), // test data only from our own scripts
        });
        if (r?.error) return json(req, { error: "Este chat no está disponible en este momento." }, 404);
        return json(req, { session_token: token, conversation_id: r.conversation_id, welcome: r.welcome, brand: r.brand, title: r.title });
      }
      case "upload_url": {
        const token = String(body.session_token ?? "");
        if (!token) return json(req, { error: "Faltan datos" }, 400);
        const chk = checkUpload(body.kind, body.mime, body.bytes, body.duration_s);
        if (!chk.ok) return json(req, { error: chk.error }, 400);
        const hash = await sha256Hex(token);
        const okMin = await rpc<boolean>("motor_rate_hit", { p_key: `wc-up:${hash.slice(0, 16)}`, p_window_s: 60, p_max: 10 });
        const okHour = await rpc<boolean>("motor_rate_hit", { p_key: `wc-up-h:${hash.slice(0, 16)}`, p_window_s: 3600, p_max: 60 });
        if (!okMin || !okHour) return json(req, { error: "Enviaste muchos archivos seguidos. Espera un momento." }, 429);
        const s = await rpc<any>("motor_webchat_session", { p_token_hash: hash });
        const se = sessionError(req, s);
        if (se) return se;
        const path = mediaPath("webchat", s.conversation_id, chk.ext);
        const up = await signedUpload(path);
        return json(req, { upload_url: up.upload_url, storage_path: path, content_type: chk.mime, expires_in: 7200 });
      }
      case "send": {
        const token = String(body.session_token ?? "");
        const text = String(body.text ?? "").trim();
        const clientMsgId = String(body.client_msg_id ?? "").slice(0, 100);
        if (!token || !clientMsgId) return json(req, { error: "Faltan datos" }, 400);
        if (body.kind === "audio" || body.kind === "image") {
          if (text.length > MAX_TEXT) return json(req, { error: `El mensaje es muy largo (máximo ${MAX_TEXT} caracteres).` }, 413);
          const hash = await sha256Hex(token);
          if (!(await sendAllowed(hash, ip))) return json(req, { error: "Vas muy rápido. Espera unos segundos." }, 429);
          const dur = body.duration_s === undefined || body.duration_s === null ? null : Number(body.duration_s);
          await rpc("motor_webchat_use_channel", { p_token_hash: hash }).catch(() => {}); // 0507: answers go back to the web chat
          const r = await rpc<any>("motor_webchat_send_media", {
            p_token_hash: hash, p_client_msg_id: clientMsgId, p_kind: body.kind, p_storage_path: String(body.storage_path ?? ""),
            p_text: text || null, p_duration_s: Number.isFinite(dur) ? dur : null,
          });
          const se = sessionError(req, r);
          if (se) return se;
          if (r?.error) return json(req, { error: MEDIA_ERRORS[r.error] ?? "No se pudo enviar el archivo." }, 400);
          if (!r.duplicate) {
            if (body.kind === "audio" && r.media_id) {
              // transcription runs in the background; motor_claim waits for it, then we wake the agent right away
              background((async () => {
                await transcribeMedia(r.media_id);
                if (r.ai_active ?? r.handled_by === "ai") await wakeAgentNow(r.conversation_id, r.due_at);
              })());
            } else if (r.ai_active ?? r.handled_by === "ai") {
              wakeAgent(r.conversation_id, Number(r.debounce_ms ?? 2000));
            }
          }
          const [msg] = r.message ? await withMediaUrls([{ ...r.message, media: { storage_path: body.storage_path, mime: r.mime, bytes: r.bytes, duration_s: dur } }]) : [null];
          return json(req, { message: msg, duplicate: !!r.duplicate });
        }
        if (!text) return json(req, { error: "Mensaje vacío" }, 400);
        if (text.length > MAX_TEXT) return json(req, { error: `El mensaje es muy largo (máximo ${MAX_TEXT} caracteres).` }, 413);
        const hash = await sha256Hex(token);
        if (!(await sendAllowed(hash, ip))) return json(req, { error: "Vas muy rápido. Espera unos segundos." }, 429);
        await rpc("motor_webchat_use_channel", { p_token_hash: hash }).catch(() => {}); // 0507: answers go back to the web chat
        const r = await rpc<any>("motor_webchat_send", { p_token_hash: hash, p_client_msg_id: clientMsgId, p_text: text });
        const se = sessionError(req, r);
        if (se) return se;
        if (!r.duplicate && (r.ai_active ?? r.handled_by === "ai")) wakeAgent(r.conversation_id, Number(r.debounce_ms ?? 2000));
        return json(req, { message: r.message ?? null, duplicate: !!r.duplicate });
      }
      // Satisfaction survey (0448): answered from the chat buttons or from the /s/<token> page (WhatsApp, Instagram).
      // The survey token is the only key (unguessable, 36 hex); no chat session needed.
      case "csat_get":
      case "csat_submit": {
        const token = String(body.token ?? "").toLowerCase();
        if (!/^[0-9a-f]{36}$/.test(token)) return json(req, { error: "Encuesta no encontrada" }, 404);
        if (!(await rpc<boolean>("motor_rate_hit", { p_key: `wc-csat:${ip}`, p_window_s: 60, p_max: 30 }))) {
          return json(req, { error: "Demasiados intentos. Espera un momento." }, 429);
        }
        if (body.action === "csat_get") {
          const r = await rpc<any>("csat_get", { p_token: token });
          if (r?.error) return json(req, { error: "Encuesta no encontrada" }, 404);
          return json(req, r);
        }
        const score = Number(body.score);
        const comment = typeof body.comment === "string" ? body.comment.slice(0, 1000) : null;
        const r = await rpc<any>("csat_submit", { p_token: token, p_score: Number.isInteger(score) ? score : -1, p_comment: comment });
        if (r?.error) {
          const msg: Record<string, string> = { bad_score: "Elige un número del 0 al 10.", expired: "Esta encuesta ya venció.", closed: "Ya recibimos tu respuesta. ¡Gracias!" };
          return json(req, { error: msg[r.error] ?? "Encuesta no encontrada" }, r.error === "bad_score" ? 400 : r.error === "not_found" ? 404 : 409);
        }
        return json(req, { ok: true, score: r.score });
      }
      case "poll": {
        const token = String(body.session_token ?? "");
        if (!token) return json(req, { error: "Faltan datos" }, 400);
        const hash = await sha256Hex(token);
        if (!(await rpc<boolean>("motor_rate_hit", { p_key: `wc-poll:${hash.slice(0, 16)}`, p_window_s: 60, p_max: 120 }))) {
          return json(req, { error: "Demasiadas consultas" }, 429);
        }
        const r = await rpc<any>("motor_webchat_poll", { p_token_hash: hash, p_after: body.after ? String(body.after) : null, p_limit: 50 });
        const se = sessionError(req, r);
        if (se) return se;
        return json(req, { messages: await withMediaUrls(r.messages ?? []), typing: !!r.typing });
      }
      case "cart_get": {
        const token = String(body.session_token ?? "");
        if (!token) return json(req, { error: "Faltan datos" }, 400);
        const cs = await cartSession(req, token);
        if (cs.res) return cs.res;
        return json(req, cartOut(await cartView(cs.conv!.id, cs.conv!.country, cs.conv!.brand as any, { live: true })));
      }
      case "cart_add":
      case "cart_set_qty": {
        const token = String(body.session_token ?? "");
        const gid = String(body.variant_gid ?? "");
        if (!token || !/^gid:\/\/shopify\/ProductVariant\/\d+$/.test(gid)) return json(req, { error: "Faltan datos" }, 400);
        const isAdd = body.action === "cart_add";
        const qty = isAdd ? (body.qty === undefined ? 1 : Math.trunc(Number(body.qty))) : Math.trunc(Number(body.qty));
        if (!Number.isFinite(qty) || qty < (isAdd ? 1 : 0) || qty > 10) return json(req, { error: "Cantidad no válida (1 a 10)." }, 400);
        const cs = await cartSession(req, token);
        if (cs.res) return cs.res;
        const conv = cs.conv!;
        const variant = await rpc<any>("motor_cart_variant", { p_conversation_id: conv.id, p_variant_gid: gid });
        if (!variant) return json(req, { error: "Ese producto no está disponible en esta tienda." }, 404);
        // event first: a repeated client_op_id is a duplicate and changes nothing
        const opId = typeof body.client_op_id === "string" && body.client_op_id ? body.client_op_id.slice(0, 100) : crypto.randomUUID();
        const op = isAdd ? "add" : qty === 0 ? "remove" : "set";
        const ev = await cartEvent(conv.id, `wc-cart:${cs.s.session_id}`, opId, op, gid, qty, variant);
        if (!ev.duplicate) {
          const r = await cartChange(conv.id, gid, qty, isAdd ? "add" : "set", "contact");
          if (r.error) return json(req, { error: "No se pudo actualizar el carrito." }, 409);
          if (cs.s.ai_active ?? cs.s.handled_by === "ai") wakeAgent(conv.id, Number(cs.s.debounce_ms ?? 2000));
        }
        return json(req, { ...cartOut(await cartView(conv.id, conv.country, conv.brand as any, { live: false })), duplicate: ev.duplicate });
      }
      default:
        return json(req, { error: "Acción no válida" }, 400);
    }
  } catch (e) {
    console.error("webchat error:", e instanceof Error ? e.message : e);
    return json(req, { error: "El chat no está disponible en este momento. Intenta de nuevo." }, 500);
  }
});
