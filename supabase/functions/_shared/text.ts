// Text helpers shared by connectors and the agent.
// - sanitizeUntrusted: everything that comes from a customer (or a third party) is data, never instructions.
// - foldForSearch: lowercase + no diacritics, for matching ("audífonos" == "audifonos").

const BIDI = /[‪-‮⁦-⁩‎‏؜]/g;
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

const segmenter = new Intl.Segmenter("es", { granularity: "grapheme" });

/** Cuts by grapheme so we never leave a lone surrogate (which makes the whole API request fail). */
export function truncateGraphemes(text: string, max: number): string {
  if (text.length <= max) return text;
  let out = "";
  for (const { segment } of segmenter.segment(text)) {
    if (out.length + segment.length > max) break;
    out += segment;
  }
  return out + "…";
}

/** Customer/third-party text → safe data for a prompt. Escapes angle brackets so it cannot open or close tags. */
export function sanitizeUntrusted(text: string | null | undefined, max = 2000): string {
  if (!text) return "";
  const clean = text
    .normalize("NFKC")
    .replace(LONE_SURROGATE, "")
    .replace(BIDI, "")
    .replace(CONTROL, "")
    .replace(/</g, "‹")
    .replace(/>/g, "›")
    .trim();
  return truncateGraphemes(clean, max);
}

/** Lowercase, strip diacritics, collapse spaces. */
export function foldForSearch(text: string | null | undefined): string {
  if (!text) return "";
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Strips HTML to plain text, keeping list items and paragraphs as separate lines. */
export function htmlToText(html: string | null | undefined): string {
  if (!html) return "";
  return html
    .replace(/<\s*(br|\/p|\/li|\/h\d|\/div|\/tr)\s*\/?>/gi, "\n")
    .replace(/<\s*li[^>]*>/gi, "\n• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

/** Deterministic JSON (sorted keys) so prompt prefixes and hashes stay byte-identical. */
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    }
    return v;
  });
}
