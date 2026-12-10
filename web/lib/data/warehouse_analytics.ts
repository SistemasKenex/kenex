'use client';
// Analítica Almacén (0535, Gabriel 10-dic-2026): dashboard ejecutivo de logística (sección ONLINE)
// basado en los 3 controles CEDIS: Meta ≤ 2 días, OTIF/Fill Rate/Quiebres y Despachos por agencia/canal.
import { supabase } from '../supabase/client';

export interface WarehouseAnalytics {
  days: number;
  section: string;
  generated_at: string;
  kpis: {
    dispatched: number;
    entered: number;
    in_meta_2d: number;
    out_meta_2d: number;
    meta_2d_pct: number | null;
    avg_dispatch_days: number | null;
    median_dispatch_days: number | null;
    otif_pct: number | null;
    fill_rate_pct: number;
    stockout_pct: number;
    stockout_products: number;
    stockout_units: number;
    stock_req_units: number;
    stock_at: string | null;
    backlog_open: number;
    backlog_24h: number;
    backlog_over_48h: number;
    yucas_open: number;
    returned: number;
    cancelled: number;
    error_rate_pct: number;
    units_dispatched: number;
    disp_with_lines: number;
    local_pickups_total: number;
    local_pickups_delivered: number;
    local_pickups_pending: number;
    local_pickups_pending_odoo: number;
    wh_requests_total: number;
    wh_requests_executed: number;
    wh_requests_open: number;
  };
  duration_buckets: { label: string; count: number; pct: number; ok: boolean }[];
  by_agency: { agency: string; count: number; pct: number; avg_days: number | null; in_2d_pct: number | null }[];
  by_channel: { channel: string; dispatched: number; pct: number; avg_days: number | null; in_2d_pct: number | null; pending: number; yucas: number }[];
  by_brand: { brand: string; dispatched: number; avg_days: number | null; in_2d_pct: number | null; pending: number; yucas: number }[];
  daily: { day: string; entered: number; dispatched: number; in_2d_pct: number | null }[];
  backlog_aging: { label: string; tone: 'ok' | 'info' | 'warn' | 'red'; count: number }[];
  top_stockouts: { p: string; qty: number; on_hand: number; deficit: number; total: number | null; orders: number }[];
}

export async function fetchWarehouseAnalytics(country: string, days: number, brand: string | null): Promise<WarehouseAnalytics> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- RPC added in 0535
  const { data, error } = await (supabase() as any).rpc('warehouse_analytics', {
    p_country: country,
    p_days: days,
    p_brand: brand,
  });
  if (error) throw error;
  return data as WarehouseAnalytics;
}
