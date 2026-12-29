'use client';
// Cola de pedidos (0473): online orders of Odoo, Cashea and Shopify in one queue. The list comes from the local copy
// (public.orders_queue, refreshed every minute by the guardian); the detail is read live from the three platforms by
// the Edge Function commerce-lookup (action order_detail). Every staff role of the country sees the whole queue.
import { supabase } from '../supabase/client';
import type { DayRange } from '../period';

export type OrderStage = 'missing' | 'draft' | 'confirmed' | 'preparing' | 'shipped' | 'delivered' | 'returned' | 'cancelled';
/** 0606 (PEN-15880): a quotation Odoo cannot serve comes with what is short in stock_avail («Falta CT-COF9A») */
export const isDraftYuca = (r: { stage: OrderStage; stock_blocked: boolean; stock_avail: string | null }) =>
  r.stage === 'draft' && !r.stock_blocked && !!r.stock_avail?.startsWith('Falta ');

export type OrderStageFilter = 'pending' | 'yucas_draft' | 'yucas' | 'office_pickup' | 'yucas_almacen' | 'stale' | 'shipped_today' | 'notified' | 'all' | OrderStage;

export interface OrderQueueRow {
  key: string;
  brand: string | null;
  channel: string;
  source: string | null;
  odoo_id: number | null;
  odoo_name: string | null;
  client_ref: string | null;
  cashea_order_id: number | null;
  customer_name: string | null;
  customer_vat: string | null;
  phone: string | null;
  email: string | null;
  amount: number | null;
  currency: string | null;
  ordered_at: string | null;
  odoo_state: string | null;
  stage: OrderStage;
  stage_since: string;
  dispatch_name: string | null;
  tracking_status: string | null;
  shipped: boolean;
  paid: boolean | null;
  agency: string | null;
  tracking_code: string | null;
  urgent: boolean;
  delivery_address: string | null;
  label_at: string | null;
  followups: number;
  shop_financial_status: string | null;
  shop_gateways: string[] | null;
  conversation_id: string | null;
  conversation_number: number | null;
  conversation_status: string | null;
  assignee_name: string | null;
  synced_at: string;
  /** shipping notice with the MRW guide (0492–0494) */
  notice_status: 'pending' | 'sent' | 'delivered' | 'read' | 'failed' | 'skipped' | null;
  notice_at: string | null;
  notice_guide: string | null;
  notice_conversation_id: string | null;
  notice_replied: boolean | null;
  /** 0533: true when open Odoo delivery has products without reserved stock in (0114) ONLINE («Atascados») */
  stock_blocked: boolean;
  stock_avail: string | null;
  /** 0550: the search matched these products of the order («VIVA 2 · Rose Gold ×1, …»); null otherwise */
  match_products?: string | null;
  /** 0588: Cashea delivery_status (TO_DELIVER | DELIVERED) para destacar en Retiro en oficina los ya entregados en Cashea */
  cashea_delivery?: string | null;
}

export interface OrderStageCount {
  stage: OrderStage | 'yucas_draft' | 'yucas' | 'office_pickup' | 'yucas_almacen' | 'shipped_today' | 'stale';
  n: number;
  oldest: string | null;
  over_48h: number;
  last_24h: number;
  cashea_delivered?: number;
}

export interface OrderQueueFilters {
  stage: OrderStageFilter;
  brand: string | null;
  channel: string | null;
  q: string;
}

// The functions are newer than the generated database types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rpc = (fn: string, args: Record<string, unknown>) => (supabase() as any).rpc(fn, args);

/** First `limit` rows of the queue order (quick searches); the screen pages with fetchOrderQueuePage. */
export async function fetchOrderQueue(country: string, f: OrderQueueFilters, limit = 300): Promise<OrderQueueRow[]> {
  const { data, error } = await rpc('orders_queue', { ...queueArgs(country, f), p_limit: limit });
  if (error) throw error;
  return (data ?? []) as OrderQueueRow[];
}

export type OrderQueueSortKey = 'order' | 'customer' | 'channel' | 'stage' | 'dispatch' | 'amount' | 'lead';
export interface OrderQueueSort {
  key: OrderQueueSortKey;
  dir: 'asc' | 'desc';
}
export interface OrderQueuePage {
  rows: OrderQueueRow[];
  /** orders of the whole filter (every page) */
  total: number;
}

