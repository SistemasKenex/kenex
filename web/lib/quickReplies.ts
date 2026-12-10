// Variables of the quick replies (0471). Pure functions so the composer and the admin preview share them.

export const QR_VARIABLES: { key: string; label: string }[] = [
  { key: 'nombre', label: 'Primer nombre del cliente' },
  { key: 'nombre_completo', label: 'Nombre completo del cliente' },
  { key: 'pedido', label: 'Número de pedido de la conversación' },
  { key: 'guia', label: 'Número de guía del envío (Odoo)' },
  { key: 'asesor', label: 'Tu primer nombre' },
  { key: 'marca', label: 'Cubitt o Casio' },
];

export type QrValues = Partial<Record<string, string | null | undefined>>;

const VAR_RE = /\{([a-z_]+)\}/g;

/** Keys used in a text, in order, without repeats. */
export function qrKeys(body: string): string[] {
  return [...new Set([...body.matchAll(VAR_RE)].map((m) => m[1]))];
}

/** The customer's name is a courtesy: when unknown it is dropped («Hola {nombre}, …» → «Hola, …»), never sent raw. */
const OPTIONAL_VARS = new Set(['nombre', 'nombre_completo']);
const KNOWN_VARS = new Set(QR_VARIABLES.map((v) => v.key));

/** Replaces the known variables that have a value and drops an unknown customer name; the other missing data stay as
 *  {variable} for the advisor to fill in (sending is blocked while one is left, see unfilledVariables). */
export function fillQuickReply(body: string, values: QrValues): { text: string; missing: string[] } {
  const missing: string[] = [];
  const text = body
    .replace(/ ?\{([a-z_]+)\}/g, (all, k: string) => {
      const v = values[k];
      if (v != null && String(v).trim()) return all.replace(`{${k}}`, String(v).trim());
      if (OPTIONAL_VARS.has(k)) return '';
      if (!missing.includes(k)) missing.push(k);
      return all;
    })
    .replace(/^ +/gm, '');
  return { text, missing };
}

/** Known quick-reply variables still written as {variable} in a text about to be sent. */
export function unfilledVariables(text: string): string[] {
  return qrKeys(text).filter((k) => KNOWN_VARS.has(k));
}

/** Example values for the admin preview. */
export const QR_SAMPLE: QrValues = { nombre: 'María', nombre_completo: 'María Pérez', pedido: 'S72991', guia: '303100502000089', asesor: 'Zulay', marca: 'Cubitt' };

/** «/abc» being typed at the caret: the query after the slash and where it starts; null when there is none. */
export function slashQuery(text: string, caret: number): { query: string; start: number } | null {
  const before = text.slice(0, caret);
  const m = before.match(/(^|\s)\/([a-z0-9_-]{0,30})$/i);
  if (!m) return null;
  return { query: m[2].toLowerCase(), start: caret - m[2].length - 1 };
}
