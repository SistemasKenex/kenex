// Phase-A port implementations without a database: catalog held in memory (loaded from Shopify or a fixture)
// and KB sections held in memory (loaded from kb/*.md by a dev script). Phase B swaps them for Postgres RPCs
// (catalog_search / kb_search) behind the same interfaces.

import { type CatalogFilters, type CatalogItem, familySiblings, findBySku, searchCatalog } from "../catalog.ts";
import { bsCheckoutLink, cartLink, type LiveVariant, usdCheckoutLink, liveCheckVariant, type ShopifyReadOnlyClient, type StoreConfig } from "../shopify.ts";
import { foldForSearch } from "../text.ts";
import type { CartPort, CartView, CatalogPort, FxPort, KbHit, KbPort, Vertical } from "./types.ts";
import type { Brand } from "../catalog.ts";

export class MemoryCatalogPort implements CatalogPort {
  constructor(
    readonly store: StoreConfig,
    private items: CatalogItem[],
    private live?: { client: ShopifyReadOnlyClient } | null,
  ) {}

  search(filters: CatalogFilters): Promise<CatalogItem[]> {
    return Promise.resolve(searchCatalog(this.items, filters));
  }

  product(productId: string): Promise<CatalogItem | null> {
    return Promise.resolve(this.items.find((i) => i.productGid === productId) ?? null);
  }

  siblings(productId: string): Promise<CatalogItem[]> {
    const item = this.items.find((i) => i.productGid === productId);
    return Promise.resolve(item ? familySiblings(this.items, item) : []);
  }

  bySku(sku: string) {
    return Promise.resolve(findBySku(this.items, sku));
  }

  async liveCheck(variantGid: string): Promise<LiveVariant | null> {
    if (!this.live) return null;
    return await liveCheckVariant(this.live.client, this.store, variantGid);
  }
}

export interface KbSectionRow {
  id: string; // "<document slug>#<section key>"
  documentSlug: string;
  documentTitle: string;
  heading: string;
  body: string;
  country: string | null;
  brand: Brand | null;
  vertical: Vertical | null;
  audience: "cliente" | "interno";
  tags: string[];
  assets?: KbHit["assets"];
}

const STOP = new Set(
  "el la los las un una unos unas de del al a en y o que por para con sin mi mis su sus se me le lo es son como cual cuanto hay tiene tienen quiero puedo esta este esto".split(" "),
);

/** Keyword scorer: heading and tags weigh more than body (same idea as the Postgres FTS weights A/B/C). */
export class MemoryKbPort implements KbPort {
  constructor(private sections: KbSectionRow[]) {}

  search(query: string, opts: { country: string; brand: Brand; vertical?: Vertical | null; limit?: number }): Promise<KbHit[]> {
    const terms = foldForSearch(query).split(/[^a-z0-9ñ]+/).filter((t) => t.length > 2 && !STOP.has(t));
    if (!terms.length) return Promise.resolve([]);
    const scored = [];
    for (const s of this.sections) {
      if (s.country && s.country !== opts.country) continue;
      if (s.brand && s.brand !== opts.brand) continue;
      const head = foldForSearch(`${s.heading} ${s.tags.join(" ")}`);
      const body = foldForSearch(s.body);
      let score = 0;
      for (const t of terms) {
        const stem = t.length > 5 ? t.slice(0, -1) : t;
        if (head.includes(stem)) score += 3;
        if (body.includes(stem)) score += 1;
      }
      if (opts.vertical && s.vertical === opts.vertical) score += 0.5;
      if (score >= 2) scored.push({ s, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return Promise.resolve(
      scored.slice(0, opts.limit ?? 4).map(({ s }) => ({
        id: s.id,
        documentTitle: s.documentTitle,
        heading: s.audience === "interno" ? `${s.heading} (INTERNO: no citar al cliente)` : s.heading,
        body: s.body,
        assets: s.assets,
      })),
    );
  }
}

export class StaticFxPort implements FxPort {
  constructor(private value: { rate: number; validOn: string; source: string } | null) {}
  rate(): Promise<{ rate: number; validOn: string; source: string } | null> {
    return Promise.resolve(this.value);
  }
}

/** Cart held in memory (tests and dev scripts); resolves variants against the in-memory catalog. */
export class MemoryCartPort implements CartPort {
  lines = new Map<string, { item: CatalogItem; v: CatalogItem["variants"][number]; qty: number }>();
  constructor(private store: StoreConfig, private items: CatalogItem[], private conversationId: string) {}
  view(_live: boolean): Promise<CartView> {
    const items = [...this.lines.values()].map(({ item, v, qty }) => ({
      variant_gid: v.variantGid, legacy_id: v.legacyId, title: item.title, variant_title: v.colorEs ?? v.title, image_url: v.imageUrl ?? item.imageUrl,
      qty, price_usd: v.priceUsd, available: v.available,
    }));
    const ok = items.filter((i) => i.available);
    const subtotal = Math.round(ok.reduce((s, i) => s + i.price_usd * i.qty, 0) * 100) / 100;
    return Promise.resolve({
      items, subtotal_usd: subtotal, bs_label: null,
      checkout_url: ok.length ? cartLink(this.store, ok.map((i) => ({ legacyId: i.legacy_id, qty: i.qty })), this.conversationId) : null,
      bs_checkout_url: ok.length ? bsCheckoutLink(this.store, ok.map((i) => ({ legacyId: i.legacy_id, qty: i.qty })), this.conversationId) : null,
      usd_checkout: ok.length ? (c) => usdCheckoutLink(this.store, ok.map((i) => ({ legacyId: i.legacy_id, qty: i.qty })), this.conversationId, c) : null,
      unavailable: items.filter((i) => !i.available).map((i) => i.title),
      payment_note: "En el carrito eliges si pagas en bolívares (Pago Móvil, débito inmediato, tarjeta o Cashea) o en divisas.",
    });
  }
  change(variantGid: string, qty: number, mode: "add" | "set") {
    const found = this.items.flatMap((item) => item.variants.map((v) => ({ item, v }))).find((x) => x.v.variantGid === variantGid);
    if (!found) return Promise.resolve({ ok: false, error: "variant_not_found" });
    const cur = this.lines.get(variantGid)?.qty ?? 0;
    const n = Math.min(mode === "add" ? cur + Math.max(1, qty) : qty, 10);
    if (n <= 0) this.lines.delete(variantGid);
    else this.lines.set(variantGid, { ...found, qty: n });
    return Promise.resolve({ ok: true });
  }
}
