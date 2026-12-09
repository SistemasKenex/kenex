'use client';
// «Productos» (0514, Gabriel 9-dic): what the orders of the current filter add up to, product by product, so almacén and
// the advisors know the total quantities pending in each stage. Delivery/shipping lines are left out.
import { useState } from 'react';
import { Icon } from '../Icon';
import { ErrorState, Loading } from '../ui';
import { buildXlsx, downloadBlob } from '@/lib/xlsx';
import { useAsync } from '@/lib/hooks';
import { dateTime, fmt, norm } from '@/lib/format';
import { fetchOrderProducts, type OrderQueueFilters } from '@/lib/data/orders';

export function OrderProductsPanel({ country, filters, label }: { country: string; filters: OrderQueueFilters; label: string }) {
  const d = useAsync(() => fetchOrderProducts(country, filters), [country, filters.stage, filters.brand, filters.channel, filters.q], null);
  const [q, setQ] = useState('');
  const items = (d.data?.items ?? []).filter((i) => !q || norm(i.p).includes(norm(q)));
  const total = items.reduce((a, i) => a + Number(i.q), 0);
  const missing = d.data ? d.data.orders - d.data.with_lines : 0;
  const exportXlsx = () => {
    const blob = buildXlsx([{ name: 'Productos', rows: [['Producto', 'Cantidad pedida', 'Pedidos', 'En ONLINE', 'Libre ONLINE', 'Total empresa', 'Queda (empresa − pedido)'], ...items.map((i) => [i.p, Number(i.q), Number(i.n), i.on_hand ?? '', i.free ?? '', i.total ?? '', i.total != null ? Number(i.total) - Number(i.q) : ''])], widths: [40, 14, 10, 12, 12, 14, 22] }]);
    downloadBlob(blob, `productos-${label.toLowerCase().replace(/\s+/g, '-')}.xlsx`);
  };
  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <div className="card-h">
        <h3 style={{ flex: 1 }}>
          Productos · {label}
          {d.data ? (
            <span className="faint" style={{ fontWeight: 400, fontSize: 12 }}>
              {' '}
              · {fmt(total)} unidades en {fmt(d.data.with_lines)} pedidos
            </span>
          ) : null}
        </h3>
        <input className="inp" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar producto…" style={{ maxWidth: 200, height: 28 }} aria-label="Buscar producto" />
        <button className="btn sm" onClick={exportXlsx} disabled={!items.length}>
          <Icon name="download" size="sm" />
          Excel
        </button>
      </div>
      {d.error ? <ErrorState error={`No se pudo cargar el resumen: ${d.error}`} onRetry={d.reload} /> : null}
      {d.loading && !d.data ? <Loading inline /> : null}
      {d.data?.stock_at ? (
        <p className="faint" style={{ fontSize: 11.5, margin: '0 16px 6px' }}>
          Inventario de Odoo al {dateTime(d.data.stock_at)} (se actualiza cada 10 min). «Queda» = total de la empresa menos lo pedido aquí; en naranja, lo que no alcanza en ONLINE.
        </p>
      ) : null}
      {missing > 0 ? (
        <p className="faint" style={{ fontSize: 12, margin: '0 16px 8px' }}>
          {fmt(missing)} pedidos de este filtro todavía no tienen sus productos cargados desde Odoo (se completan solos en unos minutos).
        </p>
      ) : null}
      {items.length ? (
        <div className="tbl-wrap" style={{ maxHeight: 360, overflow: 'auto' }}>
          <table className="t">
            <thead>
              <tr>
                <th>Producto</th>
                <th style={{ textAlign: 'right' }}>Cantidad</th>
                <th style={{ textAlign: 'right' }}>Pedidos</th>
                <th style={{ textAlign: 'right' }} title="A mano en el almacén (0114) ONLINE · entre paréntesis lo libre (no reservado)">En ONLINE</th>
                <th style={{ textAlign: 'right' }} title="A mano en todos los almacenes de la empresa">Total empresa</th>
                <th style={{ textAlign: 'right' }} title="Total empresa menos lo pedido en este filtro: negativo = quiebre">Queda</th>
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.p}>
                  <td style={{ whiteSpace: 'normal' }}>{i.p}</td>
                  <td className="tnum" style={{ textAlign: 'right' }}>
                    <b>{fmt(Number(i.q))}</b>
                  </td>
                  <td className="tnum faint" style={{ textAlign: 'right' }}>
                    {fmt(Number(i.n))}
                  </td>
                  <td className="tnum" style={{ textAlign: 'right', color: i.on_hand != null && Number(i.on_hand) < Number(i.q) ? 'var(--warn, #b45309)' : undefined }}>
                    {i.on_hand != null ? fmt(Number(i.on_hand)) : '—'}
                    {i.free != null ? <span className="faint"> ({fmt(Number(i.free))})</span> : null}
                  </td>
                  <td className="tnum" style={{ textAlign: 'right' }}>
                    {i.total != null ? fmt(Number(i.total)) : '—'}
                  </td>
                  <td className="tnum" style={{ textAlign: 'right' }}>
                    {i.total != null ? (
                      <b style={{ color: Number(i.total) - Number(i.q) < 0 ? 'var(--bad)' : Number(i.total) - Number(i.q) <= Math.max(2, Math.ceil(Number(i.q) * 0.2)) ? 'var(--warn, #b45309)' : 'var(--ok)' }}>
                        {fmt(Number(i.total) - Number(i.q))}
                      </b>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : d.data && !d.loading ? (
        <p className="faint" style={{ margin: '0 16px 12px' }}>Sin productos en este filtro.</p>
      ) : null}
    </div>
  );
}
