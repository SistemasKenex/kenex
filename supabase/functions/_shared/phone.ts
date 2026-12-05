// Venezuelan phone normalization (E.164) for identity matching against Odoo `res.partner.phone_sanitized`.
// Accepts 0414…, +58 414-…, 58414…, 414…, and WhatsApp wa_id (digits only, with country code).

export interface NormalizedPhone {
  e164: string; // +584141234567
  national: string; // 04141234567 (format dominant in Odoo for Shopify customers)
  last10: string; // 4141234567 (Odoo phone_mobile_search ilike)
  mobile: boolean;
}

/** Mobile operator prefixes in Venezuela (Movilnet 416/426, Movistar 414/424, Digitel 412/422). */
const VE_MOBILE = new Set(["412", "414", "416", "422", "424", "426"]);

export function normalizePhoneVE(input: string | null | undefined): NormalizedPhone | null {
  if (!input) return null;
  let d = input.replace(/\D/g, "");
  if (!d) return null;
  if (d.startsWith("00")) d = d.slice(2);
  if (d.length === 12 && d.startsWith("58")) d = d.slice(2);
  else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  if (d.length !== 10) return null;
  // Area codes in VE are 2xx (landline) or 4xx (mobile); anything else is not a VE number.
  if (!/^[24]\d{9}$/.test(d)) return null;
  const area = d.slice(0, 3);
  return { e164: `+58${d}`, national: `0${d}`, last10: d, mobile: VE_MOBILE.has(area) };
}

/** "…termina en 4567" style hint; never the full number. */
export function phoneHint(e164: string | null | undefined): string | null {
  if (!e164) return null;
  const d = e164.replace(/\D/g, "");
  return d.length >= 4 ? d.slice(-4) : null;
}
