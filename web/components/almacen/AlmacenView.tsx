'use client';
// Solicitudes de almacén (Gabriel, 9-dic-2026). Two sources in one list: what advisors ask from a conversation, and what
// the Odoo users on the list (Anllielys, Elillis y Jeyker, Jesmir) changed on orders and dispatches, with «before → after».
// Almacén moves each one Pendiente → (Verificada) → Ejecutada or Rechazada and comments; the advisor sees every step as a
// private line in the conversation. Data: lib/data/warehouse.ts (0506).
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { Icon } from '../Icon';
import { BrandTag, Empty, ErrorState, Loading, useToast } from '../ui';
import { useSession } from '@/lib/session';
import { PrintJobsPanel } from './PrintJobs';
import { fetchPrintJobsCount } from '@/lib/data/print_jobs';
import { useAsync, useDebounced } from '@/lib/hooks';
import { useNames } from '@/lib/data/profiles';
import { dateTime, errMsg, fmt, shortTime } from '@/lib/format';
import {
  commentWarehouse,
  fetchWarehouseCounts,
  fetchWarehouseEvents,
  fetchWarehouseRequests,
  warehouseTypes,
  WH_TYPES,
  setWarehouseStatus,
  WH_KIND_LABEL,
  WH_STATUS_LABEL,
  WH_STATUS_PILL,
  type WarehouseFilters,
  type WarehouseRequest,
  type WarehouseStatus,
} from '@/lib/data/warehouse';

const TABS: { key: WarehouseFilters['status']; label: string }[] = [
  { key: 'open', label: 'Por atender' },
  { key: 'pending', label: 'Pendientes' },
  { key: 'verified', label: 'Verificadas' },
  { key: 'executed', label: 'Ejecutadas' },
  { key: 'rejected', label: 'Rechazadas' },
  { key: 'all', label: 'Todas' },
];

