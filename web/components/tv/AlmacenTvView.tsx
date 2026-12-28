'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { fetchTvAlmacen, type TvAlmacenFeed } from '@/lib/data/tv';
import {
  warehouseOpsCategory,
  warehouseOpsChanges,
  WH_CAT_MAP,
  WH_STATUS_LABEL,
  type WarehouseChange,
  type WarehouseOpsCat,
} from '@/lib/data/warehouse';
import { fmt, minutesSince, waitTxt } from '@/lib/format';
import { brandLabel, toggleFullscreen, useAutoPage, useIdleControls, useTvClock } from './TvShell';
import { playTvAlertSound, playTvUnlockBlip, unlockTvAudio, type TvAlertKind } from './tvSound';

type SecondaryView = 'bodega' | 'sin_despacho' | 'preparacion' | 'local' | 'print' | 'ventas';

const CARDS_PER_PAGE = 12; // 3 columns × 4 compact rows
const STAGE_COLS = 3;
const STAGE_ROWS_COMPACT = 10;
const STAGE_ROWS_LARGE = 12;
const YUCA_MIN = 72 * 60; // same cut as order_is_warehouse_yuca (0614)
const DISPATCH_ROWS_COMPACT = 12;
const DISPATCH_ROWS_LARGE = 16;
const ALERT_DURATION_MS = 7000;

interface TvPopupAlert {
  key: string;
  kind: TvAlertKind;
  req: TvAlmacenFeed['requests'][number];
  opsChanges: WarehouseChange[];
}

interface ProductDiffItem {
  kind: 'add' | 'rem' | 'chg';
  text: string;
}

/** Extracts ONLY what was added, removed, or changed in quantity between before/after Odoo product lines. */
function diffProductLines(before: string | null | undefined, after: string | null | undefined): ProductDiffItem[] {
  const parse = (raw: string | null | undefined) => {
    const map = new Map<string, number>();
    for (const line of String(raw ?? '').split('\n')) {
      const t = line.trim();
      if (!t) continue;
      const m = t.match(/^(.*?)\s*[×x]\s*(\d+(?:\.\d+)?)\s*$/);
      if (m) {
        const sku = m[1].trim();
        map.set(sku, (map.get(sku) ?? 0) + Number(m[2]));
      } else {
        map.set(t, (map.get(t) ?? 0) + 1);
      }
    }
    return map;
  };
  const bMap = parse(before);
  const aMap = parse(after);
  const out: ProductDiffItem[] = [];
  for (const [sku, aq] of aMap) {
    const bq = bMap.get(sku);
    if (bq == null) out.push({ kind: 'add', text: `+ ${sku} ×${aq}` });
    else if (bq !== aq) out.push({ kind: 'chg', text: `${sku}: ×${bq} → ×${aq}` });
  }
  for (const [sku, bq] of bMap) {
    if (!aMap.has(sku)) out.push({ kind: 'rem', text: `− ${sku} ×${bq}` });
  }
  return out;
}

