'use client';
import { useEffect, useState } from 'react';
import { Icon } from '../Icon';

const BUILD = process.env.NEXT_PUBLIC_BUILD_SHA ?? '';
const EVERY_MS = 5 * 60 * 1000;

/** Banner when Vercel already serves a newer commit than the one this tab loaded. */
export function NewVersionBanner() {
  const [stale, setStale] = useState(false);
  useEffect(() => {
    if (!BUILD) return; // local / non-Vercel builds
    let last = 0;
    const check = () => {
      last = Date.now();
      fetch('/api/version', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((j: { sha?: string } | null) => j?.sha && j.sha !== BUILD && setStale(true))
        .catch(() => undefined);
    };
    check();
    const t = window.setInterval(check, EVERY_MS);
    const vis = () => document.visibilityState === 'visible' && Date.now() - last > 60000 && check();
    document.addEventListener('visibilitychange', vis);
    return () => {
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', vis);
    };
  }, []);
  if (!stale) return null;
  return (
    <div className="newver" role="status">
      <Icon name="refresh" size="sm" />
      <span>Hay una versión nueva de Kenex.</span>
      <button type="button" onClick={() => window.location.reload()}>
        Recargar
      </button>
    </div>
  );
}
