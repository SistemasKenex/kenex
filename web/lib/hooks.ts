'use client';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { PREVIEW_WITHOUT_SUPABASE } from './env';
import { errMsg } from './format';
import { appendById } from './inboxList';

export interface AsyncState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
  setData: (fn: (d: T | null) => T | null) => void;
}

/**
 * Runs `fn` when deps change. In the dev preview without Supabase it resolves to `empty` (so screens show their empty state).
 * Stale responses are ignored.
 */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[], empty: T | null = null, enabled = true): AsyncState<T> {
  const [data, setDataState] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(enabled);
  const [tick, setTick] = useState(0);
  const fnRef = useRef(fn);
  useEffect(() => {
    fnRef.current = fn;
  });

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- start of an async load
    setLoading(true);
    setError(null);
    if (PREVIEW_WITHOUT_SUPABASE) {
      setDataState(empty);
      setLoading(false);
      return;
    }
    fnRef
      .current()
      .then((d) => live && setDataState(d))
      .catch((e) => live && setError(errMsg(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick, enabled]);

  return { data, error, loading, reload: () => setTick((t) => t + 1), setData: (f) => setDataState((d) => f(d)) };
}

export interface Page<T, C> {
  rows: T[];
  next: C | null; // cursor for the next page, null when finished
}
export interface KeysetState<T> {
  items: T[];
  error: string | null;
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  loadMore: () => void;
  reload: () => void;
  setItems: (fn: (items: T[]) => T[]) => void;
}

/** Keyset pagination: `fetchPage(cursor)` returns rows + next cursor. Never loads everything at once. */
export function useKeyset<T, C>(fetchPage: (cursor: C | null) => Promise<Page<T, C>>, deps: unknown[], enabled = true): KeysetState<T> {
  const [items, setItemsState] = useState<T[]>([]);
  const [cursor, setCursor] = useState<C | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [loadingMore, setLoadingMore] = useState(false);
  const [tick, setTick] = useState(0);
  const gen = useRef(0);
  const fnRef = useRef(fetchPage);
  useEffect(() => {
    fnRef.current = fetchPage;
  });

  useEffect(() => {
    if (!enabled) return;
    const my = ++gen.current;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- start of an async load
    setLoading(true);
    setError(null);
    if (PREVIEW_WITHOUT_SUPABASE) {
      setItemsState([]);
      setHasMore(false);
      setLoading(false);
      return;
    }
    fnRef
      .current(null)
      .then((p) => {
        if (my !== gen.current) return;
        setItemsState(p.rows);
        setCursor(p.next);
        setHasMore(p.next !== null);
      })
      .catch((e) => my === gen.current && setError(errMsg(e)))
      .finally(() => my === gen.current && setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick, enabled]);

  const loadMore = useCallback(() => {
    if (!hasMore || loadingMore || cursor === null) return;
    const my = gen.current;
    setLoadingMore(true);
    fnRef
      .current(cursor)
      .then((p) => {
        if (my !== gen.current) return;
        setItemsState((x) => appendById(x, p.rows));
        setCursor(p.next);
        setHasMore(p.next !== null);
      })
      .catch((e) => my === gen.current && setError(errMsg(e)))
      .finally(() => my === gen.current && setLoadingMore(false));
  }, [cursor, hasMore, loadingMore]);

  return {
    items,
    error,
    loading,
    loadingMore,
    hasMore,
    loadMore,
    reload: () => setTick((t) => t + 1),
    setItems: (f) => setItemsState((x) => f(x)),
  };
}

/** Debounced value. */
export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Re-render every `ms` (for relative times). */
export function useNow(ms = 60000): number {
  // Starts at 0 so prerendered HTML never depends on the current time; set right after mount.
  const [now, setNow] = useState(0);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read the clock after mount
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** True while the media query matches (false during SSR). Used for the phone / tablet inbox layout (6-dic). */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia(query);
      m.addEventListener('change', cb);
      return () => m.removeEventListener('change', cb);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}
