// Pickup rules for web-store orders (PEN-15887). Kenex: web orders go by delivery in Caracas or national shipping
// (Amanda, 9-dic-2026; Yeisy, 10-dic-2026). Pickup exists only when the customer asks for it, at the Boleíta
// head office (Calle Miraima) and confirmed by an advisor (Gabriel, 13-dic-2026). The Cubitt store «Caracas Outlet» is
// also in Boleíta: Nova read «sede de Boleíta» and gave the address of that store.

import { foldForSearch } from "../text.ts";

const PICKUP = /\b(?:retir(?:o|a|as|e|es|ar|arl[oa]s?|arte|en|an|ad[oa]s?)|pick\s?-?up)\b/i;
const HEAD_OFFICE = /\bsede\b|\bbole[ií]ta\b/i;
const OUTLET = /\bcaracas outlet\b|\bcalle imboca\b|\blocal k-?5\b/i;
const OUTLET_ADDRESS = /\bcalle imboca\b|\blocal k-?5\b/i;
const HEAD_OFFICE_NAME = /\bsede (?:administrativa )?(?:de|en) bole[ií]ta\b/i;
// "…Caracas Outlet: horario… Es la sede de Boleíta, la misma donde puedes retirar": two sentences of the same line.
const OUTLET_IS_OFFICE = /\bcaracas outlet\b[^\n]*\bes (?:la|nuestra) sede\b/i;
// Collecting a parcel at the carrier's office is national shipping, not pickup.
const CARRIER = /\bagencias?\b|\b(?:mrw|zoom|tealca|domesa)\b/i;
const OR_PICKUP = /\b(?:delivery|env[ií]o|entrega)\b[^.?!\n]{0,40}\bo (?:el |un )?retir(?:o|arl[oa]s?)\b/i;
// "un asesor confirma el retiro y cuándo puedes pasar": the offer's second sentence.
const CONFIRMS_PICKUP = /\b(?:confirm|coordin)\w*[^.?!\n]{0,40}\bel retiro\b/i;
const NOT_PICKUP = /\b(?:no|nunca|tampoco|sin)\b[^.,;:\n]{0,50}\b(?:retir|pick\s?-?up)|\bretir\w*[^.,;:\n]{0,40}\b(?:no|nunca|tampoco)\b/i;
const NOT_OUTLET = /\b(?:no|nunca|tampoco)\b[^.,;:\n]{0,50}\b(?:caracas outlet|calle imboca|local k-?5)\b/i;

/** The customer brought up collecting it in person (this turn or earlier in the conversation). */
const ASKS_PICKUP =
  /\b(?:retir\w*|pick\s?-?up|recoger\w*|busc[oa]rl[oa]s?|(?:pasar?|paso|ir|voy) (?:a|por) (?:buscar|recoger|ell?[oa]s?)|(?:pasar|paso) busc\w+)\b/i;

/** Accents out first: customers write «¿puedo retíralo?». */
const asksPickup = (customerText: string): boolean => ASKS_PICKUP.test(foldForSearch(customerText));

/** Purchases of the Cashea app do have pickup as an option of the app. The capital C is the tool's note, not the KB. */
const CASHEA_APP_NOTE = "Compra hecha en la app de Cashea";

export interface PickupContext {
  customerText: string;
  evidence: string[];
}

const sentences = (text: string): string[] => text.split(/((?<=[.!?])\s+(?=[\p{Lu}¿¡\d])|\n+)/u);

const sendsToOutlet = (s: string): boolean =>
  OUTLET.test(s) && (PICKUP.test(s) || HEAD_OFFICE_NAME.test(s)) && !NOT_PICKUP.test(s) && !NOT_OUTLET.test(s);

const offersPickup = (s: string): boolean =>
  !CARRIER.test(s) && !NOT_PICKUP.test(s) && ((PICKUP.test(s) && HEAD_OFFICE.test(s)) || OR_PICKUP.test(s) || CONFIRMS_PICKUP.test(s));

function allowed(text: string, ctx: PickupContext): boolean {
  return asksPickup(ctx.customerText) || /\bapp de cashea\b/i.test(text) || ctx.evidence.some((e) => e.includes(CASHEA_APP_NOTE));
}

/** The store's address given for a pickup, with no mention that it is the store. */
const strayOutletAddress = (text: string): boolean => !/\bcaracas outlet\b/i.test(text) && PICKUP.test(text) && OUTLET_ADDRESS.test(text);

export function pickupFlags(text: string, ctx: PickupContext): { flag: string; detail: string }[] {
  const parts = sentences(text);
  const out: { flag: string; detail: string }[] = [];
  if (parts.some(sendsToOutlet) || OUTLET_IS_OFFICE.test(text) || strayOutletAddress(text)) {
    out.push({
      flag: "pickup_at_outlet",
      detail: "Caracas Outlet (Calle Imboca, Local K-5) es una tienda: ahí no se retiran pedidos de la web ni es la sede de Boleíta. " +
        "No la des como lugar de retiro. La sede administrativa de Boleíta está en la Calle Miraima, y solo se menciona si el cliente pidió retirar.",
    });
  }
  if (!allowed(text, ctx) && parts.some(offersPickup)) {
    out.push({
      flag: "pickup_offered",
      detail: "El cliente no pidió retirar en persona: no ofrezcas el retiro, tampoco como lo más rápido. " +
        "Las compras de la web se entregan por delivery en Caracas o envío nacional.",
    });
  }
  return out;
}

export const PICKUP_FLAGS = new Set(["pickup_at_outlet", "pickup_offered"]);

export const PICKUP_RULE_TEXT =
  "Los pedidos de la web no se retiran en las tiendas. El retiro es solo en nuestra sede administrativa de Boleíta (Calle Miraima), y un asesor debe confirmarlo antes de que vayas.";

/** Last resort after both rewrites: drop the wrong sentences; if the customer asked for pickup, state the rule. */
export function stripPickup(text: string, ctx: PickupContext): string {
  const asked = asksPickup(ctx.customerText);
  const free = allowed(text, ctx);
  const kept = sentences(text)
    .map((s, i) =>
      i % 2 === 0 && (sendsToOutlet(s) || (!free && offersPickup(s)) || /\bes (?:la|nuestra) sede de bole[ií]ta\b/i.test(s) ||
          (strayOutletAddress(text) && OUTLET_ADDRESS.test(s)))
        ? ""
        : s
    )
    .join("")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return asked ? `${kept}\n\n${PICKUP_RULE_TEXT}`.trim() : kept;
}
