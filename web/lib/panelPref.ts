'use client';
import { useCallback, useEffect, useSyncExternalStore } from 'react';

// A collapsible panel's open/closed state, remembered per user in localStorage (contact card, conversation list, nav).
const EVT = 'kenex:panel-pref';

function subscribe(cb: () => void) {
  window.addEventListener('storage', cb);
  window.addEventListener(EVT, cb);
  window.addEventListener('resize', cb);
  return () => {
    window.removeEventListener('storage', cb);
    window.removeEventListener(EVT, cb);
    window.removeEventListener('resize', cb);
  };
}

/**
 * @param panel   storage name: `kenex.<panel>.<userId>`
 * @param byDefault open state when the user never toggled it (may depend on the window width)
 * @param shortcut optional key that toggles it when the focus is not in a text field
 */
export function usePanelPref(panel: string, userId: string | null, byDefault: () => boolean, shortcut?: string): [boolean, () => void] {
  const key = `kenex.${panel}.${userId ?? 'anon'}`;
  const open = useSyncExternalStore(
    subscribe,
    () => {
      let saved: string | null = null;
      try {
        saved = localStorage.getItem(key);
      } catch {
        /* storage blocked */
      }
      return saved === '1' ? true : saved === '0' ? false : byDefault();
    },
    () => true,
  );
  const toggle = useCallback(() => {
    try {
      localStorage.setItem(key, open ? '0' : '1');
    } catch {
      /* storage blocked: the change still applies for this page via the event below */
    }
    window.dispatchEvent(new Event(EVT));
  }, [key, open]);

  useEffect(() => {
    if (!shortcut) return;
    const k = (e: KeyboardEvent) => {
      if (e.key !== shortcut || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [toggle, shortcut]);

  return [open, toggle];
}
