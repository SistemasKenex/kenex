// Public runtime configuration. Only NEXT_PUBLIC_* values may live here.
export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
export const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '';
export const SUPABASE_CONFIGURED = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
export const WEBCHAT_MOCK = process.env.NEXT_PUBLIC_WEBCHAT_MOCK === '1';
export const IS_DEV = process.env.NODE_ENV !== 'production';
/** Dev-only preview of the admin shell when Supabase is not configured yet. Never active in production. */
export const PREVIEW_WITHOUT_SUPABASE = IS_DEV && !SUPABASE_CONFIGURED;

export function functionsUrl(name: string): string {
  return `${SUPABASE_URL}/functions/v1/${name}`;
}
