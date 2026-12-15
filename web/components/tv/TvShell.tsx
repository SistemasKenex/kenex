'use client';
import { useEffect, useState } from 'react';

export function useTvClock() {
  const [now, setNow] = useState<Date>(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 10_000);
    return () => clearInterval(t);
  }, []);
  const time = new Intl.DateTimeFormat('es-VE', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'America/Caracas',
  }).format(now);
  const date = new Intl.DateTimeFormat('es-VE', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'America/Caracas',
  }).format(now);
  return { now: now.getTime(), time, date };
}

export function useIdleControls(delayMs = 5000) {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null;
    const poke = () => {
      setIdle(false);
      if (t) clearTimeout(t);
      t = setTimeout(() => setIdle(true), delayMs);
    };
    poke();
    window.addEventListener('mousemove', poke);
    window.addEventListener('keydown', poke);
    window.addEventListener('touchstart', poke);
    return () => {
      if (t) clearTimeout(t);
      window.removeEventListener('mousemove', poke);
      window.removeEventListener('keydown', poke);
      window.removeEventListener('touchstart', poke);
    };
  }, [delayMs]);
  return idle;
}

export function useAutoPage(totalPages: number, seconds: number, paused: boolean) {
  const [page, setPage] = useState(0);
  const [pct, setPct] = useState(0);
  const safeTotal = Math.max(1, totalPages);

  useEffect(() => {
    if (page >= safeTotal) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clamp when filtered items shrink
      setPage(0);
    }
  }, [page, safeTotal]);

  useEffect(() => {
    if (paused || safeTotal <= 1) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reset progress when paused or single page
      setPct(0);
      return;
    }
    const ms = Math.max(4, seconds) * 1000;
    const started = Date.now();
    const tick = setInterval(() => {
      const elapsed = Date.now() - started;
      if (elapsed >= ms) {
        setPage((p) => (p + 1) % safeTotal);
      } else {
        setPct(Math.min(100, (elapsed / ms) * 100));
      }
    }, 250);
    return () => clearInterval(tick);
  }, [page, safeTotal, seconds, paused]);

  return {
    page: Math.min(page, safeTotal - 1),
    totalPages: safeTotal,
    pct,
    next: () => setPage((p) => (p + 1) % safeTotal),
    prev: () => setPage((p) => (p - 1 + safeTotal) % safeTotal),
    reset: () => setPage(0),
  };
}

export function toggleFullscreen() {
  if (typeof document === 'undefined') return;
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
}

export function brandLabel(brand: string | null | undefined): string {
  if (!brand) return '';
  const b = brand.toLowerCase();
  if (b === 'cubitt') return 'Cubitt';
  if (b === 'casio') return 'Casio';
  return brand.toUpperCase();
}
