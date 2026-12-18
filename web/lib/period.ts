// Date ranges picked on screen (Analítica, «Ventas por canal» in Pedidos): whole days as YYYY-MM-DD in the country's
// timezone, inclusive on both ends. The server cuts each day at midnight in that timezone.

export type PeriodKey = 'hoy' | 'ayer' | '7' | '30' | '90' | 'mes' | 'mes_ant' | 'custom';
export interface DayRange {
  from: string;
  to: string;
}

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Today in the given timezone, as YYYY-MM-DD. */
export function todayIn(tz: string, now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export function addDays(day: string, n: number): string {
  const d = new Date(day + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
}

/** The days a shortcut covers, ending today; `custom` returns the dates picked (or the last 7 days while incomplete). */
export function rangeFor(key: PeriodKey, today: string, custom: DayRange): DayRange {
  const [y, m] = today.split('-').map(Number);
  switch (key) {
    case 'hoy':
      return { from: today, to: today };
    case 'ayer': {
      const d = addDays(today, -1);
      return { from: d, to: d };
    }
    case '7':
      return { from: addDays(today, -6), to: today };
    case '30':
      return { from: addDays(today, -29), to: today };
    case '90':
      return { from: addDays(today, -89), to: today };
    case 'mes':
      return { from: `${today.slice(0, 7)}-01`, to: today };
    case 'mes_ant':
      return { from: iso(new Date(Date.UTC(y, m - 2, 1))), to: iso(new Date(Date.UTC(y, m - 1, 0))) };
    default:
      return custom.from && custom.to ? custom : { from: addDays(today, -6), to: today };
  }
}

/** «17 dic», with the year only when it is not the current one. */
export function shortDay(day: string, today: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]}${day.slice(0, 4) === today.slice(0, 4) ? '' : ` ${y}`}`;
}

/** «17 dic», «12 – 18 dic», «28 nov – 3 dic», «28 dic 2025 – 3 ene». */
export function rangeLabel(r: DayRange, today: string): string {
  if (r.from === r.to) return shortDay(r.from, today);
  const sameMonth = r.from.slice(0, 7) === r.to.slice(0, 7);
  const from = sameMonth ? String(Number(r.from.slice(8))) : shortDay(r.from, today);
  return `${from} – ${shortDay(r.to, today)}`;
}

/** Why a picked range cannot be shown, in plain words, or null when it can. `oldest` = first day the data still covers. */
export function rangeError(r: DayRange, today: string, oldest: string): string | null {
  if (!r.from || !r.to) return 'Elige las dos fechas: desde y hasta.';
  if (r.from > r.to) return 'La fecha «desde» tiene que ser igual o anterior a «hasta».';
  if (r.to > today) return 'La fecha «hasta» no puede ser posterior a hoy.';
  if (r.from < oldest) return `Solo se pueden ver los últimos 90 días: desde el ${shortDay(oldest, today)}.`;
  return null;
}

const TITLE: Record<Exclude<PeriodKey, 'custom'>, string> = {
  hoy: 'Hoy',
  ayer: 'Ayer',
  '7': 'Últimos 7 días',
  '30': 'Últimos 30 días',
  '90': 'Últimos 90 días',
  mes: 'Este mes',
  mes_ant: 'Mes pasado',
};

/** What is on screen, always with its dates: «Ayer · 17 dic», «Últimos 7 días · 12 – 18 dic», «1 – 15 dic». */
export function periodTitle(key: PeriodKey, r: DayRange, today: string): string {
  return key === 'custom' ? rangeLabel(r, today) : `${TITLE[key]} · ${rangeLabel(r, today)}`;
}
