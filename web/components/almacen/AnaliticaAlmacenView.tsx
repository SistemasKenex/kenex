'use client';
// Analítica Almacén · Dashboard Ejecutivo de Logística (sección ONLINE) — 0535 (Gabriel, 10-dic-2026)
// Integra los KPIs de los 3 controles CEDIS:
//   1) Control Picking y Meta ≤ 2 días (cumplimiento de plazo, distribución por días, ritmo diario)
//   2) Control Packing y OTIF (OTIF, Fill Rate, % Quiebre, top productos en quiebre)
//   3) Control Despachos (volumen, días promedio, medios de envío / agencias, canales, errores y entregas locales)
import Link from 'next/link';
import { useState } from 'react';
import { Icon } from '../Icon';
import { BrandTag, Empty, ErrorState, Loading, useToast } from '../ui';
import { CHANNEL_LABEL } from '../pedidos/PedidosView';
import { useSession } from '@/lib/session';
import { useAsync } from '@/lib/hooks';
import { dateTime, fmt } from '@/lib/format';
import { buildXlsx, downloadBlob, type Cell } from '@/lib/xlsx';
import { fetchWarehouseAnalytics, type WarehouseAnalytics } from '@/lib/data/warehouse_analytics';

const PERIODS = [
  { days: 7, label: '7 días' },
  { days: 15, label: '15 días' },
  { days: 30, label: '30 días' },
  { days: 60, label: '60 días' },
];

const pct = (v: number | null | undefined) => (v == null ? '—' : `${fmt(v, 1)}%`);
const daysTxt = (v: number | null | undefined) => (v == null ? '—' : `${fmt(v, 2)} d`);
const metaTone = (v: number | null | undefined) => (v == null ? '' : v >= 85 ? 'ok' : v >= 65 ? 'warn' : 'bad');
const fillTone = (v: number | null | undefined) => (v == null ? '' : v >= 95 ? 'ok' : v >= 85 ? 'warn' : 'bad');
const leadTone = (v: number | null | undefined) => (v == null ? '' : v <= 2.0 ? 'ok' : v <= 3.0 ? 'warn' : 'bad');