// the stage is the one asked for: a search stays in it unless the screen asks for 'all' (PEN-15802, lib/orderSearch)
const queueArgs = (country: string, f: OrderQueueFilters) => ({
  p_country: country,
  p_stage: f.stage === 'pending' ? null : f.stage,
  p_brand: f.brand,
  p_channel: f.channel,
  p_q: f.q.trim() || null,
});

/**
 * One page of the queue, sorted on the server (0583) so sorting and paging agree. `sort` null keeps the queue order
 * (urgent first, oldest first). `total` comes from the server; it is 0 when the page is past the end.
 */
export async function fetchOrderQueuePage(
  country: string,
  f: OrderQueueFilters,
  sort: OrderQueueSort | null,
  offset: number,
  limit: number,
): Promise<OrderQueuePage> {
  const { data, error } = await rpc('orders_queue_page', {
    ...queueArgs(country, f),
    p_sort: sort?.key ?? null,
    p_dir: sort?.dir ?? 'asc',
    p_offset: offset,
    p_limit: limit,
  });
  if (error) throw error;
  const rows = (data ?? []) as Array<OrderQueueRow & { total_count: number | string }>;
  return { rows, total: rows.length ? Number(rows[0].total_count) : 0 };
}

/** Every row of the current filter for the Excel export: pages of 1,000 of orders_queue_page, up to 20,000. */
export async function fetchOrderQueueAll(
  country: string,
  f: OrderQueueFilters,
  onProgress?: (n: number) => void,
  sort: OrderQueueSort | null = null,
): Promise<OrderQueueRow[]> {
  const out: OrderQueueRow[] = [];
  const page = 1000;
  for (let from = 0; from < 20000; from += page) {
    const { rows, total } = await fetchOrderQueuePage(country, f, sort, from, page);
    out.push(...rows);
    onProgress?.(out.length);
    if (rows.length < page || out.length >= total) break;
  }
  return out;
}

export async function fetchOrderSummary(country: string, brand: string | null, channel: string | null): Promise<OrderStageCount[]> {
  const { data, error } = await rpc('orders_queue_summary', { p_country: country, p_brand: brand, p_channel: channel });
  if (error) throw error;
  return ((data ?? []) as OrderStageCount[]).map((r) => ({
    ...r,
    n: Number(r.n),
    over_48h: Number(r.over_48h),
    last_24h: Number(r.last_24h ?? 0),
    cashea_delivered: Number(r.cashea_delivered ?? 0),
  }));
}

export interface OrderQueueMeta {
  synced_at: string | null;
  last_error: string | null;
  sync_runs?: number | null;
}
export async function fetchOrderQueueMeta(country: string): Promise<OrderQueueMeta | null> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase() as any).from('order_queue_meta').select('synced_at,last_error,sync_runs').eq('country', country).maybeSingle();
  if (error) throw error;
  return (data ?? null) as OrderQueueMeta | null;
}

