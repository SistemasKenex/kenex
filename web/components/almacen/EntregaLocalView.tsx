'use client';
// Solicitud de entrega local / Retiro en oficina (0534, Gabriel 10-dic-2026).
// Página pensada para Recepción (y equipo de atención/almacén): busca el pedido, registra quién lo retira en oficina
// y dispara la solicitud hacia Almacén → pestaña «Entregas locales» para entregarlo y luego cargar el despacho en Odoo.
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Icon } from '../Icon';
import { BrandTag, Empty, ErrorState, Loading, useToast } from '../ui';
import { LocalPickupDrawer, pickupStatusBadge } from './LocalPickupsPanel';
import { CHANNEL_LABEL, STAGE_LABEL, STAGE_PILL } from '../pedidos/PedidosView';
import { useSession } from '@/lib/session';
import { useAsync, useDebounced } from '@/lib/hooks';
import { useNames } from '@/lib/data/profiles';
import { dateTime, errMsg, fmt, shortTime } from '@/lib/format';
import { fetchOrderQueue, type OrderQueueRow } from '@/lib/data/orders';
import {
  createLocalPickup,
  fetchLocalPickupCounts,
  fetchLocalPickups,
  type LocalPickupFilter,
} from '@/lib/data/local_pickups';

const orderRefOf = (r: OrderQueueRow) => r.client_ref ?? r.odoo_name ?? (r.cashea_order_id ? String(r.cashea_order_id) : '');

