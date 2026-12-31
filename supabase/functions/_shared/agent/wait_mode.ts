// Wait mode (0554): a case is with a person (handed off by Nova, or taken/assigned) and the person has not written
// yet. Nova sends the customer nothing, with one exception: out of business hours she says once per closed period
// when the team attends. What the customer adds meanwhile may become one short PRIVATE note for the advisor.
import { truncateGraphemes } from "../text.ts";
import type { InboundItem } from "./types.ts";

export interface WaitInput {
  inbound: InboundItem[];
  /** schedule text ("lunes a viernes de 9:00 a. m. a 5:00 p. m. (hora de Venezuela)"), null when none is loaded */
  humanHours: string | null;
  humanAvailableNow: boolean | null;
  /** "el lunes 7 de diciembre a partir de las 9:00 a. m." */
  humanNextOpen: string | null;
  /** local "YYYY-MM-DDTHH:MM" when the team opens next: identifies the closed period */
  periodKey: string | null;
  /** periodKey of every out-of-hours notice already sent in this conversation */
  noticedPeriods: string[];
}

export interface WaitDecision {
  reply: { text: string; payload: { type: "ooh_notice"; period: string } } | null;
  note: string | null;
}

const ORDER_REF = /(?:#\s?\d{4,}|\b\d{6,}\b|\b(?:pedido|orden|order|factura|referencia|ref)\b\s*(?:(?:n[ouú]m(?:ero)?\.?|nro\.?|no\.?|#|:|es|el|la|de|compra)\s*){0,3}[A-Za-z]?\d{3,})/i;
const CASE_WORDS = /\b(comprobante|recibo|captura|capture|pantallazo|transferencia|pago pendiente|nota de entrega|gu[ií]a|tracking|n[uú]mero de seguimiento|no (?:me )?lleg[oó]|lleg[oó] (?:da[ñn]ad|mal|roto|incomplet)|me cobraron|cobro doble|reclamo|devoluci[oó]n|reembolso)\w*/i;
const LONG_TEXT = 140;

/** The customer added case data: an order number, a receipt/photo/document, a new problem described at length. */
export function addsCaseData(item: InboundItem): boolean {
  if (item.kind === "image" || item.kind === "other") return true;
  const t = (item.text ?? "").trim();
  if (!t) return false;
  return ORDER_REF.test(t) || CASE_WORDS.test(t) || t.length >= LONG_TEXT;
}

function oneLine(s: string, max: number): string {
  return truncateGraphemes(s.replace(/\s+/g, " ").trim(), max);
}

/** Short private note for the advisor from the inbound items that add case data; null when none does. */
export function waitNote(inbound: InboundItem[]): string | null {
  const parts = inbound.filter(addsCaseData).map((i) => {
    if (i.kind === "image") return i.text ? `[imagen] ${oneLine(i.text, 200)}` : "[imagen]";
    if (i.kind === "other") return oneLine(i.text ?? "[adjunto]", 200);
    return oneLine(i.text ?? "", 300);
  }).filter(Boolean);
  if (!parts.length) return null;
  // 899: the "…" of a cut note counts, so the note stays within 900
  return truncateGraphemes(`El cliente agrega mientras espera: ${parts.join(" | ")}`, 899);
}

/** Out-of-hours text: when the team attends, no case information. */
export function outOfHoursText(nextOpen: string | null, hours: string | null): string {
  const when = nextOpen ?? "en el próximo horario de atención";
  return `Ahora estamos fuera del horario de atención. Una persona del equipo te escribirá por aquí ${when}.${hours ? ` Nuestro horario: ${hours}.` : ""}`;
}

export function decideWaitTurn(w: WaitInput): WaitDecision {
  const closed = w.humanAvailableNow === false && !!w.humanHours;
  const period = w.periodKey ?? w.humanNextOpen ?? "";
  const reply = closed && period && !w.noticedPeriods.includes(period) && w.inbound.length
    ? { text: outOfHoursText(w.humanNextOpen, w.humanHours), payload: { type: "ooh_notice" as const, period } }
    : null;
  return { reply, note: waitNote(w.inbound) };
}
