'use client';
// Ventas → «Ganada» needs the order of the sale (0611, Gabriel 26-dic). Without one the advisor either assigns it here, or
// says it was not a sale and closes the case in the funnel it belongs to (Información → Respondida, Garantías…).
// The database refuses the move as well (hint «order_required»), so the inbox, the board and the bulk close share the rule.
import { useEffect, useState } from 'react';
import { Icon } from '../Icon';
import { Modal, useToast } from '../ui';
import { LostReasonField } from './CloseGuards';
import { OrderLinker } from './OrderLinker';
import { fetchAskedOrders, linkOdooOrder, moveStage } from '@/lib/data/conversations';
import { lostReasonReady } from '@/lib/lostReason';
import { closingOptions } from '@/lib/wonOrder';
import type { StageWithPipeline } from '@/lib/data/stages';
import { errMsg } from '@/lib/format';

export function WonOrderModal({ conv, name, stages, onClose, onLinked, onMoved }: {
  conv: { id: string; number: number };
  name: string;
  /** Every stage of the country: the closing ones of the other funnels are offered */
  stages: StageWithPipeline[];
  onClose: () => void;
  /** The order is assigned: go on to «Ganada» */
  onLinked: () => void | Promise<void>;
  /** It was not a sale: closed in another funnel */
  onMoved: (target: StageWithPipeline) => void | Promise<void>;
}) {
  const toast = useToast();
  const [asked, setAsked] = useState<string[]>([]);
  // the order of the sale · a consultation that did not end in a purchase (0612) · it belonged to another funnel
  const [tab, setTab] = useState<'order' | 'lost' | 'other'>('order');
  const [reason, setReason] = useState('');
  const lost = stages.find((s) => s.kind === 'lost' && s.pipeline.vertical === 'ventas');
  const [busy, setBusy] = useState(false);
  const others = closingOptions(stages);

  // orders the customer only asked about: they do not count as a sale until the advisor says so
  useEffect(() => {
    let live = true;
    fetchAskedOrders(conv.id).then((r) => live && setAsked(r), () => undefined);
    return () => {
      live = false;
    };
  }, [conv.id]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };
  const assign = (ref: string) =>
    run(async () => {
      await linkOdooOrder(conv.id, ref);
      await onLinked();
    });
  const move = (st: StageWithPipeline) =>
    run(async () => {
      await moveStage(conv.id, st.key, st.kind === 'lost' ? lostReasonReady(reason) : 'no era una venta', st.pipeline.vertical);
      await onMoved(st);
    });

  return (
    <Modal title="Falta la orden de la venta" onClose={busy ? () => undefined : onClose} width={560}>
      <p style={{ margin: '0 0 12px', lineHeight: 1.6 }}>
        Para pasar a <b>{name}</b> <span className="faint tnum">#{conv.number}</span> a «Ganada» asigna la orden de la venta. Si el cliente no compró, márcala como perdida; si no era una venta, ciérrala en el embudo que corresponde.
      </p>
      <div className="seg" role="group" aria-label="¿Era una venta?" style={{ marginBottom: 12 }}>
        <button type="button" aria-pressed={tab === 'order'} onClick={() => setTab('order')}>
          Asignar la orden
        </button>
        {lost ? (
          <button type="button" aria-pressed={tab === 'lost'} onClick={() => setTab('lost')}>
            No compró
          </button>
        ) : null}
        <button type="button" aria-pressed={tab === 'other'} onClick={() => setTab('other')}>
          No era una venta
        </button>
      </div>
      {tab === 'order' ? (
        <>
          {asked.length ? (
            <div style={{ marginBottom: 4 }}>
              <div className="faint" style={{ fontSize: 12, marginBottom: 6 }}>El cliente consultó en este chat:</div>
              <div className="row wrap" style={{ gap: 6 }}>
                {asked.map((ref) => (
                  <button key={ref} type="button" className="btn sm" disabled={busy} onClick={() => assign(ref)}>
                    <Icon name="check" size="sm" />
                    Es la {ref}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          <OrderLinker conversationId={conv.id} linkedRefs={[]} onLinked={() => run(async () => onLinked())} startOpen />
          <p className="faint" style={{ fontSize: 12, margin: '10px 0 0' }}>Al asignarla, la conversación pasa a «Ganada». Si la orden todavía no está en Odoo, deja el caso abierto y ciérralo cuando aparezca.</p>
        </>
      ) : tab === 'lost' && lost ? (
        <>
          <LostReasonField id="wonlost" value={reason} onChange={setReason} />
          <button type="button" className="btn pri" disabled={busy || !lostReasonReady(reason)} onClick={() => move(lost)}>
            <Icon name="check" size="sm" />
            Cerrar como {lost.name.toLowerCase()}
          </button>
        </>
      ) : (
        <>
          <div className="tpl-pick" role="group" aria-label="Cerrar en otro embudo">
            {others.map((st) => (
              <button key={st.id} type="button" disabled={busy} onClick={() => move(st)}>
                {st.pipeline.name} · {st.name}
              </button>
            ))}
          </div>
          <p className="faint" style={{ fontSize: 12, margin: '10px 0 0' }}>Sale de Ventas y se cierra en ese embudo. Queda en el historial con tu nombre.</p>
        </>
      )}
      <div className="modal-f">
        <button type="button" className="btn" onClick={onClose} disabled={busy}>
          Cancelar
        </button>
      </div>
    </Modal>
  );
}
