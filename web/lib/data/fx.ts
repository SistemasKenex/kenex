'use client';
import { supabase } from '../supabase/client';

/** Shape of RPC current_fx_rate (docs/FX.md, migración 0400). */
export interface FxRate {
  country: string;
  rate: number;
  valid_on: string; // YYYY-MM-DD (fecha valor, America/Caracas)
  source: string; // 'bcv' | 'fallback:dolarapi' | …
  fetched_at: string;
  today: string;
  days_old: number;
  is_future: boolean;
  next: { rate: number; valid_on: string; source?: string } | null;
}

/** Today's official USD→local rate for a country, or null if none is stored yet. */
export async function fetchFxRate(country: string): Promise<FxRate | null> {
  const { data, error } = await supabase().rpc('current_fx_rate', { p_country: country });
  if (error) throw error;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const fx = data as unknown as FxRate;
  return typeof fx.rate === 'number' && fx.valid_on ? { ...fx, rate: Number(fx.rate), days_old: Number(fx.days_old ?? 0), next: fx.next ?? null } : null;
}
