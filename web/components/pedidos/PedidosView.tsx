'use client';
// Cola de pedidos (Gabriel, 8-dic-2026): every online order of Odoo, Cashea and Shopify in one queue, live for the whole
// team. A pending order moves through «Falta en Odoo» → «Por confirmar» → «Sin despacho» → «En preparación» and is ready
// when it leaves with a guide (Enviado). Read only: the list, the link to the customer's conversation and the detail of
// the three platforms. Data: lib/data/orders.ts (0473).
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../Icon';
import { NewLeadModal } from '../inbox/NewLead';
import { OrderProductsPanel } from './OrderProducts';
import { StockAlert } from './StockAlert';
import { OrderRequests } from '../almacen/OrderRequests';
import { BrandTag, Empty, ErrorState, Loading, useToast } from '../ui';
import { buildXlsx, downloadBlob, type Cell } from '@/lib/xlsx';
import { useSession } from '@/lib/session';
import { useAsync, useDebounced, useNow } from '@/lib/hooks';
import { useRealtime } from '@/lib/realtime';
import { dateTime, fmt, minutesSince, waitTxt } from '@/lib/format';
import {
  fetchOrderDetail,
  fetchOrderQueue,
  fetchOrderQueueAll,
  fetchOrderQueueMeta,
  fetchOrderSummary,
  type OrderDetail,
  type OrderLookup,
  type OrderQueueRow,
  type OrderStage,
  type OrderStageFilter,
} from '@/lib/data/orders';

export const STAGE_LABEL: Record<OrderStage, string> = {
  missing: 'Falta en Odoo',
  draft: 'Por confirmar',
  confirmed: 'Sin despacho',
  preparing: 'En preparación',
  shipped: 'Enviado',
  delivered: 'Entregado',
  returned: 'Devuelto',
  cancelled: 'Cancelado',
};
const STAGE_HINT: Record<string, string> = {
  missing: 'Cashea lo vendió y todavía no hay pedido en Odoo',
  draft: 'Pedido en borrador en Odoo',
  confirmed: 'Embalado y listo para despachar en el WMS de Odoo, todavía no sale (o confirmado sin estado en el WMS)',
  preparing: 'En preparación en el WMS de Odoo (recibido por bodega, preparación, revisión o lista de empaque)',
  shipped_today: 'Salieron hoy con guía',
  notified: 'Pedidos a los que Kenex les mandó por WhatsApp el aviso de envío con la guía MRW',
  stale: 'Pendientes con más de 7 días en su etapa: la mayoría salió por la caja sin despacho en Odoo. Revisar aparte.',
};
export const STAGE_PILL: Record<OrderStage, string> = {
  missing: 'bad',
  draft: 'warn',
  confirmed: 'warn',
  preparing: 'info',
  shipped: 'ok',
  delivered: 'ok',
  returned: 'bad',
  cancelled: 'line',
};
export const CHANNEL_LABEL: Record<string, string> = {
  cashea_app: 'Cashea app',
  cashea_web: 'Cashea web',
  cashea_link: 'Link de Cashea',
  shopify: 'Tienda web',
  whatsapp: 'WhatsApp',
  mercadolibre: 'MercadoLibre',
  corporativo: 'Corporativo',
  otro: 'Otro',
};
const PENDING: OrderStage[] = ['missing', 'draft', 'preparing', 'confirmed'];
// «Pedidos» in the name: the number was read as conversations waiting for an advisor (cliente, 9-dic-2026)
const PENDING_LABEL = 'Pedidos pendientes';
const TABS: { key: OrderStageFilter; label: string }[] = [
  { key: 'pending', label: PENDING_LABEL },
  { key: 'missing', label: STAGE_LABEL.missing },
  { key: 'draft', label: STAGE_LABEL.draft },
  { key: 'preparing', label: STAGE_LABEL.preparing },
  { key: 'confirmed', label: STAGE_LABEL.confirmed },
  { key: 'shipped_today', label: 'Listos hoy' },
  { key: 'shipped', label: 'Enviados' },
  { key: 'notified', label: 'Con aviso MRW' },
  { key: 'cancelled', label: 'Cancelados' },
  { key: 'stale', label: 'Más de 7 días' },
];
const FIN_LABEL: Record<string, string> = { PAID: 'Pagado', PENDING: 'Pago pendiente', AUTHORIZED: 'Autorizado', PARTIALLY_PAID: 'Pago parcial', REFUNDED: 'Reembolsado', VOIDED: 'Anulado', PARTIALLY_REFUNDED: 'Reembolso parcial' };

