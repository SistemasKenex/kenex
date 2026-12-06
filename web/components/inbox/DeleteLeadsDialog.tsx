'use client';
import { useState } from 'react';
import { Icon } from '@/components/Icon';
import { Modal, useToast } from '@/components/ui';
import { deleteContacts } from '@/lib/data/contacts';
import { errMsg, fmt } from '@/lib/format';

export interface LeadToDelete {
  contactId: string;
  name: string;
}

/** Confirmation for deleting whole leads: contact + all its conversations, messages and files (admin, 0436). */
export function DeleteLeadsDialog({ leads, onClose, onDone }: { leads: LeadToDelete[]; onClose: () => void; onDone: (contactIds: string[]) => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const uniq = [...new Map(leads.map((l) => [l.contactId, l])).values()];
  const n = uniq.length;
  async function run() {
    setBusy(true);
    setErr('');
    try {
      const r = await deleteContacts(uniq.map((l) => l.contactId));
      toast(`${fmt(r.contacts)} ${r.contacts === 1 ? 'lead eliminado' : 'leads eliminados'} (${fmt(r.conversations)} ${r.conversations === 1 ? 'conversación' : 'conversaciones'}, ${fmt(r.messages)} mensajes)`);
      onDone(uniq.map((l) => l.contactId));
    } catch (e) {
      setErr(errMsg(e));
      setBusy(false);
    }
  }
  return (
    <Modal title={n === 1 ? 'Eliminar lead' : `Eliminar ${fmt(n)} leads`} onClose={busy ? () => undefined : onClose} width={460}>
      <p style={{ marginTop: 0 }}>
        Se borran {n === 1 ? 'el contacto' : 'los contactos'} y <b>todas sus conversaciones</b>, mensajes, archivos, notas y carrito. No se puede deshacer.
      </p>
      <ul className="del-list">
        {uniq.slice(0, 8).map((l) => (
          <li key={l.contactId}>
            <Icon name="users" size="xs" /> {l.name}
          </li>
        ))}
        {n > 8 ? <li className="faint">y {fmt(n - 8)} más</li> : null}
      </ul>
      {err ? (
        <div className="auth-err" role="alert">
          <Icon name="alert" size="sm" />
          <span>{err}</span>
        </div>
      ) : null}
      <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
        <button type="button" className="btn" onClick={onClose} disabled={busy}>
          Cancelar
        </button>
        <button type="button" className="btn pri danger-fill" onClick={run} disabled={busy}>
          <Icon name="trash" size="sm" />
          {busy ? 'Eliminando…' : 'Eliminar definitivamente'}
        </button>
      </div>
    </Modal>
  );
}
