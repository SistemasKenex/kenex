// Phase-B ports backed by Postgres (Supabase): catalog mirror, kb_search RPC + kb_assets, fx from context.
import type { Brand, CatalogFilters, CatalogItem } from "../catalog.ts";
import { familySiblings, findBySku, searchCatalog } from "../catalog.ts";
import { loadCatalog } from "../catalog_db.ts";
import { type LiveVariant, liveCheckVariant, ShopifyReadOnlyClient, shopifyCredentialsFromEnv, STORES, type StoreConfig, webOrderNameByCasheaId } from "../shopify.ts";
import { serviceClient } from "../supa.ts";
import type { CartPort, CartView, CasheaMirrorInfo, CasheaPort, CatalogPort, FxPort, KbHit, KbPort, Vertical, WebOrdersPort } from "./types.ts";
import { cancellationOf, type CasheaOrderRow, type CasheaOrderStatus, casheaConfigured, casheaOrderStatus, statusFromRow } from "../cashea.ts";
import { cartChange, cartView } from "../cart.ts";

/**
 * Rate for the Bs reference (Gabriel: Bs = USD × official BCV rate; docs/FX.md).
 * motor_context.fx = motor_fx_rate(country) = current_fx_rate (highest valid_on <= today in the country's zone),
 * or `next` when settings.fx_use_next_when_published is true. A stale rate (more than 4 days old, the FX
 * team's "desactualizada" threshold) gives no Bs amount: the agent quotes USD only.
 */
export const FX_MAX_DAYS_OLD = 4;
export function usableRate(fx: any): { rate: number; valid_on: string; source: string } | null {
  if (!fx?.rate || !fx?.valid_on) return null;
  if (Number(fx.days_old ?? 0) > FX_MAX_DAYS_OLD) return null;
  return { rate: Number(fx.rate), valid_on: String(fx.valid_on).slice(0, 10), source: fx.source ?? "bcv" };
}

const shopifyClients = new Map<string, ShopifyReadOnlyClient>();
export function shopifyFor(store: StoreConfig): ShopifyReadOnlyClient | null {
  if (!shopifyClients.has(store.envPrefix)) {
    try {
      shopifyClients.set(store.envPrefix, new ShopifyReadOnlyClient(shopifyCredentialsFromEnv(store.envPrefix)));
    } catch {
      return null;
    }
  }
  return shopifyClients.get(store.envPrefix)!;
}

/**
 * Cashea order by number: the local copy (cashea_orders, every 5 min, either brand), then the API's newest 200 orders
 * of each brand for what was not copied yet. Read only.
 */
export class DbCasheaPort implements CasheaPort {
  constructor(private country: string, private brand: Brand) {}
  async channel(orderId: string): Promise<string | null> {
    const id = String(orderId).replace(/\D/g, "");
    if (id.length < 8 || id.length > 10) return null;
    const { data } = await serviceClient().from("cashea_orders").select("channel").eq("order_id", Number(id)).limit(1).maybeSingle();
    return (data?.channel as string | undefined) ?? null;
  }
  async info(orderId: string): Promise<CasheaMirrorInfo | null> {
    const id = String(orderId).replace(/\D/g, "");
    if (id.length < 8 || id.length > 10) return null;
    const { data } = await serviceClient().from("cashea_orders")
      .select("channel,created_at,delivery_type,status,delivery_status,synced_at,cancelled_by,cancellation_reason,cancelled_at,cancellation_origin")
      .eq("order_id", Number(id)).limit(1).maybeSingle();
    if (!data) return null;
    return {
      channel: data.channel ?? null,
      createdAt: String(data.created_at),
      deliveryType: data.delivery_type ?? null,
      status: data.status ?? null,
      deliveryStatus: data.delivery_status ?? null,
      syncedAt: data.synced_at ?? null,
      cancellation: data.status === "CANCELLED" ? cancellationOf(data as CasheaOrderRow) : null,
    };
  }
  async find(orderId: string): Promise<CasheaOrderStatus> {
    const id = String(orderId).replace(/\D/g, "");
    if (id.length < 8 || id.length > 10) return { found: false, scanned: 0 };
    try {
      const { data } = await serviceClient().from("cashea_orders").select("*").eq("order_id", Number(id)).limit(1).maybeSingle();
      if (data) return statusFromRow(data as CasheaOrderRow);
    } catch (e) {
      console.warn("cashea_orders no disponible:", (e as Error).message);
    }
    const brands: Brand[] = this.brand === "cubitt" ? ["cubitt", "casio"] : ["casio", "cubitt"];
    let scanned = 0;
    let lastError: CasheaOrderStatus["error"];
    for (const b of brands) {
      if (!casheaConfigured(this.country, b)) continue;
      const r = await casheaOrderStatus(id, this.country, b, { maxPages: 2, budgetMs: 4000 });
      if (r.found) return { ...r, scanned: scanned + r.scanned };
      scanned += r.scanned;
      lastError = r.error ?? lastError;
    }
    return { found: false, scanned, ...(scanned ? {} : lastError ? { error: lastError } : { error: "not_configured" as const }) };
  }
}

