import { truncateGraphemes } from "./text.ts";

// 0548: a WhatsApp reply carries a snapshot of the message it answers (messages.payload.reply_to). Nova reads it as a
// short prefix so «Este es el número de orden» quoting «254537820» keeps its meaning.
const KIND_ES: Record<string, string> = { image: "imagen", audio: "nota de voz", video: "video", document: "documento", product_card: "ficha" };

/** "[respondiendo a … «…»] " or "" when the message is not a reply. */
export function quotePrefix(payload: unknown): string {
  const r = (payload as { reply_to?: Record<string, unknown> } | null)?.reply_to;
  if (!r || typeof r !== "object") return "";
  const author = typeof r.author === "string" ? r.author : null;
  if (!author) return "[respondiendo a un mensaje anterior] ";
  const whose = author === "customer" ? "su" : author === "ai" ? "tu" : null;
  const text = typeof r.text === "string" ? r.text.replace(/\s+/g, " ").trim() : "";
  const short = truncateGraphemes(text, 100);
  const kind = typeof r.kind === "string" && KIND_ES[r.kind] ? KIND_ES[r.kind] : "mensaje";
  const masc = kind === "mensaje" || kind === "video" || kind === "documento";
  const lead = whose ? `a ${whose} ${kind}` : `${masc ? "al" : "a la"} ${kind} del asesor`;
  return short ? `[respondiendo ${lead} «${short}»] ` : `[respondiendo ${lead}] `;
}
