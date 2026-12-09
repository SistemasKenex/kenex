'use client';

import { useEffect } from 'react';

// Soporte Boosty: self-contained widget (Shadow DOM, no npm package) that opens a popup to send a ticket to Boosty.
// The script appends its «Ticket» button inside data-boosty-mount, so the mount is this empty slot rendered right
// before the user menu (with "#header" there is no such element here and the widget would fall back to floating).
// Injected at runtime, once, when the signed-in user is known, so the popup does not ask for name and e-mail.
const SRC = 'https://portal.boosty.digital/boosty-support.js';
const KEY = 'bw_pk_2820c59d077ee338c3cf9c2ba782e017';
export const BOOSTY_SLOT_ID = 'boosty-ticket-slot';

export function BoostySupport({ name, email, ready }: { name: string | null; email: string | null; ready: boolean }) {
  useEffect(() => {
    // the widget only authorizes kenex.vercel.app: elsewhere (local, previews) it answers 403 on every page
    if (location.hostname !== 'kenex.vercel.app') return;
    if (!ready || !email || document.querySelector(`script[src="${SRC}"]`)) return;
    const s = document.createElement('script');
    s.src = SRC;
    s.async = true;
    s.setAttribute('data-boosty-key', KEY);
    s.setAttribute('data-boosty-mount', `#${BOOSTY_SLOT_ID}`);
    if (name) s.setAttribute('data-boosty-user-name', name);
    s.setAttribute('data-boosty-user-email', email);
    document.body.appendChild(s);
  }, [ready, name, email]);
  return <span id={BOOSTY_SLOT_ID} />;
}
