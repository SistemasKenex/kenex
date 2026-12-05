// Personal-data minimization. Connectors return only masked values; the agent never sees full PII.

/** "María Gabriela Pérez" → "María P." */
export function maskName(name: string | null | undefined): string | null {
  if (!name) return null;
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;
  const first = parts[0][0].toUpperCase() + parts[0].slice(1).toLowerCase();
  if (parts.length === 1) return first;
  const last = parts[parts.length - 1];
  return `${first} ${last[0].toUpperCase()}.`;
}

/** Digits of a document (cédula/RIF) without letters or separators. */
export function docDigits(doc: string | null | undefined): string {
  return (doc ?? "").replace(/\D/g, "");
}

/** Constant-time-ish comparison of the last 4 digits of a document. */
export function docLast4Matches(doc: string | null | undefined, last4: string | null | undefined): boolean {
  const d = docDigits(doc);
  const l = docDigits(last4);
  if (d.length < 6 || l.length !== 4) return false;
  const tail = d.slice(-4);
  let diff = 0;
  for (let i = 0; i < 4; i++) diff |= tail.charCodeAt(i) ^ l.charCodeAt(i);
  return diff === 0;
}
