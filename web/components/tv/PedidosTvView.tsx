'use client';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { fetchTvPedidos, type TvOrderRow, type TvPedidosFeed } from '@/lib/data/tv';
import { CHANNEL_LABEL, STAGE_LABEL } from '@/components/pedidos/PedidosView';
import type { OrderStage } from '@/lib/data/orders';
import { fmt, minutesSince, waitTxt } from '@/lib/format';
import { brandLabel, toggleFullscreen, useAutoPage, useIdleControls, useTvClock } from './TvShell';

type TvStageFilter = 'pending' | 'missing' | 'draft' | 'preparing' | 'confirmed' | 'yucas' | 'shipped_today';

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

const PENDING_KEYS = ['missing', 'draft', 'preparing', 'confirmed', 'yucas'] as const;
const ROWS_PER_PAGE = 9;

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
  const rawStage = (sp.get('etapa') || 'pending') as TvStageFilter;
  const initialStage: TvStageFilter = ['pending', 'missing', 'draft', 'preparing', 'confirmed', 'yucas', 'shipped_today'].includes(rawStage)
    ? rawStage
    : 'pending';

  const [brand, setBrand] = useState<string>(initialBrand);
  const [stage, setStage] = useState<TvStageFilter>(initialStage);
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
        const data = await fetchTvPedidos(country, brand || null, stage, 180);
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
  const pendingTotal = PENDING_KEYS.reduce((a, k) => a + (counts.get(k)?.n ?? 0), 0);
  const over48h = PENDING_KEYS.reduce((a, k) => a + (counts.get(k)?.over_48h ?? 0), 0);
  const yucas = counts.get('yucas');
  const yucasAge = yucas?.oldest ? minutesSince(yucas.oldest, clock.now) : 0;

  const orders = feed?.orders ?? [];
  const pager = useAutoPage(Math.ceil(orders.length / ROWS_PER_PAGE), initialSec, paused);
  const pageRows = orders.slice(pager.page * ROWS_PER_PAGE, (pager.page + 1) * ROWS_PER_PAGE);

  const syncAge = feed?.meta?.synced_at ? minutesSince(feed.meta.synced_at, clock.now) : null;

  const selectStage = (next: TvStageFilter) => {
    setStage(next);
    pager.reset();
  };

  return (
    <div className={`tv-root ${light ? 'tv-light' : ''}`}>
      {/* Header */}
      <header className="tv-hdr">
        <div className="tv-hdr-left">
          <div className="tv-brand-mark">K</div>
          <div className="tv-title-wrap">
            <h1>
              Cola de Pedidos
              <span className="tv-tag-country">{country}</span>
              {brand ? <span className={`tv-brand-chip ${brand}`}>{brandLabel(brand)}</span> : null}
            </h1>
            <div className="tv-title-sub">
              <span>Odoo · Cashea · Shopify · Ordenado por urgencia y antigüedad en etapa</span>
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

      {/* 7 KPI Cards matching Kenex Pedidos operational grouping */}
      <section className="tv-kpis tv-kpis-7" aria-label="Etapas de la cola de pedidos">
        <button type="button" className={`tv-kpi tone-blue ${stage === 'pending' ? 'on' : ''}`} onClick={() => selectStage('pending')}>
          <div className="tv-kpi-top">
            <span className="tv-kpi-label">Pendientes</span>
            <span className="tv-kpi-area">7 días</span>
          </div>
          <div className="tv-kpi-val tv-tnum">{fmt(pendingTotal)}</div>
          <div className={`tv-kpi-sub ${over48h ? 'bad' : ''}`}>
            {over48h ? `${fmt(over48h)} con más de 48 h` : 'Ninguno > 48 h'}
          </div>
        </button>

        <button type="button" className={`tv-kpi tone-red ${stage === 'missing' ? 'on' : ''}`} onClick={() => selectStage('missing')}>
          <div className="tv-kpi-top">
            <span className="tv-kpi-label">Falta en Odoo</span>
            <span className="tv-kpi-area">Ventas</span>
          </div>
          <div className="tv-kpi-val tv-tnum">{fmt(counts.get('missing')?.n ?? 0)}</div>
          <div className={`tv-kpi-sub ${counts.get('missing')?.over_48h ? 'bad' : ''}`}>
            {counts.get('missing')?.oldest ? `Más viejo: ${waitTxt(minutesSince(counts.get('missing')!.oldest!, clock.now))}` : 'Al día'}
          </div>
        </button>

        <button type="button" className={`tv-kpi tone-amber ${stage === 'draft' ? 'on' : ''}`} onClick={() => selectStage('draft')}>
          <div className="tv-kpi-top">
            <span className="tv-kpi-label">Por confirmar</span>
            <span className="tv-kpi-area">Ventas</span>
          </div>
          <div className="tv-kpi-val tv-tnum">{fmt(counts.get('draft')?.n ?? 0)}</div>
          <div className={`tv-kpi-sub ${counts.get('draft')?.over_48h ? 'warn' : ''}`}>
            {counts.get('draft')?.oldest ? `Más viejo: ${waitTxt(minutesSince(counts.get('draft')!.oldest!, clock.now))}` : 'Al día'}
          </div>
        </button>

        <button type="button" className={`tv-kpi tone-blue ${stage === 'preparing' ? 'on' : ''}`} onClick={() => selectStage('preparing')}>
          <div className="tv-kpi-top">
            <span className="tv-kpi-label">En preparación</span>
            <span className="tv-kpi-area">Almacén</span>
          </div>
          <div className="tv-kpi-val tv-tnum">{fmt(counts.get('preparing')?.n ?? 0)}</div>
          <div className="tv-kpi-sub">Últ. 24 h: <b>{fmt(counts.get('preparing')?.last_24h ?? 0)}</b></div>
        </button>

        <button type="button" className={`tv-kpi tone-orange ${stage === 'confirmed' ? 'on' : ''}`} onClick={() => selectStage('confirmed')}>
          <div className="tv-kpi-top">
            <span className="tv-kpi-label">Sin despacho</span>
            <span className="tv-kpi-area">Almacén</span>
          </div>
          <div className="tv-kpi-val tv-tnum">{fmt(counts.get('confirmed')?.n ?? 0)}</div>
          <div className="tv-kpi-sub">Últ. 24 h: <b>{fmt(counts.get('confirmed')?.last_24h ?? 0)}</b></div>
        </button>

        <button type="button" className={`tv-kpi tone-purple ${stage === 'yucas' ? 'on' : ''}`} onClick={() => selectStage('yucas')}>
          <div className="tv-kpi-top">
            <span className="tv-kpi-label">Yucas</span>
            <span className="tv-kpi-area">Sin stock</span>
          </div>
          <div className="tv-kpi-val tv-tnum">{fmt(yucas?.n ?? 0)}</div>
          <div className={`tv-kpi-sub ${yucas?.over_48h ? 'bad' : ''}`}>
            {yucas?.n ? `Más viejo: ${waitTxt(yucasAge)}` : 'Sin bloqueados'}
          </div>
        </button>

        <button type="button" className={`tv-kpi tone-green ${stage === 'shipped_today' ? 'on' : ''}`} onClick={() => selectStage('shipped_today')}>
          <div className="tv-kpi-top">
            <span className="tv-kpi-label">Listos hoy</span>
            <span className="tv-kpi-area">Con guía</span>
          </div>
          <div className="tv-kpi-val tv-tnum">{fmt(counts.get('shipped_today')?.n ?? 0)}</div>
          <div className="tv-kpi-sub">Salieron hoy con guía</div>
        </button>
      </section>

      {/* Main Orders Broadcast Table */}
      <main className="tv-main">
        <div className="tv-table-wrap">
          {pageRows.length ? (
            <table className="tv-table">
              <thead>
                <tr>
                  <th style={{ width: '21%' }}>Pedido</th>
                  <th style={{ width: '16%' }}>Cliente</th>
                  <th style={{ width: '14%' }}>Marca · Canal</th>
                  <th style={{ width: '15%' }}>Etapa</th>
                  <th style={{ width: '11%' }}>Tiempo</th>
                  <th style={{ width: '12%' }}>Despacho</th>
                  <th style={{ width: '11%' }}>Asesor / Caso</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((r) => {
                  const ageMin = minutesSince(r.stage_since, clock.now);
                  const aTone = stage === 'shipped_today' ? 'ok' : ageTone(ageMin);
                  return (
                    <tr key={r.key} className={r.urgent ? 'urgent-row' : r.stock_blocked ? 'yuca-row' : ''}>
                      <td>
                        <div className="tv-order-cell">
                          <span>{orderCode(r)}</span>
                          {r.urgent ? <span className="tv-pill tone-red" style={{ fontSize: 10.5, padding: '2px 7px' }}>URGENTE</span> : null}
                          {r.stock_blocked ? <span className="tv-pill tone-purple" style={{ fontSize: 10.5, padding: '2px 7px' }}>YUCA</span> : null}
                        </div>
                        {r.client_ref && r.odoo_name && r.client_ref !== r.odoo_name ? (
                          <div style={{ fontSize: '0.75em', color: 'var(--tv-muted)' }}>{r.odoo_name}</div>
                        ) : null}
                      </td>
                      <td style={{ fontWeight: 600 }}>{r.customer_name || '—'}</td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                          {r.brand ? <span className={`tv-brand-chip ${r.brand}`}>{brandLabel(r.brand)}</span> : null}
                          <span style={{ color: 'var(--tv-muted)', fontSize: '0.88em' }}>{CHANNEL_LABEL[r.channel] ?? r.channel}</span>
                        </div>
                      </td>
                      <td>
                        <span className={`tv-pill ${r.stock_blocked && stage !== 'shipped_today' ? 'tone-purple' : STAGE_TONE[r.stage]}`}>
                          {r.stock_blocked && stage !== 'shipped_today' ? 'Yuca · Sin stock' : STAGE_LABEL[r.stage]}
                        </span>
                      </td>
                      <td>
                        <span className={`tv-age tv-tnum ${aTone}`}>{waitTxt(ageMin)}</span>
                      </td>
                      <td style={{ color: 'var(--tv-muted)' }}>
                        <div style={{ fontWeight: 700, color: 'var(--tv-ink)' }}>{r.agency || '—'}</div>
                        {r.tracking_status ? <div style={{ fontSize: '0.78em' }}>{r.tracking_status}</div> : null}
                      </td>
                      <td>
                        {r.assignee_name ? (
                          <div>
                            <div style={{ fontWeight: 700 }}>{r.assignee_name}</div>
                            {r.conversation_number ? <div style={{ fontSize: '0.78em', color: 'var(--tv-muted)' }}>#{r.conversation_number}</div> : null}
                          </div>
                        ) : r.conversation_number ? (
                          <span style={{ color: 'var(--tv-muted)' }}>Caso #{r.conversation_number}</span>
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
              <strong>✓ Sin pedidos en esta etapa</strong>
              <span>No hay registros pendientes para el filtro seleccionado.</span>
            </div>
          )}
        </div>
      </main>

      {/* Footer with auto-pagination progress */}
      <footer className="tv-footer">
        <div>
          Kenex Service · Pantalla pública de pedidos · Mostrando {fmt(orders.length)} registros en vista{' '}
          <b>{stage === 'pending' ? 'Pedidos pendientes' : stage === 'yucas' ? 'Yucas' : stage === 'shipped_today' ? 'Listos hoy' : STAGE_LABEL[stage]}</b>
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