export function AlmacenView() {
  const s = useSession();
  const [status, setStatus] = useState<WarehouseFilters['status']>('open');
  const [source, setSource] = useState<WarehouseFilters['source']>('all');
  // 0517: requests for almacén (advisors, Odoo) and requests from almacén to sales
  const [dir, setDir] = useState<'to_almacen' | 'to_ventas'>('to_almacen');
  // 0521: orders with the printing service (personalization) and what to print
  const [printTab, setPrintTab] = useState(false);
  const printCount = useAsync(() => fetchPrintJobsCount(s.country), [s.country], 0, s.status === 'ready');
  const [q, setQ] = useState('');
  const [type, setType] = useState<string | null>(null);
  const dq = useDebounced(q, 300);
  const [openId, setOpenId] = useState<string | null>(null);
  const brand = s.brand !== 'all' ? s.brand : null;
  const list = useAsync(
    () => fetchWarehouseRequests(s.country, { status, source: dir === 'to_ventas' ? 'all' : source, direction: dir, brand, q: dq }),
    [s.country, status, source, dir, brand, dq],
    [],
    s.status === 'ready',
  );
  const counts = useAsync(() => fetchWarehouseCounts(s.country, dir), [s.country, dir], {}, s.status === 'ready');
  const other = useAsync(() => fetchWarehouseCounts(s.country, dir === 'to_almacen' ? 'to_ventas' : 'to_almacen'), [s.country, dir], {}, s.status === 'ready');
  const openOf = (c: Record<string, number>) => (c.pending ?? 0) + (c.verified ?? 0);
  // almacén works with the screen open: refresh every 30 s
  useEffect(() => {
    const t = setInterval(() => {
      if (document.hidden) return;
      list.reload();
      counts.reload();
      other.reload();
    }, 30000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stable reload handles
  }, []);
  const names = useNames((list.data ?? []).map((r) => r.created_by), s.country);
  const typed = useMemo(() => (list.data ?? []).map((r) => ({ r, t: warehouseTypes(r) })), [list.data]);
  const rows = type ? typed.filter((x) => x.t.has(type)).map((x) => x.r) : (list.data ?? []);
  const typeCount = (k: string) => typed.filter((x) => x.t.has(k)).length;
  const open = (list.data ?? []).find((r) => r.id === openId) ?? null;
  const c = counts.data ?? {};
  const countFor = (k: WarehouseFilters['status']) => (k === 'open' ? (c.pending ?? 0) + (c.verified ?? 0) : k === 'all' ? Object.values(c).reduce((a, b) => a + b, 0) : (c[k] ?? 0));

  const top = (
    <>
      <div className="ph-title">
          <div>
            <h2>Solicitudes de almacén</h2>
            <p>
              Lo que piden los asesores desde la conversación y lo que cambian en Odoo los usuarios de la lista (pedidos y despachos), con el antes y el después. Almacén las marca como
              verificadas, ejecutadas o rechazadas y comenta; el asesor lo ve en la conversación.
            </p>
          </div>
          <button
            className="iconbtn"
            onClick={() => {
              list.reload();
              counts.reload();
            }}
            aria-label="Actualizar"
          >
            <Icon name="refresh" size="sm" />
          </button>
        </div>
        <div className="seg" role="group" aria-label="Para quién" style={{ marginBottom: 12 }}>
          {(
            [
              ['to_almacen', 'Para almacén', 'Lo que piden los asesores y los cambios en Odoo'],
              ['to_ventas', 'Para ventas', 'Lo que almacén les pide a los asesores desde el pedido (producto agotado, datos…)'],
            ] as const
          ).map(([k, l, hint]) => (
            <button key={k} aria-pressed={!printTab && dir === k} onClick={() => { setDir(k); setPrintTab(false); }} title={hint}>
              {l} <span className="tnum faint">{fmt(dir === k ? openOf(counts.data ?? {}) : openOf(other.data ?? {}))} abiertas</span>
            </button>
          ))}
          <button aria-pressed={printTab} onClick={() => setPrintTab(true)} title="Pedidos con servicio de impresión (personalización): qué imprimir en cada producto">
            <Icon name="edit" size="xs" /> Impresión <span className="tnum faint">{fmt(printCount.data ?? 0)} pendientes</span>
          </button>
        </div>
    </>
  );
  if (printTab) {
    return (
      <div className="page">
        {top}
        <PrintJobsPanel country={s.country} />
      </div>
    );
  }

  return (
    <div className="page">
      {top}
      <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
        <div className="seg" role="group" aria-label="Estado">
          {TABS.map((t) => (
            <button key={t.key} aria-pressed={status === t.key} onClick={() => setStatus(t.key)}>
              {t.label} <span className="tnum faint">{fmt(countFor(t.key))}</span>
            </button>
          ))}
        </div>
        {dir === 'to_almacen' ? (
        <div className="seg" role="group" aria-label="Origen">
          {(
            [
              ['all', 'Todas'],
              ['manual', 'De asesores'],
              ['odoo', 'De Odoo'],
            ] as const
          ).map(([k, l]) => (
            <button key={k} aria-pressed={source === k} onClick={() => setSource(k)}>
              {l}
            </button>
          ))}
        </div>
        ) : null}
        <input className="inp" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar por pedido, n.º o texto…" style={{ maxWidth: 260 }} aria-label="Buscar" />
      </div>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 12 }} role="group" aria-label="Tipo de cambio">
        <span className="faint" style={{ fontSize: 12 }}>Tipo:</span>
        <button type="button" className={`chip ${type === null ? 'on' : ''}`} aria-pressed={type === null} onClick={() => setType(null)}>
          Todos <span className="tnum faint">{fmt(list.data?.length ?? 0)}</span>
        </button>
        {WH_TYPES.map((t) => {
          const n = typeCount(t.key);
          if (!n && type !== t.key) return null;
          return (
            <button key={t.key} type="button" className={`chip ${type === t.key ? 'on' : ''}`} aria-pressed={type === t.key} onClick={() => setType(type === t.key ? null : t.key)}
              title={t.key === 'sin_antes' ? 'Primera vez que se toca ese documento: solo se sabe cómo quedó, no qué cambió' : undefined}>
              {t.label} <span className="tnum faint">{fmt(n)}</span>
            </button>
          );
        })}
      </div>
      {list.error ? <ErrorState error={`No se pudieron cargar las solicitudes: ${list.error}`} onRetry={list.reload} /> : null}
      {list.loading && !list.data?.length ? <Loading /> : null}
      {!list.loading && !list.error && !rows.length ? (
        <Empty icon="truck" title="No hay solicitudes en esta vista">
          Las de Odoo aparecen solas cuando esos usuarios tocan un pedido o un despacho; las de los asesores, cuando las crean desde la conversación.
        </Empty>
      ) : null}
      {rows.length ? (
        <div className="tbl-wrap card">
          <table className="t">
            <thead>
              <tr>
                <th>N.º</th>
                <th>Recibida</th>
                <th>Origen</th>
                <th>Solicitud</th>
                <th>Pedido</th>
                <th>Estado</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} onClick={() => setOpenId(r.id)} style={{ cursor: 'pointer' }} className={openId === r.id ? 'on' : undefined}>
                  <td className="tnum">#{r.number}</td>
                  <td className="tnum" title={dateTime(r.created_at)}>
                    {shortTime(r.created_at)}
                  </td>
                  <td>
                    {r.source === 'odoo' ? (
                      <span className="row" style={{ gap: 4 }}>
                        <Icon name="db" size="xs" /> Odoo · {r.odoo_author ?? '—'}
                      </span>
                    ) : (
                      <span className="row" style={{ gap: 4 }}>
                        <Icon name="user" size="xs" /> {names(r.created_by) ?? 'Asesor'}
                      </span>
                    )}
                  </td>
                  <td>
                    <div style={{ fontWeight: 600 }}>{r.title}</div>
                    <div className="faint" style={{ fontSize: 12 }}>
                      {r.source === 'odoo'
                        ? r.changes.length
                          ? r.changes
                              .slice(0, 3)
                              .map((x) => (x.before == null ? `${x.label}: ${x.after}` : `${x.label}: ${x.before || '—'} → ${x.after || '—'}`))
                              .join(' · ')
                              .slice(0, 160)
                          : (r.notes[r.notes.length - 1]?.text ?? '').slice(0, 160)
                        : (r.detail ?? '').slice(0, 160)}
                    </div>
                  </td>
                  <td>
                    <span className="row" style={{ gap: 6 }}>
                      {r.order_ref ?? '—'} <BrandTag brand={r.brand} />
                    </span>
                  </td>
                  <td>
                    <span className={`pill ${WH_STATUS_PILL[r.status]}`}>{WH_STATUS_LABEL[r.status]}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {open ? (
        <RequestDrawer
          r={open}
          creator={names(open.created_by)}
          onClose={() => setOpenId(null)}
          onChanged={() => {
            list.reload();
            counts.reload();
          }}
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
  // 0517: a request to sales is closed by the advisors too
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

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="drawer oq-drawer" role="dialog" aria-modal="true" aria-label={`Solicitud ${r.number}`}>
        <div className="dh">
          <Icon name="truck" />
          <h3>
            #{r.number} <span className={`pill ${WH_STATUS_PILL[r.status]}`}>{WH_STATUS_LABEL[r.status]}</span>
          </h3>
          {r.conversation_id ? (
            <Link className="btn xs" href={`/inbox?c=${r.conversation_id}`}>
              <Icon name="msg" size="xs" />
              Conversación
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
                <button className="btn sm" disabled={busy} onClick={() => move('verified')}>
                  <Icon name="eye" size="xs" /> Verificada
                </button>
              ) : null}
              {canEdit && r.status !== 'executed' ? (
                <button className="btn sm pri" disabled={busy} onClick={() => move('executed')}>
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
