'use client';
// Almacén → «Entregas locales» (0534, Gabriel 10-dic-2026): solicitudes creadas en Recepción para pedidos que el cliente
// decide retirar en oficina (pickup). Almacén marca la entrega física y luego queda el seguimiento pendiente de registrar
// manualmente el despacho en Odoo.
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Icon } from '../Icon';
import { BrandTag, Empty, ErrorState, Loading, useToast } from '../ui';
import { useSession } from '@/lib/session';
import { useAsync, useDebounced } from '@/lib/hooks';
import { useNames } from '@/lib/data/profiles';
import { dateTime, errMsg, fmt, shortTime } from '@/lib/format';
import { buildXlsx, downloadBlob, type Cell } from '@/lib/xlsx';
import {
  cancelLocalPickup,
  deliverLocalPickup,
  fetchLocalPickupCounts,
  fetchLocalPickups,
  markLocalPickupOdoo,
  type LocalPickup,
  type LocalPickupFilter,
} from '@/lib/data/local_pickups';

const FILTERS: { key: LocalPickupFilter; label: string }[] = [
  { key: 'pending', label: 'Por entregar' },
  { key: 'pending_odoo', label: 'Entregados · falta Odoo' },
  { key: 'done', label: 'Registrados en Odoo' },
  { key: 'cancelled', label: 'Canceladas' },
  { key: 'all', label: 'Todas' },
];

export function pickupStatusBadge(r: LocalPickup): { label: string; cls: string } {
  if (r.status === 'cancelled') return { label: 'Cancelada', cls: 'bad' };
  if (r.status === 'pending') return { label: 'Por entregar', cls: 'warn' };
  if (r.odoo_registered) return { label: 'Entregado · en Odoo', cls: 'ok' };
  return { label: 'Entregado · falta Odoo', cls: 'info' };
}