export function EntregaLocalView() {
  const s = useSession();
  const toast = useToast();
  const canCreate = s.can('entregas_locales', 'create') || s.can('almacen', 'create');

  // Buscador de pedidos
  const [search, setSearch] = useState('');
  const dSearch = useDebounced(search, 300);
  const matches = useAsync(
    () => (dSearch.trim().length >= 2 ? fetchOrderQueue(s.country, { stage: 'all', brand: null, channel: null, q: dSearch.trim() }, 10) : Promise.resolve([])),
    [s.country, dSearch],
    [],
    s.status === 'ready',
  );

  // Formulario
  const [selected, setSelected] = useState<OrderQueueRow | null>(null);
  const [orderRef, setOrderRef] = useState('');
  const [pickupByName, setPickupByName] = useState('');
  const [pickupByVat, setPickupByVat] = useState('');
  const [pickupByPhone, setPickupByPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  // Lista de seguimiento en vivo para Recepción
  const [filter, setFilter] = useState<LocalPickupFilter>('pending');
  const [openId, setOpenId] = useState<string | null>(null);
  const list = useAsync(() => fetchLocalPickups(s.country, filter, '', 100), [s.country, filter], [], s.status === 'ready');
  const counts = useAsync(() => fetchLocalPickupCounts(s.country), [s.country], { pending: 0, pending_odoo: 0, done: 0, cancelled: 0, total: 0 }, s.status === 'ready');

  useEffect(() => {
    const t = setInterval(() => {
      if (document.hidden) return;
      list.reload();
      counts.reload();
    }, 20_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stable reload handles
  }, []);

  const rows = list.data ?? [];
  const c = counts.data ?? { pending: 0, pending_odoo: 0, done: 0, cancelled: 0, total: 0 };
  const names = useNames(
    rows.flatMap((r) => [r.created_by, r.delivered_by, r.odoo_registered_by, r.cancelled_by]),
    s.country,
  );
  const open = rows.find((r) => r.id === openId) ?? null;

  const pickOrder = (o: OrderQueueRow) => {
    setSelected(o);
    setOrderRef(orderRefOf(o));
    setPickupByName(o.customer_name ?? '');
    setPickupByVat(o.customer_vat ?? '');
    setPickupByPhone(o.phone ?? '');
    setSearch('');
  };

  const clearForm = () => {
    setSelected(null);
    setOrderRef('');
    setPickupByName('');
    setPickupByVat('');
    setPickupByPhone('');
    setNotes('');
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canCreate) return toast('Tu rol no puede crear solicitudes de entrega local.', 'err');
    if (orderRef.trim().length < 2) return toast('Indica o selecciona el número de pedido.', 'err');
    if (pickupByName.trim().length < 2) return toast('Indica el nombre de quien retira.', 'err');
    setBusy(true);
    try {
      const r = await createLocalPickup({
        country: s.country,
        orderRef: orderRef.trim(),
        pickupByName: pickupByName.trim(),
        pickupByVat: pickupByVat.trim() || null,
        pickupByPhone: pickupByPhone.trim() || null,
        notes: notes.trim() || null,
        orderKey: selected?.key ?? null,
      });
      toast(`Solicitud de entrega local #${r.number} enviada a Almacén (${r.order_ref})`);
      clearForm();
      setFilter('pending');
      list.reload();
      counts.reload();
    } catch (err) {
      toast(errMsg(err), 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page lp">
      <div className="ph-title">
        <div>
          <h2>Solicitud de entrega local</h2>
          <p>
            Registra en recepción cuando un cliente viene a retirar su pedido directamente en oficina. La solicitud llega de inmediato a Almacén (pestaña Entregas locales) y deja el
            registro para cargar después el despacho manualmente en Odoo.
          </p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          {s.can('almacen', 'view') ? (
            <Link className="btn sm" href="/almacen?tab=local">
              <Icon name="truck" size="sm" />
              Ver en Almacén
            </Link>
          ) : null}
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
      </div>

      <div className="lp-grid">
        <section className="card lp-form-card">
          <h3 style={{ margin: '0 0 6px', fontSize: 15 }}>Nueva solicitud de retiro en oficina</h3>
          <p className="faint" style={{ margin: '0 0 12px', fontSize: 12.5 }}>
            Busca primero el pedido en la cola para rellenar los datos automáticamente, o escríbelo directo si es un pedido antiguo.
          </p>

          <div className="lp-search-wrap">
            <label className="lp-search">
              <Icon name="search" size="sm" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar pedido (S…, SCU…, SCA…, Cashea, cédula, teléfono o nombre)"
                aria-label="Buscar pedido para entrega local"
              />
              {search ? (
                <button type="button" className="iconbtn" onClick={() => setSearch('')} aria-label="Limpiar búsqueda">
                  <Icon name="x" size="xs" />
                </button>
              ) : null}
            </label>

            {dSearch.trim().length >= 2 ? (
              <div className="lp-results" role="listbox" aria-label="Pedidos encontrados">
                {matches.loading ? <div className="faint" style={{ padding: 10, fontSize: 12.5 }}>Buscando pedidos…</div> : null}
                {!matches.loading && !(matches.data ?? []).length ? (
                  <div className="faint" style={{ padding: 10, fontSize: 12.5 }}>
                    No se encontró en la cola. Puedes escribir el número de pedido abajo manualmente.
                  </div>
                ) : null}
                {(matches.data ?? []).map((o) => (
                  <button key={o.key} type="button" className="lp-hit" onClick={() => pickOrder(o)}>
                    <div className="row" style={{ gap: 6, width: '100%' }}>
                      <b>{orderRefOf(o)}</b>
                      {o.client_ref && o.odoo_name && o.client_ref !== o.odoo_name ? <span className="faint">{o.odoo_name}</span> : null}
                      <BrandTag brand={o.brand} />
                      <span className={`pill ${STAGE_PILL[o.stage]}`} style={{ marginLeft: 'auto' }}>
                        {STAGE_LABEL[o.stage]}
                      </span>
                    </div>
                    <div className="faint" style={{ fontSize: 11.5, textAlign: 'left' }}>
                      {[o.customer_name, o.customer_vat, o.phone, CHANNEL_LABEL[o.channel] ?? o.channel, o.agency ? `Agencia: ${o.agency}` : null].filter(Boolean).join(' · ')}
                    </div>
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {selected ? (
            <div className="lp-picked">
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <span className="pill info">Pedido seleccionado</span>
                <b>{orderRefOf(selected)}</b>
                {selected.odoo_name && selected.odoo_name !== orderRefOf(selected) ? <span className="faint">({selected.odoo_name})</span> : null}
                <BrandTag brand={selected.brand} />
                <span className={`pill ${STAGE_PILL[selected.stage]}`}>{STAGE_LABEL[selected.stage]}</span>
                <button type="button" className="btn xs ghost" style={{ marginLeft: 'auto' }} onClick={() => setSelected(null)}>
                  Desvincular
                </button>
              </div>
              <div className="faint" style={{ fontSize: 12, marginTop: 4 }}>
                {[selected.customer_name, selected.ordered_at ? `Compra: ${dateTime(selected.ordered_at)}` : null, selected.agency ? `Despacho actual: ${selected.agency}` : 'Sin agencia asignada']
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            </div>
          ) : null}

          <form onSubmit={submit} style={{ display: 'grid', gap: 10, marginTop: 12 }}>
            <label className="fl">
              <span>Número de pedido *</span>
              <input
                className="inp"
                required
                value={orderRef}
                onChange={(e) => {
                  setOrderRef(e.target.value);
                  if (selected && e.target.value.trim().toUpperCase() !== orderRefOf(selected).toUpperCase()) setSelected(null);
                }}
                placeholder="Ej. SCU30195 o S76284"
              />
            </label>
            <label className="fl">
              <span>Nombre de quien retira *</span>
              <input className="inp" required value={pickupByName} onChange={(e) => setPickupByName(e.target.value)} placeholder="Titular o persona autorizada en recepción" />
            </label>
            <div className="lp-two">
              <label className="fl">
                <span>Cédula / documento</span>
                <input className="inp" value={pickupByVat} onChange={(e) => setPickupByVat(e.target.value)} placeholder="V-12345678" />
              </label>
              <label className="fl">
                <span>Teléfono</span>
                <input className="inp" value={pickupByPhone} onChange={(e) => setPickupByPhone(e.target.value)} placeholder="0414-..." />
              </label>
            </div>
            <label className="fl">
              <span>Observaciones (opcional)</span>
              <textarea
                className="inp"
                rows={3}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Ej. Cliente esperando en recepción, viene a retirar en vez de envío MRW…"
              />
            </label>
            <div className="row" style={{ gap: 8, marginTop: 4 }}>
              <button type="submit" className="btn pri" disabled={busy || !canCreate}>
                <Icon name="send" size="sm" />
                {busy ? 'Enviando…' : 'Solicitar entrega a Almacén'}
              </button>
              {orderRef || pickupByName || notes ? (
                <button type="button" className="btn ghost" disabled={busy} onClick={clearForm}>
                  Limpiar
                </button>
              ) : null}
            </div>
          </form>
        </section>

        <section className="card lp-list-card">
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
            <h3 style={{ margin: 0, fontSize: 15, flex: 1 }}>Solicitudes de entrega local</h3>
            <div className="seg" role="group" aria-label="Filtro">
              <button aria-pressed={filter === 'pending'} onClick={() => setFilter('pending')}>
                Por entregar <span className="tnum faint">{fmt(c.pending)}</span>
              </button>
              <button aria-pressed={filter === 'pending_odoo'} onClick={() => setFilter('pending_odoo')}>
                Falta Odoo <span className="tnum faint">{fmt(c.pending_odoo)}</span>
              </button>
              <button aria-pressed={filter === 'done'} onClick={() => setFilter('done')}>
                En Odoo <span className="tnum faint">{fmt(c.done)}</span>
              </button>
              <button aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>
                Todas <span className="tnum faint">{fmt(c.total)}</span>
              </button>
            </div>
          </div>

          {list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : null}
          {list.loading && !list.data?.length ? <Loading inline /> : null}
          {!list.loading && !list.error && !rows.length ? (
            <Empty icon="pin" title="Sin solicitudes en esta vista">
              {filter === 'pending' ? 'No hay retiros pendientes por entregar en oficina.' : 'No hay registros en este filtro.'}
            </Empty>
          ) : null}

          {rows.length ? (
            <div className="tbl-wrap" style={{ maxHeight: 540, overflow: 'auto' }}>
              <table className="t">
                <thead>
                  <tr>
                    <th>N.º</th>
                    <th>Pedido</th>
                    <th>Retira</th>
                    <th>Hora</th>
                    <th>Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const st = pickupStatusBadge(r);
                    return (
                      <tr key={r.id} onClick={() => setOpenId(r.id)} style={{ cursor: 'pointer' }} className={openId === r.id ? 'on' : undefined}>
                        <td className="tnum">#{r.number}</td>
                        <td>
                          <div className="row" style={{ gap: 6 }}>
                            <b>{r.order_ref}</b>
                            <BrandTag brand={r.brand} />
                          </div>
                          {r.notes ? <div className="faint" style={{ fontSize: 11.5 }}>{r.notes.slice(0, 70)}</div> : null}
                        </td>
                        <td>
                          <div>{r.pickup_by_name}</div>
                          {r.pickup_by_vat ? <div className="faint" style={{ fontSize: 11.5 }}>{r.pickup_by_vat}</div> : null}
                        </td>
                        <td className="tnum faint" title={dateTime(r.created_at)}>
                          {shortTime(r.created_at)}
                        </td>
                        <td>
                          <span className={`pill ${st.cls}`}>{st.label}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      </div>

      {open ? (
        <LocalPickupDrawer
          r={open}
          names={names}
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
