// Catalog normalization and search logic, independent of where the mirror lives.
// Phase A: used by an in-memory catalog (smoke tests). Phase B: the same functions feed catalog-sync
// (catalog_products.specs / search_text / color_es / family_code) and expand the agent's search filters
// before the SQL RPC runs. References: investigacion/07 §6-8, investigacion/09 §2.3-2.5, §8.2.

import { foldForSearch, htmlToText } from "./text.ts";

export type Brand = "cubitt" | "casio";

// ── colors ──────────────────────────────────────────────────────────────────

/** Multi-word English color names first (longest match wins), then single words. Values are Spanish base colors. */
const COLOR_EN_MULTI: Array<[RegExp, string]> = [
  [/\brose ?gold\b/, "oro rosa"],
  [/\bnavy( blue)?\b/, "azul marino"],
  [/\bsky blue\b/, "azul cielo"],
  [/\bmint green\b/, "verde menta"],
  [/\bolive green\b/, "verde oliva"],
  [/\bspace gr[ae]y\b/, "gris"],
  [/\boff ?white\b/, "blanco"],
  [/\bgun ?metal\b/, "gris"],
];
const COLOR_EN: Record<string, string> = {
  black: "negro",
  obsidian: "negro",
  onyx: "negro",
  midnight: "negro",
  white: "blanco",
  ivory: "marfil",
  cream: "crema",
  silver: "plateado",
  gold: "dorado",
  gray: "gris",
  grey: "gris",
  graphite: "gris",
  charcoal: "gris",
  blue: "azul",
  navy: "azul marino",
  red: "rojo",
  pink: "rosado",
  rose: "rosado",
  coral: "coral",
  green: "verde",
  mint: "verde menta",
  olive: "verde oliva",
  teal: "verde azulado",
  purple: "morado",
  violet: "morado",
  lilac: "lila",
  lavender: "lila",
  yellow: "amarillo",
  orange: "naranja",
  brown: "marrón",
  mocha: "marrón",
  beige: "beige",
  sand: "beige",
  khaki: "beige",
  transparent: "transparente",
  clear: "transparente",
  camo: "camuflaje",
  camouflage: "camuflaje",
  // Cubitt names checked against the product photos (conv 1266, 7-dic): Rosewood is a pale pink, not wood brown.
  rosewood: "rosado claro",
  burgundy: "vinotinto",
  maroon: "vinotinto",
  champagne: "beige",
  terracotta: "terracota",
  espresso: "marrón",
  mauve: "malva",
};
/** Spanish color words (folded) → canonical masculine base. Handles grammatical gender ("negra" → "negro"). */
const COLOR_ES: Record<string, string> = {
  negro: "negro",
  negra: "negro",
  blanco: "blanco",
  blanca: "blanco",
  plateado: "plateado",
  plateada: "plateado",
  plata: "plateado",
  dorado: "dorado",
  dorada: "dorado",
  oro: "dorado",
  gris: "gris",
  azul: "azul",
  rojo: "rojo",
  roja: "rojo",
  rosado: "rosado",
  rosada: "rosado",
  rosa: "rosado",
  verde: "verde",
  morado: "morado",
  morada: "morado",
  lila: "lila",
  amarillo: "amarillo",
  amarilla: "amarillo",
  naranja: "naranja",
  anaranjado: "naranja",
  anaranjada: "naranja",
  marron: "marrón",
  cafe: "marrón",
  beige: "beige",
  crema: "crema",
  transparente: "transparente",
  trnasparente: "transparente", // typo present in Casio tags
  camuflaje: "camuflaje",
  tornasol: "tornasol",
  tronasol: "tornasol", // typo present in Casio tags
  multicolor: "multicolor",
  vinotinto: "vinotinto",
  vino: "vinotinto",
  terracota: "terracota",
  violeta: "morado",
  fucsia: "fucsia",
  turquesa: "turquesa",
  malva: "malva",
};

/** Spanish base color for an option/tag value in English or Spanish. "Obsidian Black" → "negro", "Negra Clásica" → "negro". */
export function colorToEs(value: string | null | undefined): string | null {
  const f = foldForSearch(value);
  if (!f) return null;
  if (/\boro rosa\b/.test(f)) return "oro rosa";
  for (const w of f.split(/[^a-zñ]+/)) if (COLOR_ES[w]) return COLOR_ES[w];
  for (const [re, es] of COLOR_EN_MULTI) if (re.test(f)) return es;
  const words = f.split(/[^a-z]+/).filter(Boolean).reverse(); // base color is usually the last word
  for (const w of words) if (COLOR_EN[w]) return COLOR_EN[w];
  return null;
}

