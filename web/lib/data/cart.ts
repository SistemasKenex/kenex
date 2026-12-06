'use client';
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase } from '../supabase/client';
import { cartPermalink, checkoutOf } from '../cart';
import type { CartCheckoutPayload, ConversationCartItem } from '../types';

// conversation_cart_items is new (contrato Carrito): not in database.types.ts until types are regenerated.
const raw = () => supabase() as unknown as SupabaseClient;

export interface InboxCart {
  /** false when the table does not exist yet (backend not deployed). */
  available: boolean;
  items: ConversationCartItem[];
  subtotal_usd: number;
  /** Last checkout link the agent sent (payload.cart_checkout), if any. */
  lastCheckout: (CartCheckoutPayload & { sent_at: string }) | null;
  /** Link to copy: the sent checkout if it matches the current cart, otherwise a Shopify cart permalink. */
  checkoutUrl: string | null;
  checkoutIsSent: boolean;
}

const missingTable = (e: { code?: string; message?: string } | null) => !!e && (e.code === '42P01' || e.code === 'PGRST205' || /does not exist|Could not find the table/i.test(e.message ?? ''));

export async function fetchConversationCart(conv: { id: string; country: string; brand: string | null }): Promise<InboxCart> {
  const sb = raw();
  const [itemsR, lastR, domR] = await Promise.all([
    sb.from('conversation_cart_items').select('*').eq('conversation_id', conv.id).gt('qty', 0).order('created_at', { ascending: true }).limit(50),
    sb.from('messages').select('payload, created_at').eq('conversation_id', conv.id).not('payload->cart_checkout', 'is', null).order('created_at', { ascending: false }).limit(1),
    conv.brand ? sb.from('country_brands').select('store_domain').eq('country', conv.country).eq('brand', conv.brand).maybeSingle() : Promise.resolve({ data: null, error: null }),
  ]);
  if (missingTable(itemsR.error)) return { available: false, items: [], subtotal_usd: 0, lastCheckout: null, checkoutUrl: null, checkoutIsSent: false };
  if (itemsR.error) throw itemsR.error;
  const items = (itemsR.data ?? []) as ConversationCartItem[];
  const subtotal_usd = Math.round(items.reduce((n, i) => n + (Number(i.price_usd) || 0) * i.qty, 0) * 100) / 100;
  const lastRow = (lastR.data ?? [])[0] as { payload: unknown; created_at: string } | undefined;
  const co = lastRow ? checkoutOf(lastRow.payload) : null;
  const lastCheckout = co && lastRow ? { ...co, sent_at: lastRow.created_at } : null;
  const sameAsSent =
    !!lastCheckout &&
    lastCheckout.items.length === items.length &&
    lastCheckout.items.reduce((n, i) => n + Number(i.qty || 0), 0) === items.reduce((n, i) => n + i.qty, 0) &&
    (lastCheckout.subtotal_usd == null || Math.abs(Number(lastCheckout.subtotal_usd) - subtotal_usd) < 0.01);
  const domain = (domR.data as { store_domain?: string | null } | null)?.store_domain ?? null;
  const checkoutUrl = sameAsSent ? lastCheckout!.url : cartPermalink(domain, items, conv.id) ?? (items.length ? null : lastCheckout?.url ?? null);
  return { available: true, items, subtotal_usd, lastCheckout, checkoutUrl, checkoutIsSent: sameAsSent };
}
