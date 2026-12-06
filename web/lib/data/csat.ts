// Satisfaction survey results (0448): stats and answers (RPCs, security invoker: RLS lets only admin and supervisor of
// the country read them, with their brand scope) and the AI analysis of the comments (Edge Function csat-insights).
import { supabase } from '../supabase/client';
import type { BrandFilter } from '../session';

export interface CsatGroup {
  key?: string | null;
  user_id?: string | null;
  name?: string;
  n: number;
  avg: number | null;
  nps: number | null;
}
export interface CsatStats {
  tz: string;
  from: string;
  to: string;
  sent: number;
  answered: number;
  skipped: number;
  comments: number;
  promoters: number;
  passives: number;
  detractors: number;
  avg_score: number | null;
  nps: number | null;
  response_rate: number | null;
  days: { d: string; n: number; nps: number | null; avg: number | null }[];
  scores: { score: number; n: number }[];
  by_assignee: CsatGroup[];
  by_channel: CsatGroup[];
  by_close: CsatGroup[];
  by_brand: CsatGroup[];
  skip_reasons: Record<string, number>;
}
export interface CsatResponse {
  id: string;
  conversation_id: string;
  conversation_number: number | null;
  contact_name: string | null;
  assignee_name: string | null;
  handled_by: string | null;
  channel_kind: string;
  brand: string | null;
  close_kind: string;
  stage_name: string | null;
  score: number;
  comment: string | null;
  answered_at: string;
}
export interface CsatInsight {
  id: string | null;
  created_at: string;
  n_comments: number;
  result: {
    resumen: string;
    temas: { tema: string; tipo: 'elogio' | 'queja' | 'sugerencia' | 'mixto'; menciones: number; ejemplo: string }[];
    elogios: string[];
    mejoras: string[];
    alertas: string[];
  };
}

const brandArg = (b: BrandFilter) => (b === 'all' ? null : b) as string;

export async function fetchCsatStats(country: string, brand: BrandFilter, days: number | null): Promise<CsatStats> {
  const { data, error } = await supabase().rpc('csat_stats', { p_country: country, p_brand: brandArg(brand), p_days: days as number /* null = this month */, p_include_test: false });
  if (error) throw error;
  return data as unknown as CsatStats;
}
export async function fetchCsatResponses(country: string, brand: BrandFilter, days: number | null): Promise<CsatResponse[]> {
  const { data, error } = await supabase().rpc('csat_responses', { p_country: country, p_brand: brandArg(brand), p_days: days as number /* null = this month */, p_include_test: false });
  if (error) throw error;
  return (data ?? []) as unknown as CsatResponse[];
}
/** Last saved analysis for this country, brand and period (null if none yet). */
export async function fetchLastInsight(country: string, brand: BrandFilter, days: number | null): Promise<CsatInsight | null> {
  let q = supabase().from('csat_insights').select('id, created_at, n_comments, result').eq('country', country).eq('brand', brand);
  q = days === null ? q.is('days', null) : q.eq('days', days);
  const { data, error } = await q.order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (error) throw error;
  return (data as unknown as CsatInsight) ?? null;
}
export async function runInsights(country: string, brand: BrandFilter, days: number | null): Promise<CsatInsight> {
  const { data, error } = await supabase().functions.invoke('csat-insights', { body: { country, brand, days } });
  if (error) {
    const ctx = (error as { context?: unknown }).context;
    if (ctx instanceof Response) {
      const j = (await ctx.json().catch(() => null)) as { error?: string } | null;
      if (j?.error) throw new Error(j.error);
    }
    throw error;
  }
  return data as CsatInsight;
}
