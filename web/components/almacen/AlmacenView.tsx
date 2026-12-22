'use client';
// Solicitudes de almacén (0506 / 0517 / 0521 / 0534 / 0535, Gabriel 10-dic-2026):
// Modo operativo pensado para personas en movimiento en bodega (celular, tablet o estación de empaque):
//   · 4 tarjetas KPI grandes arriba (Bodega · Entregas locales · Impresión · Para ventas)
//   · Tarjetas de color por tipología inherente al despacho (Cancelación, Productos, Envío/Dir., Urgente/Embalaje, Asesores)
//   · Ruido administrativo (monto solo / guías / salidas normales) separado por defecto para no tapar urgencias
//   · Botones grandes de 1 toque (Verificada / Listo) directos en cada tarjeta + panel de detalle completo.
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { Icon } from '../Icon';
import { BrandTag, Empty, ErrorState, Loading, useToast } from '../ui';
import { useSession } from '@/lib/session';
import { PrintJobsPanel } from './PrintJobs';
import { LocalPickupsPanel } from './LocalPickupsPanel';
import { fetchPrintJobsCount } from '@/lib/data/print_jobs';
import { fetchLocalPickupCounts } from '@/lib/data/local_pickups';
import { useAsync, useDebounced } from '@/lib/hooks';
import { useNames } from '@/lib/data/profiles';
import { dateTime, errMsg, fmt, shortTime } from '@/lib/format';
import {
  commentWarehouse,
  fetchWarehouseCounts,
  fetchWarehouseEvents,
  fetchWarehouseRequests,
  setWarehouseStatus,
  warehouseOpsCategory,
  warehouseOpsChanges,
  WH_ALL_SCOPE,
  WH_CAT_MAP,
  WH_KIND_LABEL,
  WH_OPS_CATS,
  WH_STATUS_LABEL,
  WH_STATUS_PILL,
  WH_VENTAS_SCOPE,
  type WarehouseFilters,
  type WarehouseOpsCat,
  type WarehouseRequest,
  type WarehouseStatus,
} from '@/lib/data/warehouse';

const STATUS_TABS: { key: WarehouseFilters['status']; label: string }[] = [
  { key: 'open', label: 'Por hacer' },
  { key: 'executed', label: 'Listas' },
  { key: 'rejected', label: 'Rechazadas' },
  { key: 'all', label: 'Todas' },
];

/** Cards drawn at a time: hundreds of open requests at once freeze a phone in the warehouse. */
const CARDS_STEP = 90;