export function AnaliticaAlmacenView() {
  const s = useSession();
  const toast = useToast();
  const [days, setDays] = useState(30);
  const brand = s.brand === 'all' ? null : s.brand;

  const q = useAsync(() => fetchWarehouseAnalytics(s.country, days, brand), [s.country, days, brand], null, s.status === 'ready');
  const d = q.data;

  const exportExcel = () => {
    if (!d) return;
    const k = d.kpis;
    const sheets: { name: string; rows: Cell[][]; widths: number[] }[] = [
      {
        name: 'Resumen KPIs',
        widths: [36, 18, 42],
        rows: [
          ['Indicador (Sección ONLINE)', 'Valor', 'Referencia / Detalle'],
          ['Período analizado', `Últimos ${d.days} días`, `Generado: ${dateTime(d.generated_at)}`],
          ['Total despachos salidos', k.dispatched, `Pedidos entrados: ${k.entered} · Cancelados: ${k.cancelled}`],
          ['Pedidos en Meta (≤ 2 días)', k.in_meta_2d, `Fuera de meta (> 2 días): ${k.out_meta_2d}`],
          ['% Cumplimiento Meta ≤ 2 días', k.meta_2d_pct != null ? `${k.meta_2d_pct}%` : '—', 'Meta objetivo: ≤ 2 días (48 h)'],
          ['Días promedio de despacho', k.avg_dispatch_days, `Mediana: ${k.median_dispatch_days ?? '—'} días`],
          ['OTIF (Pedidos Perfectos)', k.otif_pct != null ? `${k.otif_pct}%` : '—', 'En meta ≤ 2 d y sin devolución'],
          ['Fill Rate inventario ONLINE', `${k.fill_rate_pct}%`, `Quiebre actual: ${k.stockout_pct}% (${k.stockout_units} pzas en ${k.stockout_products} SKUs)`],
          ['Tasa de devolución / error', `${k.error_rate_pct}%`, `Devueltos en período: ${k.returned}`],
          ['Cola actual en Almacén (7 d)', k.backlog_open, `Últimas 24 h: ${k.backlog_24h} · > 48 h: ${k.backlog_over_48h} · Atascados: ${k.yucas_open}`],
          ['Entregas locales (oficina)', k.local_pickups_delivered, `Por entregar: ${k.local_pickups_pending} · Falta Odoo: ${k.local_pickups_pending_odoo}`],
          ['Solicitudes de almacén', k.wh_requests_total, `Ejecutadas: ${k.wh_requests_executed} · Abiertas: ${k.wh_requests_open}`],
        ],
      },
      {
        name: 'Por Agencia',
        widths: [24, 14, 12, 16, 18],
        rows: [
          ['Medio de envío / Agencia', 'Despachos', '% Total', 'Días promedio', '% Meta ≤ 2 días'],
          ...d.by_agency.map((a) => [a.agency, a.count, `${a.pct}%`, a.avg_days, a.in_2d_pct != null ? `${a.in_2d_pct}%` : '—']),
        ],
      },
      {
        name: 'Por Canal',
        widths: [22, 14, 12, 16, 18, 14, 12],
        rows: [
          ['Canal ONLINE', 'Despachos', '% Total', 'Días promedio', '% Meta ≤ 2 días', 'Pendientes', 'Atascados'],
          ...d.by_channel.map((c) => [CHANNEL_LABEL[c.channel] ?? c.channel, c.dispatched, `${c.pct}%`, c.avg_days, c.in_2d_pct != null ? `${c.in_2d_pct}%` : '—', c.pending, c.yucas]),
        ],
      },
      {
        name: 'Tendencia Diaria',
        widths: [14, 14, 16, 18],
        rows: [
          ['Fecha', 'Pedidos entrados', 'Despachados', '% Meta ≤ 2 días'],
          ...d.daily.map((x) => [x.day, x.entered, x.dispatched, x.in_2d_pct != null ? `${x.in_2d_pct}%` : '—']),
        ],
      },
      {
        name: 'Quiebres ONLINE',
        widths: [32, 14, 14, 14, 16, 14],
        rows: [
          ['Producto', 'Pedido (pzas)', 'En ONLINE', 'Déficit', 'Total empresa', 'Pedidos'],
          ...d.top_stockouts.map((s) => [s.p, Number(s.qty), Number(s.on_hand), Number(s.deficit), s.total != null ? Number(s.total) : null, s.orders]),
        ],
      },
    ];
    downloadBlob(buildXlsx(sheets), `kenex-analitica-almacen-ONLINE-${s.country}-${days}d-${new Date().toISOString().slice(0, 10)}.xlsx`);
    toast('Reporte ejecutivo de Analítica Almacén descargado en Excel');
  };

  return (
    <div className="page wa">
      <div className="ph-title">
        <div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <h2 style={{ margin: 0 }}>Analítica de Almacén</h2>
            <span className="pill info">Sección: (0114) ONLINE</span>
            {brand ? <BrandTag brand={brand} /> : null}
          </div>
          <p style={{ marginTop: 4 }}>
            Dashboard ejecutivo de logística: Meta ≤ 2 días, OTIF, Fill Rate / quiebres de inventario ONLINE y tiempos de despacho por agencia y canal.
          </p>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <div className="seg" role="group" aria-label="Período">
            {PERIODS.map((p) => (
              <button key={p.days} aria-pressed={days === p.days} onClick={() => setDays(p.days)}>
                {p.label}
              </button>
            ))}
          </div>
          <button className="btn sm" onClick={exportExcel} disabled={!d}>
            <Icon name="download" size="sm" />
            Excel ejecutivo
          </button>
          <button className="iconbtn" onClick={q.reload} aria-label="Actualizar analítica">
            <Icon name="refresh" size="sm" />
          </button>
        </div>
      </div>

      {q.error ? <ErrorState error={`No se pudo cargar la analítica de almacén: ${q.error}`} onRetry={q.reload} /> : null}
      {q.loading && !d ? <Loading label="Calculando KPIs de logística…" /> : null}
      {d ? <DashboardBody d={d} /> : null}
    </div>
  );
}

