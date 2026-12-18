'use client';
// «Ventas por canal» in Pedidos (0584, Kenex PEN-15791): how many orders came in and for how much on each channel
// (Cashea, Shopify…) per brand. The queue only shows what is still pending, so Ventas had no view of what each channel
// sells. Channel = the order's origin in Odoo; amounts in US$ at the BCV rate of the day.
// Period (0589, PEN-15808): shortcuts (Hoy, Ayer, 7 días, 30 días, Este mes, Mes pasado) or any days picked in a
// calendar, in the country's timezone, remembered per user. The title always says which days are on screen.
// Sent to preparation (0590, PEN-15813): of the orders that came in, how many Ventas already passed to the warehouse.
import { useState } from 'react';
import { Icon } from '../Icon';
import { Empty, ErrorState, Loading } from '../ui';
import { useAsync } from '@/lib/hooks';
import { useSession } from '@/lib/session';
import { fmt, usd } from '@/lib/format';
import { brandLabel } from '@/lib/labels';
import { addDays, periodTitle, rangeError, rangeFor, todayIn, type DayRange, type PeriodKey } from '@/lib/period';
import { usePeriodPref } from '@/lib/periodPref';
import { fetchSalesByChannel, type SalesByChannel as Sales } from '@/lib/data/orders';

const SHORTCUTS: { key: PeriodKey; label: string }[] = [
  { key: 'hoy', label: 'Hoy' },
  { key: 'ayer', label: 'Ayer' },
  { key: '7', label: '7 días' },
  { key: '30', label: '30 días' },
  { key: 'mes', label: 'Este mes' },
  { key: 'mes_ant', label: 'Mes pasado' },
];
const KEYS: readonly PeriodKey[] = [...SHORTCUTS.map((p) => p.key), 'custom'];
/** the queue keeps resolved orders 90 days (0473), so older days would be counted short */
const KEPT_DAYS = 90;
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

type Cell = { n: number; sent: number; usd: number };
const EMPTY: Cell = { n: 0, sent: 0, usd: 0 };

function sum(rows: Sales['rows'], keep: (r: Sales['rows'][number]) => boolean): Cell {
  return rows.filter(keep).reduce((a, r) => ({ n: a.n + r.n, sent: a.sent + r.sent, usd: a.usd + r.usd }), EMPTY);
}

/** of the orders that came in, how many Ventas already sent to the warehouse and how many are still with Ventas */
function Sent({ c }: { c: Cell }) {
  if (!c.n) return null;
  const left = c.n - c.sent;
  return (
    <span className="sales-ch-sent tnum">
      <span>
        <b>{fmt(c.sent)}</b> a preparación
      </span>{' '}
      <span>· {left ? `faltan ${fmt(left)}` : 'todos'}</span>
    </span>
  );
}

function Amount({ c }: { c: Cell }) {
  if (!c.n) return <span className="faint">—</span>;
  return (
    <>
      <b className="tnum">{fmt(c.n)}</b> <span className="faint tnum">· {usd(c.usd, 0)} · {fmt(c.sent)} a preparación</span>
    </>
  );
}

