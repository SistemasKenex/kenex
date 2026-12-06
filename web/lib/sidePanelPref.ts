'use client';
import { useCallback, useEffect, useSyncExternalStore } from 'react';

// Inbox contact panel open/closed, remembered per user in localStorage.
// No saved preference: open on wide screens, collapsed below 1280 px.
const NARROW = 1280;
const EVT = 'kenex:side-pref';
const keyFor = (userId: string | null) => `kenex.inbox.side.${userId ?? 'anon'}`;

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

export function useSidePanelPref(userId: string | null): [boolean, () => void] {
  const key = keyFor(userId);
  const open = useSyncExternalStore(
    subscribe,
    () => {
      let saved: string | null = null;
      try {
        saved = localStorage.getItem(key);
      } catch {
        /* storage blocked */
      }
      return saved === '1' ? true : saved === '0' ? false : window.innerWidth >= NARROW;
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

  // "]" toggles the panel when the focus is not in a text field.
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== ']' || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [toggle]);

  return [open, toggle];
}
