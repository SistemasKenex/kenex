// «Perdida» needs a reason chosen by the advisor (0612, Gabriel 26-dic): nothing comes preselected, and «Otro» needs a
// comment. It travels as one text: 'Precio' or 'Otro: lo que escribió' (the reports count the latter as «Otro»).
export const OTHER = 'Otro';
export const isOther = (v: string): boolean => /^Otro(:|$)/.test(v);
export const otherComment = (v: string): string => (isOther(v) ? v.replace(/^Otro:? ?/, '') : '');
export const withComment = (comment: string): string => (comment ? `${OTHER}: ${comment}` : OTHER);
/** The text to save, or null while the advisor still has something to choose or write. */
export function lostReasonReady(v: string): string | null {
  const t = v.trim();
  if (!t) return null;
  if (!isOther(t)) return t;
  const c = otherComment(t).replace(/\s+/g, ' ').trim();
  return c.length >= 3 ? withComment(c) : null;
}