export function AlmacenView() {
  const s = useSession();
  const toast = useToast();
  const params = useSearchParams();
  const urlTab = params.get('tab');
  // ?cat=cambio_envio: Pedidos links to the open changes of address or agency (PEN-15835)
  const urlCat = params.get('cat');
  const [status, setStatus] = useState<WarehouseFilters['status']>('open');
  const [dir, setDir] = useState<'to_almacen' | 'to_ventas'>('to_almacen');
  const [tab, setTab] = useState<'requests' | 'local' | 'print'>(urlTab === 'local' ? 'local' : urlTab === 'print' ? 'print' : 'requests');
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sync tab with ?tab= link
    if (urlTab === 'local') setTab('local');
    else if (urlTab === 'print') setTab('print');
  }, [urlTab]);

  const [cat, setCat] = useState<WarehouseOpsCat | null>(urlCat && urlCat in WH_CAT_MAP ? (urlCat as WarehouseOpsCat) : null);
  const [limit, setLimit] = useState(CARDS_STEP);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [q, setQ] = useState('');
  const dq = useDebounced(q, 250);
  const [openId, setOpenId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const brand = s.brand !== 'all' ? s.brand : null;

  const list = useAsync(
    () => fetchWarehouseRequests(s.country, { status, source: 'all', direction: dir, brand, q: dq }),
    [s.country, status, dir, brand, dq],
    [],
    s.status === 'ready',
  );
  const countsAlmacen = useAsync(() => fetchWarehouseCounts(s.country, 'to_almacen'), [s.country], {}, s.status === 'ready');
  const countsVentas = useAsync(() => fetchWarehouseCounts(s.country, 'to_ventas'), [s.country], {}, s.status === 'ready');
  const printCount = useAsync(() => fetchPrintJobsCount(s.country), [s.country], 0, s.status === 'ready');
  const localCounts = useAsync(
    () => fetchLocalPickupCounts(s.country),
    [s.country],
    { pending: 0, pending_odoo: 0, done: 0, cancelled: 0, total: 0 },
    s.status === 'ready',
  );

  const openOf = (c: Record<string, number>) => (c.pending ?? 0) + (c.verified ?? 0);

  // Refresco automático cada 30 s
  useEffect(() => {
    const t = setInterval(() => {
      if (document.hidden) return;
      list.reload();
      countsAlmacen.reload();
      countsVentas.reload();
      localCounts.reload();
      printCount.reload();
    }, 30_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stable reload handles
  }, []);

  const names = useNames((list.data ?? []).map((r) => r.created_by), s.country);

  const classified = useMemo(
    () =>
      (list.data ?? []).map((r) => ({
        r,
        cat: warehouseOpsCategory(r),
        opsChanges: warehouseOpsChanges(r),
      })),
    [list.data],
  );

  const opsCount = useMemo(() => classified.filter((x) => x.cat !== 'administrativo').length, [classified]);
  const urgentCount = useMemo(() => classified.filter((x) => x.cat === 'cancelacion' || x.cat === 'cambio_producto').length, [classified]);

  const catCounts = useMemo(() => {
    const m = new Map<WarehouseOpsCat, number>();
    for (const x of classified) m.set(x.cat, (m.get(x.cat) ?? 0) + 1);
    return m;
  }, [classified]);

  const rows = useMemo(() => {
    const base =
      dir === 'to_ventas'
        ? classified
        : cat
          ? classified.filter((x) => x.cat === cat)
          : status === 'open'
            ? classified.filter((x) => x.cat !== 'administrativo')
            : classified;
    // Prioriza cancelaciones y cambios de producto cuando están abiertas; dentro de cada grupo, más reciente primero
    return [...base].sort((a, b) => {
      if (status === 'open' && dir === 'to_almacen') {
        const pa = WH_CAT_MAP[a.cat].priority;
        const pb = WH_CAT_MAP[b.cat].priority;
        if (pa !== pb) return pa - pb;
      }
      return Date.parse(b.r.created_at) - Date.parse(a.r.created_at);
    });
  }, [classified, dir, cat, status]);

  const open = (list.data ?? []).find((r) => r.id === openId) ?? null;
  const activeCounts = dir === 'to_almacen' ? (countsAlmacen.data ?? {}) : (countsVentas.data ?? {});
  const countForStatus = (k: WarehouseFilters['status']) =>
    k === 'open' ? openOf(activeCounts) : k === 'all' ? Object.values(activeCounts).reduce((a, b) => a + b, 0) : (activeCounts[k] ?? 0);

  const reloadAll = () => {
    list.reload();
    countsAlmacen.reload();
    countsVentas.reload();
    localCounts.reload();
    printCount.reload();
  };

  const quickMove = async (r: WarehouseRequest, to: WarehouseStatus) => {
    setBusyId(r.id);
    try {
      await setWarehouseStatus(r.id, to);
      toast(`#${r.number} (${r.order_ref ?? 'Solicitud'}): ${WH_STATUS_LABEL[to]}`);
      reloadAll();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusyId(null);
    }
  };

  const canEditFor = (r: WarehouseRequest) => s.can('almacen', 'edit') || (r.direction === 'to_ventas' && s.can('conversaciones', 'edit'));
  const lc = localCounts.data ?? { pending: 0, pending_odoo: 0, done: 0, cancelled: 0, total: 0 };

  const header = (
    <>
      <div className="ph-title" style={{ marginBottom: 12 }}>
        <div>
          <h2>Solicitudes de almacén</h2>
          <p className="wh-lead">Cambios de despacho, retiros en oficina e impresiones en vista rápida para bodega.</p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <a className="btn sm" href={`/tv/almacen?pais=${s.country}${brand ? `&marca=${brand}` : ''}`} target="_blank" rel="noopener noreferrer" title="Abrir pantalla pública modo presentación para TV">
            <Icon name="eye" size="sm" />
            Modo TV
          </a>
          {s.can('analitica_almacen', 'view') ? (
            <Link className="btn sm" href="/analitica-almacen">
              <Icon name="chart" size="sm" />
              Analítica
            </Link>
          ) : null}
          <button className="iconbtn" onClick={reloadAll} aria-label="Actualizar">
            <Icon name="refresh" size="sm" />
          </button>
        </div>
      </div>

      {/* 4 tarjetas grandes coloridas: navegación principal de 1 toque */}
      <div className="wh-nav" role="tablist" aria-label="Secciones de almacén">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'requests' && dir === 'to_almacen'}
          className={`wh-nav-card tone-orange ${tab === 'requests' && dir === 'to_almacen' ? 'on' : ''}`}
          onClick={() => {
            setDir('to_almacen');
            setTab('requests');
            setCat(null);
          }}
        >
          <span className="wh-nav-top">
            <Icon name="list" size="sm" />
            <span>Bodega</span>
          </span>
          <strong className="tnum">{fmt(status === 'open' && dir === 'to_almacen' && !dq ? opsCount : openOf(countsAlmacen.data ?? {}))}</strong>
          <span className="wh-nav-sub">
            {status === 'open' && dir === 'to_almacen' && urgentCount ? `${fmt(urgentCount)} cancelar / producto` : 'Cambios de despacho'}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={tab === 'local'}
          className={`wh-nav-card tone-blue ${tab === 'local' ? 'on' : ''}`}
          onClick={() => setTab('local')}
        >
          <span className="wh-nav-top">
            <Icon name="pin" size="sm" />
            <span>Entregas locales</span>
          </span>
          <strong className="tnum">{fmt(lc.pending)}</strong>
          <span className="wh-nav-sub">{lc.pending_odoo ? `${fmt(lc.pending_odoo)} falta cargar en Odoo` : 'Retiro en oficina'}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={tab === 'print'}
          className={`wh-nav-card tone-purple ${tab === 'print' ? 'on' : ''}`}
          onClick={() => setTab('print')}
        >
          <span className="wh-nav-top">
            <Icon name="edit" size="sm" />
            <span>Impresión</span>
          </span>
          <strong className="tnum">{fmt(printCount.data ?? 0)}</strong>
          <span className="wh-nav-sub">Personalización pendiente</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={tab === 'requests' && dir === 'to_ventas'}
          className={`wh-nav-card tone-teal ${tab === 'requests' && dir === 'to_ventas' ? 'on' : ''}`}
          onClick={() => {
            setDir('to_ventas');
            setTab('requests');
            setCat(null);
          }}
        >
          <span className="wh-nav-top">
            <Icon name="send" size="sm" />
            <span>Para ventas</span>
          </span>
          <strong className="tnum">{fmt(openOf(countsVentas.data ?? {}))}</strong>
          <span className="wh-nav-sub">Consultas a asesores</span>
        </button>
      </div>
    </>
  );

  if (tab === 'local') {
    return (
      <div className="page wh">
        {header}
        <LocalPickupsPanel country={s.country} onChanged={() => localCounts.reload()} />
      </div>
    );
  }
  if (tab === 'print') {
    return (
      <div className="page wh">
        {header}
        <PrintJobsPanel country={s.country} onChanged={printCount.reload} />
      </div>
    );
  }

  return (
    <div className="page wh">
      {header}

      {/* 1 sola fila limpia de estado + buscador */}
      <div className="wh-bar">
        <div className="seg" role="group" aria-label="Estado">
          {STATUS_TABS.map((t) => (
            <button key={t.key} aria-pressed={status === t.key} onClick={() => setStatus(t.key)}>
              {t.label} <span className="tnum faint">{fmt(countForStatus(t.key))}</span>
            </button>
          ))}
        </div>
        <label className="lp-search wh-search">
          <Icon name="search" size="sm" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar pedido, cliente o n.º…" aria-label="Buscar solicitud" />
          {q ? (
            <button type="button" className="iconbtn" onClick={() => setQ('')} aria-label="Limpiar búsqueda">
              <Icon name="x" size="xs" />
            </button>
          ) : null}
        </label>
      </div>

      {/* Chips coloridos por tipología inherente al despacho + leyenda explicativa (Muestra / No muestra) + popover de alcance */}
      {dir === 'to_almacen' ? (
        <>
          <div className="wh-cats-row">
            <div className="wh-cats" role="group" aria-label="Tipología de cambio">
              <button
                type="button"
                className={`wh-chip tone-neutral ${cat === null ? 'on' : ''}`}
                title={`Muestra: ${WH_ALL_SCOPE.shows} | No muestra: ${WH_ALL_SCOPE.excludes}`}
                onClick={() => setCat(null)}
              >
                Acción en bodega <span className="tnum">{fmt(opsCount)}</span>
              </button>
              {WH_OPS_CATS.filter((c) => c.key !== 'administrativo').map((c) => {
                const n = catCounts.get(c.key) ?? 0;
                if (!n && cat !== c.key) return null;
                return (
                  <button
                    key={c.key}
                    type="button"
                    className={`wh-chip tone-${c.tone} ${cat === c.key ? 'on' : ''}`}
                    title={`Muestra: ${c.shows} | No muestra: ${c.excludes}`}
                    onClick={() => setCat(cat === c.key ? null : c.key)}
                  >
                    <span className="wh-dot" />
                    {c.short} <span className="tnum">{fmt(n)}</span>
                  </button>
                );
              })}
            </div>
            <div className="wh-scope-wrap">
              <button
                type="button"
                className={`wh-scope-btn ${scopeOpen ? 'on' : ''}`}
                aria-expanded={scopeOpen}
                onClick={() => setScopeOpen((v) => !v)}
                title="Ver qué muestra y qué no muestra cada filtro"
              >
                <Icon name="info" size="xs" />
                <span>Qué filtra cada vista</span>
              </button>
              {scopeOpen ? (
                <div className="wh-scope-pop" role="dialog" aria-label="Alcance de los filtros de almacén">
                  <div className="wh-scope-pop-h">
                    <strong>Qué muestra y qué NO muestra cada filtro</strong>
                    <button type="button" className="iconbtn sm" onClick={() => setScopeOpen(false)} aria-label="Cerrar">
                      <Icon name="x" size="xs" />
                    </button>
                  </div>
                  <div className="wh-scope-list">
                    <div className="wh-scope-item">
                      <span className="wh-scope-name">{WH_ALL_SCOPE.label}</span>
                      <p><b>Muestra:</b> {WH_ALL_SCOPE.shows}</p>
                      <p className="exc"><b>No muestra:</b> {WH_ALL_SCOPE.excludes}</p>
                    </div>
                    {WH_OPS_CATS.filter((c) => c.key !== 'administrativo').map((c) => (
                      <div key={c.key} className={`wh-scope-item tone-${c.tone}`}>
                        <span className="wh-scope-name"><span className="wh-dot" />{c.short}</span>
                        <p><b>Muestra:</b> {c.shows}</p>
                        <p className="exc"><b>No muestra:</b> {c.excludes}</p>
                      </div>
                    ))}
                    <div className="wh-scope-item tone-teal">
                      <span className="wh-scope-name"><span className="wh-dot" />{WH_VENTAS_SCOPE.label}</span>
                      <p><b>Muestra:</b> {WH_VENTAS_SCOPE.shows}</p>
                      <p className="exc"><b>No muestra:</b> {WH_VENTAS_SCOPE.excludes}</p>
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
          <div className={`wh-legend tone-${cat ? WH_CAT_MAP[cat].tone : 'neutral'}`} role="note">
            <Icon name="info" size="xs" />
            <div className="wh-legend-lines">
              <div>
                <b>{cat ? WH_CAT_MAP[cat].short : WH_ALL_SCOPE.label} · Muestra:</b>{' '}
                {cat ? WH_CAT_MAP[cat].shows : WH_ALL_SCOPE.shows}
              </div>
              <div className="wh-legend-exc">
                <b>No muestra:</b> {cat ? WH_CAT_MAP[cat].excludes : WH_ALL_SCOPE.excludes}
              </div>
            </div>
          </div>
        </>
      ) : (
        <div className="wh-legend tone-teal" role="note">
          <Icon name="info" size="xs" />
          <div className="wh-legend-lines">
            <div><b>{WH_VENTAS_SCOPE.label} · Muestra:</b> {WH_VENTAS_SCOPE.shows}</div>
            <div className="wh-legend-exc"><b>No muestra:</b> {WH_VENTAS_SCOPE.excludes}</div>
          </div>
        </div>
      )}

      {list.error ? <ErrorState error={`No se pudieron cargar las solicitudes: ${list.error}`} onRetry={reloadAll} /> : null}
      {list.loading && !list.data?.length ? <Loading /> : null}
      {!list.loading && !list.error && !rows.length ? (
        <Empty icon="done" title="Todo al día en esta vista">
          No hay solicitudes pendientes en este filtro.
        </Empty>
      ) : null}

      {/* Tarjetas operativas de 1 toque */}
      {rows.length ? (
        <div className="wh-grid">
          {rows.slice(0, limit).map(({ r, cat: cKey, opsChanges }) => {
            const meta = WH_CAT_MAP[cKey];
            const editable = canEditFor(r);
            const busy = busyId === r.id;
            return (
              <article
                key={r.id}
                className={`card wh-card tone-${meta.tone} ${openId === r.id ? 'on' : ''}`}
                onClick={() => setOpenId(r.id)}
              >
                <div className="wh-card-h">
                  <span className={`wh-badge tone-${meta.tone}`}>{meta.label}</span>
                  <span className={`pill ${WH_STATUS_PILL[r.status]}`}>{WH_STATUS_LABEL[r.status]}</span>
                  <span className="wh-meta tnum" title={dateTime(r.created_at)}>
                    #{r.number} · {shortTime(r.created_at)}
                  </span>
                </div>

                <div className="wh-card-order">
                  <strong className="wh-order-ref">{r.order_ref ?? r.title}</strong>
                  <BrandTag brand={r.brand} />
                  <span className="wh-origin">
                    <Icon name={r.source === 'odoo' ? 'db' : 'user'} size="xs" />
                    {r.source === 'odoo' ? (r.odoo_author ?? 'Odoo') : (names(r.created_by) ?? 'Asesor')}
                  </span>
                </div>

                {r.source === 'odoo' && opsChanges.length ? (
                  <div className="wh-diffs">
                    {opsChanges.slice(0, 3).map((ch) => (
                      <div key={ch.field} className="wh-diff">
                        <span className="wh-diff-lbl">{ch.label}</span>
                        <div className="wh-diff-vals">
                          {ch.before ? <span className="wh-before">{ch.before}</span> : null}
                          {ch.before ? <Icon name="arrow" size="xs" className="wh-arr" /> : null}
                          <span className="wh-after">{ch.after || '—'}</span>
                        </div>
                      </div>
                    ))}
                    {opsChanges.length > 3 ? <div className="faint" style={{ fontSize: 11.5 }}>+{opsChanges.length - 3} cambios más en el detalle</div> : null}
                  </div>
                ) : (
                  <p className="wh-detail">
                    {r.detail || r.notes?.[r.notes.length - 1]?.text || r.title}
                  </p>
                )}

                <div className="wh-card-f" onClick={(e) => e.stopPropagation()}>
                  {editable && r.status === 'pending' ? (
                    <button type="button" className="btn sm wh-act-verify" disabled={busy} onClick={() => quickMove(r, 'verified')}>
                      <Icon name="eye" size="xs" />
                      Verificada
                    </button>
                  ) : null}
                  {editable && r.status !== 'executed' && r.status !== 'rejected' ? (
                    <button type="button" className="btn sm wh-act-done" disabled={busy} onClick={() => quickMove(r, 'executed')}>
                      <Icon name="check" size="xs" />
                      {busy ? 'Guardando…' : 'Listo'}
                    </button>
                  ) : null}
                  <button type="button" className="btn sm ghost" style={{ marginLeft: 'auto' }} onClick={() => setOpenId(r.id)}>
                    Detalle
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      ) : null}
      {rows.length > limit ? (
        <div className="row" style={{ justifyContent: 'center', marginTop: 14 }}>
          <button type="button" className="btn" onClick={() => setLimit((n) => n + CARDS_STEP)}>
            Ver más <span className="tnum faint">{fmt(rows.length - limit)} por mostrar</span>
          </button>
        </div>
      ) : null}

      {open ? (
        <RequestDrawer
          r={open}
          creator={names(open.created_by)}
          onClose={() => setOpenId(null)}
          onChanged={reloadAll}
        />
      ) : null}
    </div>
  );
}

export function RequestDrawer({ r, creator, onClose, onChanged }: { r: WarehouseRequest; creator?: string | null; onClose: () => void; onChanged: () => void }) {
  const s = useSession();
  const toast = useToast();
  const ev = useAsync(() => fetchWarehouseEvents(r.id), [r.id, r.updated_at], []);
  const evNames = useNames((ev.data ?? []).map((e) => e.author_id), s.country);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const canEdit = s.can('almacen', 'edit') || (r.direction === 'to_ventas' && s.can('conversaciones', 'edit'));
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const move = async (to: WarehouseStatus) => {
    if (to === 'rejected' && comment.trim().length < 3) return toast('Escribe en el comentario por qué se rechaza.', 'err');
    setBusy(true);
    try {
      await setWarehouseStatus(r.id, to, comment.trim());
      setComment('');
      toast(`Solicitud #${r.number}: ${WH_STATUS_LABEL[to].toLowerCase()}`);
      onChanged();
      ev.reload();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };
  const send = async () => {
    if (!comment.trim()) return;
    setBusy(true);
    try {
      await commentWarehouse(r.id, comment.trim());
      setComment('');
      onChanged();
      ev.reload();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };
  const shown = useMemo(() => r.changes ?? [], [r.changes]);
  const meta = WH_CAT_MAP[warehouseOpsCategory(r)];

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="drawer oq-drawer" role="dialog" aria-modal="true" aria-label={`Solicitud ${r.number}`}>
        <div className="dh">
          <Icon name="list" />
          <h3>
            #{r.number} <span className={`wh-badge tone-${meta.tone}`}>{meta.short}</span> <span className={`pill ${WH_STATUS_PILL[r.status]}`}>{WH_STATUS_LABEL[r.status]}</span>
          </h3>
          {r.order_ref ? (
            <Link className="btn xs" href={`/pedidos?q=${encodeURIComponent(r.order_ref)}`}>
              <Icon name="truck" size="xs" />
              Pedido
            </Link>
          ) : null}
          {r.conversation_id ? (
            <Link className="btn xs" href={`/inbox?c=${r.conversation_id}`}>
              <Icon name="msg" size="xs" />
              Chat
            </Link>
          ) : null}
          <button className="iconbtn" onClick={onClose} aria-label="Cerrar">
            <Icon name="x" />
          </button>
        </div>
        <div className="db">
          <section className="oq-sec">
            <h4>{r.title}</h4>
            <div className="faint" style={{ fontSize: 12.5, marginBottom: 8 }}>
              {r.source === 'odoo' ? `Desde Odoo · ${r.odoo_author ?? '—'}` : `Pedida por ${creator ?? 'un asesor'}`} · {dateTime(r.created_at)} · {WH_KIND_LABEL[r.kind] ?? r.kind}
              {r.order_ref ? ` · Pedido ${r.order_ref}` : ''}
            </div>
            {r.detail ? <p style={{ whiteSpace: 'pre-wrap', margin: '0 0 8px' }}>{r.detail}</p> : null}
          </section>
          {shown.length ? (
            <section className="oq-sec">
              <h4>{shown.some((x) => x.before != null) ? 'Qué cambió' : 'Cómo está en Odoo (no había foto previa para comparar)'}</h4>
              <table className="t" style={{ fontSize: 12.5 }}>
                <thead>
                  <tr>
                    <th>Campo</th>
                    {shown.some((x) => x.before != null) ? <th>Antes</th> : null}
                    <th>{shown.some((x) => x.before != null) ? 'Después' : 'Valor'}</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((x) => (
                    <tr key={x.field}>
                      <td>{x.label}</td>
                      {shown.some((y) => y.before != null) ? <td style={{ whiteSpace: 'pre-wrap', color: 'var(--bad)' }}>{x.before || '—'}</td> : null}
                      <td style={{ whiteSpace: 'pre-wrap', color: x.before != null ? 'var(--ok)' : undefined }}>{x.after || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ) : null}
          {r.notes?.length ? (
            <section className="oq-sec">
              <h4>Lo que dejaron escrito en Odoo</h4>
              {r.notes.map((n, i) => (
                <div key={i} style={{ fontSize: 12.5, marginBottom: 6 }}>
                  <b>{n.author}</b> <span className="faint">{n.at ? shortTime(n.at) : ''}</span>
                  <div style={{ whiteSpace: 'pre-wrap' }}>{n.text}</div>
                </div>
              ))}
            </section>
          ) : null}
          <section className="oq-sec">
            <h4>Seguimiento</h4>
            {ev.loading && !ev.data?.length ? <Loading inline /> : null}
            {(ev.data ?? []).map((e) => (
              <div key={e.id} style={{ fontSize: 12.5, marginBottom: 6 }}>
                <span className="faint">{shortTime(e.created_at)}</span>{' '}
                <b>{e.author_id ? (evNames(e.author_id) ?? '—') : 'Sistema'}</b>{' '}
                {e.kind === 'created'
                  ? 'creó la solicitud'
                  : e.kind === 'status'
                    ? `la marcó ${WH_STATUS_LABEL[(e.to_status ?? 'pending') as WarehouseStatus].toLowerCase()}`
                    : 'comentó'}
                {e.body ? <div style={{ whiteSpace: 'pre-wrap', marginTop: 2 }}>{e.body}</div> : null}
              </div>
            ))}
            <textarea className="inp" rows={3} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Comentario (obligatorio para rechazar)…" style={{ width: '100%', marginTop: 6 }} />
            <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
              {canEdit && r.status !== 'verified' && r.status !== 'executed' ? (
                <button className="btn sm wh-act-verify" disabled={busy} onClick={() => move('verified')}>
                  <Icon name="eye" size="xs" /> Verificada
                </button>
              ) : null}
              {canEdit && r.status !== 'executed' ? (
                <button className="btn sm wh-act-done" disabled={busy} onClick={() => move('executed')}>
                  <Icon name="check" size="xs" /> Ejecutada
                </button>
              ) : null}
              {canEdit && r.status !== 'rejected' ? (
                <button className="btn sm danger" disabled={busy} onClick={() => move('rejected')}>
                  <Icon name="x" size="xs" /> Rechazar
                </button>
              ) : null}
              {canEdit && (r.status === 'executed' || r.status === 'rejected') ? (
                <button className="btn sm ghost" disabled={busy} onClick={() => move('pending')}>
                  <Icon name="undo" size="xs" /> Reabrir
                </button>
              ) : null}
              <span className="sp" style={{ flex: 1 }} />
              <button className="btn sm" disabled={busy || !comment.trim()} onClick={send}>
                <Icon name="send" size="xs" /> Comentar
              </button>
            </div>
          </section>
        </div>
      </aside>
    </div>
  );
}
