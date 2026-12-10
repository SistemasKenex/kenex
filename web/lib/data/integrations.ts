'use client';
// Configuración → Conexiones (0476): the channels (WhatsApp, Instagram, chat web) and the platforms (Odoo, Shopify,
// Cashea, BCV, IA) of a country with their state. The overview comes from public.integrations_overview (admins only);
// the live test of each connection from the Edge Function integrations-check. Read only; tokens never reach the browser.
import { supabase } from '../supabase/client';

// The function is newer than the generated database types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rpc = (fn: string, args: Record<string, unknown>) => (supabase() as any).rpc(fn, args);

export interface ChannelConn {
  id: string;
  kind: 'whatsapp' | 'instagram' | 'webchat';
  name: string;
  brand: string | null;
  status: string;
  external_id: string | null;
  waba_id: string | null;
  phone: string | null;
  token: boolean;
  inbox: { id: string; name: string; active: boolean; ai_mode: string } | null;
  stats: { in_24h: number; out_24h: number; ai_24h: number; failed_24h: number; last_in: string | null; last_out: string | null } | null;
  open: number;
  outbox: { pending: number; failed_24h: number; last_error: string | null } | null;
}
export interface CommerceConn {
  id: string;
  kind: 'odoo' | 'shopify';
  name: string;
  brand: string | null;
  status: string;
  base_url: string | null;
  store_url: string | null;
  version: string | null;
  read_only: boolean;
  last_sync_at: string | null;
  products: number;
  variants_available: number;
}
export interface IntegrationsOverview {
  channels: ChannelConn[];
  webhook: { last_at: string | null; n_24h: number; errors_24h: number; last_error: string | null; pending: number } | null;
  commerce: CommerceConn[];
  cashea: { brand: string; last_sync: string | null; orders_24h: number; orders_15d: number }[];
  orders_queue: { synced_at: string | null; last_error: string | null; rows: number } | null;
  product_stock?: {
    updated_at: string | null;
    stock_checked_at: string | null;
    products: number;
    online_available: number;
    online_zero: number;
    yucas_orders: number;
  } | null;
  fx: { rate: number; source: string; valid_on: string; fetched_at: string } | null;
  ai: { runs_today: number; cost_today: number; errors_today: number; last_at: string | null; models: string[] | null; budget: unknown; enabled: unknown } | null;
}
export interface LiveCheck {
  id: string;
  ok: boolean;
  ms: number;
  detail?: string;
  error?: string;
  data?: Record<string, unknown>;
}

export async function fetchIntegrations(country: string): Promise<IntegrationsOverview> {
  const { data, error } = await rpc('integrations_overview', { p_country: country });
  if (error) throw new Error(error.code === '42501' ? 'Solo los administradores ven las conexiones' : error.message);
  return data as unknown as IntegrationsOverview;
}

export async function runLiveChecks(country: string): Promise<{ checks: LiveCheck[]; at: string }> {
  const { data, error } = await supabase().functions.invoke('integrations-check', { body: { country } });
  if (error) {
    const ctx = (error as { context?: unknown }).context;
    if (ctx instanceof Response) {
      const j = (await ctx.json().catch(() => null)) as { error?: string } | null;
      if (j?.error) throw new Error(j.error);
    }
    throw error;
  }
  const r = data as { checks?: LiveCheck[]; at?: string } | null;
  return { checks: r?.checks ?? [], at: r?.at ?? new Date().toISOString() };
}
