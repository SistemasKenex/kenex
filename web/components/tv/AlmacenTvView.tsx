'use client';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { fetchTvAlmacen, type TvAlmacenFeed } from '@/lib/data/tv';
import {
  warehouseOpsCategory,
  warehouseOpsChanges,
  WH_CAT_MAP,
  WH_STATUS_LABEL,
  type WarehouseOpsCat,
} from '@/lib/data/warehouse';
import { fmt, minutesSince, waitTxt } from '@/lib/format';
import { brandLabel, toggleFullscreen, useAutoPage, useIdleControls, useTvClock } from './TvShell';

type FocusView = 'all' | 'bodega' | 'local' | 'print' | 'ventas';

const CARDS_PER_PAGE_SPLIT = 6;
const CARDS_PER_PAGE_FULL = 8;

export function AlmacenTvView() {
  const sp = useSearchParams();
  const country = (sp.get('pais') || 'VE').toUpperCase();
  const initialBrand = sp.get('marca') || '';
  const initialLight = sp.get('tema') === 'claro';
  const initialSec = Number(sp.get('segundos')) || 12;
  const initialFocus = (sp.get('vista') as FocusView) || 'all';

  const [brand, setBrand] = useState<string>(initialBrand);
  const [light, setLight] = useState<boolean>(initialLight);
  const [paused, setPaused] = useState<boolean>(false);
  const [focus, setFocus] = useState<FocusView>(['all', 'bodega', 'local', 'print', 'ventas'].includes(initialFocus) ? initialFocus : 'all');
  const [catFilter, setCatFilter] = useState<WarehouseOpsCat | null>(null);
  const [feed, setFeed] = useState<TvAlmacenFeed | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  const clock = useTvClock();
  const idle = useIdleControls(6000);

  useEffect(() => {
    let alive = true;
    const run = async () => {
      try {
        const data = await fetchTvAlmacen(country, brand || null);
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
  }, [country, brand]);

  const classified = useMemo(() => {
    const raw = feed?.requests ?? [];
    return raw
      .map((r) => ({
        r,
        cat: warehouseOpsCategory(r),
        opsChanges: warehouseOpsChanges(r),
      }))
      .filter((x) => x.cat !== 'administrativo')
      .sort((a, b) => {
        const pa = WH_CAT_MAP[a.cat].priority;
        const pb = WH_CAT_MAP[b.cat].priority;
        if (pa !== pb) return pa - pb;
        return Date.parse(b.r.created_at) - Date.parse(a.r.created_at);
      });
  }, [feed]);

  const urgentCount = useMemo(
    () => classified.filter((x) => x.cat === 'cancelacion' || x.cat === 'cambio_producto').length,
    [classified],
  );

  const filteredRequests = useMemo(
    () => (catFilter ? classified.filter((x) => x.cat === catFilter) : classified),
    [classified, catFilter],
  );

  const locals = feed?.local_pickups ?? [];
  const prints = feed?.print_jobs ?? [];
  const ventas = feed?.to_ventas ?? [];
  const counts = feed?.counts;

  const perPage = focus === 'all' ? CARDS_PER_PAGE_SPLIT : CARDS_PER_PAGE_FULL;
  const activeCount =
    focus === 'local'
      ? locals.length
      : focus === 'print'
        ? prints.length
        : focus === 'ventas'
          ? ventas.length
          : filteredRequests.length;

  const pager = useAutoPage(Math.ceil(activeCount / perPage), initialSec, paused);

  const pageRequests = filteredRequests.slice(pager.page * perPage, (pager.page + 1) * perPage);
  const pageLocals = locals.slice(pager.page * perPage, (pager.page + 1) * perPage);
  const pagePrints = prints.slice(pager.page * perPage, (pager.page + 1) * perPage);
  const pageVentas = ventas.slice(pager.page * perPage, (pager.page + 1) * perPage);

  const syncAge = feed?.generated_at ? minutesSince(feed.generated_at, clock.now) : null;

  return (
    <div className={`tv-root ${light ? 'tv-light' : ''}`}>
      {/* Header */}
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
              <span>Modo presentación · Actualización automática cada 20 s</span>
              {err ? <span style={{ color: 'var(--tv-red)', fontWeight: 700 }}>· {err}</span> : null}
            </div>
          </div>
        </div>

        <div className="tv-hdr-right">
          <div className={`tv-controls ${idle ? 'idle' : ''}`}>
            <button
              type="button"
              className={`tv-btn ${brand === '' ? 'on' : ''}`}
              onClick={() => { setBrand(''); pager.reset(); }}
            >
              Todas
            </button>
            <button
              type="button"
              className={`tv-btn ${brand === 'cubitt' ? 'on' : ''}`}
              onClick={() => { setBrand('cubitt'); pager.reset(); }}
            >
              Cubitt
            </button>
            <button
              type="button"
              className={`tv-btn ${brand === 'casio' ? 'on' : ''}`}
              onClick={() => { setBrand('casio'); pager.reset(); }}
            >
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

          <span className={`tv-live-pill ${syncAge != null && syncAge > 3 ? 'warn' : ''}`}>
            <span className="tv-live-dot" />
            {loading && !feed ? 'Cargando…' : syncAge != null && syncAge <= 1 ? 'EN VIVO' : `Hace ${waitTxt(syncAge ?? 0)}`}
          </span>

          <div className="tv-clock">
            <div className="tv-clock-time tv-tnum">{clock.time}</div>
            <div className="tv-clock-date">{clock.date}</div>
          </div>
        </div>
      </header>

      {/* 4 KPI Cards */}
      <section className="tv-kpis tv-kpis-4" aria-label="Indicadores de almacén">
        <button
          type="button"
          className={`tv-kpi tone-orange ${focus === 'all' || focus === 'bodega' ? 'on' : ''}`}
          onClick={() => {
            setFocus(focus === 'all' ? 'bodega' : 'all');
            setCatFilter(null);
            pager.reset();
          }}
        >
          <div className="tv-kpi-top">
            <span className="tv-kpi-label">Acción en bodega</span>
            <span className="tv-kpi-area">{focus === 'bodega' ? 'Solo bodega' : 'Vista TV'}</span>
          </div>
          <div className="tv-kpi-val tv-tnum">{fmt(classified.length)}</div>
          <div className={`tv-kpi-sub ${urgentCount ? 'bad' : ''}`}>
            {urgentCount ? `${fmt(urgentCount)} urgentes (cancelar / producto)` : 'Sin cancelaciones ni cambios de producto'}
          </div>
        </button>

        <button
          type="button"
          className={`tv-kpi tone-blue ${focus === 'local' ? 'on' : ''}`}
          onClick={() => { setFocus(focus === 'local' ? 'all' : 'local'); pager.reset(); }}
        >
          <div className="tv-kpi-top">
            <span className="tv-kpi-label">Entregas locales</span>
            <span className="tv-kpi-area">Retiro</span>
          </div>
          <div className="tv-kpi-val tv-tnum">{fmt(counts?.local_pending ?? 0)}</div>
          <div className={`tv-kpi-sub ${counts?.local_pending_odoo ? 'warn' : ''}`}>
            {counts?.local_pending_odoo ? `${fmt(counts.local_pending_odoo)} por cargar en Odoo` : 'Retiros pendientes en oficina'}
          </div>
        </button>

        <button
          type="button"
          className={`tv-kpi tone-purple ${focus === 'print' ? 'on' : ''}`}
          onClick={() => { setFocus(focus === 'print' ? 'all' : 'print'); pager.reset(); }}
        >
          <div className="tv-kpi-top">
            <span className="tv-kpi-label">Impresión</span>
            <span className="tv-kpi-area">Sublimación</span>
          </div>
          <div className="tv-kpi-val tv-tnum">{fmt(counts?.print_pending ?? 0)}</div>
          <div className="tv-kpi-sub">Pedidos con personalización pendiente</div>
        </button>

        <button
          type="button"
          className={`tv-kpi tone-teal ${focus === 'ventas' ? 'on' : ''}`}
          onClick={() => { setFocus(focus === 'ventas' ? 'all' : 'ventas'); pager.reset(); }}
        >
          <div className="tv-kpi-top">
            <span className="tv-kpi-label">Para ventas</span>
            <span className="tv-kpi-area">Consultas</span>
          </div>
          <div className="tv-kpi-val tv-tnum">{fmt((counts?.to_ventas_pending ?? 0) + (counts?.to_ventas_verified ?? 0))}</div>
          <div className="tv-kpi-sub">
            {counts?.to_almacen_executed_today ? `${fmt(counts.to_almacen_executed_today)} solicitudes listas hoy` : 'Consultas enviadas a asesores'}
          </div>
        </button>
      </section>

      {/* Main Content */}
      <main className="tv-main">
        {focus === 'all' ? (
          <div className="tv-almacen-split">
            {/* Left: Main warehouse requests */}
            <section className="tv-panel">
              <div className="tv-panel-hdr">
                <div className="tv-panel-title">
                  <span>Cambios y solicitudes de despacho</span>
                  <span className="tv-count-badge tv-tnum">{fmt(filteredRequests.length)}</span>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {(['cancelacion', 'cambio_producto', 'cambio_envio', 'embalaje_urgente', 'asesor'] as WarehouseOpsCat[]).map((k) => {
                    const n = classified.filter((x) => x.cat === k).length;
                    if (!n) return null;
                    const m = WH_CAT_MAP[k];
                    return (
                      <button
                        key={k}
                        type="button"
                        onClick={() => { setCatFilter(catFilter === k ? null : k); pager.reset(); }}
                        className={`tv-pill tone-${m.tone}`}
                        style={{ cursor: 'pointer', opacity: catFilter && catFilter !== k ? 0.45 : 1 }}
                      >
                        {m.short} · {fmt(n)}
                      </button>
                    );
                  })}
                </div>
              </div>

              {pageRequests.length ? (
                <div className="tv-cards-grid">
                  {pageRequests.map(({ r, cat, opsChanges }) => {
                    const m = WH_CAT_MAP[cat];
                    const ageMin = minutesSince(r.created_at, clock.now);
                    return (
                      <article key={r.id} className={`tv-req-card tone-${m.tone}`}>
                        <div className="tv-req-top">
                          <span className={`tv-pill tone-${m.tone}`}>{m.label}</span>
                          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                            <span className={`tv-pill ${r.status === 'verified' ? 'tone-blue' : 'tone-amber'}`}>
                              {WH_STATUS_LABEL[r.status]}
                            </span>
                            <span className="tv-tnum" style={{ color: 'var(--tv-muted)', fontWeight: 700, fontSize: '0.85em' }}>
                              #{r.number}
                            </span>
                          </div>
                        </div>

                        <div className="tv-req-order">
                          <span className="tv-order-ref">{r.order_ref || r.title}</span>
                          {r.brand ? <span className={`tv-brand-chip ${r.brand}`}>{brandLabel(r.brand)}</span> : null}
                        </div>

                        {r.source === 'odoo' && opsChanges.length ? (
                          <div className="tv-diff-list">
                            {opsChanges.slice(0, 2).map((ch, idx) => (
                              <div key={`${ch.field}-${idx}`} className="tv-diff-row">
                                <span className="tv-diff-lbl">{ch.label}:</span>
                                {ch.before ? <span className="tv-before">{ch.before}</span> : null}
                                {ch.before ? <span className="tv-arrow">→</span> : null}
                                <span className="tv-after">{ch.after || '—'}</span>
                              </div>
                            ))}
                            {opsChanges.length > 2 ? (
                              <span style={{ fontSize: 12, color: 'var(--tv-muted)' }}>+{opsChanges.length - 2} cambios más</span>
                            ) : null}
                          </div>
                        ) : (
                          <p className="tv-req-detail">{r.detail || r.title}</p>
                        )}

                        <div className="tv-req-foot">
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
                  <strong>✓ Todo al día en bodega</strong>
                  <span>No hay solicitudes operativas pendientes en este momento.</span>
                </div>
              )}
            </section>

            {/* Right sidebar: Local pickups + Print jobs */}
            <aside className="tv-side-stack">
              <section className="tv-panel" style={{ flex: locals.length ? 1.1 : 0.7 }}>
                <div className="tv-panel-hdr">
                  <div className="tv-panel-title">
                    <span>Entregas locales</span>
                    <span className="tv-count-badge tv-tnum">{fmt(locals.length)}</span>
                  </div>
                </div>
                {locals.length ? (
                  <div className="tv-side-list">
                    {locals.slice(0, 4).map((lp) => (
                      <div key={lp.id} className="tv-mini-item">
                        <div className="tv-mini-top">
                          <span>{lp.client_ref || lp.odoo_name || lp.order_ref}</span>
                          {lp.brand ? <span className={`tv-brand-chip ${lp.brand}`}>{brandLabel(lp.brand)}</span> : null}
                        </div>
                        <div className="tv-mini-sub">
                          Retira: <b>{lp.pickup_by_name}</b> · Hace {waitTxt(minutesSince(lp.created_at, clock.now))}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="tv-empty" style={{ padding: 10 }}>
                    <span style={{ color: 'var(--tv-green)', fontWeight: 700 }}>Sin retiros pendientes</span>
                  </div>
                )}
              </section>

              <section className="tv-panel" style={{ flex: 1.3 }}>
                <div className="tv-panel-hdr">
                  <div className="tv-panel-title">
                    <span>Impresión pendiente</span>
                    <span className="tv-count-badge tv-tnum">{fmt(prints.length)}</span>
                  </div>
                </div>
                {prints.length ? (
                  <div className="tv-side-list">
                    {prints.slice(0, 5).map((pj) => {
                      const firstItem = pj.items?.[0];
                      const summary = firstItem
                        ? `${firstItem.product}${firstItem.qty > 1 ? ` ×${firstItem.qty}` : ''}${pj.items.length > 1 ? ` (+${pj.items.length - 1})` : ''}`
                        : (pj.note || 'Personalización');
                      return (
                        <div key={pj.odoo_id} className="tv-mini-item purple">
                          <div className="tv-mini-top">
                            <span>{pj.client_ref || pj.order_name || `#${pj.odoo_id}`}</span>
                            {pj.brand ? <span className={`tv-brand-chip ${pj.brand}`}>{brandLabel(pj.brand)}</span> : null}
                          </div>
                          <div className="tv-mini-sub">{summary}</div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="tv-empty" style={{ padding: 10 }}>
                    <span style={{ color: 'var(--tv-green)', fontWeight: 700 }}>Sin impresiones pendientes</span>
                  </div>
                )}
              </section>
            </aside>
          </div>
        ) : (
          /* Single-focus full screen panel when user clicks a KPI card or sets ?vista=... */
          <section className="tv-panel" style={{ flex: 1 }}>
            <div className="tv-panel-hdr">
              <div className="tv-panel-title">
                <span>
                  {focus === 'bodega'
                    ? 'Solicitudes de bodega'
                    : focus === 'local'
                      ? 'Entregas locales pendientes'
                      : focus === 'print'
                        ? 'Impresión / Personalización pendiente'
                        : 'Consultas de almacén para ventas'}
                </span>
                <span className="tv-count-badge tv-tnum">{fmt(activeCount)}</span>
              </div>
              <button type="button" className="tv-btn" onClick={() => { setFocus('all'); pager.reset(); }}>
                ← Volver a vista general
              </button>
            </div>

            {focus === 'bodega' && (
              pageRequests.length ? (
                <div className="tv-cards-grid">
                  {pageRequests.map(({ r, cat, opsChanges }) => {
                    const m = WH_CAT_MAP[cat];
                    return (
                      <article key={r.id} className={`tv-req-card tone-${m.tone}`}>
                        <div className="tv-req-top">
                          <span className={`tv-pill tone-${m.tone}`}>{m.label}</span>
                          <span className="tv-tnum" style={{ color: 'var(--tv-muted)', fontWeight: 700 }}>#{r.number}</span>
                        </div>
                        <div className="tv-req-order">
                          <span className="tv-order-ref">{r.order_ref || r.title}</span>
                          {r.brand ? <span className={`tv-brand-chip ${r.brand}`}>{brandLabel(r.brand)}</span> : null}
                        </div>
                        {r.source === 'odoo' && opsChanges.length ? (
                          <div className="tv-diff-list">
                            {opsChanges.slice(0, 2).map((ch, idx) => (
                              <div key={`${ch.field}-${idx}`} className="tv-diff-row">
                                <span className="tv-diff-lbl">{ch.label}:</span>
                                {ch.before ? <span className="tv-before">{ch.before}</span> : null}
                                {ch.before ? <span className="tv-arrow">→</span> : null}
                                <span className="tv-after">{ch.after || '—'}</span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <p className="tv-req-detail">{r.detail || r.title}</p>
                        )}
                        <div className="tv-req-foot">
                          <span>{r.source === 'odoo' ? (r.odoo_author || 'Odoo') : (r.creator_name || 'Asesor')}</span>
                          <span className="tv-tnum">Hace {waitTxt(minutesSince(r.created_at, clock.now))}</span>
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : <div className="tv-empty"><strong>✓ Sin solicitudes pendientes</strong></div>
            )}

            {focus === 'local' && (
              pageLocals.length ? (
                <div className="tv-cards-grid">
                  {pageLocals.map((lp) => (
                    <article key={lp.id} className="tv-req-card tone-blue">
                      <div className="tv-req-top">
                        <span className="tv-pill tone-blue">Retiro en oficina</span>
                        <span className="tv-tnum" style={{ color: 'var(--tv-muted)', fontWeight: 700 }}>#{lp.number}</span>
                      </div>
                      <div className="tv-req-order">
                        <span className="tv-order-ref">{lp.client_ref || lp.odoo_name || lp.order_ref}</span>
                        {lp.brand ? <span className={`tv-brand-chip ${lp.brand}`}>{brandLabel(lp.brand)}</span> : null}
                      </div>
                      <p className="tv-req-detail">Retira: <b>{lp.pickup_by_name}</b>{lp.notes ? ` · ${lp.notes}` : ''}</p>
                      <div className="tv-req-foot">
                        <span>Pedido {lp.order_ref}</span>
                        <span className="tv-tnum">Hace {waitTxt(minutesSince(lp.created_at, clock.now))}</span>
                      </div>
                    </article>
                  ))}
                </div>
              ) : <div className="tv-empty"><strong>✓ Sin entregas locales pendientes</strong></div>
            )}

            {focus === 'print' && (
              pagePrints.length ? (
                <div className="tv-cards-grid">
                  {pagePrints.map((pj) => (
                    <article key={pj.odoo_id} className="tv-req-card tone-purple">
                      <div className="tv-req-top">
                        <span className="tv-pill tone-purple">Impresión</span>
                        <span style={{ color: 'var(--tv-muted)', fontWeight: 700 }}>{pj.wms_state || pj.stage || ''}</span>
                      </div>
                      <div className="tv-req-order">
                        <span className="tv-order-ref">{pj.client_ref || pj.order_name || `#${pj.odoo_id}`}</span>
                        {pj.brand ? <span className={`tv-brand-chip ${pj.brand}`}>{brandLabel(pj.brand)}</span> : null}
                      </div>
                      <div className="tv-diff-list">
                        {(pj.items ?? []).slice(0, 2).map((it, idx) => (
                          <div key={idx} className="tv-diff-row">
                            <span className="tv-after">{it.product} ×{it.qty}</span>
                            {it.attrs?.length ? (
                              <span style={{ color: 'var(--tv-muted)' }}>
                                ({it.attrs.slice(0, 2).map((a) => `${a.key}: ${a.value}`).join(' · ')})
                              </span>
                            ) : null}
                          </div>
                        ))}
                      </div>
                      <div className="tv-req-foot">
                        <span>{pj.order_name || ''}</span>
                        <span>{pj.dispatch_name || ''}</span>
                      </div>
                    </article>
                  ))}
                </div>
              ) : <div className="tv-empty"><strong>✓ Sin trabajos de impresión pendientes</strong></div>
            )}

            {focus === 'ventas' && (
              pageVentas.length ? (
                <div className="tv-cards-grid">
                  {pageVentas.map((r) => (
                    <article key={r.id} className="tv-req-card tone-teal">
                      <div className="tv-req-top">
                        <span className="tv-pill tone-teal">Para ventas</span>
                        <span className="tv-tnum" style={{ color: 'var(--tv-muted)', fontWeight: 700 }}>#{r.number}</span>
                      </div>
                      <div className="tv-req-order">
                        <span className="tv-order-ref">{r.order_ref || r.title}</span>
                        {r.brand ? <span className={`tv-brand-chip ${r.brand}`}>{brandLabel(r.brand)}</span> : null}
                      </div>
                      <p className="tv-req-detail">{r.detail || r.title}</p>
                      <div className="tv-req-foot">
                        <span>{r.creator_name || 'Almacén'}</span>
                        <span className="tv-tnum">Hace {waitTxt(minutesSince(r.created_at, clock.now))}</span>
                      </div>
                    </article>
                  ))}
                </div>
              ) : <div className="tv-empty"><strong>✓ Sin consultas abiertas para ventas</strong></div>
            )}
          </section>
        )}
      </main>

      {/* Footer with auto-pagination progress */}
      <footer className="tv-footer">
        <div>Kenex Service · Pantalla pública de almacén (solo lectura · sin datos personales sensibles)</div>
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
