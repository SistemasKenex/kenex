// Formatting helpers (es-VE), ported from the prototype.
const AVC = ['#3442C7', '#0F766E', '#B45309', '#9D174D', '#1D4ED8', '#7C2D12', '#4D7C0F', '#6D28D9', '#BE123C', '#0E7490', '#A16207', '#334155'];

export function fmt(n: number | null | undefined, d = 0): string {
  if (n == null || Number.isNaN(n)) return '—';
  return Number(n).toLocaleString('es-VE', { minimumFractionDigits: d, maximumFractionDigits: d });
}
export function usd(n: number | null | undefined, d = 2): string {
  if (n == null) return '—';
  return 'US$ ' + fmt(n, d);
}
export function initials(name: string | null | undefined): string {
  const n = (name || '?').trim();
  return n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
}
export function avColor(name: string | null | undefined): string {
  let h = 0;
  for (const c of name || '?') h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return AVC[h % AVC.length];
}
export function norm(s: string | null | undefined): string {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

const TZ = 'America/Caracas';

/** "9:46" today, "ayer", "lun", or "5-dic" for older. */
export function shortTime(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  const day = (x: Date) => x.toLocaleDateString('es-VE', { timeZone: TZ });
  if (day(d) === day(now)) return d.toLocaleTimeString('es-VE', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
  const diffDays = (now.getTime() - d.getTime()) / 86400000;
  if (diffDays < 2 && day(new Date(now.getTime() - 86400000)) === day(d)) return 'ayer';
  if (diffDays < 7) return d.toLocaleDateString('es-VE', { timeZone: TZ, weekday: 'short' }).replace('.', '');
  return d.toLocaleDateString('es-VE', { timeZone: TZ, day: 'numeric', month: 'short' }).replace('.', '').replace(' ', '-');
}
export function clockTime(iso: string | null | undefined): string {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString('es-VE', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
}
export function dateLabel(iso: string | null | undefined): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('es-VE', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long' });
}
/** Amount of an order with its currency: «US$ 120,00», «Bs. 46.026,84»; «—» without amount. */
export const money = (n: number | null | undefined, cur: string | null | undefined) =>
  n == null ? '—' : `${cur === 'USD' ? 'US$' : cur === 'Bs.' || cur === 'VES' ? 'Bs.' : (cur ?? '')} ${fmt(n, 2)}`.trim();

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('es-VE', { timeZone: TZ, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}
/** Minutes elapsed since iso. */
export function minutesSince(iso: string | null | undefined, now = Date.now()): number {
  if (!iso) return 0;
  return Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000));
}
export function waitTxt(m: number): string {
  if (!m) return '0 min';
  if (m < 60) return m + ' min';
  const h = Math.floor(m / 60), r = m % 60;
  if (h >= 24) return Math.floor(h / 24) + ' d ' + (h % 24) + ' h';
  return h + ' h' + (r ? ' ' + r + ' min' : '');
}
/** Age bucket used by the stage board (prototype colors a0–a3). */
export function ageBucket(m: number): 0 | 1 | 2 | 3 {
  return m < 60 ? 0 : m < 1440 ? 1 : m < 4320 ? 2 : 3;
}
export function uuid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}
function rawMsg(e: unknown): string {
  if (!e) return 'Error desconocido';
  if (typeof e === 'string') return e;
  if (e instanceof Error) return e.message;
  if (typeof e === 'object' && e && 'message' in e) return String((e as { message: unknown }).message);
  return 'Error desconocido';
}
/** Human message in Spanish for the common infrastructure errors; database messages pass through. */
export function errMsg(e: unknown): string {
  const m = rawMsg(e);
  if (/Failed to send a request to the Edge Function/i.test(m)) return 'la función del servidor no está desplegada o no responde';
  if (/Edge Function returned a non-2xx/i.test(m)) return 'la función del servidor devolvió un error';
  if (/Failed to fetch|NetworkError|ERR_FAILED/i.test(m)) return 'sin conexión con el servidor';
  if (/JWT expired/i.test(m)) return 'la sesión venció: vuelve a entrar';
  if (/permission denied|row-level security|42501|not allowed/i.test(m)) return 'no tienes permiso para esta acción';
  return m;
}
