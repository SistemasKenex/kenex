// Human service hours as customer-facing Spanish text (data from business_hours_info, migration 0107).
// weekday = ISO (1 = Monday … 7 = Sunday).

export interface HoursInfo {
  timezone: string;
  open_now: boolean;
  next_open: string | null; // timestamptz
  next_open_local: string | null; // "YYYY-MM-DDTHH:MM" in the country's zone
  schedule: Array<{ weekday: number; open: string; close: string }>;
  /** days with their own hours (0593): both limits null = closed all day; one limit = the other side stays as usual */
  holidays: Array<{ date: string; name: string; open?: string | null; close?: string | null }>;
}

export interface HoursText {
  /** "lunes a viernes de 9:00 a. m. a 5:00 p. m.; sábados de 9:00 a. m. a 2:00 p. m.; domingos sin atención (hora de Venezuela)" */
  schedule: string;
  openNow: boolean;
  /** "el lunes 7 de diciembre a partir de las 9:00 a. m." · "hoy a partir de las 9:00 a. m." · null when open now */
  nextOpen: string | null;
  holidays: string[];
}

const DAY = ["", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"];
const DAYS = ["", "lunes", "martes", "miércoles", "jueves", "viernes", "sábados", "domingos"];
const MONTH = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** "09:00" → "9:00 a. m."; "17:00" → "5:00 p. m."; "12:00" → "12:00 m." */
export function time12(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  if (h === 12 && m === 0) return "12:00 m.";
  const suffix = h < 12 ? "a. m." : "p. m.";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
}

function scheduleText(schedule: HoursInfo["schedule"], tzLabel: string): string {
  const byDay = new Map<number, string>();
  for (const s of schedule) {
    const span = `de ${time12(s.open)} a ${time12(s.close)}`;
    byDay.set(s.weekday, byDay.has(s.weekday) ? `${byDay.get(s.weekday)} y ${span}` : span);
  }
  const parts: string[] = [];
  let d = 1;
  while (d <= 7) {
    const span = byDay.get(d);
    let e = d;
    while (e + 1 <= 7 && byDay.get(e + 1) === span) e++;
    if (span === undefined) parts.push(e > d ? `${DAY[d]} a ${DAY[e]} sin atención` : `${DAYS[d]} sin atención`);
    else parts.push(e > d ? `${DAY[d]} a ${DAY[e]} ${span}` : `${DAYS[d]} ${span}`);
    d = e + 1;
  }
  return `${parts.join("; ")} (${tzLabel})`;
}

function localDate(d: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

function nextOpenText(local: string, now: Date, tz: string): string {
  const [date, hhmm] = local.split("T");
  const [y, mo, da] = date.split("-").map(Number);
  const today = localDate(now, tz);
  const tomorrow = localDate(new Date(now.getTime() + 86_400_000), tz);
  const isoDow = ((new Date(Date.UTC(y, mo - 1, da)).getUTCDay() + 6) % 7) + 1;
  const at = `a partir de las ${time12(hhmm)}`;
  if (date === today) return `hoy ${at}`;
  if (date === tomorrow) return `mañana ${DAY[isoDow]} ${at}`;
  return `el ${DAY[isoDow]} ${da} de ${MONTH[mo - 1]} ${at}`;
}

/** What a special day means for the customer: closed, or the limit that changes that day. */
function specialDayText(open: string | null | undefined, close: string | null | undefined): string {
  if (open && close) return `atención de ${time12(open)} a ${time12(close)}`;
  if (close) return `atención hasta las ${time12(close)}`;
  if (open) return `atención desde las ${time12(open)}`;
  return "sin atención";
}

export function hoursText(info: HoursInfo | null | undefined, now: Date): HoursText | null {
  if (!info || !Array.isArray(info.schedule) || !info.schedule.length) return null;
  const tz = info.timezone || "America/Caracas";
  const tzLabel = tz === "America/Caracas" ? "hora de Venezuela" : `hora de ${tz}`;
  return {
    schedule: scheduleText(info.schedule, tzLabel),
    openNow: !!info.open_now,
    nextOpen: !info.open_now && info.next_open_local ? nextOpenText(info.next_open_local, now, tz) : null,
    holidays: (info.holidays ?? []).map((h) => {
      const [y, m, d] = String(h.date).split("-").map(Number);
      return `${d} de ${MONTH[m - 1]} de ${y}: ${h.name} (${specialDayText(h.open, h.close)})`;
    }),
  };
}
