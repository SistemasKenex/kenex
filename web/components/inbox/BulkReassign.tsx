'use client';
// Reasignar varias conversaciones a la vez (Gabriel, 9-dic): el supervisor marca conversaciones en la lista del Inbox
// («Seleccionar») y las pasa a un asesor o las devuelve a la cola. Una por una con reassign_conversation (mismas reglas que
// el menú de la conversación: la marca del asesor tiene que cubrir la de la conversación).
import { useEffect, useState } from 'react';
import { Icon } from '../Icon';
import { Modal, useToast } from '../ui';
import { closeConversation, confirmNoReply, fetchTransferTargets, fetchUnanswered, reassignConversation, type Unanswered } from '@/lib/data/conversations';
import { needsOrder } from '@/lib/wonOrder';
import { lostReasonReady } from '@/lib/lostReason';
import { LostReasonField, unansweredText } from './CloseGuards';
import type { Advisor } from '@/lib/data/profiles';
import { errMsg, fmt, norm } from '@/lib/format';

const QUEUE = '__queue__';

export function BulkReassignModal({ ids, advisors: given, onClose, onDone }: { ids: string[]; advisors?: Advisor[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  // an advisor (no team directory): the people they can pass the conversation to, as in the conversation's menu
  const [loaded, setLoaded] = useState<Advisor[]>([]);
  useEffect(() => {
    if (given || !ids.length) return;
    fetchTransferTargets(ids[0]).then(
      (ts) => setLoaded(ts.filter((t) => !t.is_current).map((t) => ({ id: t.user_id, name: t.full_name || 'Sin nombre' }))),
      () => setLoaded([]),
    );
  }, [given, ids]);
  const advisors = given ?? loaded;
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

/** «Cerrar» varias a la vez (Gabriel, 9-dic): Ventas pide Ganada/Perdida y Garantías aprobada/rechazada, una vez para todas
 *  las de ese embudo; Pedidos e Información cierran solas (Resuelta / Respondida). Mismas reglas que «Cerrar conversación». */
const WARRANTY_CLOSE = [{ key: 'closed_approved', name: 'Cerrada · aprobada' }, { key: 'closed_rejected', name: 'Cerrada · rechazada' }];
const CHOICES: Record<string, { label: string; opts: { key: string; name: string; lost?: boolean }[] }> = {
  ventas: { label: 'Ventas', opts: [{ key: 'won', name: 'Ganada' }, { key: 'lost', name: 'Perdida', lost: true }] },
  garantias: { label: 'Garantías retail', opts: WARRANTY_CLOSE },
  garantias_mayor: { label: 'Garantías al mayor', opts: WARRANTY_CLOSE },
};
export function BulkCloseModal({ items, onClose, onDone }: { items: { id: string; vertical: string | null }[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const need = Object.keys(CHOICES).filter((v) => items.some((i) => i.vertical === v));
  const [pick, setPick] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const ready = need.every((v) => pick[v]) && (pick.ventas !== 'lost' || !!lostReasonReady(reason));
  // 0612: some have a message nobody answered: leave them open or close them anyway
  const [replyAsk, setReplyAsk] = useState<Unanswered[] | null>(null);
  const start = async () => {
    setBusy(true);
    const found = await fetchUnanswered(items.map((i) => i.id)).catch(() => []);
    if (!found.length) return run(items);
    setReplyAsk(found);
    setBusy(false);
  };
  const run = async (list: typeof items, answered: Unanswered[] = []) => {
    setBusy(true);
    for (const u of answered) await confirmNoReply(u.conversation_id).catch(() => undefined);
    let ok = 0;
    let waiting = 0;
    let noOrder = 0; // 0611: «Ganada» needs its order, one by one
    const errors: string[] = [];
    for (const it of list) {
      const key = it.vertical ? (pick[it.vertical] ?? null) : null;
      try {
        const { result } = await closeConversation(it.id, key, key === 'lost' ? lostReasonReady(reason) : null);
        if (result === 'choose_stage') throw new Error('falta elegir cómo se cierra');
        if (result === 'waiting') waiting++;
        else ok++;
      } catch (e) {
        if (needsOrder(e)) noOrder++;
        else errors.push(errMsg(e));
      }
      setDone((d) => d + 1);
    }
    setBusy(false);
    const skipped = items.length - list.length;
    const left = (skipped ? ` · ${fmt(skipped)} siguen abiertas: falta responderle al cliente` : '') + (noOrder ? ` · ${fmt(noOrder)} siguen abiertas: falta la orden de la venta, ábrelas para asignarla o pasarlas a otro embudo` : '');
    if (errors.length) toast(`${fmt(ok)} cerradas${left} · ${fmt(errors.length)} no se pudieron${/not allowed/.test(errors[0]) ? ' (no son tuyas)' : `: ${errors[0]}`}`, 'err');
    else toast(`${fmt(ok)} conversaciones cerradas${waiting ? ` · ${fmt(waiting)} quedaron esperando al cliente (su última pregunta no tiene respuesta)` : ''}${left}`, noOrder ? 'err' : undefined);
    onDone();
  };
  if (replyAsk) {
    const pend = new Set(replyAsk.map((u) => u.conversation_id));
    const rest = items.filter((i) => !pend.has(i.id));
    return (
      <Modal title="¿Seguro que deseas cerrar?" onClose={busy ? () => undefined : onClose} width={500}>
        <p style={{ margin: '0 0 10px', lineHeight: 1.6 }}>
          {replyAsk.length === 1 ? 'Una de estas conversaciones tiene' : `${fmt(replyAsk.length)} de estas conversaciones tienen`} un mensaje del cliente sin responder:
        </p>
        <ul style={{ margin: '0 0 14px', paddingLeft: 18, lineHeight: 1.6, maxHeight: 220, overflow: 'auto', overflowWrap: 'anywhere' }}>
          {replyAsk.map((u) => (
            <li key={u.conversation_id}>{unansweredText(u).slice(0, 120)}</li>
          ))}
        </ul>
        <div className="modal-f">
          {busy ? <span className="hint" style={{ marginRight: 'auto' }}>{`${fmt(done)} cerradas…`}</span> : null}
          <button className="btn" onClick={() => run(items, replyAsk)} disabled={busy}>
            No necesitan respuesta, cerrar todas
          </button>
          <button className="btn pri" onClick={() => (rest.length ? run(rest) : onClose())} disabled={busy}>
            {rest.length ? `Dejarlas abiertas y cerrar ${rest.length === 1 ? 'la otra' : `las otras ${fmt(rest.length)}`}` : 'Dejarlas abiertas'}
          </button>
        </div>
      </Modal>
    );
  }
  return (
    <Modal title={`Cerrar ${fmt(items.length)} conversaciones`} onClose={busy ? () => undefined : onClose} width={460}>
      <p className="faint" style={{ marginTop: 0, fontSize: 13 }}>
        Pasan a la etapa de cierre de su embudo y salen de la bandeja activa. Si el cliente vuelve a escribir, se reabren solas.
      </p>
      {need.map((v) => (
        <div key={v} className="fld" style={{ marginBottom: 10 }}>
          <label>
            {CHOICES[v].label} ({fmt(items.filter((i) => i.vertical === v).length)}): ¿cómo se cierran?
          </label>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {CHOICES[v].opts.map((o) => (
              <button key={o.key} type="button" className={`btn sm ${pick[v] === o.key ? 'pri' : ''}`} onClick={() => setPick({ ...pick, [v]: o.key })}>
                {o.name}
              </button>
            ))}
          </div>
          {v === 'ventas' && pick[v] === 'won' ? <span className="hint">Solo se cierran las que ya tienen su orden asignada.</span> : null}
          {v === 'ventas' && pick[v] === 'lost' ? (
            <div style={{ marginTop: 8 }}>
              <LostReasonField id="bulklost" value={reason} onChange={setReason} />
            </div>
          ) : null}
        </div>
      ))}
      <div className="modal-f">
        {busy ? <span className="hint" style={{ marginRight: 'auto' }}>{`${fmt(done)} de ${fmt(items.length)}…`}</span> : null}
        <button className="btn" onClick={onClose} disabled={busy}>
          Cancelar
        </button>
        <button className="btn pri" onClick={start} disabled={!ready || busy}>
          <Icon name="check" size="sm" />
          {busy ? 'Cerrando…' : 'Cerrar'}
        </button>
      </div>
    </Modal>
  );
}
