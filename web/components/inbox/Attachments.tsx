'use client';
// Files waiting in the composer (PEN-15828): several at once, sent one after the other as separate messages.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon';
import { prepareImage } from '../public/Media';
import { fileKindOf, planAttachments, readyLabel } from '@/lib/attachments';
import type { PendingImage, ReplyFileKind } from '@/lib/data/conversations';
import { errMsg, uuid } from '@/lib/format';

/** `pending` survives failures so a retry reuses the upload and the client_msg_id. */
export interface ComposerFile {
  id: string;
  blob: Blob;
  /** local preview (images and videos); '' for documents */
  url: string;
  kind: ReplyFileKind;
  name: string;
  pending: PendingImage;
  progress: number | null;
  failed: boolean;
}
export interface SendOutcome {
  sent: number;
  total: number;
  failed: { file: ComposerFile; error: unknown } | null;
}

export function useAttachments(channel: string, onProblem: (msg: string) => void) {
  const [files, setFiles] = useState<ComposerFile[]>([]);
  const [preparing, setPreparing] = useState(false);
  // the send loop outlives renders: it reads and writes the list through this ref
  const ref = useRef<ComposerFile[]>([]);
  const commit = useCallback((fn: (x: ComposerFile[]) => ComposerFile[]) => {
    ref.current = fn(ref.current);
    setFiles(ref.current);
  }, []);
  const remove = useCallback(
    (id: string) =>
      commit((x) => {
        const f = x.find((y) => y.id === id);
        if (f?.url) URL.revokeObjectURL(f.url);
        return x.filter((y) => y.id !== id);
      }),
    [commit],
  );
  useEffect(() => () => ref.current.forEach((f) => f.url && URL.revokeObjectURL(f.url)), []);

  /** Adds the files that can go; true when at least one was attached. */
  const add = async (picked: File[]): Promise<boolean> => {
    if (!picked.length || preparing) return false;
    const { accepted, problems } = planAttachments(picked, ref.current.length, channel);
    problems.forEach(onProblem);
    if (!accepted.length) return false;
    setPreparing(true);
    let added = false;
    try {
      // one at a time: decoding ten phone photos together exhausts the memory of a phone
      for (const file of accepted) {
        const kind = fileKindOf(file)!;
        try {
          const blob = kind === 'image' ? await prepareImage(file) : file;
          const id = uuid();
          const url = kind === 'document' ? '' : URL.createObjectURL(blob);
          commit((x) => [...x, { id, blob, url, kind, name: file.name, pending: { clientMsgId: id, storagePath: null }, progress: null, failed: false }]);
          added = true;
        } catch (e) {
          onProblem(accepted.length > 1 ? `${file.name}: ${errMsg(e)}` : errMsg(e));
        }
      }
    } finally {
      setPreparing(false);
    }
    return added;
  };

  /** Sends in order and stops at the first failure, so the customer gets them in the order chosen and a retry goes on from there. */
  const sendAll = async (sendOne: (f: ComposerFile, first: boolean, onProgress: (p: number) => void) => Promise<void>): Promise<SendOutcome> => {
    const queue = ref.current;
    const patch = (id: string, p: Partial<ComposerFile>) => commit((x) => x.map((f) => (f.id === id ? { ...f, ...p } : f)));
    let sent = 0;
    for (const file of queue) {
      patch(file.id, { progress: 0, failed: false });
      try {
        await sendOne(file, sent === 0, (progress) => patch(file.id, { progress }));
      } catch (error) {
        patch(file.id, { progress: null, failed: true });
        return { sent, total: queue.length, failed: { file, error } };
      }
      remove(file.id);
      sent++;
    }
    return { sent, total: queue.length, failed: null };
  };

  return { files, preparing, add, remove, sendAll };
}

export function AttachmentTray({ files, preparing, sending, onRemove }: { files: ComposerFile[]; preparing: boolean; sending: boolean; onRemove: (id: string) => void }) {
  if (!files.length && !preparing) return null;
  const failed = files.find((f) => f.failed);
  const active = files.find((f) => f.progress != null);
  const status = preparing
    ? 'Preparando archivos…'
    : failed
      ? `No se envió ${failed.name || 'el archivo'} · pulsa Enviar para reintentar`
      : active
        ? files.length > 1
          ? `Enviando… faltan ${files.length}`
          : `Subiendo… ${Math.round((active.progress ?? 0) * 100)} %`
        : files.length === 1 && files[0].kind !== 'image'
          ? `${files[0].name} · ${(files[0].blob.size / 1048576).toFixed(1)} MB`
          : readyLabel(files.map((f) => f.kind));
  return (
    <div className="catt" data-testid="composer-image">
      <ul className="catt-list" aria-label="Archivos por enviar">
        {files.map((f, i) => (
          <li key={f.id} className={f.failed ? 'failed' : undefined} title={f.name}>
            {f.kind === 'video' ? (
              <video src={f.url} muted preload="metadata" aria-label={`Video ${i + 1} por enviar`} />
            ) : f.kind === 'image' ? (
              // eslint-disable-next-line @next/next/no-img-element -- local blob preview
              <img src={f.url} alt={`Imagen ${i + 1} por enviar`} />
            ) : (
              <span className="ph">
                <Icon name="file" />
              </span>
            )}
            {f.progress != null ? (
              <span className="cbar" role="progressbar" aria-label={`Subiendo ${f.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(f.progress * 100)}>
                <i style={{ width: `${Math.round(f.progress * 100)}%` }} />
              </span>
            ) : null}
            {!sending ? (
              <button type="button" className="catt-x" onClick={() => onRemove(f.id)} aria-label={`Quitar ${f.name || `archivo ${i + 1}`}`} title="Quitar">
                <Icon name="x" size="xs" />
              </button>
            ) : null}
          </li>
        ))}
        {preparing ? (
          <li aria-hidden="true">
            <span className="ph">
              <Icon name="image" />
            </span>
          </li>
        ) : null}
      </ul>
      <div className={`catt-t${failed ? ' failed' : ''}`} role="status">
        <b>{status}</b>
        <span className="faint">{files.length > 1 ? 'Salen en este orden. El texto de abajo va con el primero (opcional).' : 'El texto de abajo va como comentario (opcional).'}</span>
      </div>
    </div>
  );
}
