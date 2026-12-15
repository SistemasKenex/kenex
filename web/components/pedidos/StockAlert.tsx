'use client';
// Alerta de quiebre en Pedidos (0519, Gabriel 9-dic): productos de los pedidos pendientes que ya no alcanzan con el
// inventario del almacén ONLINE de Odoo (0520) o están por no alcanzar; el total de la empresa dice si se puede reponer.
import { useState } from 'react';
import { Icon } from '../Icon';
import { useAsync } from '@/lib/hooks';
import { fmt } from '@/lib/format';
import { fetchStockAlerts } from '@/lib/data/orders';
import { ProductName } from './ProductName';
import type { SelectedProductModalInfo } from './ProductOrdersModal';

const LEVEL = { deficit: 'Quiebre', near: 'Cerca', restock: 'Reponer en ONLINE' } as const;

export function StockAlert({
  country,
  brand,
  onShowProducts,
  onSelectProduct,
}: {
  country: string;
  brand: string | null;
  onShowProducts: () => void;
  onSelectProduct?: (p: SelectedProductModalInfo) => void;
}) {
  const a = useAsync(() => fetchStockAlerts(country, brand), [country, brand], null);
  const [open, setOpen] = useState(false);
  const d = a.data;
  if (!d || (!d.deficit && !d.near && !d.restock)) return null;
  const serious = d.deficit + d.near;
  return (
    <div className={`card oq-stock ${serious ? 'bad' : ''}`} role="alert" style={{ padding: '10px 14px', marginBottom: 12, borderColor: serious ? 'var(--bad)' : 'var(--line)' }}>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <Icon name="alert" size="sm" />
        <b style={{ flex: 1 }}>
          {d.deficit ? `${fmt(d.deficit)} producto${d.deficit === 1 ? '' : 's'} en quiebre` : null}
          {d.deficit && d.near ? ' · ' : null}
          {d.near ? `${fmt(d.near)} cerca de quebrar` : null}
          {!serious ? 'Inventario' : null}
          <span className="faint" style={{ fontWeight: 400 }}>
            {' '}
            · contra el almacén ONLINE
          </span>
        </b>
        <button className="btn xs" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          {open ? 'Ocultar' : 'Ver cuáles'}
        </button>
        <button className="btn xs" onClick={onShowProducts}>
          <Icon name="bag" size="xs" />
          Productos
        </button>
      </div>
      {open ? (
        <div className="tbl-wrap" style={{ maxHeight: 280, overflow: 'auto', marginTop: 8 }}>
          <table className="t">
            <thead>
              <tr>
                <th>Producto</th>
                <th>Alerta</th>
                <th style={{ textAlign: 'right' }} title="Lo que los pedidos confirmados tienen comprometido en ONLINE (sin cotizaciones ni más de lo que Odoo marca como saliente)">Pedido (pendientes)</th>
                <th style={{ textAlign: 'right' }}>En ONLINE</th>
                <th style={{ textAlign: 'right' }} title="Para saber si se puede reponer desde otro almacén">Total empresa</th>
                <th style={{ textAlign: 'right' }}>Queda</th>
              </tr>
            </thead>
            <tbody>
              {d.items.map((i) => (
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
                      left: i.left,
                      stage: 'pending',
                    })
                  }
                  title="Clic para ver en qué pedidos está este producto"
                >
                  <td>
                    <ProductName name={i.name} code={i.p} />
                  </td>
                  <td>
                    <span className={`pill ${i.level === 'deficit' ? 'bad' : i.level === 'near' ? 'warn' : ''}`}>{LEVEL[i.level]}</span>
                  </td>
                  <td className="tnum" style={{ textAlign: 'right' }}>
                    {fmt(Number(i.q))}{' '}
                    <span className="lnk" style={{ fontSize: 12 }}>({fmt(Number(i.n))} ped.)</span>
                  </td>
                  <td className="tnum" style={{ textAlign: 'right' }}>{i.on_hand != null ? fmt(Number(i.on_hand)) : '—'}</td>
                  <td className="tnum" style={{ textAlign: 'right' }}>{i.total != null ? fmt(Number(i.total)) : '—'}</td>
                  <td className="tnum" style={{ textAlign: 'right' }}>
                    <b style={{ color: (i.left ?? 0) < 0 ? 'var(--bad)' : undefined }}>{i.left != null ? fmt(Number(i.left)) : '—'}</b>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
