// Catalog mirror <-> CatalogItem. catalog-sync writes rows; the agent loads them (per brand, cached in the
// warm isolate) and ranks in memory with the same searchCatalog used in tests.
import type { Brand, CatalogItem, CatalogVariant } from "./catalog.ts";
import { TtlCache } from "./cache.ts";
import { serviceClient } from "./supa.ts";

export function itemToRow(item: CatalogItem) {
  return {
    product_gid: item.productGid,
    handle: item.handle,
    title: item.title,
    product_type: item.productType,
    vendor: item.vendor,
    tags: item.tags,
    status: item.status,
    url: item.url,
    description_text: (item.detail || item.specs.bullets.join("\n")).slice(0, 9000), // = DETAIL_MAX in shopify.ts
    specs: { ...item.specs, line: item.line, gender: item.gender, model_norm: item.modelNorm, brand: item.brand },
    family_code: item.familyCode,
    image_url: item.imageUrl,
    search_text: item.searchText,
    variants: item.variants.map((v) => ({
      variant_gid: v.variantGid,
      legacy_id: v.legacyId,
      sku: v.sku,
      title: v.title,
      options: { color_original: v.colorOriginal },
      color_es: v.colorEs,
      price_usd: v.priceUsd,
      compare_at_usd: v.compareAtUsd,
      available: v.available,
      low_stock: v.lowStock,
      image_url: v.imageUrl,
    })),
  };
}

export function rowToItem(r: any, brand: Brand): CatalogItem {
  const specs = r.specs ?? {};
  return {
    productGid: r.product_gid,
    brand,
    handle: r.handle,
    title: r.title,
    productType: r.product_type,
    vendor: r.vendor,
    line: specs.line ?? null,
    tags: r.tags ?? [],
    status: r.status,
    url: r.url,
    gender: specs.gender ?? null,
    familyCode: r.family_code,
    modelNorm: specs.model_norm ?? null,
    specs: {
      water: specs.water ?? { meters: null, basic: false, ip: null, swim: "unknown" },
      caseMm: specs.caseMm ?? null,
      solar: !!specs.solar,
      bluetooth: !!specs.bluetooth,
      gps: !!specs.gps,
      bullets: specs.bullets ?? [],
    },
    imageUrl: r.image_url,
    searchText: r.search_text ?? "",
    detail: r.description_text ?? "",
    variants: ((r.catalog_variants ?? []) as any[])
      .sort((a, b) => Number(a.legacy_id) - Number(b.legacy_id))
      .map((v): CatalogVariant => ({
        variantGid: v.variant_gid,
        legacyId: Number(v.legacy_id),
        sku: v.sku,
        title: v.title,
        colorOriginal: v.options?.color_original ?? null,
        colorEs: v.color_es,
        priceUsd: Number(v.price_usd),
        compareAtUsd: v.compare_at_usd === null ? null : Number(v.compare_at_usd),
        available: v.available,
        lowStock: v.low_stock,
        imageUrl: v.image_url,
      })),
  };
}

const cache = new TtlCache<CatalogItem[]>(10);

/** Active products of a store (all pages), cached 5 minutes per isolate. */
export function loadCatalog(country: string, brand: Brand): Promise<CatalogItem[]> {
  return cache.getOrLoad(`${country}:${brand}`, 300_000, async () => {
    const db = serviceClient();
    const { data: conn, error: e1 } = await db.from("commerce_connections").select("id")
      .eq("country", country).eq("brand", brand).eq("kind", "shopify").limit(1).maybeSingle();
    if (e1 || !conn) throw new Error(`no shopify connection for ${country}/${brand}`);
    const out: CatalogItem[] = [];
    for (let from = 0; ; from += 500) {
      const { data, error } = await db.from("catalog_products")
        .select("product_gid,handle,title,product_type,vendor,tags,status,url,description_text,specs,family_code,image_url,search_text,catalog_variants(variant_gid,legacy_id,sku,title,options,color_es,price_usd,compare_at_usd,available,low_stock,image_url)")
        .eq("connection_id", conn.id).eq("status", "ACTIVE").order("product_gid").range(from, from + 499);
      if (error) throw new Error(`catalog load: ${error.message}`);
      out.push(...(data ?? []).map((r) => rowToItem(r, brand)));
      if (!data || data.length < 500) break;
    }
    return out;
  });
}
