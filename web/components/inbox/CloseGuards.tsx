'use client';
// What the inbox, the stage board and the bulk close ask before closing (0612, Gabriel 26-dic): the reason of a lost case,
// and a confirmation when the customer wrote last and nobody answered.
import { useState } from 'react';
import { Icon } from '../Icon';
import { Modal } from '../ui';
import { LOST_REASONS } from '@/lib/labels';
import { OTHER, isOther, otherComment, withComment } from '@/lib/lostReason';
import { confirmNoReply, type Unanswered } from '@/lib/data/conversations';

export function LostReasonField({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  const other = isOther(value);
  return (
    <div className="fld">
      <label htmlFor={id}>¿Por qué se perdió?</label>
      <select id={id} className="sel" value={other ? OTHER : value} onChange={(e) => onChange(e.target.value)}>
        <option value="" disabled>
          Elige el motivo
        </option>
        {LOST_REASONS.map((r) => (
          <option key={r}>{r}</option>
        ))}
      </select>
      {other ? (
        <textarea
          className="inp"
          rows={2}
          maxLength={300}
          value={otherComment(value)}
          onChange={(e) => onChange(withComment(e.target.value))}
          placeholder="Escribe qué pasó"
          aria-label="Qué pasó"
          style={{ marginTop: 8, width: '100%', height: 'auto', padding: 8, resize: 'vertical' }}
        />
      ) : null}
    </div>
  );
}

const KIND: Record<string, string> = { audio: 'Nota de voz', image: 'Imagen', video: 'Video', document: 'Archivo' };
export const unansweredText = (u: Unanswered): string => u.body?.trim() || KIND[u.kind] || 'Mensaje sin texto';

/** «¿Seguro que deseas cerrar?»: the advisor goes back to answer, or says that no reply is needed and it closes. */
export function NoReplyModal({ item, name, number, onClose, onReply, onConfirm }: {
  item: Unanswered;
  name: string;
  number: number;
  onClose: () => void;
  onReply: () => void;
  /** No reply needed (already noted in the conversation): go on closing */
  onConfirm: () => void | Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    // the note is for the record: if it fails the advisor can still close
    await confirmNoReply(item.conversation_id).catch(() => undefined);
    await onConfirm();
  };
  return (
    <Modal title="¿Seguro que deseas cerrar?" onClose={busy ? () => undefined : onClose}>
      <p style={{ margin: '0 0 10px', lineHeight: 1.6 }}>
        <b>{name}</b> <span className="faint tnum">#{number}</span> {item.n > 1 ? `tiene ${item.n} mensajes sin responder. El último:` : 'tiene un mensaje sin responder:'}
      </p>
      <blockquote style={{ margin: '0 0 12px', padding: '8px 12px', borderLeft: '3px solid var(--line)', lineHeight: 1.5, maxHeight: 140, overflow: 'auto', overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>{unansweredText(item)}</blockquote>
      <p className="faint" style={{ fontSize: 12, margin: '0 0 16px' }}>Si no hace falta responder, queda anotado en la conversación con tu nombre.</p>
      <div className="modal-f">
        <button type="button" className="btn" onClick={go} disabled={busy}>
          No necesita respuesta, cerrar
        </button>
        <button type="button" className="btn pri" onClick={onReply} disabled={busy}>
          <Icon name="send" size="sm" />
          Responder
        </button>
      </div>
    </Modal>
  );
}