export function LocalPickupsPanel({ country, onChanged }: { country: string; onChanged?: () => void }) {
  const s = useSession();
  const toast = useToast();
  const [filter, setFilter] = useState<LocalPickupFilter>('pending');
  const [q, setQ] = useState('');
  const dq = useDebounced(q, 250);
  const [openId, setOpenId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const canManage = s.can('almacen', 'edit') || s.can('entregas_locales', 'edit');

  const list = useAsync(() => fetchLocalPickups(country, filter, dq), [country, filter, dq], []);
  const counts = useAsync(() => fetchLocalPickupCounts(country), [country], { pending: 0, pending_odoo: 0, done: 0, cancelled: 0, total: 0 });

  useEffect(() => {
    const t = setInterval(() => {
      if (document.hidden) return;
      list.reload();
      counts.reload();
    }, 30_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stable reload handles
  }, []);

  const rows = list.data ?? [];
  const c = counts.data ?? { pending: 0, pending_odoo: 0, done: 0, cancelled: 0, total: 0 };
  const userIds = rows.flatMap((r) => [r.created_by, r.delivered_by, r.odoo_registered_by, r.cancelled_by]);
  const names = useNames(userIds, country);
  const open = rows.find((r) => r.id === openId) ?? null;

  const reloadAll = () => {
    list.reload();
    counts.reload();
    onChanged?.();
  };

  const quickDeliver = async (r: LocalPickup) => {
    setBusyId(r.id);
    try {
      await deliverLocalPickup(r.id, null);
      toast(`Entrega local #${r.number} (${r.order_ref}) marcada como entregada`);
      reloadAll();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusyId(null);
    }
  };

  const quickMarkOdoo = async (r: LocalPickup) => {
    setBusyId(r.id);
    try {
      await markLocalPickupOdoo(r.id, true, null);
      toast(`Despacho en Odoo marcado para #${r.number} (${r.order_ref})`);
      reloadAll();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusyId(null);
    }
  };

  const countFor = (k: LocalPickupFilter) =>
    k === 'pending' ? c.pending : k === 'pending_odoo' ? c.pending_odoo : k === 'done' ? c.done : k === 'cancelled' ? c.cancelled : c.total;

  const exportXlsx = () => {
    const xdate = (iso: string | null) => (iso ? new Date(iso).toLocaleString('es-VE', { timeZone: 'America/Caracas', dateStyle: 'short', timeStyle: 'short' }) : null);
    const head: Cell[] = [
      'N.º', 'Solicitada', 'Pedido', 'Pedido Odoo', 'Marca', 'Cliente', 'Retira', 'Cédula retira', 'Teléfono', 'Observaciones',
      'Estado', 'Solicitó', 'Entregado por', 'Fecha entrega', 'Nota entrega', 'Registrado en Odoo', 'Ref. despacho Odoo', 'Registró en Odoo', 'Fecha Odoo',
    ];
    const body: Cell[][] = rows.map((r) => [
      r.number,
      xdate(r.created_at),
      r.order_ref,
      r.odoo_name,
      r.brand,
      r.customer_name,
      r.pickup_by_name,
      r.pickup_by_vat,
      r.pickup_by_phone,
      r.notes,
      pickupStatusBadge(r).label,
      names(r.created_by),
      names(r.delivered_by),
      xdate(r.delivered_at),
      r.delivery_note,
      r.odoo_registered ? 'Sí' : 'No',
      r.odoo_dispatch_ref,
      names(r.odoo_registered_by),
      xdate(r.odoo_registered_at),
    ]);
    downloadBlob(
      buildXlsx([{ name: 'Entregas locales', rows: [head, ...body], widths: [8, 16, 14, 14, 10, 24, 24, 14, 15, 30, 20, 18, 18, 16, 26, 16, 18, 18, 16] }]),
      `kenex-entregas-locales-${country}-${filter}-${new Date().toISOString().slice(0, 10)}.xlsx`,
    );
    toast(`Listo: ${fmt(rows.length)} entregas locales en Excel`);
  };

  return (
    <>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
        <div className="seg" role="group" aria-label="Estado de entrega local">
          {FILTERS.map((f) => (
            <button key={f.key} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
              {f.label} <span className="tnum faint">{fmt(countFor(f.key))}</span>
            </button>
          ))}
        </div>
        <input className="inp" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Pedido, cliente, cédula o n.º…" style={{ maxWidth: 250 }} aria-label="Buscar entrega local" />
        <button className="btn sm" onClick={exportXlsx} disabled={!rows.length}>
          <Icon name="download" size="sm" />
          Excel
        </button>
        {s.can('entregas_locales', 'create') ? (
          <Link className="btn sm pri" href="/entrega-local">
            <Icon name="plus" size="sm" />
            Nueva solicitud
          </Link>
        ) : null}
      </div>

      {list.error ? <ErrorState error={`No se pudieron cargar las entregas locales: ${list.error}`} onRetry={reloadAll} /> : null}
      {list.loading && !list.data?.length ? <Loading /> : null}
      {!list.loading && !list.error && !rows.length ? (
        <Empty icon="pin" title="Sin entregas locales en esta vista">
          {filter === 'pending'
            ? 'No hay pedidos esperando retiro en oficina ahora mismo. Cuando Recepción cree una solicitud aparecerá aquí.'
            : filter === 'pending_odoo'
              ? 'Todas las entregas locales ya tienen su despacho registrado en Odoo.'
              : 'No hay registros que coincidan con este filtro.'}
        </Empty>
      ) : null}

      {rows.length ? (
        <div className="wh-grid">
          {rows.map((r) => {
            const st = pickupStatusBadge(r);
            const tone = r.status === 'cancelled' ? 'red' : r.status === 'pending' ? 'blue' : r.odoo_registered ? 'teal' : 'orange';
            const busy = busyId === r.id;
            return (
              <article key={r.id} className={`card wh-card tone-${tone} ${openId === r.id ? 'on' : ''}`} onClick={() => setOpenId(r.id)}>
                <div className="wh-card-h">
                  <span className={`wh-badge tone-${tone}`}>Retiro en oficina</span>
                  <span className={`pill ${st.cls}`}>{st.label}</span>
                  <span className="wh-meta tnum" title={dateTime(r.created_at)}>
                    #{r.number} · {shortTime(r.created_at)}
                  </span>
                </div>
                <div className="wh-card-order">
                  <strong className="wh-order-ref">{r.order_ref}</strong>
                  <BrandTag brand={r.brand} />
                  <span className="wh-origin">
                    <Icon name="user" size="xs" />
                    {names(r.created_by) ?? 'Recepción'}
                  </span>
                </div>
                <div className="wh-diffs">
                  <div className="wh-diff">
                    <span className="wh-diff-lbl">Retira</span>
                    <div className="wh-diff-vals">
                      <span className="wh-after">{r.pickup_by_name}</span>
                      {r.pickup_by_vat ? <span className="faint">· {r.pickup_by_vat}</span> : null}
                      {r.pickup_by_phone ? <span className="faint">· {r.pickup_by_phone}</span> : null}
                    </div>
                  </div>
                  {r.notes ? <p className="wh-detail" style={{ margin: '4px 0 0' }}>{r.notes}</p> : null}
                  {r.status === 'delivered' && r.odoo_dispatch_ref ? (
                    <div className="faint" style={{ fontSize: 12 }}>
                      Despacho Odoo: <b>{r.odoo_dispatch_ref}</b>
                    </div>
                  ) : null}
                </div>
                <div className="wh-card-f" onClick={(e) => e.stopPropagation()}>
                  {canManage && r.status === 'pending' ? (
                    <button type="button" className="btn sm wh-act-done" disabled={busy} onClick={() => quickDeliver(r)}>
                      <Icon name="check" size="xs" />
                      {busy ? 'Guardando…' : 'Entregado en oficina'}
                    </button>
                  ) : null}
                  {canManage && r.status === 'delivered' && !r.odoo_registered ? (
                    <button type="button" className="btn sm wh-act-verify" disabled={busy} onClick={() => quickMarkOdoo(r)}>
                      <Icon name="db" size="xs" />
                      {busy ? 'Guardando…' : 'Cargado en Odoo'}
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

      {open ? <LocalPickupDrawer r={open} names={names} onClose={() => setOpenId(null)} onChanged={reloadAll} /> : null}
    </>
  );
}

export function LocalPickupDrawer({
  r,
  names,
  onClose,
  onChanged,
}: {
  r: LocalPickup;
  names: (id: string | null | undefined) => string | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const s = useSession();
  const toast = useToast();
  const [note, setNote] = useState('');
  const [dispatchRef, setDispatchRef] = useState(r.odoo_dispatch_ref ?? '');
  const [cancelMode, setCancelMode] = useState(false);
  const [busy, setBusy] = useState(false);

  const canManage = s.can('almacen', 'edit') || s.can('entregas_locales', 'edit');
  const canCancel = canManage || r.created_by === s.userId;
  const st = pickupStatusBadge(r);

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const deliver = async () => {
    setBusy(true);
    try {
      await deliverLocalPickup(r.id, note.trim() || null);
      setNote('');
      toast(`Entrega local #${r.number} marcada como entregada en oficina`);
      onChanged();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  const toggleOdoo = async (reg: boolean) => {
    setBusy(true);
    try {
      await markLocalPickupOdoo(r.id, reg, reg ? dispatchRef.trim() || null : null);
      toast(reg ? `Despacho en Odoo registrado para #${r.number}` : `Registro en Odoo desmarcado para #${r.number}`);
      onChanged();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (note.trim().length < 3) return toast('Escribe el motivo de cancelación.', 'err');
    setBusy(true);
    try {
      await cancelLocalPickup(r.id, note.trim());
      setNote('');
      setCancelMode(false);
      toast(`Solicitud #${r.number} cancelada`);
      onChanged();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="drawer oq-drawer" role="dialog" aria-modal="true" aria-label={`Entrega local #${r.number}`}>
        <div className="dh">
          <Icon name="pin" />
          <h3>
            Entrega local #{r.number} <span className={`pill ${st.cls}`}>{st.label}</span>
          </h3>
          <Link className="btn xs" href={`/pedidos?q=${encodeURIComponent(r.order_ref)}`}>
            <Icon name="truck" size="xs" />
            Ver pedido
          </Link>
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
            <h4>Datos del pedido y retiro</h4>
            <div className="oq-kv">
              <span className="faint">Pedido</span>
              <span>
                <b>{r.order_ref}</b> {r.odoo_name && r.odoo_name !== r.order_ref ? `(${r.odoo_name})` : ''} <BrandTag brand={r.brand} />
              </span>
              {r.customer_name ? (
                <>
                  <span className="faint">Cliente del pedido</span>
                  <span>{r.customer_name}</span>
                </>
              ) : null}
              <span className="faint">Quien retira</span>
              <span>
                <b>{r.pickup_by_name}</b>
              </span>
              {r.pickup_by_vat ? (
                <>
                  <span className="faint">Cédula / RIF</span>
                  <span>{r.pickup_by_vat}</span>
                </>
              ) : null}
              {r.pickup_by_phone ? (
                <>
                  <span className="faint">Teléfono</span>
                  <span>{r.pickup_by_phone}</span>
                </>
              ) : null}
              <span className="faint">Solicitado por</span>
              <span>
                {names(r.created_by) ?? 'Recepción'} · {dateTime(r.created_at)}
              </span>
              {r.notes ? (
                <>
                  <span className="faint">Observaciones</span>
                  <span style={{ whiteSpace: 'pre-wrap' }}>{r.notes}</span>
                </>
              ) : null}
            </div>
          </section>

          {r.status === 'delivered' ? (
            <section className="oq-sec">
              <h4>Entrega física en oficina</h4>
              <div className="oq-kv">
                <span className="faint">Entregado por</span>
                <span>
                  {names(r.delivered_by) ?? 'Almacén'} · {dateTime(r.delivered_at)}
                </span>
                {r.delivery_note ? (
                  <>
                    <span className="faint">Nota de entrega</span>
                    <span style={{ whiteSpace: 'pre-wrap' }}>{r.delivery_note}</span>
                  </>
                ) : null}
              </div>
            </section>
          ) : null}

          {r.status === 'cancelled' ? (
            <section className="oq-sec">
              <h4>Cancelación</h4>
              <div className="oq-kv">
                <span className="faint">Cancelada por</span>
                <span>
                  {names(r.cancelled_by) ?? '—'} · {dateTime(r.cancelled_at)}
                </span>
                <span className="faint">Motivo</span>
                <span style={{ whiteSpace: 'pre-wrap' }}>{r.cancel_reason ?? '—'}</span>
              </div>
            </section>
          ) : null}

          {r.status === 'pending' && (canManage || canCancel) ? (
            <section className="oq-sec">
              <h4>{cancelMode ? 'Cancelar solicitud' : 'Entregar en oficina'}</h4>
              <textarea
                className="inp"
                rows={3}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={cancelMode ? 'Escribe el motivo de cancelación (obligatorio)…' : 'Nota de entrega opcional (ej. se validó cédula, retiró completo)…'}
                style={{ width: '100%' }}
              />
              <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                {!cancelMode && canManage ? (
                  <button className="btn sm pri" disabled={busy} onClick={deliver}>
                    <Icon name="check" size="xs" />
                    {busy ? 'Guardando…' : 'Marcar entregado en oficina'}
                  </button>
                ) : null}
                {cancelMode ? (
                  <>
                    <button className="btn sm danger" disabled={busy || note.trim().length < 3} onClick={cancel}>
                      <Icon name="x" size="xs" />
                      Confirmar cancelación
                    </button>
                    <button className="btn sm ghost" disabled={busy} onClick={() => setCancelMode(false)}>
                      Volver
                    </button>
                  </>
                ) : canCancel ? (
                  <button className="btn sm danger" disabled={busy} onClick={() => setCancelMode(true)}>
                    <Icon name="x" size="xs" />
                    Cancelar solicitud
                  </button>
                ) : null}
              </div>
            </section>
          ) : null}

          {r.status === 'delivered' ? (
            <section className="oq-sec">
              <h4>Registro manual del despacho en Odoo</h4>
              {r.odoo_registered ? (
                <>
                  <div className="oq-kv">
                    <span className="faint">Estado</span>
                    <span>
                      <span className="pill ok">Registrado en Odoo</span>
                    </span>
                    <span className="faint">Registrado por</span>
                    <span>
                      {names(r.odoo_registered_by) ?? '—'} · {dateTime(r.odoo_registered_at)}
                    </span>
                    {r.odoo_dispatch_ref ? (
                      <>
                        <span className="faint">Ref. despacho Odoo</span>
                        <span>
                          <b>{r.odoo_dispatch_ref}</b>
                        </span>
                      </>
                    ) : null}
                  </div>
                  {canManage ? (
                    <div style={{ marginTop: 10 }}>
                      <button className="btn xs ghost" disabled={busy} onClick={() => toggleOdoo(false)}>
                        <Icon name="undo" size="xs" />
                        Marcar como pendiente en Odoo
                      </button>
                    </div>
                  ) : null}
                </>
              ) : canManage ? (
                <>
                  <p className="faint" style={{ fontSize: 12.5, margin: '0 0 8px' }}>
                    Cuando ya hayas cargado el despacho / entrega local manualmente en Odoo, márcalo aquí para cerrar el registro.
                  </p>
                  <label className="fl">
                    <span>Referencia de despacho o nota en Odoo (opcional)</span>
                    <input
                      className="inp"
                      value={dispatchRef}
                      onChange={(e) => setDispatchRef(e.target.value)}
                      placeholder="Ej. DSP/2026/14210 o 0114/OUT/97100"
                    />
                  </label>
                  <div style={{ marginTop: 8 }}>
                    <button className="btn sm pri" disabled={busy} onClick={() => toggleOdoo(true)}>
                      <Icon name="check" size="xs" />
                      {busy ? 'Guardando…' : 'Marcar despacho registrado en Odoo'}
                    </button>
                  </div>
                </>
              ) : (
                <p className="faint" style={{ fontSize: 12.5, margin: 0 }}>
                  Pendiente de registrar el despacho manualmente en Odoo por Almacén.
                </p>
              )}
            </section>
          ) : null}
        </div>
      </aside>
    </div>
  );
}
