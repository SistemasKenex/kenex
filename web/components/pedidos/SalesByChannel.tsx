'use client';
// «Ventas por canal» in Pedidos (0584, Kenex PEN-15791): how many orders came in and for how much on each channel
// (Cashea, Shopify…) per brand, today or in the last 7 / 30 days. The queue only shows what is still pending, so Ventas
// had no view of what each channel sells. Channel = the order's origin in Odoo; amounts in US$ at the BCV rate of the day.
import { useState } from 'react';
import { Icon } from '../Icon';
import { ErrorState } from '../ui';
import { useAsync } from '@/lib/hooks';
import { fmt, usd } from '@/lib/format';
import { brandLabel } from '@/lib/labels';
import { fetchSalesByChannel, type SalesByChannel as Sales } from '@/lib/data/orders';

const PERIODS = [
  { days: 0, label: 'Hoy' },
  { days: 7, label: '7 días' },
  { days: 30, label: '30 días' },
] as const;
const BRANDS = ['cubitt', 'casio'] as const;
/** the channels Ventas follows per brand, shown up front; the rest only in the table */
const MAIN = ['cashea', 'shopify'] as const;
const FAMILY_LABEL: Record<string, string> = {
  cashea: 'Cashea',
  shopify: 'Shopify',
  whatsapp: 'WhatsApp',
  mercadolibre: 'MercadoLibre',
  corporativo: 'Corporativo',
  otro: 'Sin origen en Odoo',
};
const FAMILY_ORDER = ['cashea', 'shopify', 'whatsapp', 'mercadolibre', 'corporativo', 'otro'];

type Cell = { n: number; usd: number };
const EMPTY: Cell = { n: 0, usd: 0 };

function sum(rows: Sales['rows'], keep: (r: Sales['rows'][number]) => boolean): Cell {
  return rows.filter(keep).reduce((a, r) => ({ n: a.n + r.n, usd: a.usd + r.usd }), EMPTY);
}

function Amount({ c }: { c: Cell }) {
  if (!c.n) return <span className="faint">—</span>;
  return (
    <>
      <b className="tnum">{fmt(c.n)}</b> <span className="faint tnum">· {usd(c.usd, 0)}</span>
    </>
  );
}

export function SalesByChannel({ country, brand }: { country: string; brand: string | null }) {
  const [days, setDays] = useState<number>(0);
  const [open, setOpen] = useState(false);
  const a = useAsync(() => fetchSalesByChannel(country, days, brand), [country, brand, days], null);
  const d = a.data;
  if (!d && !a.error) return null;
  const rows = d?.rows ?? [];
  const brands = brand ? [brand] : [...BRANDS];
  const total = sum(rows, () => true);
  const families = [...FAMILY_ORDER, ...rows.map((r) => r.family).filter((f) => !FAMILY_ORDER.includes(f))].filter(
    (f, i, all) => all.indexOf(f) === i && (MAIN.includes(f as (typeof MAIN)[number]) || rows.some((r) => r.family === f)),
  );
  const period = PERIODS.find((p) => p.days === days)?.label.toLowerCase() ?? '';
  return (
    <div className="card sales-ch" style={{ padding: '10px 14px', marginBottom: 12 }}>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <Icon name="receipt" size="sm" />
        <b style={{ flex: '1 1 200px' }}>
          Ventas por canal
          <span className="faint" style={{ fontWeight: 400 }}>
            {' '}
            · {days === 0 ? 'hoy' : `últimos ${period}`}
          </span>
        </b>
        <div className="seg" role="group" aria-label="Periodo de ventas">
          {PERIODS.map((p) => (
            <button key={p.days} type="button" aria-pressed={days === p.days} onClick={() => setDays(p.days)}>
              {p.label}
            </button>
          ))}
        </div>
        <button className="btn xs" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          {open ? 'Ocultar' : 'Ver todos los canales'}
        </button>
      </div>
      {a.error ? <ErrorState compact error={`No se pudo cargar: ${a.error}`} /> : null}
      {d ? (
        <div className="sales-ch-tiles" role="list" aria-label="Ventas por canal y marca">
          {MAIN.flatMap((f) =>
            brands.map((b) => {
              const c = sum(rows, (r) => r.family === f && r.brand === b);
              return (
                <div key={`${f}-${b}`} className="sales-ch-tile" role="listitem">
                  <span className="k">
                    {FAMILY_LABEL[f]} {brandLabel(b)}
                  </span>
                  <span className="v tnum">{fmt(c.n)}</span>
                  <span className="faint tnum">{c.n ? `${usd(c.usd, 0)} · ${fmt(total.n ? (c.n / total.n) * 100 : 0)} % de los pedidos` : 'Sin pedidos'}</span>
                </div>
              );
            }),
          )}
          <div className="sales-ch-tile total" role="listitem">
            <span className="k">Todos los canales</span>
            <span className="v tnum">{fmt(total.n)}</span>
            <span className="faint tnum">{usd(total.usd, 0)}</span>
          </div>
        </div>
      ) : null}
      {open && d ? (
        <div className="tbl-wrap" style={{ marginTop: 8 }}>
          <table className="t">
            <thead>
              <tr>
                <th>Canal</th>
                {brands.map((b) => (
                  <th key={b} style={{ textAlign: 'right' }}>
                    {brandLabel(b)}
                  </th>
                ))}
                {brand ? null : <th style={{ textAlign: 'right' }}>Total</th>}
              </tr>
            </thead>
            <tbody>
              {families.map((f) => (
                <tr key={f}>
                  <td>{FAMILY_LABEL[f] ?? f}</td>
                  {brands.map((b) => (
                    <td key={b} style={{ textAlign: 'right' }}>
                      <Amount c={sum(rows, (r) => r.family === f && r.brand === b)} />
                    </td>
                  ))}
                  {brand ? null : (
                    <td style={{ textAlign: 'right' }}>
                      <Amount c={sum(rows, (r) => r.family === f)} />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th>Total</th>
                {brands.map((b) => (
                  <th key={b} style={{ textAlign: 'right' }}>
                    <Amount c={sum(rows, (r) => r.brand === b)} />
                  </th>
                ))}
                {brand ? null : (
                  <th style={{ textAlign: 'right' }}>
                    <Amount c={total} />
                  </th>
                )}
              </tr>
            </tfoot>
          </table>
          <p className="faint" style={{ fontSize: 12, margin: '8px 0 0' }}>
            Pedidos que entraron en el periodo, sin cancelados, devueltos ni cotizaciones en armado. El canal es el origen del pedido en Odoo (una compra en la tienda web pagada con
            Cashea cuenta como Shopify). Montos en US$; los pedidos en bolívares se pasan a la tasa BCV del día en que se hicieron.
            {brand ? null : ' Los pedidos sin marca (MercadoLibre, corporativos) solo suman en Total.'}
          </p>
        </div>
      ) : null}
    </div>
  );
}
