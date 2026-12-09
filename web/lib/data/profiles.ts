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
/** People who can hold conversations in a country (admin, supervisor, agent), A→Z, for the «Asesor» filter.
 *  Names from admin_directory; roles from memberships (readable by supervisors and admins, who are the only ones
 *  that see the per-advisor options). */
/** People who attend conversations in the country. With `brands` (the brand on screen, or the viewer's brands), only those
 *  who work one of them; people without a brand (both) always (Gabriel, 9-dic). */
export async function fetchAdvisors(country: string, brands?: string[] | null): Promise<Advisor[]> {
  if (!SUPABASE_CONFIGURED) return [];
  const sb = supabase();
  const [dir, ms] = await Promise.all([
    sb.rpc('admin_directory', { p_country: country }),
    sb.from('memberships').select('user_id, role, brands').or(`country.eq.${country},country.is.null`).eq('active', true).in('role', ['admin', 'supervisor', 'agent']),
  ]);
  if (dir.error) throw dir.error;
  if (ms.error) throw ms.error;
  const ok = new Set(
    ((ms.data ?? []) as { user_id: string; brands: string[] | null }[])
      .filter((m) => !brands?.length || !m.brands?.length || m.brands.some((b) => brands.includes(b)))
      .map((m) => m.user_id),
  );
  return ((dir.data ?? []) as { user_id: string; full_name: string | null }[])
    .filter((p) => ok.has(p.user_id))
    .map((p) => ({ id: p.user_id, name: p.full_name || 'Sin nombre' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'es'));
}