function DashboardBody({ d }: { d: WarehouseAnalytics }) {
  const k = d.kpis;
  const maxDaily = Math.max(1, ...d.daily.map((x) => Math.max(x.entered, x.dispatched)));
  const maxAgency = Math.max(1, ...d.by_agency.map((x) => x.count));
  const totalAging = Math.max(1, d.backlog_aging.reduce((a, b) => a + b.count, 0));

  return (
    <>
      {/* 1. Tarjetas ejecutivas principales */}
      <div className="wa-kpis">
        <div className="card wa-kpi tone-blue">
          <span className="wa-kpi-k">Total despachos</span>
          <strong className="wa-kpi-v tnum">{fmt(k.dispatched)}</strong>
          <span className="wa-kpi-sub">
            {fmt(k.entered)} entrados · {fmt(k.cancelled)} cancelados
          </span>
        </div>

        <div className={`card wa-kpi tone-${metaTone(k.meta_2d_pct) === 'ok' ? 'green' : metaTone(k.meta_2d_pct) === 'warn' ? 'amber' : 'red'}`}>
          <span className="wa-kpi-k">Cumplimiento Meta ≤ 2 d</span>
          <strong className={`wa-kpi-v tnum ${metaTone(k.meta_2d_pct)}`}>{pct(k.meta_2d_pct)}</strong>
          <span className="wa-kpi-sub">
            {fmt(k.in_meta_2d)} cumplen · {fmt(k.out_meta_2d)} fuera de meta
          </span>
        </div>

        <div className={`card wa-kpi tone-${leadTone(k.avg_dispatch_days) === 'ok' ? 'green' : leadTone(k.avg_dispatch_days) === 'warn' ? 'amber' : 'red'}`}>
          <span className="wa-kpi-k">Días prom. despacho</span>
          <strong className={`wa-kpi-v tnum ${leadTone(k.avg_dispatch_days)}`}>{daysTxt(k.avg_dispatch_days)}</strong>
          <span className="wa-kpi-sub">Mediana: {daysTxt(k.median_dispatch_days)} · Meta ≤ 2,0 d</span>
        </div>

        <div className={`card wa-kpi tone-${metaTone(k.otif_pct) === 'ok' ? 'green' : metaTone(k.otif_pct) === 'warn' ? 'amber' : 'red'}`}>
          <span className="wa-kpi-k">OTIF (Pedidos perfectos)</span>
          <strong className={`wa-kpi-v tnum ${metaTone(k.otif_pct)}`}>{pct(k.otif_pct)}</strong>
          <span className="wa-kpi-sub">
            En plazo y sin devolución · {fmt(k.error_rate_pct, 2)}% error
          </span>
        </div>

        <div className={`card wa-kpi tone-${fillTone(k.fill_rate_pct) === 'ok' ? 'green' : fillTone(k.fill_rate_pct) === 'warn' ? 'amber' : 'red'}`}>
          <span className="wa-kpi-k">Fill Rate ONLINE</span>
          <strong className={`wa-kpi-v tnum ${fillTone(k.fill_rate_pct)}`}>{pct(k.fill_rate_pct)}</strong>
          <span className="wa-kpi-sub">
            {fmt(k.stockout_pct, 1)}% quiebre · {fmt(k.stockout_products)} SKUs ({fmt(k.stockout_units)} pzas)
          </span>
        </div>

        <div className="card wa-kpi tone-purple">
          <span className="wa-kpi-k">Cola actual Almacén</span>
          <strong className="wa-kpi-v tnum">{fmt(k.backlog_open)}</strong>
          <span className="wa-kpi-sub">
            {fmt(k.yucas_open)} atascados · {fmt(k.backlog_over_48h)} con &gt; 48 h
          </span>
        </div>
      </div>

      {/* 2. Ritmo diario + Control de meta ≤ 2 días / Antigüedad de cola */}
      <div className="wa-grid-2">
        <section className="card wa-panel">
          <div className="wa-panel-h">
            <div>
              <h3>Ritmo diario: Entrados vs Despachados</h3>
              <p className="faint">Compara la demanda diaria contra la capacidad de salida de bodega ({d.days} días).</p>
            </div>
            <div className="wa-legend">
              <span>
                <i className="sw entered" /> Entrados
              </span>
              <span>
                <i className="sw dispatched" /> Despachados
              </span>
            </div>
          </div>
          {d.daily.length ? (
            <div className="wa-bars-wrap">
              <div className="wa-bars" style={{ gridTemplateColumns: `repeat(${d.daily.length}, minmax(0, 1fr))` }}>
                {d.daily.map((x) => {
                  const eh = Math.round((x.entered / maxDaily) * 100);
                  const dh = Math.round((x.dispatched / maxDaily) * 100);
                  const lbl = x.day.slice(5);
                  return (
                    <div
                      key={x.day}
                      className="wa-bar-col"
                      title={`${x.day}\nEntrados: ${fmt(x.entered)}\nDespachados: ${fmt(x.dispatched)}${x.in_2d_pct != null ? `\nMeta ≤2d: ${x.in_2d_pct}%` : ''}`}
                    >
                      <div className="wa-bar-pair">
                        <span className="wa-b entered" style={{ height: `${Math.max(eh, x.entered ? 3 : 0)}%` }} />
                        <span className="wa-b dispatched" style={{ height: `${Math.max(dh, x.dispatched ? 3 : 0)}%` }} />
                      </div>
                      <span className="wa-bar-lbl">{d.daily.length <= 15 || Number(x.day.slice(8)) % 3 === 1 ? lbl : ''}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <Empty icon="chart" title="Sin datos diarios en este período" />
          )}
        </section>

        <section className="card wa-panel">
          <div className="wa-panel-h">
            <div>
              <h3>Control de días y Meta ≤ 2 días</h3>
              <p className="faint">Distribución del tiempo desde compra hasta salida con guía.</p>
            </div>
          </div>
          <div className="wa-meters">
            {d.duration_buckets.map((b) => (
              <div key={b.label} className="wa-meter">
                <div className="wa-meter-top">
                  <span>{b.label}</span>
                  <span className="tnum">
                    <b>{fmt(b.count)}</b> <span className="faint">({fmt(b.pct, 1)}%)</span>
                  </span>
                </div>
                <div className="wa-track">
                  <div className={`wa-fill ${b.ok ? 'ok' : b.label.includes('crítico') ? 'bad' : 'warn'}`} style={{ width: `${Math.min(100, b.pct)}%` }} />
                </div>
              </div>
            ))}
          </div>

          <h4 className="wa-subh">Antigüedad de la cola pendiente hoy (últimos 7 días)</h4>
          <div className="wa-meters">
            {d.backlog_aging.map((a) => {
              const p = Math.round((a.count / totalAging) * 1000) / 10;
              return (
                <div key={a.label} className="wa-meter">
                  <div className="wa-meter-top">
                    <span>{a.label}</span>
                    <span className="tnum">
                      <b>{fmt(a.count)}</b> <span className="faint">({fmt(p, 1)}%)</span>
                    </span>
                  </div>
                  <div className="wa-track">
                    <div className={`wa-fill ${a.tone === 'red' ? 'bad' : a.tone}`} style={{ width: `${Math.min(100, p)}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* 3. Despachos por Agencia + Cumplimiento por Canal y Marca */}
      <div className="wa-grid-2">
        <section className="card wa-panel">
          <div className="wa-panel-h">
            <div>
              <h3>Despachos por medio de envío / agencia</h3>
              <p className="faint">Volumen, días promedio y cumplimiento ≤ 2 días por operador logístico.</p>
            </div>
          </div>
          {d.by_agency.length ? (
            <div className="tbl-wrap">
              <table className="t">
                <thead>
                  <tr>
                    <th>Agencia / Medio</th>
                    <th className="r">Despachos</th>
                    <th className="r">%</th>
                    <th className="r">Días prom.</th>
                    <th className="r">Meta ≤ 2 d</th>
                  </tr>
                </thead>
                <tbody>
                  {d.by_agency.map((a) => (
                    <tr key={a.agency}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{a.agency}</div>
                        <div className="wa-mini-track">
                          <div className="wa-mini-fill" style={{ width: `${Math.round((a.count / maxAgency) * 100)}%` }} />
                        </div>
                      </td>
                      <td className="r tnum">
                        <b>{fmt(a.count)}</b>
                      </td>
                      <td className="r tnum faint">{fmt(a.pct, 1)}%</td>
                      <td className={`r tnum ${leadTone(a.avg_days)}`}>
                        <b>{daysTxt(a.avg_days)}</b>
                      </td>
                      <td className={`r tnum ${metaTone(a.in_2d_pct)}`}>
                        <b>{pct(a.in_2d_pct)}</b>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty icon="truck" title="Sin despachos en este período" />
          )}
        </section>

        <section className="card wa-panel">
          <div className="wa-panel-h">
            <div>
              <h3>Cumplimiento por canal ONLINE y marca</h3>
              <p className="faint">Despachados en período, tiempo promedio, cola activa y pedidos atascados por canal.</p>
            </div>
          </div>
          <div className="tbl-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>Canal</th>
                  <th className="r">Desp.</th>
                  <th className="r">Días prom.</th>
                  <th className="r">Meta ≤ 2 d</th>
                  <th className="r">Pend.</th>
                  <th className="r">Atascados</th>
                </tr>
              </thead>
              <tbody>
                {d.by_channel.map((c) => (
                  <tr key={c.channel}>
                    <td>
                      <b>{CHANNEL_LABEL[c.channel] ?? c.channel}</b>
                    </td>
                    <td className="r tnum">
                      {fmt(c.dispatched)} <span className="faint">({fmt(c.pct, 0)}%)</span>
                    </td>
                    <td className={`r tnum ${leadTone(c.avg_days)}`}>{daysTxt(c.avg_days)}</td>
                    <td className={`r tnum ${metaTone(c.in_2d_pct)}`}>
                      <b>{pct(c.in_2d_pct)}</b>
                    </td>
                    <td className="r tnum">{fmt(c.pending)}</td>
                    <td className="r tnum">{c.yucas ? <span className="pill bad">{fmt(c.yucas)}</span> : <span className="faint">0</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {d.by_brand.length ? (
            <>
              <h4 className="wa-subh">Comparativa por marca</h4>
              <div className="wa-brands">
                {d.by_brand.map((b) => (
                  <div key={b.brand} className="wa-brand-card">
                    <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
                      <BrandTag brand={b.brand === 'otra' ? null : b.brand} />
                      {b.brand === 'otra' ? <b>Sin marca</b> : null}
                      <span className={`pill ${metaTone(b.in_2d_pct) || 'line'}`}>Meta ≤2d: {pct(b.in_2d_pct)}</span>
                    </div>
                    <div className="wa-brand-nums">
                      <span>
                        <b>{fmt(b.dispatched)}</b> desp.
                      </span>
                      <span>
                        <b>{daysTxt(b.avg_days)}</b> prom.
                      </span>
                      <span>
                        <b>{fmt(b.pending)}</b> pend.
                      </span>
                      {b.yucas ? <span className="bad">{fmt(b.yucas)} atascados</span> : null}
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : null}
        </section>
      </div>

      {/* 4. Top Quiebres ONLINE + Pulso Operativo (Entregas locales y Solicitudes) */}
      <div className="wa-grid-2">
        <section className="card wa-panel">
          <div className="wa-panel-h">
            <div>
              <h3>Top quiebres de inventario (ONLINE)</h3>
              <p className="faint">
                Productos con mayor déficit en almacén (0114) ONLINE frente a los pedidos confirmados que faltan por entregar{k.stock_at ? ` · al ${dateTime(k.stock_at)}` : ''}.
              </p>
            </div>
            <Link className="btn xs" href="/pedidos">
              Ver pedidos
            </Link>
          </div>
          {d.top_stockouts.length ? (
            <div className="tbl-wrap">
              <table className="t">
                <thead>
                  <tr>
                    <th>Producto</th>
                    <th className="r">Pedido</th>
                    <th className="r">ONLINE</th>
                    <th className="r">Falta</th>
                    <th className="r">Empresa</th>
                    <th className="r">Ped.</th>
                  </tr>
                </thead>
                <tbody>
                  {d.top_stockouts.map((s) => (
                    <tr key={s.p}>
                      <td style={{ fontWeight: 600 }}>{s.p}</td>
                      <td className="r tnum">{fmt(Number(s.qty))}</td>
                      <td className="r tnum">{fmt(Number(s.on_hand))}</td>
                      <td className="r tnum bad">
                        <b>-{fmt(Number(s.deficit))}</b>
                      </td>
                      <td className="r tnum faint">{s.total != null ? fmt(Number(s.total)) : '—'}</td>
                      <td className="r tnum">{fmt(s.orders)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty icon="done" title="Sin quiebres en ONLINE" />
          )}
        </section>

        <section className="card wa-panel">
          <div className="wa-panel-h">
            <div>
              <h3>Operación en bodega y retiros en oficina</h3>
              <p className="faint">Resumen de entregas locales (pickup) y solicitudes de almacén en el período.</p>
            </div>
          </div>
          <div className="wa-ops-cards">
            <div className="wa-ops-box">
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <b>Entregas locales (Recepción)</b>
                <Link className="btn xs" href="/almacen?tab=local">
                  Abrir
                </Link>
              </div>
              <div className="wa-ops-nums">
                <div>
                  <strong className="tnum">{fmt(k.local_pickups_delivered)}</strong>
                  <span>Entregados ({d.days} d)</span>
                </div>
                <div>
                  <strong className="tnum">{fmt(k.local_pickups_pending)}</strong>
                  <span>Por entregar hoy</span>
                </div>
                <div>
                  <strong className={`tnum ${k.local_pickups_pending_odoo ? 'warn' : ''}`}>{fmt(k.local_pickups_pending_odoo)}</strong>
                  <span>Falta cargar en Odoo</span>
                </div>
              </div>
            </div>

            <div className="wa-ops-box">
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <b>Solicitudes de almacén</b>
                <Link className="btn xs" href="/almacen">
                  Abrir
                </Link>
              </div>
              <div className="wa-ops-nums">
                <div>
                  <strong className="tnum">{fmt(k.wh_requests_total)}</strong>
                  <span>Recibidas ({d.days} d)</span>
                </div>
                <div>
                  <strong className="tnum ok">{fmt(k.wh_requests_executed)}</strong>
                  <span>Ejecutadas</span>
                </div>
                <div>
                  <strong className={`tnum ${k.wh_requests_open ? 'warn' : ''}`}>{fmt(k.wh_requests_open)}</strong>
                  <span>Abiertas ahora</span>
                </div>
              </div>
            </div>

            <div className="wa-ops-box">
              <b>Calidad y devoluciones ({d.days} días)</b>
              <div className="wa-ops-nums">
                <div>
                  <strong className="tnum ok">{fmt(k.dispatched)}</strong>
                  <span>Sin devolución</span>
                </div>
                <div>
                  <strong className={`tnum ${k.returned ? 'bad' : 'ok'}`}>{fmt(k.returned)}</strong>
                  <span>Devueltos</span>
                </div>
                <div>
                  <strong className="tnum">{fmt(k.error_rate_pct, 2)}%</strong>
                  <span>Tasa de error</span>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
