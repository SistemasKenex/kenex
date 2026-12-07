// Shopify Admin GraphQL client — READ ONLY.
// - Token: client credentials grant (24 h), cached and renewed with a 1 h margin. Pluggable TokenStore so
//   phase B can persist it (Edge isolates are short-lived).
// - Only `query` documents: anything containing "mutation"/"subscription" is rejected before sending; first/last <= 50.
// - Throttle aware: reads extensions.cost and waits; retries THROTTLED/429.
// - Never uses SHOPIFY_CUBITT_VE_PIPELINE_* (another team's app).
// References: investigacion/07 (Cubitt), investigacion/09 (Casio).

import { sleep } from "./cache.ts";
import {
  type Brand,
  type CatalogItem,
  type CatalogVariant,
  colorToEs,
  familyCode,
  modelNorm,
  parseSpecs,
} from "./catalog.ts";
import { foldForSearch, htmlToText, richTextToText } from "./text.ts";

export const SHOPIFY_API_VERSION = "2026-10";
const UA = "kenex-cs/1.0 (read-only)";
const MAX_PAGE = 50;

export interface StoreConfig {
  brand: Brand;
  country: string;
  envPrefix: string; // SHOPIFY_CUBITT_VE
  publicUrl: string; // customer-facing domain (cart links)
  productsPerPage: number;
  variantsPerProduct: number;
  lowStockMax: number; // "quedan pocas unidades" when 1..lowStockMax
}

export const STORES: Record<string, StoreConfig> = {
  "VE:cubitt": {
    brand: "cubitt",
    country: "VE",
    envPrefix: "SHOPIFY_CUBITT_VE",
    publicUrl: "https://cubitt.com.ve",
    productsPerPage: 15,
    variantsPerProduct: 30,
    lowStockMax: 2,
  },
  "VE:casio": {
    brand: "casio",
    country: "VE",
    envPrefix: "SHOPIFY_CASIO_VE",
    publicUrl: "https://casiostore.rower.com.ve",
    productsPerPage: 50,
    variantsPerProduct: 1,
    lowStockMax: 1, // 59 % of available Casio items have 1–2 units (investigacion/09 §3)
  },
};

export class ShopifyForbidden extends Error {
  constructor(msg: string) {
    super(`shopify read-only guard: ${msg}`);
    this.name = "ShopifyForbidden";
  }
}

