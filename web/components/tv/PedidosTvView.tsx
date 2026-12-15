'use client';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { fetchTvPedidos, type TvOrderRow, type TvPedidosFeed } from '@/lib/data/tv';
import { CHANNEL_LABEL, STAGE_LABEL } from '@/components/pedidos/PedidosView';
import type { OrderStage } from '@/lib/data/orders';
import { fmt, minutesSince, waitTxt } from '@/lib/format';
import { brandLabel, toggleFullscreen, useAutoPage, useIdleControls, useTvClock } from './TvShell';

type TvSalesStage = 'pending' | 'missing' | 'draft' | 'yucas';

const STAGE_TONE: Record<OrderStage, string> = {
  missing: 'tone-red',
  draft: 'tone-amber',
  preparing: 'tone-blue',
  confirmed: 'tone-orange',
  shipped: 'tone-green',
  delivered: 'tone-green',
  returned: 'tone-red',
  cancelled: 'tone-slate',
};

const SALES_KEYS = ['missing', 'draft', 'yucas'] as const;
const ROWS_PER_PAGE = 14;

function orderCode(r: Pick<TvOrderRow, 'odoo_name' | 'client_ref' | 'cashea_order_id'>) {
  return r.client_ref || r.odoo_name || (r.cashea_order_id ? `Cashea ${r.cashea_order_id}` : '—');
}

function ageTone(minutes: number): 'ok' | 'warn' | 'bad' {
  if (minutes < 1440) return 'ok';
  if (minutes < 2880) return 'warn';
  return 'bad';
}

