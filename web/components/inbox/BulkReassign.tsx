'use client';
// Reasignar varias conversaciones a la vez (Gabriel, 9-dic): el supervisor marca conversaciones en la lista del Inbox
// («Seleccionar») y las pasa a un asesor o las devuelve a la cola. Una por una con reassign_conversation (mismas reglas que
// el menú de la conversación: la marca del asesor tiene que cubrir la de la conversación).
import { useState } from 'react';
import { Icon } from '../Icon';
import { Modal, useToast } from '../ui';
import { reassignConversation } from '@/lib/data/conversations';
import type { Advisor } from '@/lib/data/profiles';
import { errMsg, fmt, norm } from '@/lib/format';

const QUEUE = '__queue__';

export function BulkReassignModal({ ids, advisors, onClose, onDone }: { ids: string[]; advisors: Advisor[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [to, setTo] = useState('');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const shown = advisors.filter((a) => !q || norm(a.name).includes(norm(q)));

  const run = async () => {
    if (!to) return;
    setBusy(true);
    const userId = to === QUEUE ? null : to;
    let ok = 0;
    const errors: string[] = [];
    for (const id of ids) {
      try {
        await reassignConversation(id, userId);
        ok++;
      } catch (e) {
        errors.push(errMsg(e));
      }
      setDone((d) => d + 1);
    }
    setBusy(false);
    const name = userId ? (advisors.find((a) => a.id === userId)?.name ?? 'el asesor') : null;
    if (errors.length) {
      const brand = errors.some((m) => /does not handle brand/.test(m));
      toast(`${fmt(ok)} reasignadas · ${fmt(errors.length)} no se pudieron${brand ? ' (son de una marca que esa persona no atiende)' : `: ${errors[0]}`}`, 'err');
    } else toast(userId ? `${fmt(ok)} conversaciones pasadas a ${name}` : `${fmt(ok)} conversaciones devueltas a la cola`);
    onDone();
  };

  return (
    <Modal title={`Reasignar ${fmt(ids.length)} conversaciones`} onClose={busy ? () => undefined : onClose} width={460}>
      <input className="inp" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar asesor…" aria-label="Buscar asesor" style={{ marginBottom: 8 }} autoFocus />
      <div className="tpl-pick" style={{ maxHeight: 320 }} role="radiogroup" aria-label="Pasar a">
        <button type="button" className={to === QUEUE ? 'on' : ''} onClick={() => setTo(QUEUE)} role="radio" aria-checked={to === QUEUE}>
          <span className="row" style={{ gap: 6 }}>
            <Icon name="inbox" size="xs" />
            Devolver a la cola (el reparto las asigna)
          </span>
        </button>
        {shown.map((a) => (
          <button key={a.id} type="button" className={to === a.id ? 'on' : ''} onClick={() => setTo(a.id)} role="radio" aria-checked={to === a.id}>
            {a.name}
          </button>
        ))}
        {!shown.length ? <p className="faint">Nadie coincide.</p> : null}
      </div>
      <div className="modal-f">
        {busy ? <span className="hint" style={{ marginRight: 'auto' }}>{`${fmt(done)} de ${fmt(ids.length)}…`}</span> : null}
        <button className="btn" onClick={onClose} disabled={busy}>
          Cancelar
        </button>
        <button className="btn pri" onClick={run} disabled={!to || busy}>
          <Icon name="swap" size="sm" />
          {busy ? 'Reasignando…' : 'Reasignar'}
        </button>
      </div>
    </Modal>
  );
}
