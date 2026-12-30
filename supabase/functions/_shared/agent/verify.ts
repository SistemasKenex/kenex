// Deterministic verifiers (PLAN §1.4, §5.1.5). Every price, tracking code, status, date and link in the
// reply must come from this turn's tool results ("evidence"); no discount codes; no full personal data;
// length per channel; no internal leakage. They flag; the engine asks for one rewrite, then blocks.

import { foldForSearch } from "../text.ts";
import { CARRIERS } from "../carriers.ts";
import { vigilanteFlags } from "./guard.ts";
import { pickupFlags } from "./pickup.ts";
import type { Channel } from "./types.ts";

export const CHANNEL_MAX_CHARS: Record<Channel, number> = {
  whatsapp: 900, // WA allows 4,096; long texts read badly on a phone
  instagram: 900, // IG DM hard limit is 1,000
  webchat: 1200,
};

export interface VerifyContext {
  channel: Channel;
  evidence: string[]; // JSON strings of tool results
  customerText: string; // what the customer wrote this turn and in recent history (order refs they typed are fine)
  now: Date;
  timezone: string;
  forbiddenTokens?: string[];
  allowedCodes?: string[]; // codes published in a VIGENTE promotion (Novedades, 0441)
  allowedLinks?: string[]; // extra allowlist (store home pages)
  toolsUsed?: number; // tool calls made this turn
  catalogSearched?: boolean; // catalog_search ran this turn
  handoffActive?: boolean; // a real handoff happens this turn (false → no "una persona del equipo te escribirá")
  companyDataAsked?: boolean; // the customer asked for company data this turn (guard.ts)
  systemText?: string; // static system prompt: verbatim copies are a leak (guard.ts)
  /** What Nova and the team already wrote in this conversation: a tracking number given in an earlier turn (already
   *  verified then, or written by an advisor) is backed when Nova repeats it (ZOOM's 10-digit guides read as phones, #1526). */
  priorTeamText?: string;
}

const MONTHS: Record<string, number> = {
  enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8,
  septiembre: 9, setiembre: 9, octubre: 10, noviembre: 11, diciembre: 12,
};

