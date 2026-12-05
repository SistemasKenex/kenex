// Phase-A port implementations without a database: catalog held in memory (loaded from Shopify or a fixture)
// and KB sections held in memory (loaded from kb/*.md by a dev script). Phase B swaps them for Postgres RPCs
// (catalog_search / kb_search) behind the same interfaces.

import { type CatalogFilters, type CatalogItem, familySiblings, searchCatalog } from "../catalog.ts";
import { type LiveVariant, liveCheckVariant, type ShopifyReadOnlyClient, type StoreConfig } from "../shopify.ts";
import { foldForSearch } from "../text.ts";
import type { CatalogPort, FxPort, KbHit, KbPort, Vertical } from "./types.ts";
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