// ---------- detail (live) ----------
export interface OdooDispatchDetail {
  name: string;
  date: string | null;
  left_at: string | null;
  agency: string | null;
  /** carrier printed on the label when it differs from `agency` (PEN-15630) */
  label_agency?: string | null;
  category: string | null;
  tracking_code: string | null;
  mrw_number: string | null;
  status: string | null;
  shipped: boolean;
  label_url: string | null;
  trip_type: string | null;
  followup_reason: string | null;
  urgent: boolean;
  paid: boolean;
  local: boolean;
  sender: string | null;
  customer: string | null;
  phone: string | null;
  vat: string | null;
  address: string | null;
  maps_url: string | null;
  note: string | null;
  packaging: string | null;
  priority: string | null;
  change: string | null;
}
export interface OrderDetail {
  /** The queue row; null when the order was looked up by number from the inbox and is not in the queue. */
  order: (OrderQueueRow & Record<string, unknown>) | null;
  odoo: {
    name: string;
    ref: string;
    state: string;
    date: string | null;
    customer: string | null;
    total: number;
    currency: string | null;
    invoice: { status: string; invoices: Array<{ number: string; date: string | null; payment: string }> };
    lines: Array<{ code: string | null; name: string; qty: number }>;
    dispatches: OdooDispatchDetail[];
    pickings: Array<{ picking: string; state: string; scheduledDate: string | null; doneDate: string | null }>;
    /** every Odoo field of the order with a value (Estado en WMS, Despacho WMS, entrega, facturación…) */
    fields?: Array<{ label: string; value: string }>;
  } | null;
  shopify: {
    name: string;
    store: string;
    created_at: string;
    financial_status: string | null;
    fulfillment_status: string | null;
    gateways: string[];
    total: { amount: number; currency: string } | null;
    shipping: string[];
    address: string | null;
    items: Array<{ name: string; sku: string | null; qty: number }>;
    note: Array<{ key: string; value: string }>;
  } | null;
  cashea: {
    order_id: number;
    brand: string;
    created_at: string;
    channel: string | null;
    store: string | null;
    status: string | null;
    delivery_status: string | null;
    delivery_type: string | null;
    amount: number | null;
    products: Array<{ name: string; qty: number }> | null;
    synced_at: string | null;
    cancelled: { by: string | null; reason: string | null; at: string | null } | null;
  } | null;
  errors: string[];
}

export interface OrderLookup {
  ref: string;
  conversationId: string;
  cashea?: string | null;
}

/** Detail of a queue order (by key) or of an order of the inbox card (by number, 8-dic). */
export async function fetchOrderDetail(by: string | OrderLookup): Promise<OrderDetail> {
  const body =
    typeof by === 'string' ? { action: 'order_detail', key: by } : { action: 'order_detail', ref: by.ref, conversation_id: by.conversationId, cashea: by.cashea ?? null };
  const { data, error } = await supabase().functions.invoke('commerce-lookup', { body });
  if (error) {
    const ctx = (error as { context?: unknown }).context;
    if (ctx instanceof Response) {
      const j = (await ctx.json().catch(() => null)) as { error?: string } | null;
      if (j?.error) throw new Error(j.error);
    }
    throw error;
  }
  return data as OrderDetail;
}

/** 0514: quantity per product of the orders in the current filter (same filters as the table). */
export interface OrderProducts {
  orders: number;
  with_lines: number;
  stock_at?: string | null;
  /** on_hand/free/forecast: almacén ONLINE; total: toda la empresa (Odoo, cada 10 min) */
  items: { p: string; name?: string | null; q: number; n: number; on_hand?: number | null; free?: number | null; forecast?: number | null; total?: number | null }[];
}
export async function fetchOrderProducts(country: string, f: OrderQueueFilters): Promise<OrderProducts> {
  const { data, error } = await rpc('orders_products', queueArgs(country, f));
  if (error) throw error;
  return (data ?? { orders: 0, with_lines: 0, items: [] }) as OrderProducts;
}

/** 0519: products of the pending orders against Odoo stock (deficit: not enough in the whole company; near; restock:
 *  enough in the company but not in ONLINE). */
export interface StockAlerts {
  stock_at: string | null;
  deficit: number;
  near: number;
  restock: number;
  items: { p: string; name?: string; q: number; n: number; on_hand: number | null; total: number | null; left: number | null; level: 'deficit' | 'near' | 'restock' }[];
}
/** «Más vendidos» (0545, PEN-15659): top 10 by units sold in the last `days`, with how long the ONLINE stock lasts. */
export interface TopProducts {
  days: number;
  stock_at: string | null;
  orders: number;
  orders_with_lines: number;
  items: { p: string; name: string; image: string | null; q: number; n: number; per_day: number; on_hand: number | null; total: number | null; days_left: number | null }[];
}
export async function fetchTopProducts(country: string, days: number, brand: string | null): Promise<TopProducts> {
  const { data, error } = await rpc('orders_top_products', { p_country: country, p_days: days, p_brand: brand });
  if (error) throw error;
  return data as TopProducts;
}
/** Sales of a period per channel (Odoo origin: Cashea, Shopify…) and brand, in US$ (0584, PEN-15791; any days since 0589;
 * how many already went to preparation since 0590, PEN-15813). */