export function AlmacenTvView() {
  const sp = useSearchParams();
  const country = (sp.get('pais') || 'VE').toUpperCase();
  const initialBrand = sp.get('marca') || '';
  const initialLight = sp.get('tema') === 'claro';
  const initialSec = Number(sp.get('segundos')) || 12;
  const rawVista = sp.get('vista');
  const initialView: SecondaryView =
    rawVista === 'local' || rawVista === 'retiros'
      ? 'local'
      : rawVista === 'print' || rawVista === 'impresion'
        ? 'print'
        : rawVista === 'ventas'
          ? 'ventas'
          : rawVista === 'sin-despacho' || rawVista === 'despacho'
            ? 'sin_despacho'
            : rawVista === 'preparacion'
              ? 'preparacion'
              : 'bodega';
  const rawCat = sp.get('cat');
  const validCats: WarehouseOpsCat[] = ['cancelacion', 'cambio_producto', 'cambio_envio', 'asesor'];
  const demoParam = sp.get('demo');
  const normalizedCat = rawCat === 'embalaje_urgente' ? 'cambio_envio' : rawCat;
  const initialCat =
    normalizedCat && validCats.includes(normalizedCat as WarehouseOpsCat)
      ? (normalizedCat as WarehouseOpsCat)
      : demoParam === 'cancelacion'
        ? 'cancelacion'
        : null;

  const [brand, setBrand] = useState<string>(initialBrand);
  const [light, setLight] = useState<boolean>(initialLight);
  const [paused, setPaused] = useState<boolean>(false);
  const [soundOn, setSoundOn] = useState<boolean>(sp.get('sonido') !== '0');
  const [audioUnlocked, setAudioUnlocked] = useState<boolean>(false);
  const [view, setView] = useState<SecondaryView>(initialView);
  const [catFilter, setCatFilter] = useState<WarehouseOpsCat | null>(initialCat);
  const [feed, setFeed] = useState<TvAlmacenFeed | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [secNow, setSecNow] = useState<number>(() => Date.now());
  const [lastRefreshAt, setLastRefreshAt] = useState<number>(() => Date.now());
  const [refreshCount, setRefreshCount] = useState<number>(0);
  const [alertQueue, setAlertQueue] = useState<TvPopupAlert[]>([]);

  const seenIdsRef = useRef<Set<string> | null>(null);
  const soundOnRef = useRef<boolean>(soundOn);
  const viewRef = useRef<SecondaryView>(view);
  const catFilterRef = useRef<WarehouseOpsCat | null>(catFilter);
  const demoFiredRef = useRef<boolean>(false);

  const clock = useTvClock();
  const idle = useIdleControls(6000);

  useEffect(() => {
    soundOnRef.current = soundOn;
  }, [soundOn]);

  useEffect(() => {
    viewRef.current = view;
    catFilterRef.current = catFilter;
  }, [view, catFilter]);

  // Unlock Web Audio automatically on the first click/tap/key (e.g. clicking Pantalla completa on the TV)
  useEffect(() => {
    const tryUnlock = async () => {
      const ok = await unlockTvAudio();
      if (ok) setAudioUnlocked(true);
    };
    window.addEventListener('pointerdown', tryUnlock, { passive: true });
    window.addEventListener('keydown', tryUnlock, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', tryUnlock);
      window.removeEventListener('keydown', tryUnlock);
    };
  }, []);

  useEffect(() => {
    const t = setInterval(() => setSecNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    let alive = true;
    seenIdsRef.current = null;
    const run = async () => {
      try {
        const data = await fetchTvAlmacen(country, brand || null);
        if (!alive) return;
        const incomingReqs = data.requests ?? [];
        if (seenIdsRef.current === null) {
          seenIdsRef.current = new Set(incomingReqs.map((r) => r.id));
          // Optional ?demo=producto, ?demo=envio or ?demo=cancelacion preview trigger
          if (!demoFiredRef.current && (demoParam === 'producto' || demoParam === 'envio' || demoParam === 'cancelacion')) {
            demoFiredRef.current = true;
            const targetKind: TvAlertKind =
              demoParam === 'cancelacion' ? 'cancelacion' : demoParam === 'envio' ? 'cambio_envio' : 'cambio_producto';
            const match = incomingReqs.find((r) => warehouseOpsCategory(r) === targetKind);
            if (match) {
              setTimeout(() => {
                if (!alive) return;
                setAlertQueue((prev) => [
                  ...prev,
                  { key: `demo-${match.id}-${Date.now()}`, kind: targetKind, req: match, opsChanges: warehouseOpsChanges(match) },
                ]);
              }, 800);
            }
          }
        } else {
          const freshAlerts: TvPopupAlert[] = [];
          for (const r of incomingReqs) {
            if (seenIdsRef.current.has(r.id)) continue;
            seenIdsRef.current.add(r.id);
            const cat = warehouseOpsCategory(r);
            const allowed =
              viewRef.current === 'bodega' &&
              (cat === 'cancelacion'
                ? catFilterRef.current === 'cancelacion'
                : (cat === 'cambio_producto' || cat === 'cambio_envio') &&
                  (catFilterRef.current === null || catFilterRef.current === cat));
            if (allowed) {
              freshAlerts.push({
                key: `${r.id}-${Date.now()}`,
                kind: cat as TvAlertKind,
                req: r,
                opsChanges: warehouseOpsChanges(r),
              });
            }
          }
          if (freshAlerts.length) {
            // Show up to 5 newest arrivals in sequence so a batch doesn't block the TV forever
            setAlertQueue((prev) => [...prev, ...freshAlerts.slice(0, 5)]);
          }
        }
        setFeed(data);
        setLastRefreshAt(Date.now());
        setRefreshCount((c) => c + 1);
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
  }, [country, brand, demoParam]);

  const activeAlert = useMemo(() => {
    if (view !== 'bodega') return null;
    return (
      alertQueue.find((a) =>
        a.kind === 'cancelacion' ? catFilter === 'cancelacion' : catFilter === null || catFilter === a.kind,
      ) ?? null
    );
  }, [alertQueue, view, catFilter]);

  useEffect(() => {
    if (!activeAlert) return;
    if (soundOnRef.current) {
      void playTvAlertSound(activeAlert.kind).then((ok) => {
        if (ok) setAudioUnlocked(true);
      });
    }
    const timer = setTimeout(() => {
      setAlertQueue((prev) => prev.filter((a) => a.key !== activeAlert.key));
    }, ALERT_DURATION_MS);
    return () => clearTimeout(timer);
  }, [activeAlert]);

  const handleToggleSound = async () => {
    if (!soundOn) {
      setSoundOn(true);
      const ok = await playTvUnlockBlip();
      if (ok) setAudioUnlocked(true);
      return;
    }
    if (!audioUnlocked) {
      const ok = await playTvUnlockBlip();
      if (ok) setAudioUnlocked(true);
      return;
    }
    setSoundOn(false);
  };

  const classified = useMemo(() => {
    const raw = feed?.requests ?? [];
    return raw
      .map((r) => ({
        r,
        cat: warehouseOpsCategory(r),
        opsChanges: warehouseOpsChanges(r),
      }))
      .filter((x) => x.cat !== 'administrativo');
  }, [feed]);

  const filteredRequests = useMemo(() => {
    const base = catFilter ? classified.filter((x) => x.cat === catFilter) : classified;
    return [...base].sort((a, b) => {
      // When viewing a specific category (e.g. Envío/Agencia or Productos), show newest arrivals first so bodega spots what just entered
      if (!catFilter) {
        const pa = WH_CAT_MAP[a.cat].priority;
        const pb = WH_CAT_MAP[b.cat].priority;
        if (pa !== pb) return pa - pb;
      }
      return Date.parse(b.r.created_at) - Date.parse(a.r.created_at);
    });
  }, [classified, catFilter]);

  const catCounts = useMemo(() => {
    const m = new Map<WarehouseOpsCat, number>();
    for (const x of classified) m.set(x.cat, (m.get(x.cat) ?? 0) + 1);
    return m;
  }, [classified]);

  const locals = feed?.local_pickups ?? [];
  const prints = feed?.print_jobs ?? [];
  const ventas = feed?.to_ventas ?? [];
  const counts = feed?.counts;
  const pendingDispatch = feed?.pending_dispatch;
  const pendingOrders = pendingDispatch?.orders ?? [];

  const stageView = view === 'sin_despacho' || view === 'preparacion';
  const stageOrders =
    (view === 'preparacion' ? pendingDispatch?.preparing_orders : view === 'sin_despacho' ? pendingDispatch?.confirmed_orders : null) ?? [];
  const preparingAll = pendingDispatch?.preparing_all ?? 0;
  const confirmedAll = pendingDispatch?.confirmed_all ?? 0;

  const [stageRows, setStageRows] = useState<number>(STAGE_ROWS_COMPACT);
  const [dispatchRowsPerPage, setDispatchRowsPerPage] = useState<number>(DISPATCH_ROWS_COMPACT);
  useEffect(() => {
    const update = () => {
      const small = window.innerHeight <= 680;
      setDispatchRowsPerPage(small ? DISPATCH_ROWS_COMPACT : DISPATCH_ROWS_LARGE);
      setStageRows(small ? STAGE_ROWS_COMPACT : STAGE_ROWS_LARGE);
    };
    const raf = requestAnimationFrame(update);
    window.addEventListener('resize', update);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', update);
    };
  }, []);

  const activeCount =
    view === 'local'
      ? locals.length
      : view === 'print'
        ? prints.length
        : view === 'ventas'
          ? ventas.length
          : view === 'preparacion'
            ? preparingAll
            : view === 'sin_despacho'
              ? confirmedAll
              : filteredRequests.length;

  const pageSize = stageView ? stageRows * STAGE_COLS : CARDS_PER_PAGE;

  const pager = useAutoPage(Math.ceil((stageView ? stageOrders.length : activeCount) / pageSize), initialSec, paused);
  const dispatchPager = useAutoPage(Math.max(1, Math.ceil(pendingOrders.length / dispatchRowsPerPage)), 8, paused);

  const pageRequests = filteredRequests.slice(pager.page * CARDS_PER_PAGE, (pager.page + 1) * CARDS_PER_PAGE);
  const pageLocals = locals.slice(pager.page * CARDS_PER_PAGE, (pager.page + 1) * CARDS_PER_PAGE);
  const pagePrints = prints.slice(pager.page * CARDS_PER_PAGE, (pager.page + 1) * CARDS_PER_PAGE);
  const pageVentas = ventas.slice(pager.page * CARDS_PER_PAGE, (pager.page + 1) * CARDS_PER_PAGE);
  const pageStage = stageOrders.slice(pager.page * pageSize, (pager.page + 1) * pageSize);
  const pageDispatch = pendingOrders.slice(
    dispatchPager.page * dispatchRowsPerPage,
    (dispatchPager.page + 1) * dispatchRowsPerPage,
  );

  const syncAge = feed?.generated_at ? minutesSince(feed.generated_at, clock.now) : null;
  const refreshRemain = Math.max(0, 20 - Math.floor((secNow - lastRefreshAt) / 1000));

  return (
    <div className={`tv-root tv-compact ${light ? 'tv-light' : ''}`}>
      {/* Slim Header (no top KPI cards) */}
      <header className="tv-hdr">
        <div className="tv-hdr-left">
          <div className="tv-brand-mark">K</div>
          <div className="tv-title-wrap">
            <h1>
              Solicitudes de Almacén
              <span className="tv-tag-country">{country}</span>
              {brand ? <span className={`tv-brand-chip ${brand}`}>{brandLabel(brand)}</span> : null}
            </h1>
            <div className="tv-title-sub">
              <span>
                {view === 'bodega'
                  ? catFilter
                    ? `${WH_CAT_MAP[catFilter].label} · Más recientes primero`
                    : 'Cambios de despacho · 3 columnas · Actualización cada 20 s'
                  : view === 'local'
                    ? 'Entregas locales (retiro en oficina)'
                    : view === 'print'
                      ? 'Pedidos con impresión / personalización pendiente'
                      : view === 'preparacion'
                        ? 'En preparación · los que llevan más tiempo primero · últimos 7 días'
                        : view === 'sin_despacho'
                          ? 'Listos sin despacho · los que llevan más tiempo primero · últimos 7 días'
                          : 'Consultas enviadas a ventas'}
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
            <button type="button" className="tv-btn" onClick={() => setPaused((p) => !p)}>
              {paused ? '▶ Reanudar' : '⏸ Pausar'}
            </button>
            <button
              type="button"
              className={`tv-btn ${soundOn ? (audioUnlocked ? 'on' : 'warn-btn') : ''}`}
              onClick={() => void handleToggleSound()}
              title={
                !soundOn
                  ? 'Sonido silenciado (clic para activar alertas sonoras)'
                  : audioUnlocked
                    ? 'Alertas sonoras activas (clic para silenciar)'
                    : 'Clic aquí o en Pantalla completa para activar el audio del televisor'
              }
            >
              {soundOn ? (audioUnlocked ? '🔊' : '🔔') : '🔇'}
            </button>
            <button type="button" className="tv-btn" onClick={() => setLight((v) => !v)}>
              {light ? '☾ Oscuro' : '☀ Claro'}
            </button>
            <button
              type="button"
              className="tv-btn"
              onClick={() => {
                void unlockTvAudio().then((ok) => { if (ok) setAudioUnlocked(true); });
                toggleFullscreen();
              }}
            >
              ⛶ Pantalla completa
            </button>
          </div>

          <span className={`tv-live-pill tv-tnum ${syncAge != null && syncAge > 3 ? 'warn' : ''}`}>
            <span className="tv-live-dot" />
            {loading && !feed
              ? 'Cargando…'
              : `EN VIVO${refreshCount ? ` #${refreshCount}` : ''} · 0:${String(refreshRemain).padStart(2, '0')}`}
          </span>

          <div className="tv-clock">
            <div className="tv-clock-time tv-tnum">{clock.time}</div>
            <div className="tv-clock-date">{clock.date}</div>
          </div>
        </div>
      </header>

      {/* Single compact filter bar replacing the 4 large KPI cards */}
      <nav className="tv-filter-bar" aria-label="Filtros de almacén">
        <div className="tv-filter-group">
          <button
            type="button"
            className={`tv-chip ${view === 'bodega' && catFilter === null ? 'on' : ''}`}
            onClick={() => { setView('bodega'); setCatFilter(null); pager.reset(); }}
          >
            Todo <span className="n tv-tnum">{fmt(classified.length)}</span>
          </button>
          {validCats.map((k) => {
            const n = catCounts.get(k) ?? 0;
            const m = WH_CAT_MAP[k];
            return (
              <button
                key={k}
                type="button"
                className={`tv-chip tone-${m.tone} ${view === 'bodega' && catFilter === k ? 'on' : ''}`}
                onClick={() => {
                  setView('bodega');
                  setCatFilter(catFilter === k ? null : k);
                  pager.reset();
                }}
              >
                <span className="tv-chip-dot" />
                {m.short} <span className="n tv-tnum">{fmt(n)}</span>
              </button>
            );
          })}
        </div>

        <div className="tv-filter-group">
          <button
            type="button"
            className={`tv-chip tone-orange ${view === 'sin_despacho' ? 'on' : ''}`}
            onClick={() => { setView(view === 'sin_despacho' ? 'bodega' : 'sin_despacho'); pager.reset(); }}
          >
            Sin despacho <span className="n tv-tnum">{fmt(confirmedAll)}</span>
          </button>
          <button
            type="button"
            className={`tv-chip tone-blue ${view === 'preparacion' ? 'on' : ''}`}
            onClick={() => { setView(view === 'preparacion' ? 'bodega' : 'preparacion'); pager.reset(); }}
          >
            En preparación <span className="n tv-tnum">{fmt(preparingAll)}</span>
          </button>
          <button
            type="button"
            className={`tv-chip tone-blue ${view === 'local' ? 'on' : ''}`}
            onClick={() => { setView(view === 'local' ? 'bodega' : 'local'); pager.reset(); }}
          >
            Retiros <span className="n tv-tnum">{fmt(counts?.local_pending ?? 0)}</span>
          </button>
          <button
            type="button"
            className={`tv-chip tone-purple ${view === 'print' ? 'on' : ''}`}
            onClick={() => { setView(view === 'print' ? 'bodega' : 'print'); pager.reset(); }}
          >
            Impresión <span className="n tv-tnum">{fmt(counts?.print_pending ?? 0)}</span>
          </button>
          <button
            type="button"
            className={`tv-chip tone-teal ${view === 'ventas' ? 'on' : ''}`}
            onClick={() => { setView(view === 'ventas' ? 'bodega' : 'ventas'); pager.reset(); }}
          >
            Ventas <span className="n tv-tnum">{fmt((counts?.to_ventas_pending ?? 0) + (counts?.to_ventas_verified ?? 0))}</span>
          </button>
        </div>
      </nav>

      {/* Main 3-Column Dense Grid + Slim Right Dispatch Rail (~16.5% width) */}
      <main className="tv-main">
        <div className="tv-almacen-stage">
          <div className="tv-almacen-left">
        {view === 'bodega' && (
          pageRequests.length ? (
            <div className="tv-cards-3">
              {pageRequests.map(({ r, cat, opsChanges }) => {
                const m = WH_CAT_MAP[cat];
                const ageMin = minutesSince(r.created_at, clock.now);
                return (
                  <article key={r.id} className={`tv-card-sm tone-${m.tone}`}>
                    <div className="tv-card-sm-top">
                      <span className={`tv-pill tone-${m.tone}`}>{m.short}</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span className={`tv-pill ${r.status === 'verified' ? 'tone-blue' : 'tone-amber'}`}>
                          {WH_STATUS_LABEL[r.status]}
                        </span>
                        <span className="tv-tnum" style={{ color: 'var(--tv-muted)', fontWeight: 700, fontSize: 11.5 }}>
                          #{r.number}
                        </span>
                      </div>
                    </div>

                    <div className="tv-card-sm-ref">
                      <strong>{r.order_ref || r.title}</strong>
                      {r.brand ? <span className={`tv-brand-chip ${r.brand}`}>{brandLabel(r.brand)}</span> : null}
                    </div>

                    <div className="tv-card-sm-body">
                      {r.source === 'odoo' && opsChanges.length ? (
                        opsChanges.slice(0, 2).map((ch, idx) => {
                          if (ch.field === 'lines') {
                            const pdiffs = diffProductLines(ch.before, ch.after);
                            if (pdiffs.length) {
                              return (
                                <div key={`${ch.field}-${idx}`} className="tv-pdiff-list">
                                  {pdiffs.slice(0, 3).map((d, di) => (
                                    <div key={di} className={`tv-pdiff-item ${d.kind}`}>{d.text}</div>
                                  ))}
                                  {pdiffs.length > 3 ? (
                                    <span style={{ fontSize: 11, color: 'var(--tv-muted)' }}>+{pdiffs.length - 3} productos más</span>
                                  ) : null}
                                </div>
                              );
                            }
                          }
                          return (
                            <div key={`${ch.field}-${idx}`} className="tv-diff-sm">
                              <span className="lbl">{ch.label}:</span>
                              {ch.before ? <span className="tv-before">{ch.before}</span> : null}
                              {ch.before ? <span className="tv-arrow"> → </span> : null}
                              <span className="tv-after">{ch.after || '—'}</span>
                            </div>
                          );
                        })
                      ) : (
                        <div className="tv-diff-sm">{r.detail || r.title}</div>
                      )}
                    </div>

                    <div className="tv-card-sm-foot">
                      <span>{r.source === 'odoo' ? (r.odoo_author || 'Odoo') : (r.creator_name || 'Asesor')}</span>
                      <span className="tv-tnum" style={{ fontWeight: 700, color: ageMin > 240 ? 'var(--tv-amber)' : 'var(--tv-muted)' }}>
                        Hace {waitTxt(ageMin)}
                      </span>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="tv-empty">
              <strong>✓ Todo al día en esta vista</strong>
              <span>No hay solicitudes pendientes en el filtro seleccionado.</span>
            </div>
          )
        )}

        {stageView && (
          pageStage.length ? (
            <ol className="tv-stage-list" style={{ gridTemplateRows: `repeat(${stageRows}, minmax(0, 1fr))` }}>
              {pageStage.map((po, i) => {
                const ageMin = minutesSince(po.stage_since, clock.now);
                return (
                  <li key={po.key} className={`tv-stage-row ${ageMin >= YUCA_MIN ? 'late' : ''}`}>
                    <span className="tv-stage-pos tv-tnum">{pager.page * pageSize + i + 1}</span>
                    <span className="tv-stage-main">
                      <span className="tv-stage-ref">
                        <strong>{po.order_ref}</strong>
                        {po.brand ? <span className={`tv-brand-chip ${po.brand}`}>{brandLabel(po.brand)}</span> : null}
                        {po.urgent ? <span className="tv-pill tone-red">Urgente</span> : null}
                      </span>
                      <span className="tv-stage-agency">{po.agency || 'Sin agencia'}</span>
                    </span>
                    <span className={`tv-rail-age tv-tnum ${ageMin >= YUCA_MIN ? 'bad' : ageMin >= 1440 ? 'warn' : ''}`}>
                      {waitTxt(ageMin)}
                    </span>
                  </li>
                );
              })}
            </ol>
          ) : (
            <div className="tv-empty">
              <strong>{view === 'preparacion' ? '✓ Nada en preparación' : '✓ Nada sin despacho'}</strong>
            </div>
          )
        )}

        {view === 'local' && (
          pageLocals.length ? (
            <div className="tv-cards-3">
              {pageLocals.map((lp) => (
                <article key={lp.id} className="tv-card-sm tone-blue">
                  <div className="tv-card-sm-top">
                    <span className="tv-pill tone-blue">Retiro en oficina</span>
                    <span className="tv-tnum" style={{ color: 'var(--tv-muted)', fontWeight: 700, fontSize: 11.5 }}>#{lp.number}</span>
                  </div>
                  <div className="tv-card-sm-ref">
                    <strong>{lp.client_ref || lp.odoo_name || lp.order_ref}</strong>
                    {lp.brand ? <span className={`tv-brand-chip ${lp.brand}`}>{brandLabel(lp.brand)}</span> : null}
                  </div>
                  <div className="tv-card-sm-body">
                    <div className="tv-diff-sm">
                      <span className="lbl">Retira:</span>
                      <span className="tv-after">{lp.pickup_by_name}</span>
                      {lp.notes ? ` · ${lp.notes}` : ''}
                    </div>
                  </div>
                  <div className="tv-card-sm-foot">
                    <span>Pedido {lp.order_ref}</span>
                    <span className="tv-tnum">Hace {waitTxt(minutesSince(lp.created_at, clock.now))}</span>
                  </div>
                </article>
              ))}
            </div>
          ) : <div className="tv-empty"><strong>✓ Sin retiros locales pendientes</strong></div>
        )}

        {view === 'print' && (
          pagePrints.length ? (
            <div className="tv-cards-3">
              {pagePrints.map((pj) => (
                <article key={pj.odoo_id} className="tv-card-sm tone-purple">
                  <div className="tv-card-sm-top">
                    <span className="tv-pill tone-purple">Impresión</span>
                    <span style={{ color: 'var(--tv-muted)', fontWeight: 700, fontSize: 11.5 }}>{pj.wms_state || pj.stage || ''}</span>
                  </div>
                  <div className="tv-card-sm-ref">
                    <strong>{pj.client_ref || pj.order_name || `#${pj.odoo_id}`}</strong>
                    {pj.brand ? <span className={`tv-brand-chip ${pj.brand}`}>{brandLabel(pj.brand)}</span> : null}
                  </div>
                  <div className="tv-card-sm-body">
                    {(pj.items ?? []).slice(0, 2).map((it, idx) => (
                      <div key={idx} className="tv-diff-sm">
                        <span className="tv-after">{it.product} ×{it.qty}</span>
                        {it.attrs?.length ? (
                          <span style={{ color: 'var(--tv-muted)' }}>
                            {' '}({it.attrs.slice(0, 2).map((a) => `${a.key}: ${a.value}`).join(' · ')})
                          </span>
                        ) : null}
                      </div>
                    ))}
                  </div>
                  <div className="tv-card-sm-foot">
                    <span>{pj.order_name || ''}</span>
                    <span>{pj.dispatch_name || ''}</span>
                  </div>
                </article>
              ))}
            </div>
          ) : <div className="tv-empty"><strong>✓ Sin impresiones pendientes</strong></div>
        )}

        {view === 'ventas' && (
          pageVentas.length ? (
            <div className="tv-cards-3">
              {pageVentas.map((r) => (
                <article key={r.id} className="tv-card-sm tone-teal">
                  <div className="tv-card-sm-top">
                    <span className="tv-pill tone-teal">Para ventas</span>
                    <span className="tv-tnum" style={{ color: 'var(--tv-muted)', fontWeight: 700, fontSize: 11.5 }}>#{r.number}</span>
                  </div>
                  <div className="tv-card-sm-ref">
                    <strong>{r.order_ref || r.title}</strong>
                    {r.brand ? <span className={`tv-brand-chip ${r.brand}`}>{brandLabel(r.brand)}</span> : null}
                  </div>
                  <div className="tv-card-sm-body">
                    <div className="tv-diff-sm">{r.detail || r.title}</div>
                  </div>
                  <div className="tv-card-sm-foot">
                    <span>{r.creator_name || 'Almacén'}</span>
                    <span className="tv-tnum">Hace {waitTxt(minutesSince(r.created_at, clock.now))}</span>
                  </div>
                </article>
              ))}
            </div>
          ) : <div className="tv-empty"><strong>✓ Sin consultas abiertas para ventas</strong></div>
        )}
          </div>

          {/* Slim right sidebar (~16.5%) with pending warehouse dispatches total + live rotating list */}
          <aside className="tv-dispatch-rail" aria-label="Pedidos pendientes de despacho en almacén">
            <div className="tv-rail-hdr">
              <div className="tv-rail-title">Por despachar</div>
              <div className="tv-rail-total tv-tnum">{fmt(pendingDispatch?.total ?? 0)}</div>
              <div className="tv-rail-split tv-tnum">
                <span className="tv-rail-tag blue">Prep {fmt(pendingDispatch?.preparing ?? 0)}</span>
                <span className="tv-rail-tag orange">Desp {fmt(pendingDispatch?.confirmed ?? 0)}</span>
                {pendingDispatch?.office_pickup ? (
                  <span className="tv-rail-tag teal" title="Entrega en oficina listos en espera de retiro (fuera de Por despachar)">
                    Ofic {fmt(pendingDispatch.office_pickup)}
                  </span>
                ) : null}
                {pendingDispatch?.yucas_almacen != null ? (
                  <span className="tv-rail-tag red">+72h {fmt(pendingDispatch.yucas_almacen)}</span>
                ) : null}
              </div>
            </div>

            <div className="tv-rail-list">
              {pageDispatch.length ? (
                pageDispatch.map((po) => {
                  const ageMin = minutesSince(po.stage_since, clock.now);
                  return (
                    <div key={po.key} className={`tv-rail-row ${po.urgent ? 'urg' : ''}`}>
                      <span className={`tv-rail-dot ${po.urgent ? 'red' : po.stage === 'preparing' ? 'blue' : 'orange'}`} />
                      <span className="tv-rail-ref" title={po.agency || undefined}>
                        {po.order_ref}
                      </span>
                      <span className={`tv-rail-age tv-tnum ${ageMin >= YUCA_MIN ? 'bad' : ageMin >= 1440 ? 'warn' : ''}`}>
                        {waitTxt(ageMin)}
                      </span>
                    </div>
                  );
                })
              ) : (
                <div className="tv-rail-empty">✓ Al día</div>
              )}
            </div>

            <div className="tv-rail-foot tv-tnum">
              <span>Almacén · 7 d</span>
              <span>{dispatchPager.page + 1}/{dispatchPager.totalPages}</span>
            </div>
          </aside>
        </div>
      </main>

      {/* Fast broadcast popup when a new Product, Shipping/Agency, or Cancellation alert arrives */}
      {activeAlert ? (
        <div
          className="tv-alert-overlay"
          role="alert"
          aria-live="assertive"
          onClick={() => setAlertQueue((prev) => prev.filter((a) => a.key !== activeAlert.key))}
        >
          <div
            className={`tv-alert-card ${
              activeAlert.kind === 'cancelacion'
                ? 'tone-red'
                : activeAlert.kind === 'cambio_producto'
                  ? 'tone-orange'
                  : 'tone-blue'
            }`}
          >
            <div className="tv-alert-hdr">
              <span
                className={`tv-pill ${
                  activeAlert.kind === 'cancelacion'
                    ? 'tone-red'
                    : activeAlert.kind === 'cambio_producto'
                      ? 'tone-orange'
                      : 'tone-blue'
                }`}
              >
                {activeAlert.kind === 'cancelacion'
                  ? '🛑 PEDIDO CANCELADO — PARAR DESPACHO'
                  : activeAlert.kind === 'cambio_producto'
                    ? '⚠ NUEVO CAMBIO DE PRODUCTO'
                    : '🚚 NUEVO CAMBIO DE DIRECCIÓN / AGENCIA'}
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {alertQueue.length > 1 ? (
                  <span className="tv-alert-more tv-tnum">+{alertQueue.length - 1} en cola</span>
                ) : null}
                <span className="tv-tnum" style={{ color: 'var(--tv-muted)', fontWeight: 800, fontSize: 13 }}>
                  #{activeAlert.req.number}
                </span>
              </div>
            </div>

            <div className="tv-alert-ref">
              <strong>{activeAlert.req.order_ref || activeAlert.req.title}</strong>
              {activeAlert.req.brand ? (
                <span className={`tv-brand-chip ${activeAlert.req.brand}`}>{brandLabel(activeAlert.req.brand)}</span>
              ) : null}
            </div>

            <div className="tv-alert-body">
              {activeAlert.req.source === 'odoo' && activeAlert.opsChanges.length ? (
                activeAlert.opsChanges.slice(0, 2).map((ch, idx) => {
                  if (ch.field === 'lines') {
                    const pdiffs = diffProductLines(ch.before, ch.after);
                    if (pdiffs.length) {
                      return (
                        <div key={`${ch.field}-${idx}`} className="tv-pdiff-list">
                          {pdiffs.slice(0, 4).map((d, di) => (
                            <div key={di} className={`tv-pdiff-item ${d.kind}`}>{d.text}</div>
                          ))}
                        </div>
                      );
                    }
                  }
                  return (
                    <div key={`${ch.field}-${idx}`} className="tv-diff-sm">
                      <span className="lbl">{ch.label}:</span>
                      {ch.before ? <span className="tv-before">{ch.before}</span> : null}
                      {ch.before ? <span className="tv-arrow"> → </span> : null}
                      <span className="tv-after">{ch.after || '—'}</span>
                    </div>
                  );
                })
              ) : (
                <div className="tv-diff-sm">{activeAlert.req.detail || activeAlert.req.title}</div>
              )}
            </div>

            <div className="tv-alert-foot">
              <span>{activeAlert.req.source === 'odoo' ? (activeAlert.req.odoo_author || 'Odoo') : (activeAlert.req.creator_name || 'Asesor')}</span>
              <span>Recién ingresado · Clic para cerrar</span>
            </div>

            <div className="tv-alert-timer">
              <div
                key={activeAlert.key}
                className="tv-alert-timer-bar"
                style={{ animationDuration: `${ALERT_DURATION_MS}ms` }}
              />
            </div>
          </div>
        </div>
      ) : null}

      {/* Compact Footer with auto-pagination */}
      <footer className="tv-footer">
        <div>
          Kenex Service · Pantalla pública de Almacén · {fmt(activeCount)} casos en vista{' '}
          <b>
            {view === 'bodega'
              ? catFilter
                ? WH_CAT_MAP[catFilter].label
                : 'Todo bodega'
              : view === 'local'
                ? 'Retiros'
                : view === 'print'
                  ? 'Impresión'
                  : view === 'preparacion'
                    ? 'En preparación'
                    : view === 'sin_despacho'
                      ? 'Sin despacho'
                      : 'Para ventas'}
          </b>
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
