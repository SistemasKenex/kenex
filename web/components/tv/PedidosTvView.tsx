'use client';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { fetchTvPedidos, type TvOrderRow, type TvPedidosFeed } from '@/lib/data/tv';
import { CHANNEL_LABEL, STAGE_LABEL } from '@/components/pedidos/PedidosView';
import { isDraftYuca, type OrderStage } from '@/lib/data/orders';
import { fmt, minutesSince, waitTxt } from '@/lib/format';
import { brandLabel, toggleFullscreen, useAutoPage, useIdleControls, useTvClock } from './TvShell';

type SalesBucket = 'missing' | 'draft' | 'yucas_draft' | 'yucas';

const BUCKETS: { key: SalesBucket; label: string; tone: 'red' | 'amber' | 'purple' }[] = [
  { key: 'missing', label: 'Falta en Odoo', tone: 'red' },
  { key: 'draft', label: 'Por confirmar', tone: 'amber' },
  { key: 'yucas_draft', label: 'Atascados por confirmar', tone: 'purple' },
  { key: 'yucas', label: 'Atascados (sin stock)', tone: 'purple' },
];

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

function computeRowsPerSlide(vh: number): number {
  if (vh <= 600) return 11;
  if (vh <= 760) return 13;
  if (vh <= 960) return 15;
  return 18;
}

