'use client';
// «Falta en Odoo» se limpia a mano (PEN-15712, Jesmir 13-dic-2026): a Cashea order that is already in Odoo under another
// number (loaded by hand, the Cashea number only in a note) is linked to that order; one that will not ship is marked
// cancelled. Both leave the queue and can go back from «Resueltas a mano». The server checks permission, brand and that
// the Odoo order exists (0571).
import { useState } from 'react';
import { Icon } from '../Icon';
import { BrandTag, FooterNote, Modal, useToast } from '../ui';
import { useAsync } from '@/lib/hooks';
import { dateTime, errMsg, fmt, money } from '@/lib/format';
import { fetchResolvedMissing, reopenMissingOrder, resolveMissingOrder, type MissingResolution, type OrderQueueRow } from '@/lib/data/orders';

const OPTIONS: { key: MissingResolution; title: string; desc: string }[] = [
  { key: 'linked', title: 'Ya está en Odoo', desc: 'Se cargó a mano con otro número. Escribe el pedido de Odoo para anexarlo.' },
  { key: 'cancelled', title: 'La orden se canceló', desc: 'Cashea la sigue mostrando abierta, pero no se va a despachar.' },
];

export function ResolveMissingModal({ country, row, onClose, onDone }: { country: string; row: OrderQueueRow; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [action, setAction] = useState<MissingResolution | null>(null);
  const [ref, setRef] = useState('');
  const [busy, setBusy] = useState(false);
  const id = row.cashea_order_id!;
  const blocker = !action ? 'Elige qué pasó con la orden' : action === 'linked' && !ref.trim() ? 'Escribe el número del pedido de Odoo' : null;

  const save = async () => {
    if (!action || blocker) return;
    setBusy(true);
    try {
      const r = await resolveMissingOrder(country, id, action, action === 'linked' ? ref : undefined);
      toast(r.action === 'linked' ? `Cashea ${id} quedó anexada a ${r.odoo_name}` : `Cashea ${id} quedó como cancelada`);
      onDone();
    } catch (e) {
      toast(errMsg(e), 'err');
      setBusy(false);
    }
  };

  return (
    <Modal title={`Resolver la orden de Cashea ${id}`} onClose={busy ? () => undefined : onClose} width={520}>
      <p className="faint oq-small" style={{ margin: '0 0 12px' }}>
        {[row.source, money(row.amount, row.currency), row.ordered_at ? dateTime(row.ordered_at) : null].filter(Boolean).join(' · ')}
      </p>
      <div className="tpl-pick oq-resolve" role="radiogroup" aria-label="Qué pasó con la orden">
        {OPTIONS.map((o) => (
          <button key={o.key} type="button" className={action === o.key ? 'on' : ''} role="radio" aria-checked={action === o.key} onClick={() => setAction(o.key)}>
            <b>{o.title}</b>
            <small>{o.desc}</small>
          </button>
        ))}
      </div>
      {action === 'linked' ? (
        <div className="fld" style={{ marginTop: 10 }}>
          <label htmlFor="rm-ref">Pedido de Odoo</label>
          <input
            id="rm-ref"
            className="inp"
            value={ref}
            onChange={(e) => setRef(e.target.value.toUpperCase())}
            onKeyDown={(e) => e.key === 'Enter' && save()}
            placeholder="S76823"
            autoFocus
            autoComplete="off"
          />
        </div>
      ) : null}
      <p className="hint" style={{ marginTop: 10 }}>
        Sale de Falta en Odoo. Si fue un error, se devuelve desde «Resueltas a mano».
      </p>
      <div className="modal-f">
        <FooterNote blocker={action ? blocker : null} />
        <button className="btn" onClick={onClose} disabled={busy}>
          Cancelar
        </button>
        <button className="btn pri" onClick={save} disabled={!!blocker || busy}>
          <Icon name="check" size="sm" />
          {busy ? 'Guardando…' : 'Resolver'}
        </button>
      </div>
    </Modal>
  );
}

/** What was taken out by hand in the last 15 days, with who did it and «Devolver a la cola». */
export function ResolvedMissingPanel({ country, brand, version, onChanged }: { country: string; brand: string | null; version: number; onChanged: () => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);
  const list = useAsync(() => fetchResolvedMissing(country, brand), [country, brand, version], []);
  const rows = list.data ?? [];
  if (!rows.length && !list.error) return null;

  const reopen = async (id: number) => {
    setBusy(id);
    try {
      const back = await reopenMissingOrder(country, id);
      toast(back ? `Cashea ${id} volvió a Falta en Odoo` : `Cashea ${id} ya no está abierta en Cashea: no vuelve a la cola`);
      list.reload();
      onChanged();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="card oq-resolved">
      <button type="button" className="oq-resolved-h" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Icon name={open ? 'down' : 'right'} size="sm" />
        <b>Resueltas a mano</b>
        <span className="faint">{list.error ? 'No se pudo cargar' : `${fmt(rows.length)} en los últimos 15 días`}</span>
      </button>
      {open && rows.length ? (
        <table className="t">
          <thead>
            <tr>
              <th>Orden de Cashea</th>
              <th>Qué pasó</th>
              <th>Quién</th>
              <th className="r">Monto</th>
              <th aria-label="Acciones" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.cashea_order_id}>
                <td>
                  <div className="row" style={{ gap: 6 }}>
                    <BrandTag brand={r.brand} />
                    <b>{r.cashea_order_id}</b>
                  </div>
                  <div className="faint oq-small">{r.ordered_at ? dateTime(r.ordered_at) : null}</div>
                </td>
                <td>{r.action === 'linked' ? <span className="pill ok">Anexada a {r.odoo_name}</span> : <span className="pill line">Cancelada</span>}</td>
                <td>
                  <div>{r.resolved_by_name ?? '—'}</div>
                  <div className="faint oq-small">{dateTime(r.resolved_at)}</div>
                </td>
                <td className="r">{money(r.amount, 'USD')}</td>
                <td className="r">
                  {r.can_reopen ? (
                    <button type="button" className="btn xs" onClick={() => reopen(r.cashea_order_id)} disabled={busy != null}>
                      <Icon name="undo" size="xs" />
                      {busy === r.cashea_order_id ? 'Devolviendo…' : 'Devolver a la cola'}
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}
