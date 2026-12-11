// Analítica, segunda parte (0455/0456): lo que Nova no supo responder (+ agrupación con IA), resumen semanal, alertas
// para supervisión y destinatarios del resumen. Edge Function analytics-jobs para lo que usa IA.
import { supabase } from '../supabase/client';
import type { BrandFilter } from '../session';
import type { Json } from '../database.types';
import type { AlertsSnapshot, AnalyticsDigest, KbGap, KbGapInsight } from '../types';

async function invokeJobs<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase().functions.invoke('analytics-jobs', { body });
  if (error) {
    const ctx = (error as { context?: unknown }).context;
    if (ctx instanceof Response) {
      const j = (await ctx.json().catch(() => null)) as { error?: string } | null;
      if (j?.error) throw new Error(j.error);
    }
    throw error;
  }
  return data as T;
}
const brandArg = (b: BrandFilter) => (b === 'all' ? null : b);

// ── Analítica → Asesores: atención por día (0565) ──
export interface AdvisorDayCell { d: string; attended: number; msgs: number; received: number; same_day: number; unattended: number; moved: number }
export interface AdvisorDays {
  user_id: string;
  name: string;
  days_active: number;
  attended: number;
  received: number;
  same_day: number;
  unattended: number;
  moved: number;
  days: AdvisorDayCell[];
}
export async function fetchAdvisorDays(country: string, brand: BrandFilter, from: string, to: string): Promise<AdvisorDays[]> {
  const { data, error } = await supabase().rpc('analytics_advisor_days' as never, { p_country: country, p_brand: brandArg(brand), p_from: from, p_to: to } as never);
  if (error) throw error;
  return ((data as unknown as { rows?: AdvisorDays[] } | null)?.rows ?? []) as AdvisorDays[];
}

export async function fetchKbGaps(country: string, brand: BrandFilter, from: string, to: string): Promise<KbGap[]> {
  const { data, error } = await supabase().rpc('admin_kb_gaps', { p_country: country, p_brand: brandArg(brand) as string, p_from: from, p_to: to, p_limit: 300 });
  if (error) throw error;
  return (data ?? []) as unknown as KbGap[];
}
export async function fetchLastGapInsight(country: string, brand: BrandFilter, from: string, to: string): Promise<KbGapInsight | null> {
  let q = supabase().from('kb_gap_insights').select('id, created_at, n_items, result, date_from, date_to').eq('country', country).eq('date_from', from).eq('date_to', to);
  q = brand === 'all' ? q.is('brand', null) : q.eq('brand', brand);
  const { data, error } = await q.order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (error) throw error;
  return (data as unknown as KbGapInsight) ?? null;
}
export function runGapInsight(country: string, brand: BrandFilter, from: string, to: string): Promise<KbGapInsight> {
  return invokeJobs<KbGapInsight>({ action: 'gaps', country, brand: brandArg(brand), from, to });
}

export async function fetchDigests(country: string, limit = 12): Promise<AnalyticsDigest[]> {
  const { data, error } = await supabase()
    .from('analytics_digests')
    .select('id, country, date_from, date_to, narrative, data, emailed_to, email_status, created_by, created_at')
    .eq('country', country)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []) as unknown as AnalyticsDigest[];
}
export function runDigest(country: string, from: string, to: string, email: boolean): Promise<{ id: string; email_status: string; emailed_to: string[] }> {
  return invokeJobs({ action: 'digest', country, from, to, email });
}

export async function fetchAlerts(country: string): Promise<AlertsSnapshot> {
  const { data, error } = await supabase().rpc('admin_alerts', { p_country: country });
  if (error) throw error;
  return data as unknown as AlertsSnapshot;
}

export type TeamPopup = {
  event_id: string;
  conversation_id: string;
  number: number;
  brand: string;
  contact: string;
  asesor: string | null;
  asesor_id: string | null;
  texto: string;
  created_at: string;
  assigned_at: string;
};

/** Advisors who have not answered an assigned conversation (0462): shown to the whole team as a pop-up. */
export async function fetchTeamPopups(country: string): Promise<TeamPopup[]> {
  const { data, error } = await supabase().rpc('team_popups' as never, { p_country: country } as never);
  if (error) throw error;
  return (data ?? []) as unknown as TeamPopup[];
}

/** «Marcar revisada» on a vigilante alert (0459). */
export async function resolveWatchdogEvent(eventId: string): Promise<void> {
  const { error } = await supabase().rpc('watchdog_resolve', { p_event_id: eventId });
  if (error) throw error;
}

/** settings.analytics_digest_recipients = { "VE": ["a@b.com", …] } */
export async function fetchDigestRecipients(country: string): Promise<string[]> {
  const { data, error } = await supabase().from('settings').select('value').eq('key', 'analytics_digest_recipients').maybeSingle();
  if (error) throw error;
  const v = (data?.value ?? {}) as Record<string, unknown>;
  return Array.isArray(v[country]) ? (v[country] as unknown[]).map(String) : [];
}
export async function saveDigestRecipients(country: string, emails: string[]): Promise<void> {
  const { data } = await supabase().from('settings').select('value').eq('key', 'analytics_digest_recipients').maybeSingle();
  const v = { ...((data?.value ?? {}) as Record<string, unknown>), [country]: emails };
  const { error } = await supabase().from('settings').upsert({ key: 'analytics_digest_recipients', value: v as unknown as NonNullable<Json> });
  if (error) throw error;
}