interface TvSlide {
  bucket: SalesBucket;
  pageInBucket: number;
  pagesInBucket: number;
  rows: TvOrderRow[];
}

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
  const initialSec = Number(sp.get('segundos')) || 10;
  const rawStage = sp.get('etapa') as SalesBucket | null;
  const initialLock: SalesBucket | null = rawStage && BUCKETS.some((b) => b.key === rawStage) ? rawStage : null;

  const [brand, setBrand] = useState<string>(initialBrand);
  const [lockedBucket, setLockedBucket] = useState<SalesBucket | null>(initialLock);
  const [light, setLight] = useState<boolean>(initialLight);
  const [paused, setPaused] = useState<boolean>(false);
  const [feed, setFeed] = useState<TvPedidosFeed | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [secNow, setSecNow] = useState<number>(() => Date.now());
  const [syncing, setSyncing] = useState<boolean>(false);
  const [rowsPerSlide, setRowsPerSlide] = useState<number>(11);

  const clock = useTvClock();
  const idle = useIdleControls(6000);

  useEffect(() => {
    const update = () => setRowsPerSlide(computeRowsPerSlide(window.innerHeight));
    const raf = requestAnimationFrame(update);
    window.addEventListener('resize', update);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', update);
    };
  }, []);

  useEffect(() => {
    const t = setInterval(() => setSecNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    let alive = true;
    const run = async () => {
      setSyncing(true);
      try {
        // Always fetch every sales bucket in one call so slide transitions across filters are instant
        const data = await fetchTvPedidos(country, brand || null, null, 250);
        if (!alive) return;
        setFeed(data);
        setErr(null);
      } catch (e) {
        if (!alive) return;
        setErr(e instanceof Error ? e.message : 'Error al actualizar');
      } finally {
        if (alive) {
          setLoading(false);
          setSyncing(false);
        }
      }
    };
    void run();
    const t = setInterval(() => void run(), 20_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [country, brand]);

  const counts = useMemo(() => new Map((feed?.summary ?? []).map((c) => [c.stage, c])), [feed]);
  const missing = counts.get('missing');
  const draft = counts.get('draft');
  const yucasDraft = counts.get('yucas_draft');
  const yucas = counts.get('yucas');
  const salesTotal = (missing?.n ?? 0) + (draft?.n ?? 0) + (yucasDraft?.n ?? 0) + (yucas?.n ?? 0);

  // Partition orders into the buckets and build continuous slides across them
  const slides = useMemo<TvSlide[]>(() => {
    const all = feed?.orders ?? [];
    const byBucket: Record<SalesBucket, TvOrderRow[]> = {
      missing: all.filter((o) => o.stage === 'missing'),
      draft: all.filter((o) => o.stage === 'draft' && !o.stock_blocked && !isDraftYuca(o)),
      yucas_draft: all.filter(isDraftYuca),
      yucas: all.filter((o) => o.stock_blocked),
    };
    const activeKeys: SalesBucket[] = lockedBucket ? [lockedBucket] : BUCKETS.map((b) => b.key);
    const out: TvSlide[] = [];
    for (const key of activeKeys) {
      const list = byBucket[key];
      const pages = Math.max(1, Math.ceil(list.length / rowsPerSlide));
      for (let i = 0; i < pages; i++) {
        out.push({
          bucket: key,
          pageInBucket: i + 1,
          pagesInBucket: pages,
          rows: list.slice(i * rowsPerSlide, (i + 1) * rowsPerSlide),
        });
      }
    }
    return out.length ? out : [{ bucket: lockedBucket ?? 'missing', pageInBucket: 1, pagesInBucket: 1, rows: [] }];
  }, [feed, lockedBucket, rowsPerSlide]);

  const pager = useAutoPage(slides.length, initialSec, paused);
  const currentSlide = slides[pager.page] ?? slides[0];
  const activeBucket = currentSlide.bucket;
  const pageRows = currentSlide.rows;

  const syncAge = feed?.meta?.synced_at ? minutesSince(feed.meta.synced_at, clock.now) : null;
  const syncSecAgo = feed?.meta?.synced_at ? Math.max(0, Math.floor((secNow - Date.parse(feed.meta.synced_at)) / 1000)) : null;
  const syncRemain = syncSecAgo == null ? null : Math.max(0, 60 - (syncSecAgo % 60));
  const syncRuns = feed?.meta?.sync_runs ?? null;

  const toggleBucketLock = (b: SalesBucket) => {
    setLockedBucket((prev) => (prev === b ? null : b));
    pager.reset();
  };

  return (
    <div className={`tv-root tv-compact ${light ? 'tv-light' : ''}`}>
      {/* Slim Header with compact Total Pendientes pill (no card) */}
      <header className="tv-hdr">
        <div className="tv-hdr-left">
          <div className="tv-brand-mark">K</div>
          <div className="tv-title-wrap">
            <h1>
              Pedidos · Ventas
              <span className="tv-tag-country">{country}</span>
              <span className="tv-total-pill tv-tnum" title="Total pendientes Ventas (Falta en Odoo + Por confirmar + Atascados por confirmar + Atascados)">
                Total: {fmt(salesTotal)}
              </span>
              {brand ? <span className={`tv-brand-chip ${brand}`}>{brandLabel(brand)}</span> : null}
            </h1>
            <div className="tv-title-sub">
              <span>
                {lockedBucket
                  ? `Fijado en ${BUCKETS.find((b) => b.key === lockedBucket)?.label} (clic de nuevo para rotar los filtros)`
                  : 'Rotación automática: Falta en Odoo → Por confirmar → Atascados por confirmar → Atascados · Odoo, Cashea y Shopify cada 1 min'}
              </span>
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
            {lockedBucket ? (
              <button type="button" className="tv-btn on" onClick={() => { setLockedBucket(null); pager.reset(); }}>
                ↻ Rotar todos
              </button>
            ) : null}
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

          <span className={`tv-live-pill tv-tnum ${syncAge != null && syncAge > 5 ? 'warn' : ''}`}>
            <span className="tv-live-dot" />
            {loading && !feed
              ? 'Cargando…'
              : syncing
                ? `SYNC${syncRuns ? ` #${fmt(syncRuns)}` : ''}…`
                : syncSecAgo != null && syncSecAgo < 70
                  ? `AL DÍA${syncRuns ? ` #${fmt(syncRuns)}` : ''} · 0:${String(syncRemain ?? 0).padStart(2, '0')}`
                  : syncAge == null
                    ? 'EN VIVO'
                    : `Hace ${waitTxt(syncAge)}`}
          </span>

          <div className="tv-clock">
            <div className="tv-clock-time tv-tnum">{clock.time}</div>
            <div className="tv-clock-date">{clock.date}</div>
          </div>
        </div>
      </header>

      {/* Single compact row of filter cards — active highlight follows the current slide automatically */}
      <section className="tv-kpis-compact" aria-label="Filtros de pedidos para ventas">
        <button
          type="button"
          className={`tv-kpi-sm tone-red ${activeBucket === 'missing' ? 'on' : ''}`}
          onClick={() => toggleBucketLock('missing')}
        >
          <div className="tv-kpi-sm-left">
            <span className="tv-kpi-sm-label">Falta en Odoo</span>
            <span className={`tv-kpi-sm-sub ${missing?.over_48h ? 'bad' : ''}`}>
              {missing?.oldest ? `Cashea · más viejo: ${waitTxt(minutesSince(missing.oldest, clock.now))}` : 'Cashea al día'}
            </span>
          </div>
          <span className="tv-kpi-sm-val tv-tnum">{fmt(missing?.n ?? 0)}</span>
        </button>

        <button
          type="button"
          className={`tv-kpi-sm tone-amber ${activeBucket === 'draft' ? 'on' : ''}`}
          onClick={() => toggleBucketLock('draft')}
        >
          <div className="tv-kpi-sm-left">
            <span className="tv-kpi-sm-label">Por confirmar</span>
            <span className={`tv-kpi-sm-sub ${draft?.over_48h ? 'warn' : ''}`}>
              {draft?.oldest ? `Borradores · más viejo: ${waitTxt(minutesSince(draft.oldest, clock.now))}` : 'Sin borradores'}
            </span>
          </div>
          <span className="tv-kpi-sm-val tv-tnum">{fmt(draft?.n ?? 0)}</span>
        </button>

        <button
          type="button"
          className={`tv-kpi-sm tone-purple ${activeBucket === 'yucas_draft' ? 'on' : ''}`}
          onClick={() => toggleBucketLock('yucas_draft')}
        >
          <div className="tv-kpi-sm-left">
            <span className="tv-kpi-sm-label">Atascados por confirmar</span>
            <span className={`tv-kpi-sm-sub ${yucasDraft?.over_48h ? 'warn' : ''}`}>
              {yucasDraft?.oldest ? `Sin inventario · más viejo: ${waitTxt(minutesSince(yucasDraft.oldest, clock.now))}` : 'Sin faltantes'}
            </span>
          </div>
          <span className="tv-kpi-sm-val tv-tnum">{fmt(yucasDraft?.n ?? 0)}</span>
        </button>

        <button
          type="button"
          className={`tv-kpi-sm tone-purple ${activeBucket === 'yucas' ? 'on' : ''}`}
          onClick={() => toggleBucketLock('yucas')}
        >
          <div className="tv-kpi-sm-left">
            <span className="tv-kpi-sm-label">Atascados (sin stock)</span>
            <span className={`tv-kpi-sm-sub ${yucas?.over_48h ? 'bad' : ''}`}>
              {yucas?.oldest ? `Más viejo: ${waitTxt(minutesSince(yucas.oldest, clock.now))}` : 'Sin bloqueados'}
            </span>
          </div>
          <span className="tv-kpi-sm-val tv-tnum">{fmt(yucas?.n ?? 0)}</span>
        </button>
      </section>

      {/* Framed Table fixed inside 100vh with internal scroll so footer slides are ALWAYS visible */}
      <main className="tv-main">
        <div className="tv-table-wrap">
          <div className="tv-table-scroll">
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
                            {r.stock_blocked ? <span className="tv-pill tone-purple" style={{ fontSize: 9.5, padding: '1px 6px' }}>ATASCADO</span> : null}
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
                            {r.stock_blocked ? `Atascado · ${STAGE_LABEL[r.stage]}` : STAGE_LABEL[r.stage]}
                          </span>
                          {isDraftYuca(r) ? <span className="tv-pill tone-purple" style={{ marginLeft: 6 }}>{r.stock_avail}</span> : null}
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
                <strong>✓ Sin pedidos en {BUCKETS.find((b) => b.key === activeBucket)?.label}</strong>
                <span>Todo al día en este filtro.</span>
              </div>
            )}
          </div>
        </div>
      </main>

      {/* Always-visible Footer showing live slide rotation across the filters */}
      <footer className="tv-footer">
        <div className="tv-slide-dots">
          {BUCKETS.map((b) => {
            const on = activeBucket === b.key;
            return (
              <button
                key={b.key}
                type="button"
                className={`tv-slide-dot tone-${b.tone} ${on ? 'on' : ''}`}
                onClick={() => toggleBucketLock(b.key)}
              >
                <i />
                {b.label}
                {on ? ` (${currentSlide.pageInBucket}/${currentSlide.pagesInBucket})` : ''}
              </button>
            );
          })}
        </div>

        <div className="tv-progress-wrap">
          <button type="button" className="tv-btn" onClick={pager.prev} aria-label="Slide anterior">◀</button>
          <span className="tv-tnum" style={{ fontWeight: 700 }}>
            Slide {pager.page + 1} / {pager.totalPages}
          </span>
          <div className="tv-progress-track">
            <div className="tv-progress-fill" style={{ width: `${paused || pager.totalPages <= 1 ? 0 : pager.pct}%` }} />
          </div>
          <button type="button" className="tv-btn" onClick={pager.next} aria-label="Slide siguiente">▶</button>
        </div>
      </footer>
    </div>
  );
}