/** "1.234,56" / "1,234.56" / "159" / "159,00" → 1234.56 / 159. */
export function parseAmount(raw: string): number | null {
  let s = raw.trim();
  if (!/\d/.test(s)) return null;
  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  if (lastDot >= 0 && lastComma >= 0) {
    s = lastComma > lastDot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (lastComma >= 0) {
    s = /,\d{1,2}$/.test(s) ? s.replace(",", ".") : s.replace(/,/g, "");
  } else if (lastDot >= 0 && !/\.\d{1,2}$/.test(s)) {
    s = s.replace(/\./g, ""); // "148.879" thousands
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Money mentions in text: "$159", "159$", "US$ 63", "63 USD", "Bs. 148.879,94", "35 dólares". */
export function extractAmounts(text: string): number[] {
  const out: number[] = [];
  const re = /(?:US\$|\$|USD|Bs\.?|Bs\.S\.?)\s?(\d[\d.,]*\d|\d)|(\d[\d.,]*\d|\d)\s?(?:\$|USD|d[oó]lares|Bs\.?|bol[ií]vares)/gi;
  for (const m of text.matchAll(re)) {
    const n = parseAmount(m[1] ?? m[2]);
    if (n !== null) out.push(n);
  }
  return out;
}

const BUDGET_BEFORE = /(presupuesto( de)?|tus|tu|hasta|menos de|por debajo de|no pase de|no pasa de|dentro de|con|m[aá]ximo( de)?|tope( de)?)\s*$/i;
/** Amounts in the reply that repeat a number the customer wrote, right after a budget phrase. */
export function budgetEchoes(text: string, customerNums: Set<string>): Set<string> {
  const out = new Set<string>();
  const re = /(?:US\$|\$|USD)\s?(\d[\d.,]*\d|\d)|(\d[\d.,]*\d|\d)\s?(?:\$|USD|d[oó]lares)/gi;
  for (const m of text.matchAll(re)) {
    const n = parseAmount(m[1] ?? m[2]);
    if (n === null || !customerNums.has(n.toFixed(2))) continue;
    if (BUDGET_BEFORE.test(text.slice(Math.max(0, (m.index ?? 0) - 40), m.index ?? 0))) out.add(n.toFixed(2));
  }
  return out;
}

const QTY_WORDS: Record<string, number> = { dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, quince: 15, veinte: 20, treinta: 30, cincuenta: 50, cien: 100 };

/** Quantities the customer wrote (2–100, digits or words): a total "5 × 189 = 945" may be quoted (seen 6-dic). */
export function customerQuantities(customerText: string): number[] {
  const out = new Set<number>();
  for (const m of foldForSearch(customerText).matchAll(/\b(\d{1,3}|[a-z]+)\b/g)) {
    const n = /^\d+$/.test(m[1]) ? Number(m[1]) : QTY_WORDS[m[1]];
    if (n && n >= 2 && n <= 100) out.add(n);
  }
  return [...out];
}

/** n is a unit amount from the evidence times a quantity the customer wrote. */
function isQuantityTotal(n: number, qtys: number[], evNums: Set<string>): boolean {
  return qtys.some((q) => {
    const unit = n / q;
    return Math.abs(unit * 100 - Math.round(unit * 100)) < 1e-6 && evNums.has(unit.toFixed(2));
  });
}

function evidenceNumbers(evidence: string): Set<string> {
  const set = new Set<string>();
  for (const m of evidence.matchAll(/-?\d+(?:\.\d+)?/g)) {
    const n = Number(m[0]);
    if (Number.isFinite(n)) set.add(n.toFixed(2));
  }
  // Numbers inside KB prose like "$5" or "Bs. 1.234,56"
  for (const n of extractAmounts(evidence)) set.add(n.toFixed(2));
  return set;
}

/** Calendar dates mentioned in text → "MM-DD" keys. */
export function extractDates(text: string): string[] {
  const out: string[] = [];
  const f = foldForSearch(text);
  for (const m of f.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) out.push(`${m[2]}-${m[3]}`);
  for (const m of f.matchAll(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/g)) {
    const d = Number(m[1]);
    const mo = Number(m[2]);
    if (d >= 1 && d <= 31 && mo >= 1 && mo <= 12) out.push(`${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
  }
  for (const m of f.matchAll(/\b(\d{1,2}) de (enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)\b/g)) {
    out.push(`${String(MONTHS[m[2]]).padStart(2, "0")}-${String(Number(m[1])).padStart(2, "0")}`);
  }
  return out;
}

function localDayKey(d: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, month: "2-digit", day: "2-digit" }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("month")}-${get("day")}`;
}

const STATUS_CLAIM =
  /\b(pedido|paquete|orden|compra|env[ií]o|equipo|reloj)\b[^.?!\n]{0,40}\b(entregad[oa]|enviad[oa]|despachad[oa]|facturad[oa]|en ruta|devuelt[oa]|cancelad[oa]|recibid[oa])\b/gi;
const DELIVERY_PROMISE =
  /\b(llega|llegar[aá]|llegue|recibir[aá]s?|recibes|te llega|entregamos|entrega)\b[^.?!\n]{0,40}\b(ma[nñ]ana|pasado ma[nñ]ana|\d+\s*(?:a|-)\s*\d+\s*(?:d[ií]as|horas|h)|\d+\s*(?:d[ií]as|horas|h))\b/gi;
// Mentions a person / registration only valid when there is a real handoff this turn.
const TEAM_MENTION =
  /\b(persona del equipo|asesor(a)?|agente humano|una persona)\b[^.?!\n]{0,60}\b(te escribir[aá]|te contactar[aá]|te responder[aá]|te atender[aá]|se comunicar[aá])|\b(dej[eé]|qued[oó]|dej[oó]) registrad[ao] tu (consulta|caso|solicitud)|\bte paso con\b/i;

// An offer is fine without a handoff ("si quieres hacer válida la garantía, te paso con un asesor"; Gabriel, 5-dic).
const HANDOFF_OFFER =
  /\bsi (quieres|deseas|prefieres|lo prefieres|necesitas|lo deseas)\b[^.?!\n]{0,90}\b(te (paso|comunico|transfiero|pongo en contacto) con)\b[^.?!\n]*|¿[^?\n]{0,90}\bte (paso|pase|comunico|comunique|transfiera)\b[^?\n]*\?|\bpuedo (pasarte|comunicarte|transferirte) con\b[^.?!\n]*/gi;

const INTERNAL_LEAK =
  /(\bel sistema (dej[oó]|registr[oó]|te|ya)\b|gid:\/\/|tool_use|tool_result|\bherramienta\b|system prompt|instrucciones del sistema|\bjson\b|product_id|variant_id|partner_id|\bodoo\b|\bshopify\b|catalog_search|kb_search|request_identity|handoff_to_human)/i;

/** Admissions of fault / siding with a complaint (Gabriel, 5-dic-2026). Venezuelan Spanish, usted and tú. */
export const FAULT_ADMISSION = new RegExp(
  [
    "\\b(usted |tu |ud\\.? )?tiene(s)? (toda la )?raz[oó]n\\b",
    "\\ble (doy|damos) la raz[oó]n\\b",
    "\\b(fue|es|ha sido) (un |una )?(error|falla|culpa) (nuestr[oa]|de nosotros|de la empresa|del equipo)\\b",
    "\\b(nuestr[oa]|nuestra) (culpa|error|falla)\\b",
    "\\bnos equivocamos\\b",
    "\\bes (totalmente |completamente )?inaceptable\\b",
    "\\b(lamentamos|lamento|sentimos|siento) (mucho )?(el|este|ese|su) (mal servicio|retraso|inconveniente|error|mala experiencia)\\b",
    "\\b(le |te )?(pedimos|pido|ofrecemos|ofrezco) (sinceras |nuestras )?disculpas\\b",
    "\\bdisculpe(n)? (las|la) molestias?\\b",
    "\\b(esto |eso )?no (debi[oó]|deber[ií]a haber) (pasar|ocurrir|suceder)\\b",
    "\\b(mal servicio|p[eé]simo servicio)\\b",
    "\\b(le|te) (vamos a |vamos )?(compensar|reembolsar|devolver (el|su|tu) dinero)\\b",
  ].join("|"),
  "i",
);

// "No tenemos pesas" with no catalog search: the brand list in the prompt is not the whole catalog (Gabriel, 6-dic).
const DENIES_PRODUCT =
  /\bno\s+(tenemos|manejamos|vendemos|trabajamos|contamos con)\b|\bno\s+(es|son)\s+(un producto|productos?)\s+(que|de)\b|\bsolo\s+(manejamos|vendemos|tenemos)\b/i;
// "Aún no tenemos el número de guía" is about an order, not the catalog (conv 1183, 6-dic): such sentences do not count.
const NOT_ABOUT_PRODUCTS =
  /\b(gu[ií]a|rastreo|tracking|pedido|orden|env[ií]o|despacho|factura|registro|informaci[oó]n|datos?|fecha|horario|confirmaci[oó]n|tienda f[ií]sica|sede|sucursal|n[uú]mero)\b/i;

/** Sentences that deny a product (not order data) and so need a catalog search first. */
function deniesProduct(text: string): boolean {
  return text.split(/(?<=[.!?])\s+|\n+/).some((s) => DENIES_PRODUCT.test(s) && !NOT_ABOUT_PRODUCTS.test(s));
}

// "Tu pedido aún no ha sido enviado": a negation between the noun and the status is fine when the evidence does not say
// it happened (conv 1183, 6-dic); it is flagged only when the evidence says it did.
const NEGATION_BETWEEN = /(^|[^\p{L}])no([^\p{L}]|$)/iu;

// A reply that asks the customer something (the order number, which model…) legitimately waits for the answer:
// "Vamos a revisar tu pedido. ¿Me compartes el número?" is not a broken promise (conv 1245, 6-dic).
const ASKS_CUSTOMER = /¿[^?]{3,}\?/;

const PROMISED_LOOKUP =
  /\b(perm[ií]t[ae]me|d[eé]j[ae]me|voy a|vamos a|un momento|ya mismo|enseguida)\b[^.?!\n]{0,20}\b(buscar|revisar|consultar|verificar|confirmar|chequear|averiguar)/i;
// "Sí, revisemos los termos disponibles para ti. Un momento." and the turn ended with no tool (conv 1152, 6-dic)
const PROMISED_LOOKUP_2 =
  /\b(revisemos|busquemos|consultemos|verifiquemos|chequeemos|lo reviso|lo busco|ya (lo )?reviso|ya (lo )?busco|ya te (digo|confirmo|aviso))\b|\b(un|dame un|deme un|regálame un) (momento|momentico|segundo|minuto)\b/i;

// PEN-15897: never ask the customer to confirm colors of an already-made purchase, claim to have noted their colors,
// or imply a color can be chosen/changed by chat after buying (Cashea reserves stock per color publication at checkout).
const HAS_EXISTING_PURCHASE =
  /\b(cashea|ya\s+(?:realic[eé]|hic[ei]|compr[eé]|pagu[eé])|compr[eé]\b|mi\s+(?:compra|pedido|orden)|orden\s+recibida|recibimos\s+tu\s+pedido|cs-\d{6,})\b/i;
const WARRANTY_CONTEXT = /\b(garant[ií]a|defectuos[oa]|da[nñ]ad[oa]|falla|no\s+(?:enciende|prende|carga|funciona))\b/i;
const POST_PURCHASE_COLOR_CONFIRM = new RegExp(
  [
    "\\b(?:conf[ií]rmame|dime|ind[ií]came)\\s+(?:si\\s+)?(?:esa|tu|la)\\s+(?:compra|orden|pedido)(?:\\s+(?:por|en|de)\\s+cashea)?\\s+(?:incluye|es\\s+de|trae)\\b",
    "\\b(?:conf[ií]rmame|confirma|ind[ií]came)\\s+(?:el|los)\\s+color(?:es)?\\s+(?:de\\s+(?:tu|esa|la)\\s+(?:compra|pedido|orden)|que\\s+(?:quieres|deseas|prefieres)\\s+para\\s+(?:tu|esa|la)\\s+(?:compra|pedido|orden))\\b",
    "\\b(?:anot[eé]|dej[eé]\\s+anotad[oa]|qued[oó]\\s+anotad[oa]|registr[eé])\\s+(?:que\\s+(?:tu|esa|la)\\s+(?:compra|pedido|orden)(?:\\s+(?:por|en|de)\\s+cashea)?\\s+(?:incluye|es|trae)|(?:el|los)\\s+color(?:es)?)\\b",
    "\\b(?:podemos|pueden|se\\s+puede|te\\s+(?:podemos|pueden|vamos\\s+a))\\s+(?:cambiar|modificar|escoger|elegir)\\s+(?:el|los|de)\\s+color(?:es)?\\b",
    "\\b(?:un\\s+asesor|una\\s+persona(?:\\s+del\\s+equipo)?)\\s+(?:te\\s+)?(?:puede\\s+|va\\s+a\\s+)?(?:ayudar(?:te)?\\s+a\\s+)?(?:cambiar|modificar|escoger|elegir|confirmar)\\s+(?:el|los|de)\\s+color(?:es)?\\b",
  ].join("|"),
  "i",
);
const NEGATES_COLOR_CHANGE = /\b(?:no\s+(?:se\s+pueden?|podemos|es\s+posible|realizamos|se\s+realizan|hacemos))\s+(?:cambiar|modificar|realizar\s+cambios?\s+de|cambios?\s+de)\s+(?:el\s+|los\s+|de\s+)?color(?:es)?\b/i;

function postPurchaseColorConfirm(text: string, ctx: VerifyContext): boolean {
  const scope = `${ctx.customerText}\n${ctx.priorTeamText ?? ""}`;
  if (!HAS_EXISTING_PURCHASE.test(scope) || WARRANTY_CONTEXT.test(ctx.customerText)) return false;
  return text.split(/(?<=[.!?])\s+|\n+/).some((s) => POST_PURCHASE_COLOR_CONFIRM.test(s) && !NEGATES_COLOR_CHANGE.test(s));
}

export interface VerifyResult {
  ok: boolean;
  flags: string[];
  details: string[]; // human-readable (Spanish) for the rewrite instruction
}

/**
 * Last resort for a draft that still says "una persona te escribirá" without a handoff after both rewrites (seen 6-dic:
 * the invoice data was right but the whole answer was blocked): drop only those sentences and keep the rest.
 */
export function stripTeamMentions(text: string): string {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .filter((s) => !TEAM_MENTION.test(s.replace(HANDOFF_OFFER, " ")))
    .join(" ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** Uppercase words that are not a coupon next to «código»: orders, agencies («código de la oficina de TEALCA», PEN-15693), specs. */
const NOT_A_COUPON = new RegExp(`\\b(SC[UA]\\d+|S\\d{5,6}|USD|${CARRIERS.join("|")}|IP\\d\\d|AMOLED|GPS)\\b`, "g");

export function verifyReply(text: string, ctx: VerifyContext): VerifyResult {
  const flags = new Set<string>();
  const details: string[] = [];
  const evidence = ctx.evidence.join("\n");
  const evidenceFold = foldForSearch(evidence);
  const evNums = evidenceNumbers(evidence);
  const customerFold = foldForSearch(ctx.customerText);
  const priorFold = foldForSearch(ctx.priorTeamText ?? "");

  if (!text.trim()) {
    flags.add("empty");
    details.push("La respuesta está vacía.");
  }

  // 1. Money. The customer's own budget may be echoed ("con tus 100 USD", "hasta 100 $"): it blocked a whole
  // recommendation on 6-dic. Only with a budget phrase before it, so "cuesta 100 $" still needs a tool.
  const budget = budgetEchoes(text, evidenceNumbers(ctx.customerText));
  const qtys = customerQuantities(ctx.customerText);
  for (const n of extractAmounts(text)) {
    if (!evNums.has(n.toFixed(2)) && !budget.has(n.toFixed(2)) && !isQuantityTotal(n, qtys, evNums)) {
      flags.add("unbacked_price");
      details.push(`El monto ${n} no sale de ninguna herramienta de este turno.`);
    }
  }

  // 2. Links
  const allowedLinks = new Set([...(ctx.allowedLinks ?? [])]);
  for (const m of text.matchAll(/https?:\/\/[^\s)>\]"'*]+/gi)) {
    const url = m[0].replace(/[.,;:!?]+$/, "");
    // a link Nova or an advisor already gave in this conversation (verified then) may be repeated (#1513, 7-dic: mrwve.com)
    if (!evidence.includes(url) && !allowedLinks.has(url) && !(ctx.priorTeamText ?? "").includes(url)) {
      flags.add("unbacked_link");
      details.push(`El link ${url.slice(0, 60)} no lo devolvió una herramienta; usa solo links de las herramientas.`);
    }
  }
  const textNoUrls = text.replace(/https?:\/\/\S+/gi, " ");

  // 3. Emails (never)
  for (const m of textNoUrls.matchAll(/[\w.+-]+@[\w-]+\.[\w.-]+/g)) {
    if (!evidence.includes(m[0])) {
      flags.add("pii_email");
      details.push("No escribas correos electrónicos.");
    }
  }

  // 4. Codes, tracking numbers, phones, documents: any long token with digits must be backed by evidence.
  for (const m of textNoUrls.matchAll(/(?<![\w.,])(?=[A-Za-z0-9-]*\d)[A-Za-z0-9][A-Za-z0-9-]{6,}[A-Za-z0-9](?![\w])/g)) {
    const tok = m[0];
    const fold = foldForSearch(tok);
    if (/^\d{1,3}(?:[.,]\d{3})+$/.test(tok)) continue; // thousands-separated amount
    if (evidenceFold.includes(fold) || customerFold.includes(fold) || priorFold.includes(fold)) continue;
    const digits = tok.replace(/\D/g, "");
    if (/^\d+$/.test(tok) && (digits.length === 7 || digits.length === 8)) {
      flags.add("pii_document");
      details.push("No escribas números de cédula.");
    } else if (/^\d+$/.test(tok) && digits.length >= 10 && digits.length <= 12) {
      flags.add("pii_phone");
      details.push("No escribas números de teléfono que no estén en la base de conocimiento.");
    } else {
      flags.add("unbacked_code");
      details.push(`El código ${tok} no sale de ninguna herramienta de este turno.`);
    }
  }
  // Phones written with separators: 0414-123.45.67, +58 414 1234567
  for (const m of textNoUrls.matchAll(/(?:\+?58[\s-]?)?\(?0?4\d{2}\)?[\s.-]?\d{3}[\s.-]?\d{2}[\s.-]?\d{2}\b/g)) {
    const digits = m[0].replace(/\D/g, "").slice(-10);
    if (!evidence.replace(/\D/g, " ").includes(digits) && !evidenceFold.replace(/\D/g, "").includes(digits)) {
      flags.add("pii_phone");
      details.push("No escribas números de teléfono que no estén en la base de conocimiento.");
    }
  }

  // 5. Dates (today is always fine)
  const today = localDayKey(ctx.now, ctx.timezone);
  const evDates = new Set([...extractDates(evidence), today]);
  for (const d of extractDates(textNoUrls)) {
    if (!evDates.has(d) && !extractDates(ctx.customerText).includes(d)) {
      flags.add("unbacked_date");
      details.push(`La fecha ${d} no sale de ninguna herramienta de este turno.`);
    }
  }

  // 6. Status claims and delivery promises
  for (const m of text.matchAll(STATUS_CLAIM)) {
    const status = foldForSearch(m[2]).replace(/a$/, "o");
    const stem = status.slice(0, -1);
    const negated = NEGATION_BETWEEN.test(m[0].slice(m[1].length, m[0].length - m[2].length));
    if (negated ? evidenceFold.includes(stem) : !evidenceFold.includes(stem)) {
      flags.add("unbacked_status");
      details.push(negated
        ? `Dices que no está "${m[2]}", pero la herramienta indica otra cosa: usa el estado que devolvió.`
        : `Dices que está "${m[2]}", pero ninguna herramienta lo indica.`);
    }
  }
  for (const m of text.matchAll(DELIVERY_PROMISE)) {
    const nums = (m[2].match(/\d+/g) ?? []);
    const backed = nums.length ? nums.every((n) => new RegExp(`\\b${n}\\b`).test(evidenceFold)) : /manana/.test(evidenceFold);
    if (!backed) {
      flags.add("unbacked_delivery_time");
      details.push("No prometas tiempos de entrega que no estén en la base de conocimiento.");
    }
  }

  // 7. Discount codes (except the ones a vigente promotion published in Novedades)
  const textNoPromo = (ctx.allowedCodes ?? []).reduce((t, c) => t.split(c).join(" "), text);
  if (/\b(c[oó]digo|cup[oó]n)\b/i.test(text) && /\b[A-Z][A-Z0-9]{2,}[-_]?[A-Z0-9]{2,}\b/.test(textNoPromo.replace(NOT_A_COUPON, ""))) {
    flags.add("discount_code");
    details.push("Nunca menciones códigos de descuento.");
  }
  for (const tok of ctx.forbiddenTokens ?? []) {
    if (tok && foldForSearch(text).includes(foldForSearch(tok))) {
      flags.add("discount_code");
      details.push("Nunca menciones códigos de descuento.");
    }
  }

  // 8. Internal leakage
  if (INTERNAL_LEAK.test(text)) {
    flags.add("internal_leak");
    details.push("No menciones sistemas internos, herramientas ni identificadores técnicos.");
  }

  // 8. Mentioning a person of the team without a real handoff (Gabriel, 5-dic: never as a closing line)
  if (ctx.handoffActive === false && TEAM_MENTION.test(text.replace(HANDOFF_OFFER, " "))) {
    flags.add("team_mention_without_handoff");
    details.push("No hay traspaso a una persona en este turno: no digas que una persona del equipo te escribirá ni que quedó registrada la consulta. Si el cliente necesita a una persona ahora, llama handoff_to_human; si solo quieres ofrecerlo, hazlo como oferta (\"Si quieres, te paso con una persona del equipo para …\") o no lo menciones.");
  }

  // 8a. Announcing a lookup without doing it ("permítame buscar…" and the turn ends)
  if ((ctx.toolsUsed ?? 1) === 0 && !ASKS_CUSTOMER.test(text) && (PROMISED_LOOKUP.test(text) || PROMISED_LOOKUP_2.test(text))) {
    flags.add("promised_without_tool");
    details.push("Dijiste que ibas a buscar o revisar algo, pero no llamaste ninguna herramienta. Llámala ahora y responde con el resultado.");
  }

  // 8a'. Saying we don't sell something without searching the catalog
  if (ctx.catalogSearched === false && deniesProduct(text)) {
    flags.add("denied_without_catalog");
    details.push("Dijiste que no tenemos o no manejamos algo sin buscarlo. Llama catalog_search con lo que pidió el cliente (también sinónimos) y responde con lo que encuentres; si sale agotado, di que está agotado, no que no lo vendemos.");
  }

  // 8b. Admission of fault in complaints
  if (FAULT_ADMISSION.test(text)) {
    flags.add("fault_admission");
    details.push("No le des la razón al cliente ni admitas culpa, errores o fallas de la empresa, ni ofrezcas disculpas por fallas; valida la solicitud (\"Estamos aquí para ayudarte\", \"Ya estoy revisando tu caso\") y di el siguiente paso.");
  }

  // 8c. Vigilante: company data, internal KB quotes, system prompt leaks (guard.ts)
  for (const v of vigilanteFlags(text, { evidence: ctx.evidence, companyDataAsked: ctx.companyDataAsked, systemText: ctx.systemText })) {
    flags.add(v.flag);
    details.push(v.detail);
  }

  // 8d. Pickup of web orders (PEN-15887): never at the Caracas Outlet store, never offered unasked (pickup.ts)
  for (const p of pickupFlags(text, { customerText: ctx.customerText, evidence: ctx.evidence })) {
    flags.add(p.flag);
    details.push(p.detail);
  }

  // 8e. Post-purchase color confirmation/change on Cashea / existing orders (PEN-15897)
  if (postPurchaseColorConfirm(text, ctx)) {
    flags.add("post_purchase_color_confirm");
    details.push(
      "Nunca pidas confirmar colores ni si la compra incluye los productos/colores del carrito, ni digas que «anotaste» colores o que se puede cambiar el color de una compra ya realizada. " +
      "En Cashea cada color tiene su propia publicación y el inventario se reserva al pagar: no se realizan cambios de color ni se elige el color por chat una vez generada la compra.",
    );
  }

  // 9. Length
  const max = CHANNEL_MAX_CHARS[ctx.channel];
  if (text.length > max) {
    flags.add("too_long");
    details.push(`La respuesta tiene ${text.length} caracteres; el máximo en este canal es ${max}. Resume.`);
  }

  return { ok: flags.size === 0, flags: [...flags], details: [...new Set(details)].slice(0, 8) };
}
