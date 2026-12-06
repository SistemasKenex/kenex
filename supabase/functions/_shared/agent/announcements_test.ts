import { assert, assertEquals } from "jsr:@std/assert@1";
import { allowedPromoCodes, type Announcement, announcementEvidence, announcementLines, announcementStatus, localYmd } from "./announcements.ts";
import { buildUserMessage } from "./prompt.ts";
import { verifyReply } from "./verify.ts";

const now = new Date("2026-12-06T15:00:00Z"); // 11:00 in Caracas
const tz = "America/Caracas";
const base = { brand: null, details: "Detalle", active: true } as const;
const list: Announcement[] = [
  { ...base, kind: "promocion", title: "Navidad Cubitt", details: "20% en relojes VIVA con el código NAVIDAD20", brand: "cubitt", startsOn: "2026-12-05", endsOn: "2026-12-10" },
  { ...base, kind: "evento", title: "Carrera 10K Caracas", startsOn: "2026-12-14", endsOn: "2026-12-14" },
  { ...base, kind: "situacion", title: "Feriado", startsOn: "2026-12-01", endsOn: "2026-12-02" },
  { ...base, kind: "promocion", title: "Black Friday", startsOn: "2026-11-27", endsOn: "2026-12-31", active: false },
  { ...base, kind: "promocion", title: "Solo Casio", brand: "casio", startsOn: "2026-12-01", endsOn: null },
];

Deno.test("novedades: status by local day", () => {
  const today = localYmd(now, tz);
  assertEquals(today, "2026-12-06");
  assertEquals(list.map((a) => announcementStatus(a, today)), ["vigente", "proxima", "terminada", "apagada", "vigente"]);
});

Deno.test("novedades: context lines for the brand, ordered, with status words", () => {
  const lines = announcementLines(list, "cubitt", now, tz, (s) => s);
  assert(lines[0].startsWith("novedades cargadas por el equipo"));
  assertEquals(lines.length, 5); // header + 4 (the Casio one is filtered out)
  assert(lines[1].includes("Promoción · VIGENTE del 5 de diciembre al 10 de diciembre"));
  assert(lines[2].includes("Evento · PRÓXIMA, el 14 de diciembre"));
  assert(lines[3].includes("TERMINADA"));
  assert(lines[4].includes("DESACTIVADA"));
  assert(!lines.join("\n").includes("Solo Casio"));
});

Deno.test("novedades: published code of a vigente promotion may be repeated; others still blocked", () => {
  assertEquals(allowedPromoCodes(list, "cubitt", now, tz), ["NAVIDAD20"]);
  const ctx = { channel: "webchat" as const, evidence: [announcementEvidence(list, "cubitt", now, tz)!], customerText: "", now, timezone: tz, allowedCodes: allowedPromoCodes(list, "cubitt", now, tz) };
  assert(verifyReply("Usa el código NAVIDAD20 en la web.", ctx).ok);
  assert(verifyReply("Usa el código KENEX30 en la web.", ctx).flags.includes("discount_code"));
});

Deno.test("novedades: they reach the user message, not the system prompt", () => {
  const msg = buildUserMessage({
    conversationId: "c", country: "VE", brand: "cubitt", channel: "webchat", now, timezone: tz,
    contact: { name: null, channelPhoneE164: null, memory: null },
    identity: { level: 0, verifiedRefs: [], failedAttempts: 0, phoneChecked: false, humanVerified: false } as any,
    history: [], inbound: [{ kind: "text", text: "¿tienen alguna promoción?" } as any], announcements: list,
  } as any);
  assert(msg.includes("Navidad Cubitt"));
});
