'use client';
// «Solicitud a almacén» in the lead panel of a conversation (Gabriel, 9-dic): the advisor asks almacén for something about
// the customer's order (change of product or color, address, cancellation…) and follows its status here. Almacén
// answers from /almacen; every step also lands as a private line in the conversation.
import { useState } from 'react';
import { Icon } from '../Icon';
import { Modal, useToast } from '../ui';
import { RequestDrawer } from './AlmacenView';
import { useSession } from '@/lib/session';
import { useAsync } from '@/lib/hooks';
import { errMsg, shortTime } from '@/lib/format';
import { createWarehouseRequest, fetchConversationWarehouse, WH_KINDS, WH_STATUS_LABEL, WH_STATUS_PILL } from '@/lib/data/warehouse';

export function WarehouseBlock({ conversationId, orderRefs }: { conversationId: string; orderRefs: string[] }) {
  const s = useSession();
  const canCreate = s.can('almacen', 'create');
  const reqs = useAsync(() => fetchConversationWarehouse(conversationId), [conversationId], []);
  const [asking, setAsking] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const open = (reqs.data ?? []).find((r) => r.id === openId) ?? null;
  if (!canCreate && !reqs.data?.length) return null;
  return (
    <div className="sb">
      <div className="sb-h">
        <span className="eyebrow">Almacén</span>
        {canCreate ? (
          <button className="btn xs" onClick={() => setAsking(true)}>
            <Icon name="truck" size="xs" />
            Solicitud a almacén
          </button>
        ) : null}
      </div>
      {(reqs.data ?? []).map((r) => (
        <button key={r.id} type="button" className="idn" onClick={() => setOpenId(r.id)} style={{ width: '100%', textAlign: 'left', cursor: 'pointer', background: 'none', border: 0, padding: '4px 0' }}>
          <span className="tnum faint">#{r.number}</span>
          <span className="ell" style={{ flex: 1 }}>
            {r.title}
          </span>
          <span className={`pill ${WH_STATUS_PILL[r.status]}`}>{WH_STATUS_LABEL[r.status]}</span>
          <span className="faint" style={{ fontSize: 11 }}>
            {shortTime(r.updated_at)}
          </span>
        </button>
      ))}
      {!reqs.data?.length ? (
        <div className="faint" style={{ fontSize: 12.5 }}>
          Sin solicitudes a almacén.
        </div>
      ) : null}
      {asking ? (
        <AskModal
          conversationId={conversationId}
          orderRefs={orderRefs}
          onClose={() => setAsking(false)}
          onDone={() => {
            setAsking(false);
            reqs.reload();
          }}
        />
      ) : null}
      {open ? <RequestDrawer r={open} onClose={() => setOpenId(null)} onChanged={reqs.reload} /> : null}
    </div>
  );
}

function AskModal({ conversationId, orderRefs, onClose, onDone }: { conversationId: string; orderRefs: string[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [kind, setKind] = useState('cambio_producto');
  const [ref, setRef] = useState(orderRefs[0] ?? '');
  const [detail, setDetail] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (detail.trim().length < 3) return toast('Describe qué necesitas del almacén.', 'err');
    setBusy(true);
    try {
      const r = await createWarehouseRequest({ conversationId, kind, detail: detail.trim(), orderRef: ref.trim() || null });
      toast(`Solicitud #${r.number} enviada a almacén`);
      onDone();
    } catch (e) {
      toast(errMsg(e), 'err');
      setBusy(false);
    }
  };
  return (
    <Modal title="Solicitud a almacén" onClose={busy ? () => undefined : onClose} width={480}>
      <label className="fl">
        <span>Qué necesitas</span>
        <select className="inp" value={kind} onChange={(e) => setKind(e.target.value)}>
          {WH_KINDS.map((k) => (
            <option key={k.key} value={k.key}>
              {k.label}
            </option>
          ))}
        </select>
      </label>
      <label className="fl" style={{ marginTop: 10 }}>
        <span>Pedido</span>
        {orderRefs.length ? (
          <select className="inp" value={ref} onChange={(e) => setRef(e.target.value)}>
            {orderRefs.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
            <option value="">Sin pedido</option>
          </select>
        ) : (
          <input className="inp" value={ref} onChange={(e) => setRef(e.target.value)} placeholder="S12345 (opcional)" />
        )}
      </label>
      <label className="fl" style={{ marginTop: 10 }}>
        <span>Detalle para almacén</span>
        <textarea className="inp" rows={4} value={detail} onChange={(e) => setDetail(e.target.value)} placeholder="Ej.: el cliente pide cambiar el reloj negro por el azul, mismo modelo." autoFocus />
      </label>
      <div className="modal-f">
        <button className="btn" onClick={onClose} disabled={busy}>
          Cancelar
        </button>
        <button className="btn pri" onClick={save} disabled={busy || detail.trim().length < 3}>
          <Icon name="send" size="sm" />
          {busy ? 'Enviando…' : 'Enviar a almacén'}
        </button>
      </div>
    </Modal>
  );
}
