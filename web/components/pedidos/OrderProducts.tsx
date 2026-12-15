'use client';
// «Productos» (0514, Gabriel 9-dic): what the orders of the current filter add up to, product by product, so almacén and
// the advisors know the total quantities pending in each stage. Delivery/shipping lines are left out.
import { useState } from 'react';
import { Icon } from '../Icon';
import { ErrorState, Loading, SortTh } from '../ui';
import { buildXlsx, downloadBlob } from '@/lib/xlsx';
import { useAsync } from '@/lib/hooks';
import { dateTime, fmt, norm } from '@/lib/format';
import { fetchOrderProducts, type OrderProducts, type OrderQueueFilters } from '@/lib/data/orders';
import { ProductName } from './ProductName';
import type { SelectedProductModalInfo } from './ProductOrdersModal';

type Item = OrderProducts['items'][number];
type SortKey = 'p' | 'q' | 'n' | 'on_hand' | 'total' | 'left';

export function OrderProductsPanel({
  country,
  filters,
  label,
  onSelectProduct,
}: {
  country: string;
  filters: OrderQueueFilters;
  label: string;
  onSelectProduct?: (p: SelectedProductModalInfo) => void;
}) {
  const d = useAsync(() => fetchOrderProducts(country, filters), [country, filters.stage, filters.brand, filters.channel, filters.q], null);
  const [q, setQ] = useState('');
  // every column sorts; by default «Queda» ascending, so the deepest shortages come first (Gabriel, 9-dic)
  const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'left', dir: 'asc' });
  const onSort = (k: SortKey) => setSort((x) => (x.key === k ? { key: k, dir: x.dir === 'asc' ? 'desc' : 'asc' } : { key: k, dir: k === 'p' || k === 'left' ? 'asc' : 'desc' }));
  const val = (i: Item, k: SortKey): number | null => {
    if (k === 'left') return i.on_hand != null ? Number(i.on_hand) - Number(i.q) : null;
    const v = i[k as 'q' | 'n' | 'on_hand' | 'total'];
    return v != null ? Number(v) : null;
  };
  const items = (d.data?.items ?? [])
    .filter((i) => !q || norm(`${i.p} ${i.name ?? ''}`).includes(norm(q)))
    .sort((a, b) => {
      if (sort.key === 'p') return (sort.dir === 'asc' ? 1 : -1) * (a.name ?? a.p).localeCompare(b.name ?? b.p, 'es');
      const x = val(a, sort.key);
      const y = val(b, sort.key);
      if (x == null || y == null) return x == null && y == null ? 0 : x == null ? 1 : -1; // no stock data: always last
      return (sort.dir === 'asc' ? x - y : y - x) || Number(b.q) - Number(a.q);
    });
  const total = items.reduce((a, i) => a + Number(i.q), 0);
  const missing = d.data ? d.data.orders - d.data.with_lines : 0;
  const exportXlsx = () => {
    const blob = buildXlsx([{ name: 'Productos', rows: [['Código', 'Producto', 'Cantidad pedida', 'Pedidos', 'En ONLINE', 'Libre ONLINE', 'Total empresa', 'Queda (ONLINE − pedido)'], ...items.map((i) => [i.p, i.name ?? i.p, Number(i.q), Number(i.n), i.on_hand ?? '', i.free ?? '', i.total ?? '', i.on_hand != null ? Number(i.on_hand) - Number(i.q) : ''])], widths: [16, 40, 14, 10, 12, 12, 14, 22] }]);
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
          Inventario de Odoo al {dateTime(d.data.stock_at)} (cada minuto). «En ONLINE» = a mano en el almacén ONLINE; entre paréntesis, lo libre: lo que no está apartado para ningún pedido o traslado. «Queda» = ONLINE menos lo pedido aquí (negativo = quiebre). «Total empresa» dice si se puede reponer desde otro almacén.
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
                <SortTh k="p" label="Producto" sort={sort} onSort={onSort} />
                <SortTh k="q" label="Cantidad" sort={sort} onSort={onSort} right />
                <SortTh k="n" label="Pedidos" sort={sort} onSort={onSort} right />
                <SortTh k="on_hand" label="En ONLINE (libre)" sort={sort} onSort={onSort} right />
                <SortTh k="total" label="Total empresa" sort={sort} onSort={onSort} right />
                <SortTh k="left" label="Queda" sort={sort} onSort={onSort} right />
              </tr>
            </thead>
            <tbody>
              {items.map((i) => {
                const leftVal = i.on_hand != null ? Number(i.on_hand) - Number(i.q) : null;
                return (
                  <tr
                    key={i.p}
                    className={onSelectProduct ? 'oq-click-row' : undefined}
                    onClick={() =>
                      onSelectProduct?.({
                        code: i.p,
                        name: i.name,
                        q: i.q,
                        n: i.n,
                        on_hand: i.on_hand,
                        total: i.total,
                        left: leftVal,
                        stage: filters.stage,
                      })
                    }
                    title="Clic para ver en qué pedidos está este producto"
                  >
                    <td style={{ whiteSpace: 'normal' }}>
                      <ProductName name={i.name} code={i.p} />
                    </td>
                    <td className="tnum" style={{ textAlign: 'right' }}>
                      <b>{fmt(Number(i.q))}</b>
                    </td>
                    <td className="tnum" style={{ textAlign: 'right' }}>
                      <span className="lnk">{fmt(Number(i.n))}</span>
                    </td>
                    <td className="tnum" style={{ textAlign: 'right', color: undefined }}>
                      {i.on_hand != null ? fmt(Number(i.on_hand)) : '—'}
                      {i.free != null ? <span className="faint"> ({fmt(Number(i.free))})</span> : null}
                    </td>
                    <td className="tnum" style={{ textAlign: 'right' }}>
                      {i.total != null ? fmt(Number(i.total)) : '—'}
                    </td>
                    <td className="tnum" style={{ textAlign: 'right' }}>
                      {leftVal != null ? (
                        <b style={{ color: leftVal < 0 ? 'var(--bad)' : leftVal <= Math.max(2, Math.ceil(Number(i.q) * 0.2)) ? 'var(--warn, #b45309)' : 'var(--ok)' }}>
                          {fmt(leftVal)}
                        </b>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : d.data && !d.loading ? (
        <p className="faint" style={{ margin: '0 16px 12px' }}>Sin productos en este filtro.</p>
      ) : null}
    </div>
  );
}