// ── model codes (Casio) ───────────────────────────────────────────────────

/** "GA-2100-1A1" → "GA21001A1". */
export function modelNorm(code: string | null | undefined): string {
  return (code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** Model family = SKU without the last (color/version) segment when there are 3+ segments: GA-2100-1A1 → GA-2100. */
export function familyCode(sku: string | null | undefined): string | null {
  if (!sku) return null;
  const parts = sku.toUpperCase().trim().split("-").filter(Boolean);
  if (parts.length >= 3) return parts.slice(0, -1).join("-");
  return parts.join("-") || null;
}

/** Tokens in a customer query that look like model codes: "ga2100", "f91w", "fx 991", "GA-2100-1A1". */
export function extractModelCodes(query: string): string[] {
  const out = new Set<string>();
  const q = query.toUpperCase();
  // Optional letter after the dash: LK-S250, CT-S100, PX-S1000, AD-E95100L, GMW-B5000 (before: "S250", "B5000").
  for (const m of q.matchAll(/\b([A-Z]{1,5})[\s-]?([A-Z]?\d{1,5}[A-Z]{0,5}(?:-[A-Z0-9]{1,4}|\s?\d[A-Z0-9]{0,3})?)\b/g)) {
    const norm = modelNorm(m[1] + m[2]);
    if (/\d/.test(norm) && norm.length >= 3) out.add(norm);
  }
  return [...out];
}

// ── accessory compatibility (from the store's own descriptions) ────────────

export interface Compatibility {
  codes: string[]; // display form, e.g. "LK-S250"
  norms: Set<string>; // modelNorm of each code
  series: string[]; // series the description names without a number, e.g. "CDP-S", "PX-S"
  exclude: string[]; // models Casio's official specs rule out although the store description's series covers them
}

// Official Casio data (research 6-dic-2026, docs/casio-accesorios-instrumentos.md): the store says the SP-34 fits
// "cdp-s, px-s", but CDP-S100 and CDP-S110 have no PEDAL UNIT jack (damper jack only).
const OFFICIAL_EXCLUSIONS: Record<string, string[]> = { SP34: ["CDPS100", "CDPS110"] };

const COMPAT_MARKERS = /(?:para los siguientes modelos|compatible(?:s)? con|para privia|para los modelos|para el modelo|modelos compatibles)\s*:?\s*([^.]{3,1200})/g;
const compatCache = new WeakMap<object, Compatibility>();

/** Models an accessory lists as compatible ("Adaptador … para los siguientes modelos: ct-s100, lk-s250…", "compatible con
 *  px-s1000 y px-s3000", "compatible con cdp-s, px-s"). Gabriel, 6-dic: Nova could not say which adapter fits the LK-S250
 *  although the AD-E95100L description lists it. */
export function compatibilityOf(item: { searchText: string; modelNorm?: string | null }): Compatibility {
  const hit = compatCache.get(item);
  if (hit) return hit;
  const codes: string[] = [];
  const norms = new Set<string>();
  const series: string[] = [];
  for (const m of item.searchText.matchAll(COMPAT_MARKERS)) {
    const seg = m[1].toUpperCase();
    for (const t of seg.matchAll(/\b([A-Z]{1,5}-?[A-Z]?\d{1,5}[A-Z]{0,4}(?:IN)?)\b/g)) {
      const n = modelNorm(t[1]);
      if (/\d/.test(n) && !norms.has(n)) {
        norms.add(n);
        codes.push(t[1]);
      }
    }
    for (const t of seg.matchAll(/\b([A-Z]{2,4})-([A-Z])\b(?![\d-])/g)) series.push(`${t[1]}-${t[2]}`);
  }
  const out = { codes, norms, series, exclude: OFFICIAL_EXCLUSIONS[item.modelNorm ?? ""] ?? [] };
  compatCache.set(item, out);
  return out;
}

/** True when the accessory lists this model (exact or by series, e.g. "PX-S" covers PX-S1100). */
export function fitsModel(c: Compatibility, norm: string): boolean {
  if (c.exclude.some((x) => norm === x || (norm.startsWith(x) && /^[A-Z]{1,3}$/.test(norm.slice(x.length))))) return false;
  if (c.norms.has(norm) || c.series.some((s) => norm.startsWith(modelNorm(s)))) return true;
  // color suffix of the product SKU: the list says "ct-s200", the product is CT-S200BK / PX-S1000WE
  for (const n of c.norms) if (norm.startsWith(n) && /^[A-Z]{1,3}$/.test(norm.slice(n.length))) return true;
  return false;
}

// ── specs from description ────────────────────────────────────────────────

export interface WaterSpec {
  meters: number | null; // 50/100/200 …; ATM×10
  basic: boolean; // "Resistencia al agua" without a number = daily use, splashes only
  ip: string | null; // IP67/IP68 (rated for dust/splash, not for swimming per se)
  swim: "yes" | "light" | "no" | "unknown";
}

/**
 * Water resistance (Gabriel, 5-dic): 30 m / 3 ATM = splashes and rain, not for swimming; 50 m / 5 ATM = pool and light
 * swimming; 100 m / 10 ATM = swimming and snorkel; 200 m / 20 ATM = swimming and shallow diving. "WR" without a number = splashes.
 * SWIM_MIN_METERS = minimum for "para nadar" searches (pool / light swimming).
 */
export const SWIM_MIN_METERS = 50;

export function parseWater(text: string): WaterSpec {
  const f = foldForSearch(text);
  let meters: number | null = null;
  const m = f.match(/resisten(?:cia|te) al agua[^.\n•]{0,40}?(\d{1,3})\s*(m\b|metros|bar|atm)/) ??
    f.match(/(\d{1,3})\s*(m|metros)\b[^.\n•]{0,20}resisten/) ??
    f.match(/\b(\d{1,2})\s*(atm|bar)\b/);
  if (m) {
    const n = Number(m[1]);
    meters = /atm|bar/.test(m[2]) ? n * 10 : n;
    if (meters > 1000 || meters < 10) meters = null;
  }
  const ipm = f.match(/\bip\s?(6[5-9])\b/);
  const mentions = /resisten(cia|te) al agua|water ?resist|sumergible|impermeable/.test(f);
  const basic = meters === null && mentions;
  let swim: WaterSpec["swim"] = "unknown";
  if (meters !== null) swim = meters >= 100 ? "yes" : meters >= 50 ? "light" : "no";
  else if (basic) swim = "no";
  return { meters, basic, ip: ipm ? `IP${ipm[1]}` : null, swim };
}

export function waterLabelEs(w: WaterSpec): string | null {
  if (w.meters !== null) {
    const atm = `${w.meters} m (${Math.round(w.meters / 10)} ATM)`;
    if (w.meters >= 200) return `resistente al agua ${atm}: natación y buceo superficial`;
    if (w.meters >= 100) return `resistente al agua ${atm}: natación y snorkel`;
    if (w.meters >= 50) return `resistente al agua ${atm}: piscina y natación ligera; no para buceo ni deportes acuáticos de alta velocidad`;
    return `resistente al agua ${atm}: salpicaduras y lluvia; no para nadar`;
  }
  if (w.basic) return "resistencia al agua básica (WR): salpicaduras y lluvia; no para nadar";
  if (w.ip) return `${w.ip} (salpicaduras y lluvia)`;
  return null;
}

export interface ProductSpecs {
  water: WaterSpec;
  caseMm: string | null;
  solar: boolean;
  bluetooth: boolean;
  gps: boolean;
  bullets: string[]; // short spec lines (Casio <li>, Cubitt spec_1/2/3)
}

export function parseSpecs(descriptionHtml: string, extraSpecs: string[] = []): ProductSpecs {
  const text = htmlToText(descriptionHtml);
  const f = foldForSearch(text + " " + extraSpecs.join(" "));
  const caseM = text.match(/(\d{2}(?:[.,]\d{1,2})?)\s*[x×]\s*(\d{2}(?:[.,]\d{1,2})?)\s*[x×]\s*(\d{1,2}(?:[.,]\d{1,2})?)\s*mm/i);
  const bullets = text.split("\n").filter((l) => l.startsWith("• ")).map((l) => l.slice(2).trim()).filter((l) => l.length <= 90);
  return {
    water: parseWater(text + "\n" + extraSpecs.join("\n")),
    caseMm: caseM ? `${caseM[1]} × ${caseM[2]} × ${caseM[3]} mm` : null,
    solar: /\bsolar\b/.test(f),
    bluetooth: /bluetooth/.test(f),
    gps: /\bgps\b/.test(f),
    bullets: [...extraSpecs.filter(Boolean), ...bullets].slice(0, 8),
  };
}

// ── query understanding (synonyms → filters) ───────────────────────────────

export interface CatalogFilters {
  q?: string;
  brand: Brand;
  category?: string; // reloj | banda | audifonos | bocina | termo | calculadora | piano | …
  line?: string; // G-Shock, Baby-G, Edifice, Vintage, Aura, Viva …
  gender?: "caballero" | "dama" | "ninos" | "unisex";
  color?: string; // Spanish base color
  wrMin?: number; // minimum water resistance (meters)
  priceMin?: number;
  priceMax?: number;
  onlyAvailable?: boolean; // default true
  limit?: number;
}

const GENDER_SYNONYMS: Array<[RegExp, CatalogFilters["gender"]]> = [
  [/\b(hombre|caballero|masculino|para el|para ellos|papa|esposo|novio)\b/, "caballero"],
  [/\b(mujer|dama|femenino|para ella|para ellas|mama|esposa|novia)\b/, "dama"],
  [/\b(nino|nina|ninos|ninas|infantil|kids|jr)\b/, "ninos"],
];

const CATEGORY_SYNONYMS: Array<[RegExp, string]> = [
  [/\b(audifono|audifonos|auriculares|earbuds|cascos|headphones?)\b/, "audifonos"],
  [/\b(corneta|cornetas|bocina|bocinas|parlante|parlantes|speaker)\b/, "bocina"],
  [/\b(termos?|botellas?|vasos?|tumblers?|mug|tazas?|stanley|filtros?|pocillos?)\b/, "termo"], // filtro = termo in Zulia
  // "pesa corporal" got "no tenemos" while the store sells "Báscula Corporal Inteligente" (Gabriel, 6-dic)
  // Not bare "pesa"/"peso": "¿cuánto pesa el reloj?" must stay a watch question.
  [/\b(basculas?|balanzas?|scales?|pesas|(una|la|el|de|tienen|hay|venden) pesa|pesa (corporal|digital|de cocina|inteligente|de bano))\b/, "bascula"],
  [/\b(banda|bandas|correa|correas|malla|pulso)\b/, "banda"],
  [/\b(calculadora|calculadoras)\b/, "calculadora"],
  [/\b(piano|pianos|teclado|teclados|organo|organos|organeta|organetas)\b/, "piano"],
  [/\b(reloj|relojes|smartwatch|smartwatches|reloj inteligente)\b/, "reloj"],
];

// Venezuelan names for products whose catalog title is in English (kb/ve/nombres-regionales.md, 6-dic): the word the
// customer uses → words of the catalog title.
const REGIONAL_TERMS: Array<[RegExp, string[]]> = [
  [/\b(cachuchas?|gorras?|gorros?)\b/, ["gorra", "caps"]],
  [/\b(koalas?|rinoneras?|canguros?|cangureras?|bolsos? de cintura|banano)\b/, ["belt"]],
  [/\b(morral(es)?|mochilas?)\b/, ["backpack"]],
  [/\b(marusas?|busacas?|bolsas? de tela)\b/, ["tote"]],
  [/\b(cornetas?|corneticas?|parlantes?)\b/, ["bocina", "speaker"]],
];

const SIZE_WORDS = new Set("grande grandes enorme pequeno pequena pequenos pequenas compacto compacta chiquito chiquita adulto adultos".split(" "));

const GENERIC_CATEGORY_WORDS = new Set(
  "termo termos botella botellas vaso vasos reloj relojes smartwatch smartwatches audifono audifonos auriculares bocina bocinas corneta cornetas parlante parlantes banda bandas correa correas calculadora calculadoras piano pianos teclado teclados".split(" "),
);

export interface ExpandedQuery {
  filters: CatalogFilters;
  terms: string[]; // folded words left for text matching
  modelCodes: string[];
  wantsSmart: boolean;
  size?: "grande" | "pequeno"; // "el grande" → larger capacity first (oz)
}

const STOPWORDS = new Set(
  "de del la las el los un una unos unas para por con sin en y o que tienen tiene tienes hay quiero busco me un algo precio cuanto cuesta cuestan negro azul hola buenas".split(" "),
);

/** Turns the customer's words into structured filters (synonyms, gender of colors, swimming → water resistance). */
export function expandQuery(base: CatalogFilters): ExpandedQuery {
  const raw = base.q ?? "";
  const f = foldForSearch(raw);
  const filters: CatalogFilters = { onlyAvailable: true, limit: 5, ...base };
  if (!filters.gender) for (const [re, g] of GENDER_SYNONYMS) if (re.test(f)) filters.gender = g;
  if (!filters.category) for (const [re, c] of CATEGORY_SYNONYMS) if (re.test(f)) { filters.category = c; break; }
  if (!filters.color) {
    // "pocillo para café", "termo de café": the drink, not the color brown
    const drink = /\b(para|de|del|tomar|tomo|el)\s+cafe\b/.test(f);
    for (const w of f.split(/[^a-zñ]+/)) {
      if (COLOR_ES[w] && !(drink && w === "cafe")) {
        filters.color = COLOR_ES[w];
        break;
      }
    }
  }
  if (filters.wrMin === undefined) {
    if (/\b(buceo|bucear|submarin)/.test(f)) filters.wrMin = 200;
    else if (/\bsnorkel/.test(f)) filters.wrMin = 100;
    else if (/\b(nadar|natacion|piscina|playa|surf|agua)\b/.test(f)) filters.wrMin = SWIM_MIN_METERS;
  }
  if (!filters.line) {
    if (/\bg ?-?shock\b|\bgshock\b/.test(f)) filters.line = "G-Shock";
    else if (/\bbaby ?-?g\b/.test(f)) filters.line = "Baby-G";
    else if (/\bedifice\b/.test(f)) filters.line = "Edifice";
    else if (/\bpro ?trek\b/.test(f)) filters.line = "Pro Trek";
    else if (/\bvintage\b/.test(f)) filters.line = "Vintage";
  }
  if (/\b(barato|economico|economica)\b/.test(f) && filters.priceMax === undefined) filters.priceMax = filters.brand === "casio" ? 80 : 40;
  const wantsSmart = /\b(smartwatch|inteligente|bluetooth|notificaciones)\b/.test(f);
  const modelCodes = extractModelCodes(raw);
  // The word that set the category ("termo", "reloj") filters already: as a text term it only favored products with
  // that word in the title ("Termo Jr." over "Tumbler Spill-Free", 6-dic).
  // Product names that are also category words ("tumbler", "mug") stay as terms.
  const terms = f.split(/[^a-z0-9ñ]+/).filter((w) => w.length > 1 && !STOPWORDS.has(w) && !(filters.category && GENERIC_CATEGORY_WORDS.has(w)));
  // Customers describe a tumbler without its name: "el termo grande de pitillo", "tipo Stanley" (Gabriel, 6-dic). The
  // store calls the straw "sorbete" and the product "Tumbler" (the Spill-Free page never mentions its straw).
  if (/\b(pitillos?|pajitas?|pajillas?|popotes?|straws?|sorbetes?|bombillas?|stanley)\b/.test(f)) terms.push(...(filters.gender === "ninos" ? ["sorbete"] : ["sorbete", "tumbler"]));
  const size = /\b(grandes?|mas grande|enorme|litro|xl)\b/.test(f) ? "grande" as const
    : /\b(pequen[oa]s?|compact[oa]s?|chiquit[oa]s?)\b/.test(f) ? "pequeno" as const : undefined;
  for (const [re, add] of REGIONAL_TERMS) if (re.test(f)) terms.push(...add);
  // size words rank by capacity, not as text ("pequeño explorador" in a kids bottle matched "termo pequeño")
  const textTerms = [...new Set(terms)].filter((w) => !SIZE_WORDS.has(w));
  return { filters, terms: textTerms, modelCodes, wantsSmart, size };
}

// ── normalized catalog item (mirror row) ────────────────────────────────────

export interface CatalogVariant {
  variantGid: string;
  legacyId: number;
  sku: string | null;
  title: string;
  colorOriginal: string | null;
  colorEs: string | null;
  priceUsd: number;
  compareAtUsd: number | null;
  available: boolean;
  lowStock: boolean;
  imageUrl: string | null;
}

export interface CatalogItem {
  productGid: string;
  brand: Brand;
  handle: string;
  title: string;
  productType: string | null;
  vendor: string | null;
  line: string | null;
  tags: string[];
  status: string;
  url: string | null;
  gender: string | null;
  familyCode: string | null;
  modelNorm: string | null;
  specs: ProductSpecs;
  imageUrl: string | null;
  variants: CatalogVariant[];
  searchText: string; // folded: title, type, vendor, tags, colors, bullets, codes
  detail?: string; // full product page text (description, hero, benefits, specs) for catalog_product
}

/** Ranks in-memory items with the same logic the SQL RPC will implement: available → exact model → text score → price. */
// English or loose words customers use for features -> how the Spanish product pages say them
const FEATURE_SYNONYMS: Record<string, string[]> = {
  music: ["musica"], offline: ["sin conexion", "offline"], musica: ["musica"], canciones: ["musica", "canciones"],
  ai: ["vita ai", "inteligencia artificial"], ia: ["vita ai", "inteligencia artificial"], vita: ["vita ai"], asistente: ["asistente", "vita ai"],
  hrv: ["hrv", "variabilidad"], variabilidad: ["variabilidad", "hrv"], sueno: ["sueno"], sleep: ["sueno"],
  llamadas: ["llamadas"], calls: ["llamadas"], gps: ["gps"], mapas: ["mapas"], maps: ["mapas"], oxigeno: ["spo"], spo2: ["spo"],
  natacion: ["natacion"], nadar: ["natacion"], swim: ["natacion"], voz: ["voz"], alexa: ["alexa"], nfc: ["nfc"], pagos: ["pagos"],
  bateria: ["bateria"], dias: ["dias de bateria", "dias"], temperatura: ["temperatura"], brujula: ["brujula"], barometro: ["barometro"],
  audifonos: ["audifonos", "tws"], tws: ["tws"], whatsapp: ["whatsapp"], notificaciones: ["notificaciones"],
  personalizar: ["personalizar", "personalizable"], personalizable: ["personalizar", "personalizable"], personalizado: ["personalizar", "personalizable"],
  personalizacion: ["personalizar", "personalizable"], grabar: ["personalizar", "personalizable"], grabado: ["personalizar", "personalizable"],
  rotular: ["personalizar", "personalizable"], nombre: ["personalizar"], nuevo: ["colores nuevos", "nuevo"], nuevos: ["colores nuevos", "nuevo"],
  pantalla: ["pantalla"], digital: ["tipo de pantalla"], analogico: ["tipo de pantalla"], analogo: ["tipo de pantalla"],
};
/** Feature words of a query, expanded to how the product pages write them ("offline music" -> "sin conexion", "musica"). */
export function featureTermsOf(query: string): string[] {
  const out = new Set<string>();
  for (const w of foldForSearch(query).split(/[^a-z0-9ñ]+/)) for (const t of FEATURE_SYNONYMS[w] ?? []) out.add(t);
  return [...out];
}
/** Lines of the product page that mention the features the customer asked about (at most `max`), so Nova answers
 *  from the page instead of the generic knowledge base. */
export function detailMatches(item: { detail?: string }, query: string, max = 4): string[] {
  const terms = featureTermsOf(query);
  if (!terms.length || !item.detail) return [];
  const lines = item.detail.split(/\s*[•\n]\s*|(?<=[.!?])\s+/).map((l) => l.trim()).filter((l) => l.length > 12);
  const folded = lines.map((l) => foldForSearch(l));
  const picked: number[] = [];
  // every feature asked gets its line first ("HRV en el sueño": the HRV line was crowded out by sleep lines), then the
  // lines that name the most features
  for (const t of terms) {
    const i = folded.findIndex((f, k) => f.includes(t) && !picked.includes(k));
    if (i >= 0 && !folded.some((f, k) => picked.includes(k) && f.includes(t))) picked.push(i);
  }
  const rest = folded.map((f, k) => ({ k, n: terms.filter((t) => f.includes(t)).length })).filter((x) => x.n && !picked.includes(x.k))
    .sort((x, y) => y.n - x.n || x.k - y.k);
  for (const x of rest) picked.push(x.k);
  return picked.slice(0, max).sort((x, y) => x - y).map((k) => (lines[k].length > 260 ? lines[k].slice(0, 257) + "…" : lines[k]));
}

export function searchCatalog(items: CatalogItem[], input: CatalogFilters): CatalogItem[] {
  const { filters, terms, modelCodes, wantsSmart, size } = expandQuery(input);
  const limit = Math.min(filters.limit ?? 5, 10);
  const scored: Array<{ item: CatalogItem; score: number }> = [];
  for (const item of items) {
    if (item.brand !== filters.brand || item.status !== "ACTIVE" || !item.url) continue;
    let variants = item.variants.filter((v) =>
      (!filters.onlyAvailable || v.available) &&
      (filters.priceMin === undefined || v.priceUsd >= filters.priceMin) &&
      (filters.priceMax === undefined || v.priceUsd <= filters.priceMax) &&
      (!filters.color || v.colorEs === filters.color || foldForSearch(item.searchText).includes(filters.color))
    );
    if (!variants.length) continue;
    // A variant in that exact color beats a product that only mentions the color in its text ("termo azul", 6-dic)
    const exactColor = filters.color ? variants.filter((v) => v.colorEs === filters.color) : [];
    if (exactColor.length) variants = exactColor;
    if (filters.wrMin !== undefined && (item.specs.water.meters ?? 0) < filters.wrMin) continue;
    if (filters.gender && item.gender && item.gender !== filters.gender && item.gender !== "unisex") continue;
    if (filters.line) {
      const squash = (s: string) => foldForSearch(s).replace(/[\s-]/g, "");
      if (!squash(`${item.line} ${item.title} ${item.tags.join(" ")}`).includes(squash(filters.line))) continue;
    }
    if (filters.category && !categoryMatches(item, filters.category)) continue;
    let score = exactColor.length ? 2 : 0;
    if (modelCodes.length) {
      if (item.modelNorm) {
        for (const c of modelCodes) {
          if (item.modelNorm === c) score += 100;
          else if (item.modelNorm.startsWith(c)) score += 60;
        }
      }
      // accessory whose description lists the model the customer named
      const compat = compatibilityOf(item);
      if (modelCodes.some((c) => fitsModel(compat, c))) score += 50;
      if (score === 0 && !terms.some((t) => item.searchText.includes(t))) continue;
    }
    const title = foldForSearch(item.title);
    for (const t of terms) {
      if (item.searchText.includes(t)) score += t.length > 3 ? 3 : 1;
      if (title.includes(t)) score += 4; // the product itself, not an accessory that lists it as compatible
    }
    // features that live only in the product page ("música sin conexión", "VITA AI", "HRV"; 1158, 6-dic)
    const featureTerms = featureTermsOf(input.q ?? "");
    if (featureTerms.length && item.detail) {
      const detail = foldForSearch(item.detail);
      for (const t of featureTerms) if (!item.searchText.includes(t) && detail.includes(t)) score += 1;
    }
    const accessory = /banda|correa|cargador|protector|cable/.test(foldForSearch(item.productType));
    if (accessory && !terms.some((t) => /banda|correa|cargador|protector|cable|repuesto|accesorio/.test(t))) score -= 3;
    if (wantsSmart && (item.specs.bluetooth || /reloj/.test(foldForSearch(item.productType)))) score += 2;
    if (variants.some((v) => v.compareAtUsd && v.compareAtUsd > v.priceUsd)) score += 0.5;
    // "el grande" / "el pequeño": capacity in oz decides among products that tie on the words
    const oz = ounces(item);
    if (size && oz) score += size === "grande" ? oz / 4 : Math.max(0, 40 - oz) / 4;
    // Kids lines go after adult ones unless the customer asked for children (Gabriel, 6-dic): "termo azul" listed five
    // kids bottles first, by price, and left the 40 oz Tumbler out
    if (filters.gender !== "ninos" && isKids(item)) score -= 2;
    else if (filters.gender === "ninos" && !isKids(item)) score -= 2;
    scored.push({ item: { ...item, variants }, score });
  }
  scored.sort((a, b) => b.score - a.score || a.item.variants[0].priceUsd - b.item.variants[0].priceUsd);
  return scored.slice(0, limit).map((s) => s.item);
}

/** Capacity in ounces from the title or spec lines ("40 oz"), if any. */
function ounces(item: CatalogItem): number | null {
  const m = `${item.title} ${item.specs.bullets.join(" ")} ${(item.detail ?? "").slice(0, 600)}`.match(/(\d{1,3})\s?oz\b/i);
  return m ? Number(m[1]) : null;
}

/**
 * Children's products: Jr., Kids, Teens, Hero, the "niños" gender, or a page that opens talking about kids or parental
 * control. Not the "CT Jr. + Teens" collection tag: the store puts the adult Mini Tumbler there too.
 */
export function isKids(item: CatalogItem): boolean {
  if (item.gender === "ninos" || /\b(jr|kids|teens|hero)\b/.test(foldForSearch(item.title))) return true;
  return /control parental|\b(ninos|ninas|pequenos|peques|pequeno explorador)\b/.test(foldForSearch((item.detail ?? "").slice(0, 300)));
}

function categoryMatches(item: CatalogItem, category: string): boolean {
  const t = foldForSearch(`${item.productType} ${item.tags.join(" ")} ${item.title}`);
  switch (category) {
    case "reloj":
      return /reloj|smartwatch/.test(t) && !/banda|correa|cargador|protector/.test(foldForSearch(item.productType));
    case "audifonos":
      return /audifono|earbud/.test(t);
    case "bocina":
      return /bocina|speaker/.test(t);
    case "termo":
      return /termo|bottle/.test(t);
    case "bascula":
      return /bascula|balanza|scale/.test(t);
    case "banda":
      return /banda|correa/.test(t);
    case "calculadora":
      return /calculadora/.test(t);
    case "piano":
      return /piano|teclado|instrumento/.test(t);
    default:
      return t.includes(category);
  }
}

/** Siblings of a Casio product in the same model family ("¿lo tienes en otro color?"). */
/** The catalog variant with this SKU (Odoo order lines carry the SKU as the product code). Case-insensitive. */
export function findBySku(items: CatalogItem[], sku: string): { item: CatalogItem; variant: CatalogVariant } | null {
  const k = sku.trim().toUpperCase();
  if (!k) return null;
  for (const item of items) {
    const variant = item.variants.find((v) => (v.sku ?? "").trim().toUpperCase() === k);
    if (variant) return { item, variant };
  }
  return null;
}

export function familySiblings(items: CatalogItem[], item: CatalogItem, onlyAvailable = true): CatalogItem[] {
  if (!item.familyCode) return [];
  return items.filter((i) =>
    i.productGid !== item.productGid && i.familyCode === item.familyCode && i.status === "ACTIVE" && i.url &&
    (!onlyAvailable || i.variants.some((v) => v.available))
  );
}

/**
 * Spec lines with the color count taken from the real variants: Shopify's spec_3 «5 colores» is typed by hand and goes
 * stale when a color is added (Belt Bag and Backpack have 6, conv 1230/1232). "Impresión en 2 colores" is left alone.
 */
export function specBullets(item: CatalogItem): string[] {
  // The original name first: two shades can share a Spanish base (Burgundy and Maroon are both «vinotinto»).
  const colors = new Set(item.variants.map((v) => (v.colorOriginal ?? v.colorEs ?? v.title).toLowerCase())).size;
  return item.specs.bullets.map((b) => (/^\d+\s+colou?res$/i.test(b.trim()) && colors > 1 ? `${colors} colores` : b));
}

/** Short Spanish name for a product card: "G-SHOCK GA-2100-1A1 · negro · resina". */
export function cardName(item: CatalogItem, v?: CatalogVariant): string {
  if (item.brand === "casio" && item.modelNorm) {
    const sku = item.variants[0]?.sku ?? "";
    const line = item.line ?? "";
    return [line.toUpperCase(), sku].filter(Boolean).join(" ") + (v?.colorEs ? ` · ${v.colorEs}` : "");
  }
  const color = v?.colorOriginal && v.colorOriginal !== "Default Title"
    ? ` · ${v.colorEs ?? ""}${v.colorEs ? ` (${v.colorOriginal})` : v.colorOriginal}`
    : "";
  return `${item.title}${color}`;
}
