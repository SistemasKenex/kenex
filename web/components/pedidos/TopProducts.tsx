'use client';
// «Más vendidos» in Pedidos (0545, Kenex PEN-15659): the 10 products with the most demand in the last days, next to
// the stock-out alert, with how many days the ONLINE stock lasts at that pace, so it is replenished before it runs out.
import { useState } from 'react';
import { Icon } from '../Icon';
import { ErrorState } from '../ui';
import { useAsync } from '@/lib/hooks';
import { fmt } from '@/lib/format';
import { fetchTopProducts } from '@/lib/data/orders';
import { ProductName } from './ProductName';

const PERIODS = [7, 30] as const;
/** stock that lasts this many days or less is called out */
const SOON_DAYS = 7;

function Lasts({ days }: { days: number | null }) {
  if (days == null) return <span className="faint">—</span>;
  const cls = days <= SOON_DAYS ? 'bad' : days <= SOON_DAYS * 2 ? 'warn' : '';
  return <span className={`pill ${cls}`}>{days === 0 ? 'Agotado' : `${fmt(days)} día${days === 1 ? '' : 's'}`}</span>;
}

export function TopProducts({ country, brand }: { country: string; brand: string | null }) {
  const [days, setDays] = useState<number>(7);
  const [open, setOpen] = useState(false);
  const a = useAsync(() => fetchTopProducts(country, days, brand), [country, brand, days], null);
  const d = a.data;
  if (!d && !a.error) return null;
  const soon = d ? d.items.filter((i) => i.days_left != null && i.days_left <= SOON_DAYS).length : 0;
  const coverage = d && d.orders ? d.orders_with_lines / d.orders : 1;
  return (
    <div className="card top-sold" style={{ padding: '10px 14px', marginBottom: 12 }}>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <Icon name="chart" size="sm" />
        <b style={{ flex: 1 }}>
          Más vendidos
          <span className="faint" style={{ fontWeight: 400 }}>
            {' '}
            · últimos {days} días
          </span>
          {soon ? (
            <span className="top-sold-soon">
              {' '}
              · {fmt(soon)} se {soon === 1 ? 'agota' : 'agotan'} en {SOON_DAYS} días o menos
            </span>
          ) : null}
        </b>
        <div className="seg" role="group" aria-label="Periodo">
          {PERIODS.map((p) => (
            <button key={p} type="button" aria-pressed={days === p} onClick={() => setDays(p)}>
              {p} días
            </button>
          ))}
        </div>
        <button className="btn xs" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          {open ? 'Ocultar' : 'Ver top 10'}
        </button>
      </div>
      {a.error ? <ErrorState compact error={`No se pudo cargar: ${a.error}`} /> : null}
      {open && d ? (
        <>
          {coverage < 0.95 ? (
            <p className="faint" style={{ fontSize: 12, margin: '8px 0 0' }}>
              Completando el historial de pedidos ({Math.round(coverage * 100)} % listo): las cantidades pueden subir en las próximas horas.
            </p>
          ) : null}
          <div className="tbl-wrap" style={{ maxHeight: 360, overflow: 'auto', marginTop: 8 }}>
            <table className="t">
              <thead>
                <tr>
                  <th style={{ width: 28 }}>#</th>
                  <th>Producto</th>
                  <th style={{ textAlign: 'right' }}>Vendidos</th>
                  <th style={{ textAlign: 'right' }}>Por día</th>
                  <th style={{ textAlign: 'right' }}>En ONLINE</th>
                  <th style={{ textAlign: 'right' }} title="Para saber si se puede reponer desde otro almacén">
                    Total empresa
                  </th>
                  <th style={{ textAlign: 'right' }} title="Cuántos días dura lo que hay en ONLINE si se sigue vendiendo a este ritmo">
                    Alcanza para
                  </th>
                </tr>
              </thead>
              <tbody>
                {d.items.map((i, k) => (
                  <tr key={i.p}>
                    <td className="faint tnum">{k + 1}</td>
                    <td>
                      <span className="row" style={{ gap: 8 }}>
                        {/* eslint-disable-next-line @next/next/no-img-element -- Shopify CDN thumbnail */}
                        {i.image ? <img className="top-sold-img" src={i.image} alt="" loading="lazy" /> : <span className="top-sold-img" />}
                        <ProductName name={i.name} code={i.p} />
                      </span>
                    </td>
                    <td className="tnum" style={{ textAlign: 'right' }}>
                      <b>{fmt(Number(i.q))}</b> <span className="faint">({fmt(Number(i.n))} ped.)</span>
                    </td>
                    <td className="tnum" style={{ textAlign: 'right' }}>{fmt(Number(i.per_day))}</td>
                    <td className="tnum" style={{ textAlign: 'right' }}>{i.on_hand != null ? fmt(Number(i.on_hand)) : '—'}</td>
                    <td className="tnum" style={{ textAlign: 'right' }}>{i.total != null ? fmt(Number(i.total)) : '—'}</td>
                    <td style={{ textAlign: 'right' }}>
                      <Lasts days={i.days_left} />
                    </td>
                  </tr>
                ))}
                {!d.items.length ? (
                  <tr>
                    <td colSpan={7} className="faint" style={{ textAlign: 'center', padding: 16 }}>
                      Sin ventas confirmadas en este periodo.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </div>
  );
}
