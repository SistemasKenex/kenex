'use client';
import { useEffect, useState } from 'react';
import { supabase } from '../supabase/client';
import { SUPABASE_CONFIGURED } from '../env';

// Tiny session-wide cache of user display names (author of notes/replies, assignee).
const cache = new Map<string, string | null>();
const listeners = new Set<() => void>();
const inflight = new Set<string>();

const loadedCountries = new Set<string>();

/** Names come from RPC admin_directory (0201): agents can't read teammates' profiles directly. */
async function load(ids: string[], country: string | null) {
  const todo = ids.filter((id) => id && !cache.has(id) && !inflight.has(id));
  if (!todo.length || !SUPABASE_CONFIGURED) return;
  todo.forEach((id) => inflight.add(id));
  try {
    if (country && !loadedCountries.has(country)) {
      loadedCountries.add(country);
      const { data } = await supabase().rpc('admin_directory', { p_country: country });
      for (const p of (data ?? []) as { user_id: string; full_name: string | null }[]) cache.set(p.user_id, p.full_name);
    }
    const still = todo.filter((id) => !cache.has(id));
    if (still.length) {
      const { data } = await supabase().from('profiles').select('id, full_name, email').in('id', still);
      for (const p of (data ?? []) as { id: string; full_name: string | null; email: string | null }[]) cache.set(p.id, p.full_name || p.email);
    }
    todo.forEach((id) => !cache.has(id) && cache.set(id, null));
  } finally {
    todo.forEach((id) => inflight.delete(id));
    listeners.forEach((l) => l());
  }
}

/** Returns a resolver id → display name, loading unknown ids in the background. */
export function useNames(ids: (string | null | undefined)[], country: string | null = null): (id: string | null | undefined) => string | null {
  const [, force] = useState(0);
  const key = [...new Set(ids.filter(Boolean) as string[])].sort().join(',');
  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
  useEffect(() => {
    if (key) load(key.split(','), country);
  }, [key, country]);
  return (id) => (id ? (cache.get(id) ?? null) : null);
}

export interface Advisor {
  id: string;
  name: string;
}
/** People who attend conversations in the country (admin, supervisor, agent), A→Z, for the «Asesor» filter of the Inbox and
 *  Etapas. From RPC conversation_advisors (0542): memberships RLS only shows a viewer without usuarios/equipo its own row,
 *  and «Asesor Especial» needs the whole list (Kenex, 10-dic). With `brands` (the brand on screen, or the viewer's brands),
 *  only those who work one of them; people without a brand (both) always (Gabriel, 9-dic). */
export async function fetchAdvisors(country: string, brands?: string[] | null): Promise<Advisor[]> {
  if (!SUPABASE_CONFIGURED) return [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- function newer than the generated types
  const { data, error } = await (supabase() as any).rpc('conversation_advisors', { p_country: country });
  if (error) throw error;
  return ((data ?? []) as { user_id: string; full_name: string | null; brands: string[] | null }[])
    .filter((m) => !brands?.length || !m.brands?.length || m.brands.some((b) => brands.includes(b)))
    .map((p) => ({ id: p.user_id, name: p.full_name || 'Sin nombre' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'es'));
}