export interface SalesByChannel {
  /** the days asked for, YYYY-MM-DD, and the instants they span (midnight to midnight in the country's timezone) */
  from: string;
  to: string;
  since: string;
  until: string;
  rate_missing: number;
  /** `sent`: orders of `n` that Ventas already passed to the warehouse (in the WMS, ready, shipped or delivered) */
  rows: Array<{ family: string; brand: string | null; n: number; sent: number; usd: number }>;
}
/** Orders that came in from `range.from` to `range.to` (whole days in the country's timezone), per channel and brand. */
export async function fetchSalesByChannel(country: string, range: DayRange, brand: string | null): Promise<SalesByChannel> {
  const { data, error } = await rpc('orders_sales_by_channel', { p_country: country, p_from: range.from, p_to: range.to, p_brand: brand });
  if (error) throw error;
  const d = data as SalesByChannel;
  return { ...d, rows: d.rows.map((r) => ({ ...r, n: Number(r.n), sent: Number(r.sent), usd: Number(r.usd) })) };
}
export async function fetchStockAlerts(country: string, brand: string | null): Promise<StockAlerts> {
  const { data, error } = await rpc('orders_stock_alerts', { p_country: country, p_brand: brand });
  if (error) throw error;
  return data as StockAlerts;
}

export interface ProductOrderHit {
  key: string;
  odoo_id: number;
  odoo_name: string | null;
  client_ref: string | null;
  cashea_order_id: number | null;
  brand: string | null;
  channel: string;
  customer_name: string | null;
  stage: OrderStage;
  stage_since: string;
  stock_blocked: boolean;
  stock_avail: string | null;
  agency: string | null;
  dispatch_name: string | null;
  urgent: boolean;
  conversation_id: string | null;
  conversation_number: number | null;
  assignee_name: string | null;
  product_qty: number;
}

export async function fetchOrdersByProduct(
  country: string,
  product: string,
  opts: { stage?: OrderStageFilter; brand?: string | null; channel?: string | null } = {},
): Promise<ProductOrderHit[]> {
  const { data, error } = await rpc('orders_by_product', {
    p_country: country,
    p_product: product,
    p_stage: !opts.stage || opts.stage === 'pending' ? null : opts.stage,
    p_brand: opts.brand ?? null,
    p_channel: opts.channel ?? null,
  });
  if (error) throw error;
  return ((data ?? []) as ProductOrderHit[]).map((r) => ({ ...r, product_qty: Number(r.product_qty ?? 0) }));
}

/** 0571 (PEN-15712): a Cashea order of «Falta en Odoo» taken out by hand — cancelled, or already in Odoo under another
 *  number. The server checks the permission (pedidos.resolve), the brand and that the Odoo order exists. */
export type MissingResolution = 'cancelled' | 'linked';
export interface ResolvedMissing {
  cashea_order_id: number;
  action: MissingResolution;
  odoo_id: number | null;
  odoo_name: string | null;
  brand: string | null;
  amount: number | null;
  ordered_at: string | null;
  resolved_at: string;
  resolved_by_name: string | null;
  can_reopen: boolean;
}
export async function resolveMissingOrder(country: string, casheaOrderId: number, action: MissingResolution, odooRef?: string): Promise<{ action: MissingResolution; odoo_name: string | null }> {
  const { data, error } = await rpc('orders_missing_resolve', { p_country: country, p_cashea_order_id: casheaOrderId, p_action: action, p_odoo_ref: odooRef ?? null });
  if (error) throw error;
  return data;
}
/** Back to the queue; false when Cashea already closed it (it does not come back). */
export async function reopenMissingOrder(country: string, casheaOrderId: number): Promise<boolean> {
  const { data, error } = await rpc('orders_missing_reopen', { p_country: country, p_cashea_order_id: casheaOrderId });
  if (error) throw error;
  return !!data;
}
export async function fetchResolvedMissing(country: string, brand: string | null): Promise<ResolvedMissing[]> {
  const { data, error } = await rpc('orders_missing_resolved', { p_country: country, p_brand: brand });
  if (error) throw error;
  return (data ?? []) as ResolvedMissing[];
}
