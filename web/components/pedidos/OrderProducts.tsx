'use client';
// «Productos» (0514, Gabriel 9-dic): what the orders of the current filter add up to, product by product, so almacén and
// the advisors know the total quantities pending in each stage. Delivery/shipping lines are left out.
import { useState } from 'react';
import { Icon } from '../Icon';
import { ErrorState, Loading } from '../ui';
import { buildXlsx, downloadBlob } from '@/lib/xlsx';
import { useAsync } from '@/lib/hooks';
import { fmt, norm } from '@/lib/format';
import { fetchOrderProducts, type OrderQueueFilters } from '@/lib/data/orders';

export function OrderProductsPanel({ country, filters, label }: { country: string; filters: OrderQueueFilters; label: string }) {
  const d = useAsync(() => fetchOrderProducts(country, filters), [country, filters.stage, filters.brand, filters.channel, filters.q], null);
  const [q, setQ] = useState('');
  const items = (d.data?.items ?? []).filter((i) => !q || norm(i.p).includes(norm(q)));
  const total = items.reduce((a, i) => a + Number(i.q), 0);
  const missing = d.data ? d.data.orders - d.data.with_lines : 0;
  const exportXlsx = () => {
    const blob = buildXlsx([{ name: 'Productos', rows: [['Producto', 'Cantidad', 'Pedidos'], ...items.map((i) => [i.p, Number(i.q), Number(i.n)])], widths: [60, 12, 10] }]);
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
