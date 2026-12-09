'use client';
// Solicitudes del pedido en el detalle de /pedidos (0517, Gabriel 9-dic): almacén le pide algo a ventas desde el pedido
// («ese producto no hay y ya no va a haber») y aquí se ven todas las solicitudes de ese pedido, en las dos direcciones.
import { useState } from 'react';
import { Icon } from '../Icon';
import { Modal, useToast } from '../ui';
import { RequestDrawer } from './AlmacenView';
import { useSession } from '@/lib/session';
import { useAsync } from '@/lib/hooks';
import { errMsg, shortTime } from '@/lib/format';
import { createSalesRequest, fetchOrderWarehouse, WH_SALES_KINDS, WH_STATUS_LABEL, WH_STATUS_PILL } from '@/lib/data/warehouse';

export function OrderRequests({ orderKey, odooId }: { orderKey: string; odooId: number | null }) {
  const s = useSession();
  const canAsk = s.can('almacen', 'edit');
  const reqs = useAsync(() => (odooId ? fetchOrderWarehouse(odooId) : Promise.resolve([])), [odooId], []);
  const [asking, setAsking] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const open = (reqs.data ?? []).find((r) => r.id === openId) ?? null;
  if (!canAsk && !reqs.data?.length) return null;
  return (
    <section className="oq-sec">
      <h4 className="between">
        <span>Solicitudes de este pedido</span>
        {canAsk ? (
          <button className="btn xs" onClick={() => setAsking(true)} title="Pedirle algo a los asesores de venta: producto agotado, ofrecer otro, datos del cliente…">
            <Icon name="send" size="xs" />
            Pedir a ventas
          </button>
        ) : null}
      </h4>
      {(reqs.data ?? []).map((r) => (
        <button key={r.id} type="button" className="idn" onClick={() => setOpenId(r.id)} style={{ width: '100%', textAlign: 'left', cursor: 'pointer', background: 'none', border: 0, padding: '4px 0', display: 'flex', gap: 6, alignItems: 'center' }}>
          <span className="tnum faint">#{r.number}</span>
          <span className={`pill ${r.direction === 'to_ventas' ? 'info' : ''}`} style={{ fontSize: 10.5 }}>
            {r.direction === 'to_ventas' ? 'A ventas' : 'A almacén'}
          </span>
          <span className="ell" style={{ flex: 1 }}>
            {r.title}
          </span>
          <span className={`pill ${WH_STATUS_PILL[r.status]}`}>{WH_STATUS_LABEL[r.status]}</span>
          <span className="faint" style={{ fontSize: 11 }}>
            {shortTime(r.updated_at)}
          </span>
        </button>
      ))}
      {!reqs.data?.length ? <p className="faint" style={{ fontSize: 12.5, margin: 0 }}>Sin solicitudes.</p> : null}
      {asking ? (
        <AskSalesModal
          orderKey={orderKey}
          onClose={() => setAsking(false)}
          onDone={() => {
            setAsking(false);
            reqs.reload();
          }}
        />
      ) : null}
      {open ? <RequestDrawer r={open} onClose={() => setOpenId(null)} onChanged={reqs.reload} /> : null}
    </section>
  );
}

function AskSalesModal({ orderKey, onClose, onDone }: { orderKey: string; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [kind, setKind] = useState('sin_stock');
  const [detail, setDetail] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (detail.trim().length < 3) return toast('Describe qué necesitas de ventas.', 'err');
    setBusy(true);
    try {
      const r = await createSalesRequest(orderKey, kind, detail.trim());
      toast(`Solicitud #${r.number} enviada a ventas${r.conversation_id ? ' (quedó nota en la conversación)' : ''}`);
      onDone();
    } catch (e) {
      toast(errMsg(e), 'err');
      setBusy(false);
    }
  };
  return (
    <Modal title="Solicitud a ventas" onClose={busy ? () => undefined : onClose} width={480}>
      <label className="fl">
        <span>Qué pasa</span>
        <select className="inp" value={kind} onChange={(e) => setKind(e.target.value)}>
          {WH_SALES_KINDS.map((k) => (
            <option key={k.key} value={k.key}>
              {k.label}
            </option>
          ))}
        </select>
      </label>
      <label className="fl" style={{ marginTop: 10 }}>
        <span>Detalle para el asesor</span>
        <textarea className="inp" rows={4} value={detail} onChange={(e) => setDetail(e.target.value)} placeholder="Ej.: no hay CT-COF4V negro y no va a llegar; ofrecerle el azul o la devolución." autoFocus />
      </label>
      <div className="modal-f">
        <button className="btn" onClick={onClose} disabled={busy}>
          Cancelar
        </button>
        <button className="btn pri" onClick={save} disabled={busy || detail.trim().length < 3}>
          <Icon name="send" size="sm" />
          {busy ? 'Enviando…' : 'Enviar a ventas'}
        </button>
      </div>
    </Modal>
  );
}