export function PedidosTvView() {
  const sp = useSearchParams();
  const country = (sp.get('pais') || 'VE').toUpperCase();
  const initialBrand = sp.get('marca') || '';
  const initialLight = sp.get('tema') === 'claro';
  const initialSec = Number(sp.get('segundos')) || 12;
  const rawStage = (sp.get('etapa') || 'pending') as TvSalesStage;
  const initialStage: TvSalesStage = ['pending', 'missing', 'draft', 'yucas'].includes(rawStage) ? rawStage : 'pending';

  const [brand, setBrand] = useState<string>(initialBrand);
  const [stage, setStage] = useState<TvSalesStage>(initialStage);
  const [light, setLight] = useState<boolean>(initialLight);
  const [paused, setPaused] = useState<boolean>(false);
  const [feed, setFeed] = useState<TvPedidosFeed | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  const clock = useTvClock();
  const idle = useIdleControls(6000);

  useEffect(() => {
    let alive = true;
    const run = async () => {
      try {
        const data = await fetchTvPedidos(country, brand || null, stage, 220);
        if (!alive) return;
        setFeed(data);
        setErr(null);
      } catch (e) {
        if (!alive) return;
        setErr(e instanceof Error ? e.message : 'Error al actualizar');
      } finally {
        if (alive) setLoading(false);
      }
    };
    void run();
    const t = setInterval(() => void run(), 20_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [country, brand, stage]);

  const counts = useMemo(() => new Map((feed?.summary ?? []).map((c) => [c.stage, c])), [feed]);
  const salesTotal = SALES_KEYS.reduce((a, k) => a + (counts.get(k)?.n ?? 0), 0);
  const salesOver48h = SALES_KEYS.reduce((a, k) => a + (counts.get(k)?.over_48h ?? 0), 0);
  const missing = counts.get('missing');
  const draft = counts.get('draft');
  const yucas = counts.get('yucas');

  const orders = feed?.orders ?? [];
  const pager = useAutoPage(Math.ceil(orders.length / ROWS_PER_PAGE), initialSec, paused);
  const pageRows = orders.slice(pager.page * ROWS_PER_PAGE, (pager.page + 1) * ROWS_PER_PAGE);

  const syncAge = feed?.meta?.synced_at ? minutesSince(feed.meta.synced_at, clock.now) : null;

  const selectStage = (next: TvSalesStage) => {
    setStage(next);
    pager.reset();
  };

  return (
    <div className={`tv-root tv-compact ${light ? 'tv-light' : ''}`}>
      {/* Compact Header */}
      <header className="tv-hdr">
        <div className="tv-hdr-left">
          <div className="tv-brand-mark">K</div>
          <div className="tv-title-wrap">
            <h1>
              Pedidos · Ventas
              <span className="tv-tag-country">{country}</span>
              {brand ? <span className={`tv-brand-chip ${brand}`}>{brandLabel(brand)}</span> : null}
            </h1>
            <div className="tv-title-sub">
              <span>Falta en Odoo · Por confirmar · Yucas (sin stock) · Actualización cada 20 s</span>
              {err ? <span style={{ color: 'var(--tv-red)', fontWeight: 700 }}>· {err}</span> : null}
            </div>
          </div>
        </div>

        <div className="tv-hdr-right">
          <div className={`tv-controls ${idle ? 'idle' : ''}`}>
            <button type="button" className={`tv-btn ${brand === '' ? 'on' : ''}`} onClick={() => { setBrand(''); pager.reset(); }}>
              Todas
            </button>
            <button type="button" className={`tv-btn ${brand === 'cubitt' ? 'on' : ''}`} onClick={() => { setBrand('cubitt'); pager.reset(); }}>
              Cubitt
            </button>
            <button type="button" className={`tv-btn ${brand === 'casio' ? 'on' : ''}`} onClick={() => { setBrand('casio'); pager.reset(); }}>
              Casio
            </button>
            <button type="button" className="tv-btn" onClick={() => setPaused((p) => !p)}>
              {paused ? '▶ Reanudar' : '⏸ Pausar'}
            </button>
            <button type="button" className="tv-btn" onClick={() => setLight((v) => !v)}>
              {light ? '☾ Oscuro' : '☀ Claro'}
            </button>
            <button type="button" className="tv-btn" onClick={toggleFullscreen}>
              ⛶ Pantalla completa
            </button>
          </div>

          <span className={`tv-live-pill ${syncAge != null && syncAge > 5 ? 'warn' : ''}`}>
            <span className="tv-live-dot" />
            {loading && !feed ? 'Cargando…' : syncAge == null ? 'EN VIVO' : syncAge <= 2 ? 'AL DÍA' : `Sync hace ${waitTxt(syncAge)}`}
          </span>

          <div className="tv-clock">
            <div className="tv-clock-time tv-tnum">{clock.time}</div>
            <div className="tv-clock-date">{clock.date}</div>
          </div>
        </div>
      </header>

      {/* Compact 4-card Ventas KPI bar */}
      <section className="tv-kpis-compact" aria-label="Indicadores de pedidos para ventas">
        <button type="button" className={`tv-kpi-sm tone-blue ${stage === 'pending' ? 'on' : ''}`} onClick={() => selectStage('pending')}>
          <div className="tv-kpi-sm-left">
            <span className="tv-kpi-sm-label">Pendientes Ventas</span>
            <span className={`tv-kpi-sm-sub ${salesOver48h ? 'bad' : ''}`}>
              {salesOver48h ? `${fmt(salesOver48h)} con más de 48 h` : 'Últimos 7 días'}
            </span>
          </div>
          <span className="tv-kpi-sm-val tv-tnum">{fmt(salesTotal)}</span>
        </button>

        <button type="button" className={`tv-kpi-sm tone-red ${stage === 'missing' ? 'on' : ''}`} onClick={() => selectStage('missing')}>
          <div className="tv-kpi-sm-left">
            <span className="tv-kpi-sm-label">Falta en Odoo</span>
            <span className={`tv-kpi-sm-sub ${missing?.over_48h ? 'bad' : ''}`}>
              {missing?.oldest ? `Cashea · más viejo: ${waitTxt(minutesSince(missing.oldest, clock.now))}` : 'Cashea al día'}
            </span>
          </div>
          <span className="tv-kpi-sm-val tv-tnum">{fmt(missing?.n ?? 0)}</span>
        </button>

        <button type="button" className={`tv-kpi-sm tone-amber ${stage === 'draft' ? 'on' : ''}`} onClick={() => selectStage('draft')}>
          <div className="tv-kpi-sm-left">
            <span className="tv-kpi-sm-label">Por confirmar</span>
            <span className={`tv-kpi-sm-sub ${draft?.over_48h ? 'warn' : ''}`}>
              {draft?.oldest ? `Borradores · más viejo: ${waitTxt(minutesSince(draft.oldest, clock.now))}` : 'Sin borradores'}
            </span>
          </div>
          <span className="tv-kpi-sm-val tv-tnum">{fmt(draft?.n ?? 0)}</span>
        </button>

        <button type="button" className={`tv-kpi-sm tone-purple ${stage === 'yucas' ? 'on' : ''}`} onClick={() => selectStage('yucas')}>
          <div className="tv-kpi-sm-left">
            <span className="tv-kpi-sm-label">Yucas (sin stock)</span>
            <span className={`tv-kpi-sm-sub ${yucas?.over_48h ? 'bad' : ''}`}>
              {yucas?.oldest ? `Más viejo: ${waitTxt(minutesSince(yucas.oldest, clock.now))}` : 'Sin bloqueados'}
            </span>
          </div>
          <span className="tv-kpi-sm-val tv-tnum">{fmt(yucas?.n ?? 0)}</span>
        </button>
      </section>

      {/* Priority Orders Table */}
      <main className="tv-main">
        <div className="tv-table-wrap">
          {pageRows.length ? (
            <table className="tv-table">
              <thead>
                <tr>
                  <th style={{ width: '21%' }}>Pedido</th>
                  <th style={{ width: '16%' }}>Cliente</th>
                  <th style={{ width: '15%' }}>Marca · Canal</th>
                  <th style={{ width: '18%' }}>Etapa</th>
                  <th style={{ width: '10%' }}>Tiempo</th>
                  <th style={{ width: '10%' }}>Despacho</th>
                  <th style={{ width: '10%' }}>Asesor / Caso</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((r) => {
                  const ageMin = minutesSince(r.stage_since, clock.now);
                  const aTone = ageTone(ageMin);
                  return (
                    <tr key={r.key} className={r.urgent ? 'urgent-row' : r.stock_blocked ? 'yuca-row' : ''}>
                      <td>
                        <div className="tv-order-cell">
                          <span>{orderCode(r)}</span>
                          {r.urgent ? <span className="tv-pill tone-red" style={{ fontSize: 9.5, padding: '1px 6px' }}>URGENTE</span> : null}
                          {r.stock_blocked ? <span className="tv-pill tone-purple" style={{ fontSize: 9.5, padding: '1px 6px' }}>YUCA</span> : null}
                          {r.client_ref && r.odoo_name && r.client_ref !== r.odoo_name ? (
                            <span style={{ fontSize: '0.78em', fontWeight: 500, color: 'var(--tv-muted)' }}>{r.odoo_name}</span>
                          ) : null}
                        </div>
                      </td>
                      <td style={{ fontWeight: 600 }}>{r.customer_name || <span style={{ color: 'var(--tv-faint)' }}>Sin datos</span>}</td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          {r.brand ? <span className={`tv-brand-chip ${r.brand}`}>{brandLabel(r.brand)}</span> : null}
                          <span style={{ color: 'var(--tv-muted)', fontSize: '0.9em' }}>{CHANNEL_LABEL[r.channel] ?? r.channel}</span>
                        </div>
                      </td>
                      <td>
                        <span className={`tv-pill ${r.stock_blocked ? 'tone-purple' : STAGE_TONE[r.stage]}`}>
                          {r.stock_blocked ? `Yuca · ${STAGE_LABEL[r.stage]}` : STAGE_LABEL[r.stage]}
                        </span>
                      </td>
                      <td>
                        <span className={`tv-age tv-tnum ${aTone}`}>{waitTxt(ageMin)}</span>
                      </td>
                      <td style={{ color: 'var(--tv-muted)' }}>
                        <span style={{ fontWeight: 600, color: r.agency ? 'var(--tv-ink)' : 'var(--tv-faint)' }}>{r.agency || '—'}</span>
                      </td>
                      <td>
                        {r.assignee_name ? (
                          <span>
                            <b>{r.assignee_name}</b>
                            {r.conversation_number ? <span style={{ color: 'var(--tv-muted)' }}> #{r.conversation_number}</span> : null}
                          </span>
                        ) : r.conversation_number ? (
                          <span style={{ color: 'var(--tv-muted)' }}>#{r.conversation_number}</span>
                        ) : (
                          <span style={{ color: 'var(--tv-faint)' }}>—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <div className="tv-empty">
              <strong>✓ Sin pedidos pendientes en esta vista</strong>
              <span>No hay registros en el filtro seleccionado.</span>
            </div>
          )}
        </div>
      </main>

      {/* Compact Footer with auto-pagination */}
      <footer className="tv-footer">
        <div>
          Kenex Service · Pantalla pública de Ventas · {fmt(orders.length)} pedidos en vista{' '}
          <b>{stage === 'pending' ? 'Pendientes Ventas (Falta en Odoo + Por confirmar + Yucas)' : stage === 'yucas' ? 'Yucas' : STAGE_LABEL[stage]}</b>
        </div>
        <div className="tv-progress-wrap">
          <button type="button" className="tv-btn" onClick={pager.prev} aria-label="Anterior">◀</button>
          <span className="tv-tnum" style={{ fontWeight: 700 }}>
            Página {pager.page + 1} / {pager.totalPages}
          </span>
          <div className="tv-progress-track">
            <div className="tv-progress-fill" style={{ width: `${paused || pager.totalPages <= 1 ? 0 : pager.pct}%` }} />
          </div>
          <button type="button" className="tv-btn" onClick={pager.next} aria-label="Siguiente">▶</button>
        </div>
      </footer>
    </div>
  );
}
