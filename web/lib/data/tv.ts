'use client';
// Public read-only TV feeds (0571): no login required, backed by SECURITY DEFINER RPCs
// that return only operational screen data without sensitive customer PII.
import { supabase } from '../supabase/client';
import type { WarehouseChange, WarehouseStatus } from './warehouse';
import type { OrderStage, OrderStageCount } from './orders';
import type { PrintItem } from './print_jobs';

export interface TvWarehouseRequest {
  id: string;
  number: number;
  country: string;
  brand: string | null;
  source: 'manual' | 'odoo';
  direction: 'to_almacen' | 'to_ventas';
  kind: string;
  status: WarehouseStatus;
  title: string;
  detail: string | null;
  order_ref: string | null;
  odoo_author: string | null;
  creator_name: string | null;
  changes: WarehouseChange[];
  created_at: string;
  updated_at: string;
}

export interface TvLocalPickup {
  id: string;
  number: number;
  brand: string | null;
  order_ref: string;
  odoo_name: string | null;
  client_ref: string | null;
  pickup_by_name: string;
  notes: string | null;
  status: string;
  created_at: string;
}

export interface TvPrintJob {
  odoo_id: number;
  brand: string | null;
  order_name: string | null;
  client_ref: string | null;
  ordered_at: string | null;
  items: PrintItem[];
  note: string | null;
  stage: string | null;
  wms_state: string | null;
  dispatch_name: string | null;
}

export interface TvAlmacenCounts {
  to_almacen_pending: number;
  to_almacen_verified: number;
  to_almacen_executed_today: number;
  to_ventas_pending: number;
  to_ventas_verified: number;
  local_pending: number;
  local_pending_odoo: number;
  print_pending: number;
}

export interface TvPendingDispatchOrder {
  key: string;
  order_ref: string;
  brand: string | null;
  stage: 'preparing' | 'confirmed';
  stage_since: string;
  agency: string | null;
  urgent: boolean;
}

export interface TvPendingDispatch {
  total: number;
  preparing: number;
  confirmed: number;
  office_pickup?: number;
  yucas_almacen?: number;
  orders: TvPendingDispatchOrder[];
  /** 0614: whole stage, oldest first (up to 500), including orders past 72 h. */
  preparing_all?: number;
  confirmed_all?: number;
  preparing_orders?: TvPendingDispatchOrder[];
  confirmed_orders?: TvPendingDispatchOrder[];
}

export interface TvAlmacenFeed {
  generated_at: string;
  country: string;
  brand: string | null;
  counts: TvAlmacenCounts;
  requests: TvWarehouseRequest[];
  to_ventas: TvWarehouseRequest[];
  local_pickups: TvLocalPickup[];
  print_jobs: TvPrintJob[];
  pending_dispatch?: TvPendingDispatch;
}

export interface TvOrderRow {
  key: string;
  brand: string | null;
  channel: string;
  odoo_name: string | null;
  client_ref: string | null;
  cashea_order_id: number | null;
  customer_name: string | null;
  amount: number | null;
  currency: string | null;
  ordered_at: string | null;
  stage: OrderStage;
  stage_since: string;
  dispatch_name: string | null;
  tracking_status: string | null;
  shipped: boolean;
  agency: string | null;
  urgent: boolean;
  stock_blocked: boolean;
  stock_avail: string | null;
  conversation_number: number | null;
  assignee_name: string | null;
}

export interface TvPedidosFeed {
  generated_at: string;
  country: string;
  brand: string | null;
  stage: string;
  meta: {
    synced_at?: string | null;
    last_error?: string | null;
    sync_runs?: number | null;
    cashea_synced_at?: string | null;
    stock_synced_at?: string | null;
  };
  summary: OrderStageCount[];
  orders: TvOrderRow[];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 0571 RPCs newer than database.types.ts
const rpc = (fn: string, args: Record<string, unknown>) => (supabase() as any).rpc(fn, args);

export async function fetchTvAlmacen(country = 'VE', brand: string | null = null): Promise<TvAlmacenFeed> {
  const { data, error } = await rpc('tv_almacen_feed', { p_country: country, p_brand: brand });
  if (error) throw error;
  return data as TvAlmacenFeed;
}

export async function fetchTvPedidos(
  country = 'VE',
  brand: string | null = null,
  stage: string | null = null,
  limit = 160,
): Promise<TvPedidosFeed> {
  const { data, error } = await rpc('tv_pedidos_feed', {
    p_country: country,
    p_brand: brand,
    p_stage: stage === 'pending' ? null : stage,
    p_limit: limit,
  });
  if (error) throw error;
  const raw = data as TvPedidosFeed;
  return {
    ...raw,
    summary: (raw.summary ?? []).map((r) => ({
      ...r,
      n: Number(r.n),
      over_48h: Number(r.over_48h ?? 0),
      last_24h: Number(r.last_24h ?? 0),
    })),
  };
}
