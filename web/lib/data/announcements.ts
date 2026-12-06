'use client';
// Novedades (0441): promotions, events and situations Nova keeps in context. RLS: everyone in the country reads;
// admin, supervisor and campaigns write.
import { supabase } from '../supabase/client';

export type AnnouncementKind = 'promocion' | 'evento' | 'situacion';
export type AnnouncementStatus = 'vigente' | 'proxima' | 'terminada' | 'apagada';

export interface Announcement {
  id: string;
  country: string;
  brand: 'cubitt' | 'casio' | null;
  kind: AnnouncementKind;
  title: string;
  details: string;
  starts_on: string;
  ends_on: string | null;
  active: boolean;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}
export type AnnouncementDraft = Pick<Announcement, 'brand' | 'kind' | 'title' | 'details' | 'starts_on' | 'ends_on' | 'active'>;

export const KIND_LABEL: Record<AnnouncementKind, string> = { promocion: 'Promoción', evento: 'Evento', situacion: 'Situación' };
export const STATUS_LABEL: Record<AnnouncementStatus, string> = { vigente: 'Vigente', proxima: 'Próxima', terminada: 'Terminada', apagada: 'Apagada' };

/** Today in Caracas as YYYY-MM-DD (the agent uses the country's time zone the same way). */
export function todayYmd(tz = 'America/Caracas'): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
export function statusOf(a: Pick<Announcement, 'active' | 'starts_on' | 'ends_on'>, today = todayYmd()): AnnouncementStatus {
  if (!a.active) return 'apagada';
  if (a.starts_on > today) return 'proxima';
  if (a.ends_on && a.ends_on < today) return 'terminada';
  return 'vigente';
}
/** "2026-12-06" → "6 dic 2026". */
export function shortDate(ymd: string): string {
  return new Date(`${ymd}T12:00:00Z`).toLocaleDateString('es-VE', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}
export function rangeLabel(a: Pick<Announcement, 'starts_on' | 'ends_on'>): string {
  if (!a.ends_on) return `Desde ${shortDate(a.starts_on)} · sin fecha de fin`;
  if (a.ends_on === a.starts_on) return shortDate(a.starts_on);
  return `${shortDate(a.starts_on)} → ${shortDate(a.ends_on)}`;
}

export async function fetchAnnouncements(country: string): Promise<Announcement[]> {
  const { data, error } = await supabase()
    .from('announcements')
    .select('*')
    .eq('country', country)
    .order('starts_on', { ascending: false })
    .limit(300);
  if (error) throw error;
  return (data ?? []) as Announcement[];
}
export async function createAnnouncement(country: string, d: AnnouncementDraft): Promise<void> {
  const { error } = await supabase().from('announcements').insert({ country, ...d });
  if (error) throw error;
}
export async function updateAnnouncement(id: string, patch: Partial<AnnouncementDraft>): Promise<void> {
  const { error } = await supabase().from('announcements').update(patch).eq('id', id);
  if (error) throw error;
}
export async function deleteAnnouncement(id: string): Promise<void> {
  const { error } = await supabase().from('announcements').delete().eq('id', id);
  if (error) throw error;
}
