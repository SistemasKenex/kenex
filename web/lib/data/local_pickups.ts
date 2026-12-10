'use client';
// Entregas locales / Retiro en oficina (0534, Gabriel 10-dic-2026):
// Recepción crea la solicitud de retiro para un pedido, Almacén la atiende en la pestaña «Entregas locales»
// y luego queda el registro pendiente de pasar manualmente el despacho en Odoo.
import { supabase } from '../supabase/client';

export type LocalPickupStatus = 'pending' | 'delivered' | 'cancelled';
export type LocalPickupFilter = 'pending' | 'pending_odoo' | 'done' | 'cancelled' | 'all';

export interface LocalPickup {
  id: string;
  number: number;
  country: string;
  brand: string | null;
  order_key: string | null;
  odoo_id: number | null;
  order_ref: string;
  odoo_name: string | null;
  client_ref: string | null;
  customer_name: string | null;
  customer_vat: string | null;
  phone: string | null;
  pickup_by_name: string;
  pickup_by_vat: string | null;
  pickup_by_phone: string | null;
  notes: string | null;
  status: LocalPickupStatus;
  created_by: string | null;
  created_at: string;
  delivered_by: string | null;
  delivered_at: string | null;
  delivery_note: string | null;
  odoo_registered: boolean;
  odoo_registered_by: string | null;
  odoo_registered_at: string | null;
  odoo_dispatch_ref: string | null;
  cancelled_by: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  conversation_id: string | null;
  updated_at: string;
}

export interface LocalPickupCounts {
  pending: number;
  pending_odoo: number;
  done: number;
  cancelled: number;
  total: number;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- table and RPCs added in 0534
const db = () => supabase() as any;

export async function fetchLocalPickups(country: string, filter: LocalPickupFilter = 'pending', q = '', limit = 300): Promise<LocalPickup[]> {
  let query = db()
    .from('local_pickups')
    .select('*')
    .eq('country', country)
    .order('created_at', { ascending: false })
    .limit(limit);

  if (filter === 'pending') query = query.eq('status', 'pending');
  else if (filter === 'pending_odoo') query = query.eq('status', 'delivered').eq('odoo_registered', false);
  else if (filter === 'done') query = query.eq('status', 'delivered').eq('odoo_registered', true);
  else if (filter === 'cancelled') query = query.eq('status', 'cancelled');

  const t = q.trim().replace(/[%,()]/g, ' ');
  if (t) {
    query = /^\d+$/.test(t)
      ? query.or(`number.eq.${t},order_ref.ilike.%${t}%,odoo_name.ilike.%${t}%,client_ref.ilike.%${t}%,pickup_by_vat.ilike.%${t}%,pickup_by_phone.ilike.%${t}%`)
      : query.or(`order_ref.ilike.%${t}%,odoo_name.ilike.%${t}%,client_ref.ilike.%${t}%,customer_name.ilike.%${t}%,pickup_by_name.ilike.%${t}%,odoo_dispatch_ref.ilike.%${t}%`);
  }

  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as LocalPickup[];
}

export async function fetchLocalPickupCounts(country: string): Promise<LocalPickupCounts> {
  const { data, error } = await db().rpc('local_pickup_counts', { p_country: country });
  if (error) throw error;
  const d = (data ?? {}) as Record<string, unknown>;
  return {
    pending: Number(d.pending ?? 0),
    pending_odoo: Number(d.pending_odoo ?? 0),
    done: Number(d.done ?? 0),
    cancelled: Number(d.cancelled ?? 0),
    total: Number(d.total ?? 0),
  };
}

export async function createLocalPickup(a: {
  country: string;
  orderRef: string;
  pickupByName: string;
  pickupByVat?: string | null;
  pickupByPhone?: string | null;
  notes?: string | null;
  orderKey?: string | null;
}): Promise<LocalPickup> {
  const { data, error } = await db().rpc('local_pickup_create', {
    p_country: a.country,
    p_order_ref: a.orderRef,
    p_pickup_by_name: a.pickupByName,
    p_pickup_by_vat: a.pickupByVat || null,
    p_pickup_by_phone: a.pickupByPhone || null,
    p_notes: a.notes || null,
    p_order_key: a.orderKey || null,
  });
  if (error) throw error;
  return data as LocalPickup;
}

export async function deliverLocalPickup(id: string, note?: string | null): Promise<LocalPickup> {
  const { data, error } = await db().rpc('local_pickup_deliver', {
    p_id: id,
    p_note: note || null,
  });
  if (error) throw error;
  return data as LocalPickup;
}

export async function markLocalPickupOdoo(id: string, registered = true, dispatchRef?: string | null): Promise<LocalPickup> {
  const { data, error } = await db().rpc('local_pickup_mark_odoo', {
    p_id: id,
    p_registered: registered,
    p_dispatch_ref: dispatchRef || null,
  });
  if (error) throw error;
  return data as LocalPickup;
}

export async function cancelLocalPickup(id: string, reason: string): Promise<LocalPickup> {
  const { data, error } = await db().rpc('local_pickup_cancel', {
    p_id: id,
    p_reason: reason,
  });
  if (error) throw error;
  return data as LocalPickup;
}