/** Web orders of the country's stores (the conversation's brand first: a customer may ask about the other brand). */
export class ShopifyWebOrdersPort implements WebOrdersPort {
  constructor(private country: string, private brand: Brand) {}
  async nameByCasheaId(casheaId: string): Promise<string | null> {
    const stores = Object.values(STORES)
      .filter((s) => s.country === this.country)
      .sort((a, b) => Number(b.brand === this.brand) - Number(a.brand === this.brand));
    for (const store of stores) {
      const c = shopifyFor(store);
      if (!c) continue;
      try {
        const name = await webOrderNameByCasheaId(c, casheaId);
        if (name) return name;
      } catch (e) {
        console.warn(`pedido web por Cashea no disponible (${store.envPrefix}):`, (e as Error).message);
      }
    }
    return null;
  }
}

export class DbCatalogPort implements CatalogPort {
  readonly store: StoreConfig;
  constructor(private country: string, private brand: Brand) {
    const s = STORES[`${country}:${brand}`];
    if (!s) throw new Error(`no store config for ${country}:${brand}`);
    this.store = s;
  }
  private items() {
    return loadCatalog(this.country, this.brand);
  }
  async search(filters: CatalogFilters): Promise<CatalogItem[]> {
    return searchCatalog(await this.items(), filters);
  }
  async product(productId: string): Promise<CatalogItem | null> {
    return (await this.items()).find((i) => i.productGid === productId) ?? null;
  }
  async siblings(productId: string): Promise<CatalogItem[]> {
    const items = await this.items();
    const item = items.find((i) => i.productGid === productId);
    return item ? familySiblings(items, item) : [];
  }
  async bySku(sku: string) {
    return findBySku(await this.items(), sku);
  }
  async liveCheck(variantGid: string): Promise<LiveVariant | null> {
    const c = shopifyFor(this.store);
    if (!c) return null;
    return await liveCheckVariant(c, this.store, variantGid);
  }
}

export class DbKbPort implements KbPort {
  async search(query: string, opts: { country: string; brand: Brand; vertical?: Vertical | null; limit?: number }): Promise<KbHit[]> {
    const db = serviceClient();
    // No vertical filter: the model's vertical guess must not hide the right section.
    const { data, error } = await db.rpc("kb_search", { p_country: opts.country, p_brand: opts.brand, p_query: query, p_vertical: null, p_limit: opts.limit ?? 4 });
    if (error) throw new Error(`kb_search: ${error.message}`);
    const rows = (data ?? []) as any[];
    if (!rows.length) return [];
    const { data: assets } = await db.from("kb_assets").select("id,kind,title,section_id").in("section_id", rows.map((r) => r.id));
    return rows.map((r) => ({
      id: r.id,
      documentTitle: r.document_title,
      heading: r.audience === "interno" ? `${r.heading} (INTERNO: no citar al cliente)` : r.heading,
      body: r.body_md,
      assets: (assets ?? []).filter((a: any) => a.section_id === r.id).map((a: any) => ({ id: a.id, kind: a.kind, title: a.title ?? "Recurso" })),
    }));
  }
}

export class CtxFxPort implements FxPort {
  constructor(private fx: { rate: number; valid_on: string; source: string } | null) {}
  rate() {
    return Promise.resolve(this.fx ? { rate: Number(this.fx.rate), validOn: this.fx.valid_on, source: this.fx.source } : null);
  }
}

/** Signed URL for a KB asset (bucket kb-assets is private). */
export async function kbAssetUrl(assetId: string): Promise<{ url: string; caption: string | null; kind: string; title: string | null } | null> {
  const db = serviceClient();
  const { data: a } = await db.from("kb_assets").select("storage_path,send_caption,kind,title").eq("id", assetId).maybeSingle();
  if (!a) return null;
  const { data: s } = await db.storage.from("kb-assets").createSignedUrl(a.storage_path, 7 * 24 * 3600);
  return s?.signedUrl ? { url: s.signedUrl, caption: a.send_caption, kind: a.kind, title: a.title } : null;
}

/** Conversation cart (conversation_cart_items, 0108) for the agent's cart tools. */
export class DbCartPort implements CartPort {
  constructor(private conversationId: string, private country: string, private brand: Brand) {}
  view(live: boolean): Promise<CartView> {
    return cartView(this.conversationId, this.country, this.brand, { live });
  }
  async change(variantGid: string, qty: number, mode: "add" | "set") {
    const r = await cartChange(this.conversationId, variantGid, qty, mode, "ai");
    return r.error ? { ok: false, error: r.error } : { ok: true, view: await this.view(false) };
  }
}
