'use client';
import { useEffect, useRef, useState } from 'react';
import type { RealtimePostgresChangesPayload } from '@supabase/supabase-js';
import { supabase } from './supabase/client';
import { SUPABASE_CONFIGURED } from './env';

export interface PgListen {
  table: string;
  event?: 'INSERT' | 'UPDATE' | 'DELETE' | '*';
  filter?: string; // e.g. "country=eq.VE"
}
export type RtStatus = 'off' | 'connecting' | 'live' | 'error';

/**
 * Subscribes to Postgres changes (RLS applies to what each user receives).
 * `messages` is partitioned and published with publish_via_partition_root = true, so the parent table name works.
 */
export function useRealtime<T extends Record<string, unknown>>(
  name: string,
  listens: PgListen[],
  onChange: (p: RealtimePostgresChangesPayload<T>) => void,
  enabled = true,
): RtStatus {
  const [status, setStatus] = useState<RtStatus>('off');
  const cb = useRef(onChange);
  useEffect(() => {
    cb.current = onChange;
  });
  const key = JSON.stringify(listens);

  useEffect(() => {
    if (!enabled || !SUPABASE_CONFIGURED) return;
    const sb = supabase();
    let ch = sb.channel(`${name}:${Math.random().toString(36).slice(2, 8)}`);
    for (const l of JSON.parse(key) as PgListen[]) {
      ch = ch.on<T>(
        // The typed overloads of `.on` need a literal; cast keeps the generic listener.
        'postgres_changes' as never,
        { event: l.event ?? '*', schema: 'public', table: l.table, ...(l.filter ? { filter: l.filter } : {}) },
        (p: RealtimePostgresChangesPayload<T>) => cb.current(p),
      );
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- connection lifecycle
    setStatus('connecting');
    ch.subscribe((s) => {
      if (s === 'SUBSCRIBED') setStatus('live');
      else if (s === 'CHANNEL_ERROR' || s === 'TIMED_OUT') setStatus('error');
      else if (s === 'CLOSED') setStatus('off');
    });
    return () => {
      sb.removeChannel(ch);
    };
  }, [name, key, enabled]);

  return status;
}

// ---------- Broadcast from the database (private topics, 0017/0020) ----------
// messages is partitioned, so the database emits message.insert / message.update with realtime.send on:
//   conversation:<id> (full row) · inbox:<COUNTRY> (admin/supervisor) · user:<uid> (assigned) · queue:<queue_id> (unassigned)
export interface MessageBroadcast {
  op: 'INSERT' | 'UPDATE';
  id: string;
  conversation_id: string;
  created_at: string;
  direction?: string;
  kind?: string;
  is_private?: boolean;
  [k: string]: unknown;
}

/** Subscribes to private broadcast topics; status is 'live' when every topic is SUBSCRIBED. */
/** window event re-emitted for Broadcast `cart.update` (detail: {topic, payload}). */
export const CART_EVENT = 'kenex:cart-update';

export function useMessageBroadcast(topics: string[], onMessage: (m: MessageBroadcast, topic: string) => void, enabled = true): RtStatus {
  const [status, setStatus] = useState<RtStatus>('off');
  const cb = useRef(onMessage);
  useEffect(() => {
    cb.current = onMessage;
  });
  const key = [...new Set(topics)].sort().join('|');

  useEffect(() => {
    if (!enabled || !SUPABASE_CONFIGURED || !key) return;
    const sb = supabase();
    const list = key.split('|');
    let alive = true;
    const channels: ReturnType<typeof sb.channel>[] = [];
    const states = new Map<string, string>();
    const update = () => {
      const v = [...states.values()];
      setStatus(v.some((s) => s === 'CHANNEL_ERROR' || s === 'TIMED_OUT') ? 'error' : v.length === list.length && v.every((s) => s === 'SUBSCRIBED') ? 'live' : 'connecting');
    };
    // eslint-disable-next-line react-hooks/set-state-in-effect -- connection lifecycle
    setStatus('connecting');
    (async () => {
      // Private channels authorize with the user's JWT (supabase-js also renews it on TOKEN_REFRESHED).
      const { data } = await sb.auth.getSession();
      if (data.session) await sb.realtime.setAuth(data.session.access_token);
      if (!alive) return;
      for (const topic of list) {
        const ch = sb
          .channel(topic, { config: { private: true } })
          .on('broadcast', { event: 'message.insert' }, ({ payload }) => cb.current(payload as MessageBroadcast, topic))
          .on('broadcast', { event: 'message.update' }, ({ payload }) => cb.current(payload as MessageBroadcast, topic))
          // Cart changes (contrato Carrito) travel on the same private topic; re-emit them for the side panel.
          .on('broadcast', { event: 'cart.update' }, ({ payload }) => window.dispatchEvent(new CustomEvent(CART_EVENT, { detail: { topic, payload } })));
        channels.push(ch);
        ch.subscribe((s) => {
          states.set(topic, s);
          if (alive) update();
        });
      }
    })();
    return () => {
      alive = false;
      channels.forEach((c) => sb.removeChannel(c));
    };
  }, [key, enabled]);

  return status;
}
