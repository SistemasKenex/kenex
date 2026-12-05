// Supabase clients. Service role only inside Edge Functions (never sent to the browser).
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.4";

let service: SupabaseClient | null = null;

export function serviceClient(): SupabaseClient {
  if (!service) {
    service = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return service;
}

/** Client that acts as the caller (RLS applies). Null when there is no bearer JWT. */
export function userClient(req: Request): SupabaseClient | null {
  const auth = req.headers.get("authorization") ?? "";
  if (!/^Bearer\s+\S+/.test(auth)) return null;
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: auth } },
  });
}

/** Calls an RPC and throws a readable error. */
export async function rpc<T = any>(fn: string, args: Record<string, unknown> = {}, client = serviceClient()): Promise<T> {
  const { data, error } = await client.rpc(fn, args);
  if (error) throw new Error(`rpc ${fn}: ${error.message}`);
  return data as T;
}
