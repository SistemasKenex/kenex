// 0521: Almacén → «Impresión». Orders with the IMPRESION service and what to print on each product (Shopify line-item
// properties: text, font, preview; Odoo-only orders: note, packaging instructions, line descriptions). Read every 10 min.
import { supabase } from '../supabase/client';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- new RPC, typed below
const rpc = (fn: string, args: Record<string, unknown>) => (supabase() as any).rpc(fn, args);

export interface PrintItem {
  product: string;
  sku: string | null;
  qty: number;
  attrs: { key: string; value: string }[];
  preview: string | null;
}
export interface PrintJob {
  odoo_id: number;
  brand: string | null;
  order_name: string | null;
  client_ref: string | null;
  ordered_at: string | null;
  items: PrintItem[];
  note: string | null;
  source: 'shopify' | 'odoo' | null;
  updated_at: string;
  stage: string | null;
  order_key: string | null;
  customer_name: string | null;
  wms_state: string | null;
  dispatch_name: string | null;
  tracking_code: string | null;
}

export async function fetchPrintJobs(country: string, pending: boolean): Promise<PrintJob[]> {
  const { data, error } = await rpc('print_jobs_list', { p_country: country, p_pending: pending });
  if (error) throw error;
  return (data ?? []) as PrintJob[];
}

export async function fetchPrintJobsCount(country: string): Promise<number> {
  return (await fetchPrintJobs(country, true)).length;
}