/** Age color of a pending stage: under a day fine, 1–2 days warning, more than 2 days late. */
const ageClass = (m: number) => (m < 1440 ? '' : m < 2880 ? 'warn' : 'bad');
const money = (n: number | null | undefined, cur: string | null | undefined) =>
  n == null ? '—' : `${cur === 'USD' ? 'US$' : cur === 'Bs.' || cur === 'VES' ? 'Bs.' : (cur ?? '')} ${fmt(n, 2)}`.trim();
const orderTitle = (r: Pick<OrderQueueRow, 'odoo_name' | 'client_ref' | 'cashea_order_id'>) =>
  r.client_ref ?? r.odoo_name ?? (r.cashea_order_id ? `Cashea ${r.cashea_order_id}` : '—');

export function PedidosView() {
  const s = useSession();
  const now = useNow(60_000);
  const [stage, setStage] = useState<OrderStageFilter>('pending');
  const [channel, setChannel] = useState<string>('');
  const [q, setQ] = useState('');
  const dq = useDebounced(q, 350);
  // ⌘K opens /pedidos?q=<order>: the search box takes it (also when already on this page)
  const urlQ = useSearchParams().get('q');
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sync the box with the link that opened the page
    if (urlQ) setQ(urlQ);
  }, [urlQ]);
  const [open, setOpen] = useState<OrderQueueRow | null>(null);
  const [showProducts, setShowProducts] = useState(false);
  // 9-dic: customers of an order without a conversation → new lead with a template (Inbox «Nuevo lead» flow)
  const [writeTo, setWriteTo] = useState<OrderQueueRow | null>(null);
  const canWrite = s.can('conversaciones', 'create') && s.can('plantillas', 'send');
  const brand = s.brand === 'all' ? null : s.brand;

  const list = useAsync(() => fetchOrderQueue(s.country, { stage, brand, channel: channel || null, q: dq }), [s.country, stage, brand, channel, dq], []);
  const summary = useAsync(() => fetchOrderSummary(s.country, brand, channel || null), [s.country, brand, channel], []);
  const meta = useAsync(() => fetchOrderQueueMeta(s.country), [s.country], null);

  // the guardian updates order_queue_meta once per sync (every minute): refetch quietly, at most every 20 s
  const last = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const live = useRealtime('orders-queue', [{ table: 'order_queue_meta', event: 'UPDATE', filter: `country=eq.${s.country}` }], () => {
    const run = () => {
      last.current = Date.now();
      list.reload();
      summary.reload();
      meta.reload();
    };
    const wait = 20_000 - (Date.now() - last.current);
    if (timer.current) return;
    if (wait <= 0) run();
    else timer.current = setTimeout(() => {
      timer.current = null;
      run();
    }, wait);
  });
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const counts = useMemo(() => new Map((summary.data ?? []).map((c) => [c.stage, c])), [summary.data]);
  const pendingTotal = PENDING.reduce((a, k) => a + (counts.get(k)?.n ?? 0), 0);
  const late = PENDING.reduce((a, k) => a + (counts.get(k)?.over_48h ?? 0), 0);
  const rows = list.data ?? [];
  const toast = useToast();
  const [exporting, setExporting] = useState<number | null>(null);
  const exportXlsx = async () => {
    if (exporting != null) return;
    setExporting(0);
    try {
      const all = await fetchOrderQueueAll(s.country, { stage, brand, channel: channel || null, q: dq }, setExporting);
      const tab = dq ? 'busqueda' : (TABS.find((t) => t.key === stage)?.label ?? stage);
      downloadBlob(buildXlsx([ordersSheet(all)]), `kenex-pedidos-${s.country}-${slug(tab)}${brand ? `-${brand}` : ''}${channel ? `-${channel}` : ''}-${new Date().toISOString().slice(0, 10)}.xlsx`);
      toast(`Listo: ${fmt(all.length)} pedidos en Excel`);
    } catch (e) {
      toast(`No se pudo exportar: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setExporting(null);
    }
  };
  const syncAge = meta.data?.synced_at ? minutesSince(meta.data.synced_at, now) : null;

  return (
    <div className="page oq">
      <div className="ph-title">
        <div>
          <h2>Pedidos</h2>
          <p>
            Todos los pedidos en línea (Cashea, tienda web, WhatsApp y MercadoLibre) en una sola cola, con los datos de Odoo, Cashea y Shopify. Un pedido está listo cuando sale del
            almacén con guía. Se actualiza solo cada minuto.
          </p>
        </div>
        <div className="row" style={{ gap: 8, alignItems: 'center' }}>
          <span className={`oq-live ${live === 'live' ? 'on' : ''}`} title={meta.data?.synced_at ? `Última sincronización: ${dateTime(meta.data.synced_at)}` : undefined}>
            <span className="dot" />
            {syncAge == null ? 'Sin sincronizar' : syncAge <= 1 ? 'Al día' : `Hace ${waitTxt(syncAge)}`}
          </span>
          <button
            className="iconbtn"
            onClick={() => {
              list.reload();
              summary.reload();
              meta.reload();
            }}
            aria-label="Actualizar pedidos"
          >
            <Icon name="refresh" size="sm" />
          </button>
        </div>
      </div>
      {meta.data?.last_error ? <ErrorState compact error={`La última sincronización falló: ${meta.data.last_error}`} /> : null}

      <StockAlert
        country={s.country}
        brand={brand}
        onShowProducts={() => {
          setStage('pending');
          setShowProducts(true);
        }}
      />
      <div className="oq-kpis grouped" role="group" aria-label="Etapas de la cola">
        <button className={`kpi ${stage === 'pending' ? 'on' : ''}`} onClick={() => setStage('pending')} aria-pressed={stage === 'pending'}>
          <span className="k">{PENDING_LABEL}</span>
          <span className="v">{fmt(pendingTotal)}</span>
          <span className={`oq-sub ${late ? 'bad' : ''}`}>{late ? `${fmt(late)} con más de 48 h` : 'Ninguno con más de 48 h'}</span>
          {counts.get('stale')?.n ? <span className="oq-sub">Últimos 7 días · {fmt(counts.get('stale')!.n)} más viejos aparte</span> : null}
        </button>
        {/* 9-dic (Gabriel): Ventas responde por Falta en Odoo y Por confirmar; Almacén por En preparación, Sin despacho y Listos hoy */}
        {(
          [
            ['ventas', 'Ventas', ['missing', 'draft']],
            ['almacen', 'Almacén', ['preparing', 'confirmed']],
          ] as const
        ).map(([area, title, keys]) => (
          <div key={area} className={`oq-area ${area}`} role="group" aria-label={title}>
            <span className="oq-area-h">{title}</span>
            <div className="oq-area-cards">
              {keys.map((k) => {
                const c = counts.get(k);
                const age = c?.oldest ? minutesSince(c.oldest, now) : 0;
                return (
                  <button key={k} className={`kpi ${stage === k ? 'on' : ''}`} onClick={() => setStage(k)} aria-pressed={stage === k} title={STAGE_HINT[k]}>
                    <span className="k">{STAGE_LABEL[k]}</span>
                    <span className="v">{fmt(c?.n ?? 0)}</span>
                    <span className={`oq-sub ${c?.n ? ageClass(age) : ''}`}>{c?.n ? `El más antiguo: ${waitTxt(age)}` : '—'}</span>
                  </button>
                );
              })}
              {area === 'almacen' ? (
                <button className={`kpi ${stage === 'shipped_today' ? 'on' : ''}`} onClick={() => setStage('shipped_today')} aria-pressed={stage === 'shipped_today'} title={STAGE_HINT.shipped_today}>
                  <span className="k">Listos hoy</span>
                  <span className="v ok">{fmt(counts.get('shipped_today')?.n ?? 0)}</span>
                  <span className="oq-sub">Salieron con guía</span>
                </button>
              ) : null}
            </div>
          </div>
        ))}
      </div>

      <div className="row oq-filters">
        <div className="seg" role="group" aria-label="Etapa">
          {TABS.map((t) => (
            <button key={t.key} aria-pressed={!dq && stage === t.key} onClick={() => setStage(t.key)} title={STAGE_HINT[t.key]}>
              {t.label}
              {t.key === 'stale' && counts.get('stale')?.n ? <span className="oq-tabn">{fmt(counts.get('stale')!.n)}</span> : null}
            </button>
          ))}
        </div>
        <select value={channel} onChange={(e) => setChannel(e.target.value)} aria-label="Canal">
          <option value="">Canal: todos</option>
          {Object.entries(CHANNEL_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <button className={`btn sm ${showProducts ? 'pri' : ''}`} onClick={() => setShowProducts((v) => !v)} aria-pressed={showProducts} title="Suma por producto de los pedidos de este filtro">
          <Icon name="bag" size="sm" />
          Productos
        </button>
        <button className="btn sm" onClick={exportXlsx} disabled={exporting != null} title="Descarga en Excel todos los pedidos del filtro actual (etapa, canal, marca y búsqueda)">
          <Icon name="download" size="sm" />
          {exporting != null ? `Exportando… ${exporting ? fmt(exporting) : ''}` : 'Excel'}
        </button>
        <label className="oq-search">
          <Icon name="search" size="sm" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Pedido, Cashea, cédula, teléfono, guía o nombre" aria-label="Buscar pedido" />
          {q ? (
            <button className="iconbtn" onClick={() => setQ('')} aria-label="Limpiar búsqueda">
              <Icon name="x" size="xs" />
            </button>
          ) : null}
        </label>
      </div>
      {dq ? <p className="faint oq-note">Buscando en todas las etapas.</p> : null}
      {!dq && stage === 'stale' ? <p className="faint oq-note">{STAGE_HINT.stale}</p> : null}

      {showProducts ? (
        <OrderProductsPanel country={s.country} filters={{ stage, brand, channel: channel || null, q: dq }} label={dq ? 'búsqueda' : (TABS.find((t) => t.key === stage)?.label ?? STAGE_LABEL[stage as keyof typeof STAGE_LABEL] ?? String(stage))} />
      ) : null}
      {list.error ? <ErrorState error={`No se pudo cargar la cola: ${list.error}`} onRetry={list.reload} /> : null}
      {list.loading && !list.data?.length ? <Loading /> : null}
      {!list.loading && !list.error && !rows.length ? (
        <Empty icon="truck" title={dq ? 'Ningún pedido coincide' : 'No hay pedidos en esta etapa'}>
          {dq ? 'Prueba con el número de Odoo (S…), el de la tienda (SCU…/SCA…), el de Cashea, la cédula o el teléfono.' : null}
        </Empty>
      ) : null}
      {rows.length ? (
        <div className="card oq-table">
          <table className="t">
            <thead>
              <tr>
                <th>Pedido</th>
                <th>Cliente</th>
                <th>Canal</th>
                <th>Etapa</th>
                <th>Despacho</th>
                <th className="r">Monto</th>
                <th>Lead</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const m = minutesSince(r.stage_since, now);
                const pending = PENDING.includes(r.stage) && stage !== 'stale';
                return (
                  <tr key={r.key} className={open?.key === r.key ? 'on' : ''} onClick={() => setOpen(r)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setOpen(r)}>
                    <td>
                      <div className="oq-ref">
                        {r.urgent ? <span className="pill bad">Urgente</span> : null}
                        <b>{orderTitle(r)}</b>
                      </div>
                      <div className="faint oq-small">
                        {[r.client_ref && r.odoo_name ? r.odoo_name : null, r.cashea_order_id && (r.client_ref || r.odoo_name) ? `Cashea ${r.cashea_order_id}` : null, r.ordered_at ? dateTime(r.ordered_at) : null]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                    </td>
                    <td className="oq-cust">
                      <div>{r.customer_name ?? <span className="faint">Sin datos (falta en Odoo)</span>}</div>
                      <div className="faint oq-small">{[r.customer_vat, r.phone].filter(Boolean).join(' · ')}</div>
                    </td>
                    <td>
                      <div className="row" style={{ gap: 6 }}>
                        <BrandTag brand={r.brand} />
                        <span>{CHANNEL_LABEL[r.channel] ?? r.channel}</span>
                      </div>
                      {r.shop_financial_status ? <div className="faint oq-small">{FIN_LABEL[r.shop_financial_status] ?? r.shop_financial_status}</div> : null}
                    </td>
                    <td>
                      <span className={`pill ${STAGE_PILL[r.stage]}`}>{STAGE_LABEL[r.stage]}</span>
                      <div className={`oq-small oq-age ${pending ? ageClass(m) : ''}`}>{pending ? `hace ${waitTxt(m)}` : dateTime(r.stage_since)}</div>
                    </td>
                    <td>
                      {r.agency || r.tracking_code ? (
                        <>
                          <div>{r.agency ?? '—'}</div>
                          <div className="faint oq-small">{[r.tracking_code, r.tracking_status].filter(Boolean).join(' · ')}</div>
                          <NoticePill r={r} />
                        </>
                      ) : r.dispatch_name ? (
                        <span className="faint">{r.tracking_status ?? 'Pendiente'} · sin agencia</span>
                      ) : (
                        <span className="faint">—</span>
                      )}
                    </td>
                    <td className="r">{money(r.amount, r.currency)}</td>
                    <td onClick={(e) => e.stopPropagation()}>
                      {r.conversation_id ? (
                        <Link className="oq-lead" href={`/inbox?c=${r.conversation_id}`} title="Abrir la conversación del cliente">
                          <Icon name="msg" size="xs" />#{r.conversation_number}
                          {r.assignee_name ? <span className="faint"> · {r.assignee_name.split(' ')[0]}</span> : null}
                        </Link>
                      ) : canWrite && r.phone ? (
                        <button type="button" className="btn xs" onClick={() => setWriteTo(r)} title="Crear el lead y escribirle por WhatsApp con una plantilla">
                          <Icon name="wa" size="xs" />
                          Escribir
                        </button>
                      ) : (
                        <span className="faint">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {rows.length >= 300 ? <p className="faint oq-note">Se muestran los 300 más antiguos. Filtra por canal o busca para ver otros.</p> : null}
        </div>
      ) : null}
      {open ? <OrderDrawer row={open} onClose={() => setOpen(null)} /> : null}
      {writeTo ? (
        <NewLeadModal
          onClose={() => setWriteTo(null)}
          preset={{
            name: writeTo.customer_name,
            phone: writeTo.phone,
            brand: writeTo.brand,
            vertical: 'pedidos',
            order: writeTo.odoo_name || writeTo.client_ref ? { ref: (writeTo.odoo_name || writeTo.client_ref) as string, odoo_order_id: writeTo.odoo_id } : null,
          }}
        />
      ) : null}
    </div>
  );
}

function KV({ rows }: { rows: Array<[string, React.ReactNode]> }) {
  const shown = rows.filter(([, v]) => v !== null && v !== undefined && v !== '' && v !== false);
  if (!shown.length) return null;
  return (
    <div className="oq-kv">
      {shown.map(([k, v]) => (
        <div key={k} style={{ display: 'contents' }}>
          <span className="faint">{k}</span>
          <span>{v}</span>
        </div>
      ))}
    </div>
  );
}

const isUrl = (v: string) => /^https?:\/\//i.test(v);

/**
 * Detail of one order from Odoo, Shopify and Cashea. From /pedidos it gets the queue row; from the inbox card (8-dic,
 * Gabriel) it gets the order number and the conversation, and the queue row comes back from the server when the order is in it.
 */
export function OrderDrawer({
  row: queueRow,
  lookup,
  inConversation,
  onClose,
}: {
  row?: OrderQueueRow;
  lookup?: OrderLookup;
  inConversation?: boolean;
  onClose: () => void;
}) {
  const d = useAsync<OrderDetail>(() => fetchOrderDetail(queueRow ? queueRow.key : lookup!), [queueRow?.key, lookup?.ref, lookup?.conversationId, lookup?.cashea], null);
  const row: OrderQueueRow | null = queueRow ?? d.data?.order ?? null;
  const title = row ? orderTitle(row) : (lookup?.ref ?? '—');
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const o = d.data?.odoo;
  const sh = d.data?.shopify;
  const ca = d.data?.cashea;
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="drawer oq-drawer" role="dialog" aria-modal="true" aria-label={`Pedido ${title}`}>
        <div className="dh">
          <Icon name="truck" />
          <h3>
            {title} {row ? <span className={`pill ${STAGE_PILL[row.stage]}`}>{STAGE_LABEL[row.stage]}</span> : null}
          </h3>
          {row?.conversation_id && !inConversation ? (
            <Link className="btn xs" href={`/inbox?c=${row.conversation_id}`}>
              <Icon name="msg" size="xs" />
              Conversación #{row.conversation_number}
            </Link>
          ) : null}
          <button className="iconbtn" onClick={onClose} aria-label="Cerrar">
            <Icon name="x" />
          </button>
        </div>
        <div className="db">
          {row ? (
            <section className="oq-sec">
              <h4>Resumen</h4>
              <KV
                rows={[
                  ['Cliente', row.customer_name],
                  ['Cédula / RIF', row.customer_vat],
                  ['Teléfono', row.phone],
                  ['Correo', row.email],
                  ['Canal', [CHANNEL_LABEL[row.channel] ?? row.channel, row.source].filter(Boolean).join(' · ')],
                  ['Fecha de compra', row.ordered_at ? dateTime(row.ordered_at) : null],
                  ['Monto', money(row.amount, row.currency)],
                  ['En esta etapa desde', dateTime(row.stage_since)],
                  ['Asesor del lead', inConversation ? null : row.assignee_name],
                ]}
              />
            </section>
          ) : !d.loading && d.data ? (
            <p className="faint oq-note">No está en la cola de pedidos en línea (tienda física, otro almacén o anterior al 3-nov): datos en vivo de las plataformas.</p>
          ) : null}
          {d.loading ? <Loading label="Consultando Odoo, Shopify y Cashea…" /> : null}
          {d.error ? <ErrorState compact error={d.error} onRetry={d.reload} /> : null}
          {d.data?.errors?.length ? <ErrorState compact error={`No respondió: ${d.data.errors.join(' · ')}`} onRetry={d.reload} /> : null}

          {row?.key ? <OrderRequests orderKey={row.key} odooId={row.odoo_id ?? null} /> : null}
          {o ? (
            <section className="oq-sec">
              <h4>
                Odoo <span className="faint">· {o.name}</span>
              </h4>
              <KV
                rows={[
                  ['Estado', o.state],
                  ['Fecha', o.date],
                  ['Total', money(o.total, o.currency)],
                  ['Estado en WMS', o.fields?.find((f) => f.label === 'Estado en WMS')?.value ?? null],
                  ['Factura', [o.invoice.status, ...o.invoice.invoices.map((i) => `${i.number} (${i.payment})`)].filter(Boolean).join(' · ')],
                ]}
              />
              {o.fields?.length ? (
                <details className="oq-more">
                  <summary>Todos los campos del pedido en Odoo ({fmt(o.fields.length)})</summary>
                  <KV rows={o.fields.map((f) => [f.label, f.value] as [string, string])} />
                </details>
              ) : null}
              {o.lines.length ? (
                <ul className="oq-lines">
                  {o.lines.map((l, i) => (
                    <li key={i}>
                      <b>{fmt(l.qty)}×</b> {l.name} {l.code ? <code>{l.code}</code> : null}
                    </li>
                  ))}
                </ul>
              ) : null}
              {o.dispatches.map((x) => (
                <div key={x.name} className="oq-disp">
                  <div className="row" style={{ gap: 8, alignItems: 'center', marginBottom: 6 }}>
                    <b>{x.name}</b>
                    <span className={`pill ${x.shipped ? 'ok' : 'info'}`}>{x.status ?? (x.shipped ? 'Enviado' : 'Pendiente')}</span>
                    {x.urgent ? <span className="pill bad">Urgente</span> : null}
                    {x.trip_type && x.trip_type !== 'delivery' ? <span className="pill line">{x.trip_type === 'resend' ? 'Reenvío' : 'Retiro'}</span> : null}
                  </div>
                  <KV
                    rows={[
                      ['Agencia', [x.agency, x.category].filter(Boolean).join(' · ')],
                      ['Guía', x.tracking_code],
                      ['Número MRW', x.mrw_number],
                      ['Salió', x.left_at],
                      ['Registrado', x.date],
                      ['Envía', x.sender],
                      ['Pagado', x.paid ? 'Sí' : null],
                      ['Entrega local', x.local ? 'Sí' : null],
                      ['Motivo', x.followup_reason],
                      ['Recibe', [x.customer, x.vat, x.phone].filter(Boolean).join(' · ')],
                      ['Dirección', x.address],
                      ['Mapa', x.maps_url ? <a href={x.maps_url} target="_blank" rel="noreferrer">Abrir en Google Maps</a> : null],
                      ['Prioridad', x.priority],
                      ['Embalaje', x.packaging],
                      ['Vuelto', x.change],
                      ['Observaciones', x.note],
                      ['Etiqueta', x.label_url ? <a href={x.label_url} target="_blank" rel="noreferrer">Ver foto de la guía</a> : null],
                    ]}
                  />
                </div>
              ))}
              {!o.dispatches.length && o.pickings.length ? (
                <p className="faint">Sin despacho. Transferencia {o.pickings.map((p) => `${p.picking} (${p.state})`).join(', ')}.</p>
              ) : null}
              {!o.dispatches.length && !o.pickings.length ? <p className="faint">Todavía no tiene despacho en Odoo.</p> : null}
            </section>
          ) : !d.loading && row?.stage === 'missing' ? (
            <section className="oq-sec">
              <h4>Odoo</h4>
              <p className="faint">Este pedido de Cashea todavía no existe en Odoo.</p>
            </section>
          ) : null}

          {sh ? (
            <section className="oq-sec">
              <h4>
                Shopify <span className="faint">· {sh.name}</span>
              </h4>
              <KV
                rows={[
                  ['Pago', [FIN_LABEL[sh.financial_status ?? ''] ?? sh.financial_status, sh.gateways.join(', ')].filter(Boolean).join(' · ')],
                  ['Total', sh.total ? money(sh.total.amount, sh.total.currency) : null],
                  ['Envío', sh.shipping.join(' · ')],
                  ['Dirección', sh.address],
                  ['Creado', dateTime(sh.created_at)],
                ]}
              />
              {sh.items.length ? (
                <ul className="oq-lines">
                  {sh.items.map((l, i) => (
                    <li key={i}>
                      <b>{fmt(l.qty)}×</b> {l.name} {l.sku ? <code>{l.sku}</code> : null}
                    </li>
                  ))}
                </ul>
              ) : null}
              {sh.note.length ? (
                <details className="oq-note-d">
                  <summary>Datos del checkout ({sh.note.length})</summary>
                  <KV rows={sh.note.map((n) => [n.key, isUrl(n.value) ? <a href={n.value} target="_blank" rel="noreferrer">Abrir</a> : n.value])} />
                </details>
              ) : null}
            </section>
          ) : null}

          {ca ? (
            <section className="oq-sec">
              <h4>
                Cashea <span className="faint">· {ca.order_id}</span>
              </h4>
              <KV
                rows={[
                  ['Canal', [ca.channel, ca.store].filter(Boolean).join(' · ')],
                  ['Estado', ca.status],
                  ['Entrega en Cashea', [ca.delivery_status, ca.delivery_type].filter(Boolean).join(' · ')],
                  ['Monto', ca.amount != null ? money(ca.amount, 'USD') : null],
                  ['Compra', dateTime(ca.created_at)],
                  ['Anulada', ca.cancelled ? [ca.cancelled.by, ca.cancelled.reason, ca.cancelled.at ? dateTime(ca.cancelled.at) : null].filter(Boolean).join(' · ') : null],
                  ['Datos de Cashea al', ca.synced_at ? dateTime(ca.synced_at) : null],
                ]}
              />
              {ca.products?.length ? (
                <ul className="oq-lines">
                  {ca.products.map((p, i) => (
                    <li key={i}>
                      <b>{fmt(p.qty)}×</b> {p.name}
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          ) : null}
        </div>
      </aside>
    </div>
  );
}

const NOTICE_PILL: Record<string, { label: string; cls: string }> = {
  pending: { label: 'Aviso: esperando guía', cls: 'warn' },
  sent: { label: 'Aviso enviado', cls: 'info' },
  delivered: { label: 'Aviso entregado', cls: 'info' },
  read: { label: 'Aviso leído', cls: 'ok' },
  failed: { label: 'Aviso falló', cls: 'bad' },
  skipped: { label: 'Aviso no enviado', cls: 'line' },
};
/** Shipping notice of the order (0492): sent / delivered / read / failed, and whether the customer answered. */
function NoticePill({ r }: { r: OrderQueueRow }) {
  if (!r.notice_status) return null;
  const p = NOTICE_PILL[r.notice_status] ?? { label: r.notice_status, cls: 'line' };
  return (
    <div className="oq-small" style={{ marginTop: 2 }} title={`Aviso de envío por WhatsApp${r.notice_guide ? ` con la guía ${r.notice_guide}` : ''} · ${dateTime(r.notice_at)}`}>
      <span className={`pill ${p.cls}`}>
        <Icon name="wa" size="xs" />
        {p.label}
      </span>
      {r.notice_replied ? <span className="pill ok" style={{ marginLeft: 4 }}>Respondió</span> : null}
    </div>
  );
}

const slug = (t: string) =>
  t
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
const xdate = (iso: string | null) => (iso ? new Date(iso).toLocaleString('es-VE', { timeZone: 'America/Caracas', dateStyle: 'short', timeStyle: 'short' }) : null);

/** One row per order, with what the table shows plus the contact and shipping data. */
function ordersSheet(rows: OrderQueueRow[]) {
  const head: Cell[] = [
    'Pedido Odoo', 'Ref. tienda', 'Cashea', 'Marca', 'Canal', 'Etapa', 'En la etapa desde', 'Fecha del pedido', 'Cliente', 'Cédula', 'Teléfono', 'Correo',
    'Monto', 'Moneda', 'Pago (tienda)', 'Pagado', 'Despacho', 'Agencia', 'Guía', 'Estado del envío', 'Urgente', 'Dirección', 'Conversación', 'Estado conversación',
    'Asesor', 'Aviso MRW', 'Aviso enviado', 'Guía del aviso', 'Respondió el aviso',
  ];
  const body: Cell[][] = rows.map((r) => [
    r.odoo_name, r.client_ref, r.cashea_order_id != null ? String(r.cashea_order_id) : null, r.brand, CHANNEL_LABEL[r.channel] ?? r.channel, STAGE_LABEL[r.stage] ?? r.stage,
    xdate(r.stage_since), xdate(r.ordered_at), r.customer_name, r.customer_vat, r.phone, r.email,
    r.amount != null ? Number(r.amount) : null, r.currency, r.shop_financial_status ? (FIN_LABEL[r.shop_financial_status] ?? r.shop_financial_status) : null,
    r.paid == null ? null : r.paid ? 'Sí' : 'No', r.dispatch_name, r.agency, r.tracking_code, r.tracking_status, r.urgent ? 'Sí' : null, r.delivery_address,
    r.conversation_number != null ? `#${r.conversation_number}` : null, r.conversation_status, r.assignee_name,
    r.notice_status ? (NOTICE_TXT[r.notice_status] ?? r.notice_status) : null, xdate(r.notice_at), r.notice_guide, r.notice_replied == null ? null : r.notice_replied ? 'Sí' : 'No',
  ]);
  return { name: 'Pedidos', rows: [head, ...body], widths: [12, 12, 12, 8, 14, 15, 16, 16, 26, 12, 15, 24, 10, 8, 14, 8, 12, 12, 18, 16, 8, 40, 12, 14, 18, 18, 16, 18, 10] };
}
const NOTICE_TXT: Record<string, string> = { pending: 'Esperando guía', sent: 'Enviado', delivered: 'Entregado', read: 'Leído', failed: 'Falló', skipped: 'No enviado' };
