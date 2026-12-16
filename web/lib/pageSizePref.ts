'use client';
import { useCallback, useSyncExternalStore } from 'react';

// How many rows a paged list shows (Pedidos, Almacén), chosen by each user and remembered in localStorage.
const EVT = 'kenex:page-size';

export const PAGE_SIZES = [50, 100, 200] as const;
export const DEFAULT_PAGE_SIZE = 100;

function subscribe(cb: () => void) {
  window.addEventListener('storage', cb);
  window.addEventListener(EVT, cb);
  return () => {
    window.removeEventListener('storage', cb);
    window.removeEventListener(EVT, cb);
  };
}

/** @param list storage name: `kenex.pagesize.<list>.<userId>`; a saved size that is not offered falls back to the default */
export function usePageSize(list: string, userId: string | null, sizes: readonly number[] = PAGE_SIZES, byDefault = DEFAULT_PAGE_SIZE): [number, (n: number) => void] {
  const key = `kenex.pagesize.${list}.${userId ?? 'anon'}`;
  const size = useSyncExternalStore(
    subscribe,
    () => {
      let saved: number | null = null;
      try {
        saved = Number(localStorage.getItem(key));
      } catch {
        /* storage blocked */
      }
      return saved && sizes.includes(saved) ? saved : byDefault;
    },
    () => byDefault,
  );
  const set = useCallback(
    (n: number) => {
      try {
        localStorage.setItem(key, String(n));
      } catch {
        /* storage blocked: the default size stays */
      }
      window.dispatchEvent(new Event(EVT));
    },
    [key],
  );
  return [size, set];
}