/** Rejects anything that is not a small read query. Exported for tests. */
export function guardShopifyDoc(doc: string, variables: Record<string, unknown> = {}): void {
  const low = doc.toLowerCase();
  if (low.includes("mutation")) throw new ShopifyForbidden("document contains 'mutation'");
  if (low.includes("subscription")) throw new ShopifyForbidden("document contains 'subscription'");
  const stripped = doc.replace(/#[^\n]*/g, "").trim();
  if (!(stripped.startsWith("{") || /^query\b/.test(stripped))) throw new ShopifyForbidden("document must be a query");
  for (const m of doc.matchAll(/\b(first|last)\s*:\s*(\d+)/g)) {
    if (Number(m[2]) > MAX_PAGE) throw new ShopifyForbidden(`${m[1]}: ${m[2]} > ${MAX_PAGE}`);
  }
  for (const [k, v] of Object.entries(variables)) {
    if (/^(first|last|vfirst)$/.test(k) && typeof v === "number" && v > MAX_PAGE) {
      throw new ShopifyForbidden(`variable ${k}=${v} > ${MAX_PAGE}`);
    }
  }
  if (JSON.stringify(variables).toLowerCase().includes("mutation")) throw new ShopifyForbidden("variables contain 'mutation'");
}

export interface TokenStore {
  get(shop: string): Promise<{ token: string; expiresAt: number } | null>;
  set(shop: string, token: string, expiresAt: number): Promise<void>;
}

class MemoryTokenStore implements TokenStore {
  private m = new Map<string, { token: string; expiresAt: number }>();
  get(shop: string) {
    return Promise.resolve(this.m.get(shop) ?? null);
  }
  set(shop: string, token: string, expiresAt: number) {
    this.m.set(shop, { token, expiresAt });
    return Promise.resolve();
  }
}
const defaultTokenStore = new MemoryTokenStore();

export interface ShopifyCredentials {
  shop: string; // xxx.myshopify.com
  clientId: string;
  clientSecret: string;
}

export function shopifyCredentialsFromEnv(prefix: string, get: (k: string) => string | undefined = (k) => Deno.env.get(k)): ShopifyCredentials {
  if (/PIPELINE/i.test(prefix)) throw new ShopifyForbidden("pipeline credentials belong to another team");
  const need = (k: string) => {
    const v = get(`${prefix}_${k}`);
    if (!v) throw new Error(`missing env ${prefix}_${k}`);
    return v;
  };
  return {
    shop: need("SHOP").replace(/^https?:\/\//, "").replace(/\/$/, ""),
    clientId: need("CLIENT_ID"),
    clientSecret: need("CLIENT_SECRET"),
  };
}

export interface QueryCost {
  requested?: number;
  actual?: number;
  available?: number;
  restoreRate?: number;
}

export class ShopifyReadOnlyClient {
  lastCost: QueryCost | null = null;
  calls = 0;
  constructor(
    private creds: ShopifyCredentials,
    private tokens: TokenStore = defaultTokenStore,
    private fetchImpl: typeof fetch = fetch,
    private timeoutMs = 20_000,
  ) {}

  toString(): string {
    return `ShopifyReadOnlyClient(${this.creds.shop})`; // never the secret or token
  }

  private async token(): Promise<string> {
    const hit = await this.tokens.get(this.creds.shop);
    if (hit && hit.expiresAt - Date.now() > 3600_000) return hit.token;
    // The only non-query POST allowed: the client credentials grant.
    const res = await this.fetchImpl(`https://${this.creds.shop}/admin/oauth/access_token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", "User-Agent": UA },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: this.creds.clientId,
        client_secret: this.creds.clientSecret,
      }),
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`shopify token http ${res.status}`);
    }
    const data = await res.json() as { access_token: string; expires_in?: number };
    const expiresAt = Date.now() + (data.expires_in ?? 86_399) * 1000;
    await this.tokens.set(this.creds.shop, data.access_token, expiresAt);
    return data.access_token;
  }

  async query<T = any>(doc: string, variables: Record<string, unknown> = {}): Promise<T> {
    guardShopifyDoc(doc, variables);
    const url = `https://${this.creds.shop}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`;
    for (let attempt = 0; attempt < 5; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
      let res: Response;
      try {
        this.calls++;
        res = await this.fetchImpl(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            "User-Agent": UA,
            "X-Shopify-Access-Token": await this.token(),
          },
          body: JSON.stringify({ query: doc, variables }),
          signal: ctrl.signal,
        });
      } catch (e) {
        if (attempt < 2) {
          await sleep(500 * 2 ** attempt);
          continue;
        }
        throw e;
      } finally {
        clearTimeout(timer);
      }
      if (res.status === 429 || res.status >= 500) {
        await res.body?.cancel();
        await sleep(1000 * (attempt + 1));
        continue;
      }
      if (res.status === 401) {
        await res.body?.cancel();
        await this.tokens.set(this.creds.shop, "", 0); // force renewal
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error(`shopify graphql http ${res.status}`);
      }
      const out = await res.json() as { data?: T; errors?: Array<{ message: string; extensions?: { code?: string } }>; extensions?: any };
      const cost = out.extensions?.cost;
      if (cost) {
        this.lastCost = {
          requested: cost.requestedQueryCost,
          actual: cost.actualQueryCost,
          available: cost.throttleStatus?.currentlyAvailable,
          restoreRate: cost.throttleStatus?.restoreRate,
        };
      }
      if (out.errors?.some((e) => e.extensions?.code === "THROTTLED")) {
        const need = (cost?.requestedQueryCost ?? 200) - (cost?.throttleStatus?.currentlyAvailable ?? 0);
        await sleep(Math.min(10_000, Math.max(1000, (need / (cost?.throttleStatus?.restoreRate ?? 50)) * 1000)));
        continue;
      }
      if (out.errors?.length) throw new Error(`shopify graphql: ${out.errors.map((e) => e.message).join("; ").slice(0, 300)}`);
      // Leaky bucket: if the next similar query would not fit, wait for refill instead of eating a THROTTLED.
      if (cost?.throttleStatus) {
        const avail = cost.throttleStatus.currentlyAvailable ?? 1000;
        const req = cost.requestedQueryCost ?? 100;
        if (avail < req * 1.2) await sleep(Math.min(10_000, ((req * 1.2 - avail) / (cost.throttleStatus.restoreRate || 50)) * 1000));
      }
      return out.data as T;
    }
    throw new Error("shopify: retries exhausted (throttle or 5xx)");
  }
}

// ── catalog mirror ──────────────────────────────────────────────────────────

// Everything the product page shows as text (Gabriel, 6-dic: "Shopify es la fuente de la verdad"). Audited 6-dic over
// every product metafield definition in use: images-only blocks (Casio icon_with_text, mosaic, feature images) are left
// out; Shopify's own category attributes (shopify.*) come as metaobject display names.
const TAXONOMY_KEYS = ["smart-watch-features", "connectivity-technology", "watch-display", "earphone-features", "speaker-features", "audio-connectivity"];
const BRAND_PRODUCT_FIELDS: Record<Brand, string> = {
  cubitt: `
      badges: metafield(namespace: "custom", key: "badges") { value }
      feature1Title: metafield(namespace: "custom", key: "feature_1_title") { value }
      feature1Text: metafield(namespace: "custom", key: "feature_1_text") { value }
      feature2Title: metafield(namespace: "custom", key: "feature_2_title") { value }
      feature2Text: metafield(namespace: "custom", key: "feature_2_text") { value }
      potencia: metafield(namespace: "custom", key: "potencia") { value }
${TAXONOMY_KEYS.map((k) => `      tx_${k.replace(/-/g, "_")}: metafield(namespace: "shopify", key: "${k}") { references(first: 12) { nodes { ... on Metaobject { displayName } } } }`).join("\n")}`,
  casio: `
      tipoPantalla: metafield(namespace: "custom", key: "tipo_pantalla") { value }
      imageWithText: metafield(namespace: "custom", key: "image_with_text") { reference { ... on Metaobject { fields { key value } } } }
      faqs: metafield(namespace: "custom", key: "faqs") { references(first: 6) { nodes { ... on Metaobject { fields { key value } } } } }`,
};
const BRAND_VARIANT_FIELDS: Record<Brand, string> = {
  cubitt: `
          personalizable: metafield(namespace: "custom", key: "personalizable") { value }
          nuevo: metafield(namespace: "custom", key: "nuevo") { value }`,
  casio: "",
};

export function catalogQuery(brand: Brand): string {
  return `query Catalog($first: Int!, $after: String, $q: String, $vfirst: Int!) {
  products(first: $first, after: $after, query: $q, sortKey: ID) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id handle title productType vendor tags status onlineStoreUrl descriptionHtml updatedAt
      featuredMedia { preview { image { url } } }
      spec1: metafield(namespace: "custom", key: "spec_1") { value }
      spec2: metafield(namespace: "custom", key: "spec_2") { value }
      spec3: metafield(namespace: "custom", key: "spec_3") { value }
      heroText: metafield(namespace: "custom", key: "hero_text") { value }
      heroSubtitle: metafield(namespace: "custom", key: "hero_subtitle") { value }
      keyBenefits: metafield(namespace: "custom", key: "key_benefits") { value }
      specifications: metafield(namespace: "custom", key: "specifications") { value }
      genero: metafield(namespace: "custom", key: "genero") { value }
      colorReloj: metafield(namespace: "custom", key: "color_reloj") { value }
      material: metafield(namespace: "custom", key: "material_correa") { value }${BRAND_PRODUCT_FIELDS[brand]}
      variants(first: $vfirst) {
        nodes {
          id legacyResourceId sku title price compareAtPrice availableForSale inventoryQuantity
          selectedOptions { name value }
          image { url }${BRAND_VARIANT_FIELDS[brand]}
        }
      }
    }
  }
}`;
}

const CASIO_LINES: Record<string, string> = {
  GSHOCK: "G-Shock",
  BABYG: "Baby-G",
  EDIFICE: "Edifice",
  PROTREK: "Pro Trek",
  VINTAGE: "Vintage",
  CASUAL: "Casual",
  DEPORTIVO: "Deportivo",
  "NIÑOS": "Niños",
  NINOS: "Niños",
  SHEEN: "Sheen",
  DESPERTADOR: "Despertador",
  PARED: "Pared",
};

const GENDER_MAP: Record<string, string> = { caballero: "caballero", dama: "dama", ninos: "ninos", unisex: "unisex", pareja: "unisex" };

function parseListValue(v: string | undefined | null): string[] {
  if (!v) return [];
  try {
    const j = JSON.parse(v);
    return Array.isArray(j) ? j.map(String) : [String(j)];
  } catch {
    return [v];
  }
}

/** Shopify product node → normalized mirror row. Returns null for products the agent must never offer. */
export function normalizeProduct(node: any, store: StoreConfig): CatalogItem | null {
  if (node.productType === "PPLR_HIDDEN_PRODUCT") return null;
  if (/tarjeta de regalo|gift card|test/i.test(node.title ?? "")) return null;
  const extraSpecs = [node.spec1?.value, node.spec2?.value, node.spec3?.value].filter(Boolean) as string[];
  const specs = parseSpecs(node.descriptionHtml ?? "", extraSpecs);
  const watchColors = parseListValue(node.colorReloj?.value).map(colorToEs).filter(Boolean) as string[];
  const variants: CatalogVariant[] = (node.variants?.nodes ?? []).map((v: any) => {
    const colorOpt = (v.selectedOptions ?? []).find((o: any) => /color|colour/i.test(o.name))?.value ?? null;
    const qty = typeof v.inventoryQuantity === "number" ? v.inventoryQuantity : null;
    return {
      variantGid: v.id,
      legacyId: Number(v.legacyResourceId),
      sku: v.sku || null,
      title: v.title,
      colorOriginal: colorOpt,
      colorEs: colorToEs(colorOpt) ?? watchColors[0] ?? null,
      priceUsd: Number(v.price),
      compareAtUsd: v.compareAtPrice && Number(v.compareAtPrice) > Number(v.price) ? Number(v.compareAtPrice) : null,
      available: Boolean(v.availableForSale),
      lowStock: Boolean(v.availableForSale) && qty !== null && qty > 0 && qty <= store.lowStockMax,
      imageUrl: v.image?.url ?? null,
    };
  });
  const sku = variants[0]?.sku ?? null;
  const isCasio = store.brand === "casio";
  const line = isCasio ? (CASIO_LINES[(node.vendor ?? "").toUpperCase()] ?? node.vendor ?? null) : (node.productType ?? null);
  const gender = node.genero?.value ? GENDER_MAP[foldForSearch(node.genero.value)] ?? null : null;
  const fam = isCasio ? familyCode(sku) : null;
  const colorsText = [...new Set(variants.flatMap((v) => [v.colorEs, v.colorOriginal]).filter(Boolean))].join(" ");
  const searchText = foldForSearch([
    node.title,
    node.productType,
    line,
    (node.tags ?? []).join(" "),
    colorsText,
    watchColors.join(" "),
    node.material?.value,
    gender,
    specs.bullets.join(" "),
    isCasio ? `${sku ?? ""} ${modelNorm(sku)} ${modelNorm(fam)}` : variants.map((v) => v.sku).join(" "),
    htmlToText(node.descriptionHtml ?? "").slice(0, 600),
    node.heroText?.value,
    parseListValue(node.badges?.value).join(" "),
    node.tipoPantalla?.value,
    richTextToText(node.specifications?.value).slice(0, 400),
  ].filter(Boolean).join(" "));
  return {
    productGid: node.id,
    brand: store.brand,
    handle: node.handle,
    title: node.title,
    productType: node.productType || null,
    vendor: node.vendor || null,
    line,
    tags: node.tags ?? [],
    status: node.status,
    url: node.onlineStoreUrl ?? null,
    gender,
    familyCode: fam,
    modelNorm: isCasio && sku ? modelNorm(sku) : null,
    specs,
    imageUrl: node.featuredMedia?.preview?.image?.url ?? variants[0]?.imageUrl ?? null,
    variants,
    searchText,
    detail: productDetail(node),
  };
}

/** Everything the product page says, as plain text for the agent (description, hero, benefits, specs). The 3 spec
 *  bullets alone made Nova deny facts the page states: "the Coffee Mug is ceramic, not steel" (6-dic). */
export function productDetail(node: any): string {
  const parts = [
    htmlToText(node.descriptionHtml ?? ""),
    [node.heroText?.value, node.heroSubtitle?.value].filter(Boolean).join(". "),
    ...extraPageText(node),
    richTextToText(node.keyBenefits?.value),
    richTextToText(node.specifications?.value),
  ].map((x) => (x ?? "").trim()).filter(Boolean);
  // 28 Casio pages passed 3500 characters and lost their spec tables (audit 6-dic)
  return parts.join("\n").slice(0, DETAIL_MAX);
}
export const DETAIL_MAX = 9000;

const refNames = (m: any): string[] => (m?.references?.nodes ?? []).map((n: any) => n?.displayName).filter(Boolean);
const fieldsOf = (o: any): Record<string, string> => Object.fromEntries((o?.fields ?? []).map((f: any) => [f.key, f.value ?? ""]));

/** Text blocks of the product page outside the description: badges, feature blocks, display type, image-with-text,
 *  FAQs, Shopify category attributes and, per color, personalizable / new. */
export function extraPageText(node: any): string[] {
  const out: string[] = [];
  const badges = parseListValue(node.badges?.value).filter((b) => b && b !== "False");
  if (badges.length) out.push(`Destacado en la página: ${badges.join(", ")}.`);
  for (const [t, x] of [[node.feature1Title, node.feature1Text], [node.feature2Title, node.feature2Text]]) {
    const line = [t?.value, x?.value].filter(Boolean).join(" ").trim();
    if (line) out.push(line);
  }
  if (node.potencia?.value) out.push(`Potencia: ${node.potencia.value}.`);
  if (node.tipoPantalla?.value) out.push(`Tipo de pantalla: ${node.tipoPantalla.value}.`);
  const iwt = fieldsOf(node.imageWithText?.reference);
  const iwtLine = [iwt.heading, richTextToText(iwt.subheading)].filter(Boolean).join(": ").trim();
  if (iwtLine) out.push(iwtLine);
  for (const f of (node.faqs?.references?.nodes ?? []).map(fieldsOf)) {
    const q = (f.question ?? "").trim();
    const a = richTextToText(f.answer) || (f.answer ?? "").trim();
    if (q && a) out.push(`Pregunta frecuente: ${q} Respuesta: ${a}`);
  }
  const tax = TAXONOMY_KEYS.flatMap((k) => refNames(node[`tx_${k.replace(/-/g, "_")}`]));
  if (tax.length) out.push(`Atributos de la categoría en Shopify (en inglés): ${[...new Set(tax)].join(", ")}.`);
  const vs = node.variants?.nodes ?? [];
  const pers = vs.filter((v: any) => v.personalizable?.value === "true").map((v: any) => v.title);
  if (pers.length) out.push(`Colores que se pueden personalizar: ${pers.join(", ")}.`);
  const nuevos = vs.filter((v: any) => parseListValue(v.nuevo?.value).some((x) => /^true$/i.test(x))).map((v: any) => v.title);
  if (nuevos.length) out.push(`Colores nuevos: ${nuevos.join(", ")}.`);
  return out;
}

export interface FetchCatalogOptions {
  query?: string; // Shopify search syntax, e.g. "status:active vendor:GSHOCK"
  maxPages?: number;
  onPage?: (items: CatalogItem[], cost: QueryCost | null) => void;
}

/** Pages through products and returns normalized items (excluded products dropped). */
export async function fetchCatalog(client: ShopifyReadOnlyClient, store: StoreConfig, opts: FetchCatalogOptions = {}): Promise<CatalogItem[]> {
  const out: CatalogItem[] = [];
  let after: string | null = null;
  for (let page = 0; page < (opts.maxPages ?? 200); page++) {
    const data: any = await client.query(catalogQuery(store.brand), {
      first: store.productsPerPage,
      after,
      q: opts.query ?? "status:active",
      vfirst: store.variantsPerProduct,
    });
    const items = (data.products.nodes as any[]).map((n) => normalizeProduct(n, store)).filter((x): x is CatalogItem => !!x);
    out.push(...items);
    opts.onPage?.(items, client.lastCost);
    if (!data.products.pageInfo.hasNextPage) break;
    after = data.products.pageInfo.endCursor;
  }
  return out;
}

const LIVE_VARIANT_QUERY = `query Live($id: ID!) {
  productVariant(id: $id) {
    id availableForSale price compareAtPrice inventoryQuantity
    product { status onlineStoreUrl }
  }
}`;

export interface LiveVariant {
  available: boolean;
  priceUsd: number;
  compareAtUsd: number | null;
  lowStock: boolean;
  sellable: boolean; // active + published + available
}

/** Live check right before sending a product card (stock and price can drift from the mirror). */
export async function liveCheckVariant(client: ShopifyReadOnlyClient, store: StoreConfig, variantGid: string): Promise<LiveVariant | null> {
  const data: any = await client.query(LIVE_VARIANT_QUERY, { id: variantGid });
  const v = data?.productVariant;
  if (!v) return null;
  const qty = typeof v.inventoryQuantity === "number" ? v.inventoryQuantity : null;
  return {
    available: Boolean(v.availableForSale),
    priceUsd: Number(v.price),
    compareAtUsd: v.compareAtPrice && Number(v.compareAtPrice) > Number(v.price) ? Number(v.compareAtPrice) : null,
    lowStock: qty !== null && qty > 0 && qty <= store.lowStockMax,
    sellable: Boolean(v.availableForSale) && v.product?.status === "ACTIVE" && Boolean(v.product?.onlineStoreUrl),
  };
}

const WEB_ORDER_BY_TEXT_QUERY = `query WebOrderByText($q: String!) {
  orders(first: 5, query: $q, sortKey: CREATED_AT, reverse: true) { nodes { name note } }
}`;

/** The Cashea order id written by the checkout app in the order note ("cashea_order_id: 255963589, …"). */
export function noteHasCasheaId(note: string | null | undefined, casheaId: string): boolean {
  if (!note) return false;
  return new RegExp(`cashea_(?:store_)?order_id:\\s*${casheaId}(?!\\d)`, "i").test(note);
}

/**
 * Web order paid with Cashea, found by the Cashea number (conv 1251, 6-dic): Odoo's web orders never carry
 * csh_order_id (0 of 2.266 SCU since 1-nov); the number only lives in the Shopify order note. Read only.
 * Returns the order name (SCU…/SCA…), which is Odoo's client_order_ref.
 */
export async function webOrderNameByCasheaId(client: ShopifyReadOnlyClient, casheaId: string): Promise<string | null> {
  const id = casheaId.replace(/\D/g, "");
  if (id.length < 8 || id.length > 10) return null;
  const data: any = await client.query(WEB_ORDER_BY_TEXT_QUERY, { q: id });
  const hit = (data?.orders?.nodes ?? []).find((n: any) => noteHasCasheaId(n?.note, id));
  return hit?.name ? String(hit.name).replace(/^#/, "") : null;
}

// ── links and images ───────────────────────────────────────────────────────

export interface CartItem {
  legacyId: number;
  qty: number;
}

function utm(conversationId: string): string {
  return `utm_source=kenex&utm_medium=chat&utm_content=${encodeURIComponent(conversationId)}`;
}

/** Pre-filled cart: https://cubitt.com.ve/cart/{variant_legacy_id}:{qty}[,…]?utm_… (to validate with the custom checkouts, PLAN §6.1). */
export function cartLink(store: StoreConfig, items: CartItem[], conversationId: string): string {
  if (!items.length) throw new Error("cartLink: no items");
  const parts = items.map((i) => {
    if (!Number.isInteger(i.legacyId) || i.legacyId <= 0) throw new Error("cartLink: bad variant id");
    const qty = Math.min(Math.max(1, Math.trunc(i.qty)), 10);
    return `${i.legacyId}:${qty}`;
  });
  // storefront=true lands on the store's CART page (verified 5-dic-2026 on both VE stores with Playwright), where the
  // customer chooses "Pago en bolívares" (own checkout) or "Pago en divisas" (Shopify checkout). Without it the
  // permalink jumps straight to the Shopify checkout and skips the bolívares option.
  return `${store.publicUrl}/cart/${parts.join(",")}?storefront=true&${utm(conversationId)}`;
}

/**
 * Bolívares checkout straight away (débito inmediato / tarjeta nacional): empties whatever the browser had in the
 * cart, adds these items and lands on the store's own Bs checkout page (/pages/checkout, run by checkout-app).
 * Verified 6-dic-2026 with Playwright on both VE stores, several items and quantities (cart.js matched, total right).
 */
export function bsCheckoutLink(store: StoreConfig, items: CartItem[], conversationId: string): string {
  if (!items.length) throw new Error("bsCheckoutLink: no items");
  const add = items.map((i, n) => {
    if (!Number.isInteger(i.legacyId) || i.legacyId <= 0) throw new Error("bsCheckoutLink: bad variant id");
    const qty = Math.min(Math.max(1, Math.trunc(i.qty)), 10);
    return `items[${n}][id]=${i.legacyId}&items[${n}][quantity]=${qty}`;
  }).join("&");
  const inner = `/cart/add?${add}&return_to=${encodeURIComponent("/pages/checkout")}`;
  return `${store.publicUrl}/cart/clear?return_to=${encodeURIComponent(inner)}&${utm(conversationId)}`;
}

/** Customer data that pre-fills the Shopify (divisas) checkout. */
export interface CheckoutPrefill {
  email?: string;
  first_name?: string;
  last_name?: string;
  address1?: string;
  address2?: string;
  city?: string;
  province?: string; // state name ("Miranda", "Distrito Capital"); Shopify maps it to its zone code
  zip?: string;
  phone?: string;
}

/**
 * Divisas checkout (Shopify) with the customer's data already filled in: the permalink without storefront=true goes
 * straight to the checkout and accepts checkout[email] and checkout[shipping_address][…] (verified 6-dic-2026 on both
 * VE stores: email, names, address, city, state → zone, zip and phone arrive filled).
 */
export function usdCheckoutLink(store: StoreConfig, items: CartItem[], conversationId: string, c: CheckoutPrefill): string {
  if (!items.length) throw new Error("usdCheckoutLink: no items");
  const parts = items.map((i) => {
    if (!Number.isInteger(i.legacyId) || i.legacyId <= 0) throw new Error("usdCheckoutLink: bad variant id");
    return `${i.legacyId}:${Math.min(Math.max(1, Math.trunc(i.qty)), 10)}`;
  });
  const q = new URLSearchParams();
  const clean = (v?: string) => (v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 120);
  if (clean(c.email)) q.set("checkout[email]", clean(c.email));
  const addr: Array<[keyof CheckoutPrefill, string]> = [["first_name", "first_name"], ["last_name", "last_name"], ["address1", "address1"], ["address2", "address2"], ["city", "city"], ["province", "province"], ["zip", "zip"], ["phone", "phone"]];
  for (const [k, f] of addr) if (clean(c[k])) q.set(`checkout[shipping_address][${f}]`, clean(c[k]));
  if ([...q.keys()].some((k) => k.startsWith("checkout[shipping_address]"))) q.set("checkout[shipping_address][country]", "VE");
  const qs = q.toString();
  return `${store.publicUrl}/cart/${parts.join(",")}?${qs ? `${qs}&` : ""}${utm(conversationId)}`;
}

/** Fallback when the cart link is not validated: product page with the variant selected. */
export function productLink(store: StoreConfig, handle: string, conversationId: string, legacyVariantId?: number): string {
  const v = legacyVariantId ? `variant=${legacyVariantId}&` : "";
  return `${store.publicUrl}/products/${encodeURIComponent(handle)}?${v}${utm(conversationId)}`;
}

/** CDN URL forced to progressive JPEG (WhatsApp rejects WEBP). PNG sources ignore `format`: flag them for flattening. */
export function jpegImageUrl(url: string | null, width = 1000): { url: string; needsFlatten: boolean } | null {
  if (!url) return null;
  const u = new URL(url);
  u.searchParams.set("width", String(width));
  u.searchParams.set("format", "pjpg");
  return { url: u.toString(), needsFlatten: /\.png$/i.test(u.pathname) };
}
