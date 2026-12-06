// Novedades (0441): promotions, events and situations the team writes in the admin. Nova gets them in every turn with
// their status for the local day, so it can answer "¿hay alguna promoción?", "¿qué evento tienen?" or "¿abren hoy con
// el feriado?" — and knows that a turned-off or past item no longer applies (Gabriel, 6-dic-2026).

export type AnnouncementKind = "promocion" | "evento" | "situacion";
export type AnnouncementStatus = "vigente" | "proxima" | "terminada" | "apagada";

export interface Announcement {
  kind: AnnouncementKind;
  title: string;
  details: string;
  brand: string | null; // null = both brands
  startsOn: string; // YYYY-MM-DD
  endsOn: string | null; // YYYY-MM-DD, null = no end date
  active: boolean;
}

const KIND_ES: Record<AnnouncementKind, string> = { promocion: "Promoción", evento: "Evento", situacion: "Situación" };
const ORDER: Record<AnnouncementStatus, number> = { vigente: 0, proxima: 1, terminada: 2, apagada: 3 };
const MAX_ITEMS = 12;
const MAX_DETAILS = 600;

/** YYYY-MM-DD of `now` in the country's time zone. */
export function localYmd(now: Date, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function announcementStatus(a: Announcement, today: string): AnnouncementStatus {
  if (!a.active) return "apagada";
  if (a.startsOn > today) return "proxima";
  if (a.endsOn && a.endsOn < today) return "terminada";
  return "vigente";
}

/** "2026-12-06" → "6 de diciembre" (the verifier recognizes this form as a date). */
export function dateEs(ymd: string): string {
  return new Date(`${ymd}T12:00:00Z`).toLocaleDateString("es-VE", { day: "numeric", month: "long", timeZone: "UTC" });
}

function rangeEs(a: Announcement): string {
  if (!a.endsOn) return `desde el ${dateEs(a.startsOn)}, sin fecha de fin`;
  if (a.endsOn === a.startsOn) return `el ${dateEs(a.startsOn)}`;
  return `del ${dateEs(a.startsOn)} al ${dateEs(a.endsOn)}`;
}

const STATUS_ES: Record<AnnouncementStatus, (a: Announcement) => string> = {
  vigente: (a) => `VIGENTE ${rangeEs(a)}`,
  proxima: (a) => `PRÓXIMA, ${rangeEs(a)}; todavía no aplica`,
  terminada: (a) => `TERMINADA (fue ${rangeEs(a)}); ya no aplica`,
  apagada: (a) => `DESACTIVADA por el equipo (era ${rangeEs(a)}); ya no aplica`,
};

/** Items relevant to this brand, ordered vigente → próxima → terminada → apagada, capped. */
export function relevantAnnouncements(list: Announcement[], brand: string, today: string): Array<Announcement & { status: AnnouncementStatus }> {
  return list
    .filter((a) => !a.brand || a.brand === brand)
    .map((a) => ({ ...a, status: announcementStatus(a, today) }))
    .sort((x, y) => ORDER[x.status] - ORDER[y.status] || (x.status === "proxima" ? x.startsOn.localeCompare(y.startsOn) : y.startsOn.localeCompare(x.startsOn)))
    .slice(0, MAX_ITEMS);
}

/** Context lines for the user message (volatile: never in the cached system prompt). */
export function announcementLines(
  list: Announcement[] | undefined,
  brand: string,
  now: Date,
  timezone: string,
  clean: (s: string, max: number) => string,
): string[] {
  const items = relevantAnnouncements(list ?? [], brand, localYmd(now, timezone));
  if (!items.length) return [];
  return [
    "novedades cargadas por el equipo (estado al día de hoy). Úsalas cuando el cliente pregunte por promociones, eventos o lo que está pasando, " +
      "o cuando una promoción VIGENTE tenga que ver con lo que busca. Lo PRÓXIMO aún no aplica (di desde cuándo); lo TERMINADO o DESACTIVADO ya no aplica: " +
      "si preguntan por eso, dilo así y no lo ofrezcas. No inventes condiciones que no estén aquí:",
    ...items.map((a) => `- [${KIND_ES[a.kind]} · ${STATUS_ES[a.status](a)}] ${clean(a.title, 120)}: ${clean(a.details, MAX_DETAILS)}`),
  ];
}

/** Evidence for the verifiers: dates and amounts of the items may be cited. */
export function announcementEvidence(list: Announcement[] | undefined, brand: string, now: Date, timezone: string): string | null {
  const items = relevantAnnouncements(list ?? [], brand, localYmd(now, timezone));
  if (!items.length) return null;
  return JSON.stringify({
    novedades: items.map((a) => ({ tipo: a.kind, estado: a.status, titulo: a.title, detalle: a.details, desde: a.startsOn, hasta: a.endsOn, fechas: rangeEs(a) })),
  });
}

/** Discount-like codes written in a VIGENTE promotion: the team published them, so Nova may repeat them. */
export function allowedPromoCodes(list: Announcement[] | undefined, brand: string, now: Date, timezone: string): string[] {
  const out = new Set<string>();
  for (const a of relevantAnnouncements(list ?? [], brand, localYmd(now, timezone))) {
    if (a.status !== "vigente" || a.kind !== "promocion") continue;
    for (const m of `${a.title} ${a.details}`.matchAll(/\b[A-Z][A-Z0-9]{2,}[-_]?[A-Z0-9]{2,}\b/g)) out.add(m[0]);
  }
  return [...out];
}
