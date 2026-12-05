'use client';
import { createBrowserClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { SUPABASE_ANON_KEY, SUPABASE_CONFIGURED, SUPABASE_URL } from '@/lib/env';
import type { Database } from '@/lib/database.types';

// Typed with lib/database.types.ts (regenerate: npx supabase gen types typescript --project-id pfmorgdfdalskqetysax --schema public).
export type DB = SupabaseClient<Database>;
let client: DB | null = null;

export class NotConfiguredError extends Error {
  constructor() {
    super('Supabase no está configurado en este entorno (falta NEXT_PUBLIC_SUPABASE_URL / ANON_KEY). Corre `node scripts/sync-env.mjs`.');
    this.name = 'NotConfiguredError';
  }
}

/** Browser Supabase client (anon key + user session in cookies). RLS applies to every query. */
export function supabase(): DB {
  if (!SUPABASE_CONFIGURED) throw new NotConfiguredError();
  if (!client) client = createBrowserClient<Database>(SUPABASE_URL, SUPABASE_ANON_KEY);
  return client;
}