export function SalesByChannel({ country, brand }: { country: string; brand: string | null }) {
  const s = useSession();
  const place = s.allCountries.find((c) => c.code === country);
  const today = todayIn(place?.timezone ?? 'America/Caracas');
  const oldest = addDays(today, -(KEPT_DAYS - 1));
  const [pref, setPref] = usePeriodPref('ventas-canal', s.userId ?? null, KEYS, 'hoy');
  // the saved dates may have aged past what the queue keeps: then the card opens on «Hoy»
  const period = pref.key === 'custom' && rangeError(pref, today, oldest) ? ({ key: 'hoy', from: '', to: '' } as const) : pref;
  const range = rangeFor(period.key, today, period);
  // dates being typed in the calendar that cannot be shown yet; the card keeps the last valid period meanwhile
  const [draft, setDraft] = useState<DayRange | null>(null);
  const [open, setOpen] = useState(false);
  const a = useAsync(() => fetchSalesByChannel(country, range, brand), [country, brand, range.from, range.to], null);
  // only the figures of the days on screen: while another period loads, its old figures are not shown under the new title
  const d = a.data && a.data.from === range.from && a.data.to === range.to ? a.data : null;
  const rows = d?.rows ?? [];
  const brands = brand ? [brand] : [...BRANDS];
  const total = sum(rows, () => true);
  const families = [...FAMILY_ORDER, ...rows.map((r) => r.family).filter((f) => !FAMILY_ORDER.includes(f))].filter(
    (f, i, all) => all.indexOf(f) === i && (MAIN.includes(f as (typeof MAIN)[number]) || rows.some((r) => r.family === f)),
  );
  const title = periodTitle(period.key, range, today);
  const picked = draft ?? range;
  const draftError = draft ? rangeError(draft, today, oldest) : null;
  const pick = (next: DayRange) => {
    if (rangeError(next, today, oldest)) return setDraft(next);
    setDraft(null);
    setPref({ key: 'custom', ...next });
  };

  return (
    <section className="card sales-ch" style={{ padding: '10px 14px', marginBottom: 12 }} aria-labelledby="sales-ch-title">
      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <Icon name="receipt" size="sm" />
        <div style={{ flex: '1 1 200px', minWidth: 0 }}>
          <b id="sales-ch-title">Ventas por canal</b>
          <div className="sales-ch-period" aria-live="polite">
            {title}
            {a.loading && d ? <span className="faint"> · actualizando…</span> : null}
          </div>
        </div>
        <button className="btn xs" onClick={() => setOpen((v) => !v)} aria-expanded={open} disabled={!total.n || !!a.error}>
          {open ? 'Ocultar' : 'Ver todos los canales'}
        </button>
      </div>
      <div className="sales-ch-bar">
        <div className="seg sales-ch-periods" role="group" aria-label="Periodo de ventas">
          {SHORTCUTS.map((p) => (
            <button
              key={p.key}
              type="button"
              aria-pressed={period.key === p.key}
              onClick={() => {
                setDraft(null);
                setPref({ key: p.key, from: '', to: '' });
              }}
            >
              {p.label}
            </button>
          ))}
          <button type="button" aria-pressed={period.key === 'custom'} onClick={() => period.key !== 'custom' && setPref({ key: 'custom', ...range })}>
            <Icon name="cal" size="xs" /> Elegir fechas
          </button>
        </div>
        {period.key === 'custom' ? (
          <div className="sales-ch-dates">
            <label>
              <span>Desde</span>
              <input className="inp" type="date" value={picked.from} min={oldest} max={picked.to || today} required aria-invalid={!!draftError} onChange={(e) => pick({ ...picked, from: e.target.value })} />
            </label>
            <label>
              <span>Hasta</span>
              <input className="inp" type="date" value={picked.to} min={picked.from || oldest} max={today} required aria-invalid={!!draftError} onChange={(e) => pick({ ...picked, to: e.target.value })} />
            </label>
          </div>
        ) : null}
        {draftError ? (
          <p className="sales-ch-err" role="alert">
            {draftError} Se sigue mostrando {title}.
          </p>
        ) : null}
      </div>
      {a.error ? <ErrorState compact error={`No se pudieron cargar las ventas de ${title}: ${a.error}`} onRetry={a.reload} /> : null}
      {!d && !a.error ? <Loading inline label="Cargando ventas…" /> : null}
      {d && !total.n && !a.loading && !a.error ? <Empty icon="receipt" title="No entró ningún pedido en este periodo" /> : null}
      {d && total.n && !a.error ? (
        <div className={a.loading ? 'sales-ch-tiles busy' : 'sales-ch-tiles'} role="list" aria-label={`Ventas por canal y marca · ${title}`} aria-busy={a.loading}>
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
                  <Sent c={c} />
                </div>
              );
            }),
          )}
          <div className="sales-ch-tile total" role="listitem">
            <span className="k">Todos los canales</span>
            <span className="v tnum">{fmt(total.n)}</span>
            <span className="faint tnum">{usd(total.usd, 0)}</span>
            <Sent c={total} />
          </div>
        </div>
      ) : null}
      {open && d && total.n && !a.error ? (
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
            Pedidos que entraron en el periodo (de medianoche a medianoche, hora de {place?.name ?? 'Venezuela'}), sin cancelados, devueltos ni cotizaciones en armado. El canal es el origen del pedido en Odoo (una compra en la tienda web pagada con
            Cashea cuenta como Shopify). Montos en US$; los pedidos en bolívares se pasan a la tasa BCV del día en que se hicieron. «A preparación» son los que Ventas ya pasó al almacén (En preparación, listos para despachar, enviados o entregados); «faltan» los que siguen en Falta en Odoo o Por confirmar.
            {brand ? null : ' Los pedidos sin marca (MercadoLibre, corporativos) solo suman en Total.'}
          </p>
        </div>
      ) : null}
    </section>
  );
}
