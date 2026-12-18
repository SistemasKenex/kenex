'use client';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { DayRange, PeriodKey } from './period';

// The period a card shows («Ventas por canal»), chosen by each user and remembered in localStorage. A shortcut is saved
// by name, so «Ayer» is yesterday again tomorrow; picked dates are saved as they are.
const EVT = 'kenex:period-pref';
/** the choice for this page when the browser blocks storage */
const memory = new Map<string, string>();

export interface PeriodPref extends DayRange {
  key: PeriodKey;
}

function subscribe(cb: () => void) {
  window.addEventListener('storage', cb);
  window.addEventListener(EVT, cb);
  return () => {
    window.removeEventListener('storage', cb);
    window.removeEventListener(EVT, cb);
  };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A saved value, or `byDefault` when nothing is saved, it is unreadable, or names a period the card does not offer. */
export function parsePeriodPref(raw: string | null, keys: readonly PeriodKey[], byDefault: PeriodKey): PeriodPref {
  const fallback: PeriodPref = { key: byDefault, from: '', to: '' };
  if (!raw) return fallback;
  try {
    const v = JSON.parse(raw) as Partial<PeriodPref>;
    if (!v || !keys.includes(v.key as PeriodKey)) return fallback;
    if (v.key !== 'custom') return { key: v.key as PeriodKey, from: '', to: '' };
    return typeof v.from === 'string' && typeof v.to === 'string' && DAY.test(v.from) && DAY.test(v.to)
      ? { key: 'custom', from: v.from, to: v.to }
      : fallback;
  } catch {
    return fallback;
  }
}

/** @param card storage name: `kenex.period.<card>.<userId>` */
export function usePeriodPref(card: string, userId: string | null, keys: readonly PeriodKey[], byDefault: PeriodKey): [PeriodPref, (p: PeriodPref) => void] {
  const key = `kenex.period.${card}.${userId ?? 'anon'}`;
  const raw = useSyncExternalStore(
    subscribe,
    () => {
      try {
        return localStorage.getItem(key) ?? memory.get(key) ?? null;
      } catch {
        return memory.get(key) ?? null; // storage blocked
      }
    },
    () => null,
  );
  const pref = useMemo(() => parsePeriodPref(raw, keys, byDefault), [raw, keys, byDefault]);
  const set = useCallback(
    (p: PeriodPref) => {
      const v = JSON.stringify(p.key === 'custom' ? p : { key: p.key });
      memory.set(key, v);
      try {
        localStorage.setItem(key, v);
      } catch {
        /* storage blocked: kept for this page only */
      }
      window.dispatchEvent(new Event(EVT));
    },
    [key],
  );
  return [pref, set];
}
