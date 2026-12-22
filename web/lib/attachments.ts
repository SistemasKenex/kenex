// Files waiting in the inbox composer (PEN-15828): what may be attached, how many at once and what the advisor reads.
import type { ReplyFileKind } from './data/conversations';

/** Per message round: enough for a set of product photos without flooding the customer. */
export const MAX_ATTACHMENTS = 10;

const DOC_MIMES = [
  'application/pdf',
  'application/msword',
  'application/vnd.ms-excel',
  'text/plain',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
];
export const FILE_ACCEPT = `image/*,video/mp4,video/3gpp,${DOC_MIMES.join(',')},.pdf,.doc,.docx,.xls,.xlsx`;

export type FileLike = Pick<File, 'type' | 'size' | 'name'>;

export function fileKindOf(f: Pick<File, 'type'>): ReplyFileKind | null {
  if (f.type.startsWith('image/')) return 'image';
  if (f.type === 'video/mp4' || f.type === 'video/3gpp') return 'video';
  if (DOC_MIMES.includes(f.type)) return 'document';
  return null;
}

/** Why this file cannot go through this channel (null = it can). */
export function attachmentProblem(f: FileLike, channel: string): string | null {
  const kind = fileKindOf(f);
  if (!kind) return 'Formato no admitido: imagen, PDF, Word, Excel o video MP4.';
  if (kind === 'image') return null;
  if (channel !== 'whatsapp') return 'Los documentos y videos solo se envían por WhatsApp.';
  if (kind === 'video' && f.size > 16 * 1048576) return 'El video pesa más de 16 MB (límite de WhatsApp).';
  if (kind === 'document' && f.size > 25 * 1048576) return 'El documento pesa más de 25 MB.';
  return null;
}

/** Splits a selection into what goes in the composer and the notices for what stays out (each reason once). */
export function planAttachments<T extends FileLike>(files: T[], already: number, channel: string): { accepted: T[]; problems: string[] } {
  const problems = new Set<string>();
  const valid = files.filter((f) => {
    const p = attachmentProblem(f, channel);
    if (p) problems.add(p);
    return !p;
  });
  const room = Math.max(0, MAX_ATTACHMENTS - already);
  if (valid.length > room) problems.add(`Puedes enviar hasta ${MAX_ATTACHMENTS} archivos a la vez: ${valid.length - room === 1 ? 'uno quedó' : `${valid.length - room} quedaron`} por fuera.`);
  return { accepted: valid.slice(0, room), problems: [...problems] };
}

const NOUN: Record<ReplyFileKind, [string, string]> = {
  image: ['Imagen lista', 'imágenes listas'],
  video: ['Video listo', 'videos listos'],
  document: ['Documento listo', 'documentos listos'],
};
export function readyLabel(kinds: ReplyFileKind[]): string {
  const same = kinds.every((k) => k === kinds[0]);
  if (kinds.length === 1) return NOUN[kinds[0]][0];
  return same ? `${kinds.length} ${NOUN[kinds[0]][1]}` : `${kinds.length} archivos listos`;
}
