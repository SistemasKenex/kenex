'use client';
// Cola de pedidos (Gabriel, 8-dic-2026): every online order of Odoo, Cashea and Shopify in one queue, live for the whole
// team. A pending order moves through «Falta en Odoo» → «Por confirmar» → «Sin despacho» → «En preparación» and is ready
// when it leaves with a guide (Enviado). Read only: the list, the link to the customer's conversation and the detail of
// the three platforms. Data: lib/data/orders.ts (0473).
import { AgencyValue } from '../AgencyValue';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../Icon';
import { NewLeadModal } from '../inbox/NewLead';
import { OrderProductsPanel } from './OrderProducts';
import { ProductOrdersModal, type SelectedProductModalInfo } from './ProductOrdersModal';
import { StockAlert } from './StockAlert';
import { TopProducts } from './TopProducts';
import { SalesByChannel } from './SalesByChannel';
import { OrderRequests } from '../almacen/OrderRequests';
import { fetchOpenDeliveryChanges, warehouseOpsChanges, type WarehouseRequest } from '@/lib/data/warehouse';
import { ResolveMissingModal, ResolvedMissingPanel } from './ResolveMissing';
import { BrandTag, Empty, ErrorState, Loading, Pager, SortTh, useToast, type SortDir } from '../ui';
import { PAGE_SIZES, usePageSize } from '@/lib/pageSizePref';
import { buildXlsx, downloadBlob, type Cell } from '@/lib/xlsx';
import { useSession } from '@/lib/session';
import { useAsync, useDebounced, useNow } from '@/lib/hooks';
import { useRealtime } from '@/lib/realtime';
import { dateTime, fmt, minutesSince, money, waitTxt } from '@/lib/format';
import { isClosedInSearch, searchEmpty, searchNote, searchStage, searchToggleLabel, type OrderSearchScope } from '@/lib/orderSearch';
import {
  fetchOrderDetail,
  fetchOrderQueueAll,
  fetchOrderQueueMeta,
  fetchOrderQueuePage,
  fetchOrderSummary,
  type OrderDetail,
  type OrderLookup,
  type OrderQueueRow,
  type OrderQueueSortKey,
  type OrderStage,
  type OrderStageFilter,
  isDraftYuca,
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
  draft: 'Pedido en borrador en Odoo con Estado en WMS asignado, o confirmado que todavía no pasó al almacén (sin Estado en WMS ni despacho). Excluye cotizaciones vacías sin WMS, las que no tienen inventario («Atascados por confirmar») y los Atascados.',
  confirmed: 'Embalado y listo para despachar en el WMS de Odoo con menos de 72 h (excluye «Entrega en Oficina», que pasa a Retiro en oficina; los de +72 h pasan a Atascados de Almacén; los sin stock a Atascados de Ventas).',
  preparing: 'En preparación en el WMS de Odoo con menos de 72 h (los de +72 h pasan a Atascados de Almacén; los sin stock a Atascados de Ventas).',
  office_pickup: 'Retiro en oficina: pedidos de «Entrega en Oficina» ya listos en WMS (Listo para Despachar, con stock) esperando a que el cliente los retire (últimos 7 días). Los sombreados en aguamarina ya figuran como entregados en Cashea y solo falta actualizar el despacho en Odoo.',
  yucas_draft: 'Atascados por confirmar: pedidos en borrador (últimos 7 días) que Odoo no puede cubrir con el inventario de (0114) ONLINE. Junto a la etapa se ve qué producto falta. Al confirmarlos en Odoo pasan a «Atascados (sin stock)».',
  yucas: 'Atascados de Ventas: pedidos ya confirmados (sin pasar al almacén, En preparación o Sin despacho; últimos 7 días) sin inventario reservado en (0114) ONLINE. Los que aún no se confirman van en «Atascados por confirmar».',
  yucas_almacen: 'Atascados de Almacén: pedidos en En preparación o Sin despacho con stock disponible que ya superaron 72 horas (entre 72 h y 7 días) sin salir despachados. Excluye «Entrega en Oficina» listos en espera de retiro.',
  shipped_today: 'Salieron hoy con guía',
  notified: 'Pedidos a los que Kenex les mandó por WhatsApp el aviso de envío con la guía MRW',
  stale: 'Pendientes con más de 7 días en su etapa: la mayoría salió por la caja sin despacho en Odoo. Revisar aparte.',
};
type KpiCardId = 'pending' | 'missing' | 'draft' | 'preparing' | 'confirmed' | 'office_pickup' | 'yucas_draft' | 'yucas' | 'yucas_almacen' | 'shipped_today';
const KPI_INFO: Record<KpiCardId, { title: string; origin: string; rule: string; note?: string; align?: 'left' | 'right' }> = {
  pending: {
    title: 'Pedidos pendientes',
    origin: 'Odoo (almacén (0114) ONLINE), Cashea (app, web y link) y Shopify (tiendas Cubitt y Casio), sincronizados cada minuto.',
    rule: 'Suma exacta de: Ventas (Falta en Odoo + Por confirmar + Atascados por confirmar + Atascados sin stock) + Almacén (En preparación + Sin despacho + Retiro en oficina + Atascados +72 h).',
    note: 'Solo cuenta pedidos con menos de 7 días en su etapa actual; los más viejos se separan en «Más de 7 días».',
    align: 'left',
  },
  missing: {
    title: 'Falta en Odoo',
    origin: 'Espejo de órdenes aprobadas en Cashea cruzado contra sale.order de Odoo (almacén ONLINE).',
    rule: 'Órdenes de Cashea (últimos 7 días) que todavía no tienen pedido creado en Odoo.',
    note: 'Responsable: Ventas (cargar el pedido en Odoo). Si ya está en Odoo con otro número o la orden se canceló, «Resolver» la saca de aquí; se puede devolver desde «Resueltas a mano».',
    align: 'left',
  },
  draft: {
    title: 'Por confirmar',
    origin: 'Pedidos de venta (sale.order) en Odoo del almacén (0114) ONLINE.',
    rule: 'Pedidos en estado Borrador (draft), Enviado (sent) o Preventa (presale) de los últimos 7 días que ya tienen Estado en WMS, y pedidos confirmados que todavía no pasaron al almacén (sin Estado en WMS ni despacho) y tienen stock en ONLINE.',
    note: 'Excluye cotizaciones en borrador sin Estado en WMS (en armado), los borradores sin inventario, que van a «Atascados por confirmar», y los confirmados sin stock, que van a «Atascados (sin stock)». Responsable: Ventas (completar el pedido y pasarlo al almacén).',
    align: 'left',
  },
  yucas_draft: {
    title: 'Atascados por confirmar · Ventas',
    origin: 'Pedidos de venta (sale.order) en borrador e inventario (product.product) del almacén (0114) ONLINE en Odoo, actualizados cada minuto.',
    rule: 'Pedidos en Borrador, Enviado o Preventa de los últimos 7 días, con Estado en WMS, en los que el inventario pronosticado de algún producto no alcanza para la cantidad pedida.',
    note: 'Responsable: Ventas (ofrecer reemplazo o gestionar reposición antes de confirmar). Al confirmarse en Odoo pasan a «Atascados (sin stock)».',
    align: 'left',
  },
  yucas: {
    title: 'Atascados · Ventas (sin stock)',
    origin: 'Transferencias de salida abiertas (stock.picking) e inventario (product.product) del almacén (0114) ONLINE en Odoo, actualizados cada minuto.',
    rule: 'Pedidos confirmados (sin pasar al almacén, «En preparación» o «Sin despacho») cuya entrega abierta en Odoo no tiene stock reservado (últimos 7 días).',
    note: 'Responsable: Ventas (contactar al cliente, ofrecer reemplazo o gestionar reposición). Los pedidos sin confirmar van en «Atascados por confirmar».',
    align: 'left',
  },
  preparing: {
    title: 'En preparación (≤ 72 h)',
    origin: 'sale.order + campo «Estado en WMS» + stock.picking + logistics.dispatch de Odoo (0114) ONLINE.',
    rule: 'Pedidos confirmados con stock disponible en Recibido por bodega, Preparación, Revisión o Lista de empaque ingresados en las últimas 72 horas.',
    note: 'Los que superan 72 horas pasan automáticamente a «Atascados (+72 h)» de Almacén; los sin stock van a «Atascados (sin stock)» de Ventas.',
    align: 'left',
  },
  confirmed: {
    title: 'Sin despacho (≤ 72 h)',
    origin: 'sale.order + «Estado en WMS» + logistics.dispatch de Odoo (0114) ONLINE.',
    rule: 'Pedidos confirmados con stock disponible en «Listo para Despachar» con menos de 72 horas sin salir despachados. Excluye «Entrega en Oficina» (van a Retiro en oficina). Los confirmados sin Estado en WMS ni despacho todavía no están en el almacén: van en «Por confirmar».',
    note: 'Los que superan 72 horas pasan automáticamente a «Atascados (+72 h)» de Almacén; los sin stock van a «Atascados (sin stock)» de Ventas.',
    align: 'right',
  },
  office_pickup: {
    title: 'Retiro en oficina (en espera)',
    origin: 'sale.order + «Estado en WMS» + logistics.dispatch (agencia «Entrega en Oficina») cruzado con Cashea.',
    rule: 'Pedidos de «Entrega en Oficina» con stock disponible y en «Listo para Despachar» (últimos 7 días): el pedido ya está listo y solo espera que el cliente lo retire.',
    note: 'No cuentan como «Atascados (+72 h)». Los sombreados en aguamarina ya aparecen como entregados en Cashea y solo falta actualizar el despacho en Odoo.',
    align: 'right',
  },
  yucas_almacen: {
    title: 'Atascados · Almacén (+72 h)',
    origin: 'sale.order + «Estado en WMS» + logistics.dispatch de Odoo (0114) ONLINE.',
    rule: 'Pedidos con stock disponible en «En preparación» o «Sin despacho» que ya superaron 72 horas (entre 72 h y 7 días) sin salir con despacho. Excluye «Entrega en Oficina» ya listos en espera de retiro.',
    note: 'Responsable: Almacén. Se separan automáticamente de En preparación y Sin despacho al cumplir 3 días para revisarlos y destrabarlos rápido.',
    align: 'right',
  },
  shipped_today: {
    title: 'Listos hoy',
    origin: 'Despachos (logistics.dispatch) de Odoo del almacén (0114) ONLINE.',
    rule: 'Pedidos que pasaron a etapa «Enviado» (shipped = true o estatus Enviado / En ruta) desde las 12:00 a. m. de hoy hora Venezuela (America/Caracas).',
    align: 'right',
  },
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
const PENDING_SUMMARY: Array<OrderStage | 'yucas_draft' | 'yucas' | 'office_pickup' | 'yucas_almacen'> = ['missing', 'draft', 'yucas_draft', 'yucas', 'preparing', 'confirmed', 'office_pickup', 'yucas_almacen'];
// «Pedidos» in the name: the number was read as conversations waiting for an advisor (cliente, 9-dic-2026)
const PENDING_LABEL = 'Pedidos pendientes';
const VENTAS_YUCAS = [
  { key: 'yucas_draft', label: 'Atascados por confirmar', empty: 'Sin faltantes' },
  { key: 'yucas', label: 'Atascados (sin stock)', empty: 'Sin bloqueados' },
] as const;
const TABS: { key: OrderStageFilter; label: string }[] = [
  { key: 'pending', label: PENDING_LABEL },
  { key: 'missing', label: STAGE_LABEL.missing },
  { key: 'draft', label: STAGE_LABEL.draft },
  { key: 'yucas_draft', label: 'Atascados por confirmar' },
  { key: 'yucas', label: 'Atascados (sin stock)' },
  { key: 'preparing', label: STAGE_LABEL.preparing },
  { key: 'confirmed', label: STAGE_LABEL.confirmed },
  { key: 'office_pickup', label: 'Retiro en oficina' },
  { key: 'yucas_almacen', label: 'Atascados (+72 h)' },
  { key: 'shipped_today', label: 'Listos hoy' },
  { key: 'shipped', label: 'Enviados' },
  { key: 'notified', label: 'Con aviso MRW' },
  { key: 'cancelled', label: 'Cancelados' },
  { key: 'stale', label: 'Más de 7 días' },
];
const FIN_LABEL: Record<string, string> = { PAID: 'Pagado', PENDING: 'Pago pendiente', AUTHORIZED: 'Autorizado', PARTIALLY_PAID: 'Pago parcial', REFUNDED: 'Reembolsado', VOIDED: 'Anulado', PARTIALLY_REFUNDED: 'Reembolso parcial' };

/** Age color of a pending stage: under a day fine, 1–2 days warning, more than 2 days late. */
const ageClass = (m: number) => (m < 1440 ? '' : m < 2880 ? 'warn' : 'bad');
const orderTitle = (r: Pick<OrderQueueRow, 'odoo_name' | 'client_ref' | 'cashea_order_id'>) =>
  r.client_ref ?? r.odoo_name ?? (r.cashea_order_id ? `Cashea ${r.cashea_order_id}` : '—');

export function PedidosView() {
  const s = useSession();
  const now = useNow(60_000);
  const [stage, setStage] = useState<OrderStageFilter>('pending');
  const [channel, setChannel] = useState<string>('');
  const [q, setQ] = useState('');
  const dq = useDebounced(q, 350);
  // 17-dic (PEN-15802): a search stays in the open tab; «Todas las etapas» is chosen (a cancelled order found in every
  // stage was read as a pending Atascado). Back to the tab when the box is emptied.
  const [scope, setScope] = useState<OrderSearchScope>('tab');
  const search = (v: string, where: OrderSearchScope = scope) => {
    setQ(v);
    setScope(v.trim() ? where : 'tab');
  };
  // ⌘K opens /pedidos?q=<order>: the search box takes it (also when already on this page) and looks for that order anywhere
  const urlQ = useSearchParams().get('q');
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sync the box with the link that opened the page
    if (urlQ) search(urlQ, 'all');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the link changes
  }, [urlQ]);
  const listStage = searchStage(stage, dq, scope);
  const searchingAll = listStage === 'all';
  const [open, setOpen] = useState<OrderQueueRow | null>(null);
  const [showProducts, setShowProducts] = useState(false);
  const [productModal, setProductModal] = useState<SelectedProductModalInfo | null>(null);
  const [infoCard, setInfoCard] = useState<KpiCardId | null>(null);
  // Por defecto: columna Etapa en descendente (las más antiguas en días primero)
  const [sort, setSort] = useState<{ key: OrderQueueSortKey; dir: SortDir }>({ key: 'stage', dir: 'desc' });
  const onSort = (k: OrderQueueSortKey) =>
    setSort((prev) => (prev.key === k ? { key: k, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key: k, dir: k === 'stage' || k === 'amount' ? 'desc' : 'asc' }));
  // 9-dic: customers of an order without a conversation → new lead with a template (Inbox «Nuevo lead» flow)
  const [writeTo, setWriteTo] = useState<OrderQueueRow | null>(null);
  const [resolving, setResolving] = useState<OrderQueueRow | null>(null);
  const [resolvedVersion, setResolvedVersion] = useState(0);
  useEffect(() => {
    if (!infoCard) return;
    const onDown = (e: MouseEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest('.oq-info-wrap')) setInfoCard(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setInfoCard(null);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [infoCard]);
  const canWrite = s.can('conversaciones', 'create') && s.can('plantillas', 'send');
  const canResolve = s.can('pedidos', 'resolve');
  const brand = s.brand === 'all' ? null : s.brand;

  // 16-dic (PEN-15783): real pages sorted on the server, so every order of a tab can be reached (it used to cut at 300)
  const [pageSize, setPageSize] = usePageSize('pedidos', s.userId ?? null, PAGE_SIZES);
  const [page, setPage] = useState(0);
  const pageKey = [s.country, listStage, brand, channel, dq, sort.key, sort.dir, pageSize].join('|');
  const [pageFor, setPageFor] = useState(pageKey);
  if (pageFor !== pageKey) {
    // a new filter, search, order or page size starts again at page 1
    setPageFor(pageKey);
    setPage(0);
  }
  const shownPage = pageFor === pageKey ? page : 0;
  const list = useAsync(
    () => fetchOrderQueuePage(s.country, { stage: listStage, brand, channel: channel || null, q: dq }, sort, shownPage * pageSize, pageSize),
    [s.country, listStage, brand, channel, dq, sort.key, sort.dir, shownPage, pageSize],
    { rows: [], total: 0 },
  );
  const total = list.data?.total ?? 0;
  const tableRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tableRef.current?.scrollTo({ top: 0 });
  }, [shownPage]);
  // the queue shrank under the current page (orders left the tab while it refreshed): back to page 1
  if (!list.loading && !list.error && shownPage > 0 && list.data && !list.data.rows.length) setPage(0);
  const summary = useAsync(() => fetchOrderSummary(s.country, brand, channel || null), [s.country, brand, channel], []);
  const delivery = useAsync(() => fetchOpenDeliveryChanges(s.country, brand), [s.country, brand], new Map());
  const meta = useAsync(() => fetchOrderQueueMeta(s.country), [s.country], null);

  // the guardian updates order_queue_meta once per sync (every minute): spread reloads with jitter (1–6 s),
  // at most every 20 s, and pause while the tab is hidden (PEN-15905: avoids 60 s thundering herd across open tabs)
  const last = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSync = useRef(false);
  const runSyncRef = useRef<() => void>(() => {});
  runSyncRef.current = () => {
    last.current = Date.now();
    pendingSync.current = false;
    list.reload();
    summary.reload();
    delivery.reload();
    meta.reload();
  };
  const live = useRealtime('orders-queue', [{ table: 'order_queue_meta', event: 'UPDATE', filter: `country=eq.${s.country}` }], () => {
    if (typeof document !== 'undefined' && document.hidden) {
      pendingSync.current = true;
      return;
    }
    if (timer.current) return;
    const jitter = Math.round(1_000 + Math.random() * 5_000);
    const wait = Math.max(jitter, 20_000 - (Date.now() - last.current));
    timer.current = setTimeout(() => {
      timer.current = null;
      if (typeof document !== 'undefined' && document.hidden) {
        pendingSync.current = true;
        return;
      }
      runSyncRef.current();
    }, wait);
  });
  useEffect(() => {
    const onVisible = () => {
      if (document.hidden || !pendingSync.current || timer.current) return;
      const wait = Math.max(0, 20_000 - (Date.now() - last.current));
      if (wait <= 0) runSyncRef.current();
      else timer.current = setTimeout(() => {
        timer.current = null;
        if (!document.hidden) runSyncRef.current();
      }, wait);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const counts = useMemo(() => new Map((summary.data ?? []).map((c) => [c.stage, c])), [summary.data]);
  const pendingTotal = PENDING_SUMMARY.reduce((a, k) => a + (counts.get(k)?.n ?? 0), 0);
  const late = PENDING_SUMMARY.reduce((a, k) => a + (counts.get(k)?.over_48h ?? 0), 0);
  const yucasCount = counts.get('yucas');
  const officePickupCount = counts.get('office_pickup');
  const officePickupAge = officePickupCount?.oldest ? minutesSince(officePickupCount.oldest, now) : 0;
  const yucasAlmCount = counts.get('yucas_almacen');
  const yucasAlmAge = yucasAlmCount?.oldest ? minutesSince(yucasAlmCount.oldest, now) : 0;
  const rows = list.data?.rows ?? [];
  const tabLabel = TABS.find((t) => t.key === stage)?.label ?? STAGE_LABEL[stage as OrderStage] ?? String(stage);
  const toast = useToast();
  const [exporting, setExporting] = useState<number | null>(null);
  const exportXlsx = async () => {
    if (exporting != null) return;
    setExporting(0);
    try {
      const all = await fetchOrderQueueAll(s.country, { stage: listStage, brand, channel: channel || null, q: dq }, setExporting, sort);
      const tab = searchingAll ? 'busqueda' : dq ? `${tabLabel} busqueda` : tabLabel;
      downloadBlob(buildXlsx([ordersSheet(all)]), `kenex-pedidos-${s.country}-${slug(tab)}${brand ? `-${brand}` : ''}${channel ? `-${channel}` : ''}-${new Date().toISOString().slice(0, 10)}.xlsx`);
      toast(`Listo: ${fmt(all.length)} pedidos en Excel`);
    } catch (e) {
      toast(`No se pudo exportar: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setExporting(null);
    }
  };
  const [syncTick, setSyncTick] = useState<number>(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setSyncTick(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    const t = setInterval(() => {
      if (document.hidden) return;
      meta.reload();
    }, 20_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stable reload handle
  }, []);
  const syncAge = meta.data?.synced_at ? minutesSince(meta.data.synced_at, now) : null;
  const syncSecAgo = meta.data?.synced_at ? Math.max(0, Math.floor((syncTick - Date.parse(meta.data.synced_at)) / 1000)) : null;
  const syncRemain = syncSecAgo == null ? null : Math.max(0, 60 - (syncSecAgo % 60));
  const syncRuns = meta.data?.sync_runs ?? null;

  return (
    <div className="page oq">
      <div className="ph-title">
        <div>
          <h2>Pedidos</h2>
          <p>
            Todos los pedidos en línea (Cashea, tienda web, WhatsApp y MercadoLibre) en una sola cola, con los datos de Odoo, Cashea y Shopify. Un pedido está listo cuando sale del
            almacén con guía. Odoo, Cashea y Shopify se actualizan cada minuto.
          </p>
        </div>
        <div className="row" style={{ gap: 8, alignItems: 'center' }}>
          <a className="btn sm" href={`/tv/pedidos?pais=${s.country}${brand ? `&marca=${brand}` : ''}`} target="_blank" rel="noopener noreferrer" title="Abrir pantalla pública modo presentación para TV">
            <Icon name="eye" size="sm" />
            Modo TV
          </a>
          <span
            className={`oq-live tnum ${live === 'live' ? 'on' : ''}`}
            title={
              meta.data?.synced_at
                ? `Última sincronización (Odoo · Cashea · Shopify): ${dateTime(meta.data.synced_at)}${syncRuns ? ` · Ciclo #${fmt(syncRuns)}` : ''}`
                : undefined
            }
          >
            <span className="dot" />
            {syncAge == null
              ? 'Sin sincronizar'
              : syncSecAgo != null && syncSecAgo < 65
                ? `Al día${syncRuns ? ` #${fmt(syncRuns)}` : ''} · 0:${String(syncRemain ?? 0).padStart(2, '0')}`
                : `Hace ${waitTxt(syncAge)}${syncRuns ? ` · #${fmt(syncRuns)}` : ''}`}
          </span>
          <button
            className="iconbtn"
            onClick={() => {
              list.reload();
              summary.reload();
              delivery.reload();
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
        onSelectProduct={(p) => setProductModal(p)}
      />
      <SalesByChannel country={s.country} brand={brand} />
      <TopProducts country={s.country} brand={brand} />
      <div className="oq-kpis grouped" role="group" aria-label="Etapas de la cola">
        <div
          role="button"
          tabIndex={0}
          className={`kpi ${stage === 'pending' ? 'on' : ''}`}
          onClick={() => setStage('pending')}
          onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setStage('pending'))}
          aria-pressed={stage === 'pending'}
        >
          <span className="oq-kpi-h">
            <span className="k">{PENDING_LABEL}</span>
            <KpiInfo id="pending" openId={infoCard} setOpenId={setInfoCard} />
          </span>
          <span className="v">{fmt(pendingTotal)}</span>
          <span className={`oq-sub ${late ? 'bad' : ''}`}>{late ? `${fmt(late)} con más de 48 h` : 'Ninguno con más de 48 h'}</span>
          {counts.get('stale')?.n ? <span className="oq-sub">Últimos 7 días · {fmt(counts.get('stale')!.n)} más viejos aparte</span> : null}
        </div>
        {/* 15-dic (Gabriel): Ventas = Falta en Odoo + Por confirmar + Atascados por confirmar (0606) + Atascados (sin stock); Almacén = En preparación + Sin despacho + Atascados (+72 h) + Listos hoy */}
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
                const isFreshWh = k === 'preparing' || k === 'confirmed';
                return (
                  <div
                    key={k}
                    role="button"
                    tabIndex={0}
                    className={`kpi ${stage === k ? 'on' : ''}`}
                    onClick={() => setStage(k)}
                    onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setStage(k))}
                    aria-pressed={stage === k}
                  >
                    <span className="oq-kpi-h">
                      <span className="k">{STAGE_LABEL[k]}</span>
                      <KpiInfo id={k} openId={infoCard} setOpenId={setInfoCard} />
                    </span>
                    <span className="v">{fmt(c?.n ?? 0)}</span>
                    <span className={`oq-sub ${c?.n ? ageClass(age) : ''}`}>{c?.n ? `El más antiguo: ${waitTxt(age)}` : '—'}</span>
                    {isFreshWh ? <span className="oq-sub oq-24h">Menos de 72 h</span> : null}
                  </div>
                );
              })}
              {area === 'ventas'
                ? VENTAS_YUCAS.map(({ key: k, label, empty }) => {
                    const c = counts.get(k);
                    const age = c?.oldest ? minutesSince(c.oldest, now) : 0;
                    return (
                      <div
                        key={k}
                        role="button"
                        tabIndex={0}
                        className={`kpi ${stage === k ? 'on' : ''}`}
                        onClick={() => setStage(k)}
                        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setStage(k))}
                        aria-pressed={stage === k}
                      >
                        <span className="oq-kpi-h">
                          <span className="k">{label}</span>
                          <KpiInfo id={k} openId={infoCard} setOpenId={setInfoCard} />
                        </span>
                        <span className={`v ${c?.n ? 'bad' : ''}`}>{fmt(c?.n ?? 0)}</span>
                        <span className={`oq-sub ${c?.n ? ageClass(age) : ''}`}>{c?.n ? `El más antiguo: ${waitTxt(age)}` : empty}</span>
                        <span className={`oq-sub ${c?.over_48h ? 'bad' : ''}`}>
                          {c?.over_48h ? `${fmt(c.over_48h)} con más de 48 h` : c?.n ? `Últimas 24 h: ${fmt(c.last_24h)}` : 'Sin stock pendiente'}
                        </span>
                      </div>
                    );
                  })
                : null}
              {area === 'almacen' ? (
                <>
                  <div
                    role="button"
                    tabIndex={0}
                    className={`kpi ${stage === 'office_pickup' ? 'on' : ''}`}
                    onClick={() => setStage('office_pickup')}
                    onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setStage('office_pickup'))}
                    aria-pressed={stage === 'office_pickup'}
                  >
                    <span className="oq-kpi-h">
                      <span className="k">Retiro en oficina</span>
                      <KpiInfo id="office_pickup" openId={infoCard} setOpenId={setInfoCard} />
                    </span>
                    <span className="v">{fmt(officePickupCount?.n ?? 0)}</span>
                    <span className="oq-sub">
                      {officePickupCount?.n ? `En espera · más antiguo: ${waitTxt(officePickupAge)}` : 'Sin pedidos en espera'}
                    </span>
                    {officePickupCount?.cashea_delivered ? (
                      <span className="oq-sub oq-cashea-sub" title="Ya figuran como entregados en Cashea; solo falta actualizar el despacho en Odoo">
                        {fmt(officePickupCount.cashea_delivered)} entregado{officePickupCount.cashea_delivered === 1 ? '' : 's'} en Cashea · actualizar Odoo
                      </span>
                    ) : officePickupCount?.n ? (
                      <span className="oq-sub oq-24h">En espera de retiro</span>
                    ) : null}
                  </div>
                  <div
                    role="button"
                    tabIndex={0}
                    className={`kpi ${stage === 'yucas_almacen' ? 'on' : ''}`}
                    onClick={() => setStage('yucas_almacen')}
                    onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setStage('yucas_almacen'))}
                    aria-pressed={stage === 'yucas_almacen'}
                  >
                    <span className="oq-kpi-h">
                      <span className="k">Atascados (+72 h)</span>
                      <KpiInfo id="yucas_almacen" openId={infoCard} setOpenId={setInfoCard} />
                    </span>
                    <span className={`v ${yucasAlmCount?.n ? 'bad' : ''}`}>{fmt(yucasAlmCount?.n ?? 0)}</span>
                    <span className={`oq-sub ${yucasAlmCount?.n ? ageClass(yucasAlmAge) : ''}`}>
                      {yucasAlmCount?.n ? `El más antiguo: ${waitTxt(yucasAlmAge)}` : 'Sin atrasados'}
                    </span>
                    <span className={`oq-sub ${yucasAlmCount?.n ? 'bad' : ''}`}>
                      {yucasAlmCount?.n ? 'Más de 72 h sin salir' : 'Todo en menos de 72 h'}
                    </span>
                  </div>
                  <div
                    role="button"
                    tabIndex={0}
                    className={`kpi ${stage === 'shipped_today' ? 'on' : ''}`}
                    onClick={() => setStage('shipped_today')}
                    onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setStage('shipped_today'))}
                    aria-pressed={stage === 'shipped_today'}
                  >
                    <span className="oq-kpi-h">
                      <span className="k">Listos hoy</span>
                      <KpiInfo id="shipped_today" openId={infoCard} setOpenId={setInfoCard} />
                    </span>
                    <span className="v ok">{fmt(counts.get('shipped_today')?.n ?? 0)}</span>
                    <span className="oq-sub">Salieron con guía</span>
                  </div>
                </>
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
              {t.key === 'yucas_draft' && counts.get('yucas_draft')?.n ? <span className="oq-tabn bad">{fmt(counts.get('yucas_draft')!.n)}</span> : null}
              {t.key === 'yucas' && yucasCount?.n ? <span className="oq-tabn bad">{fmt(yucasCount.n)}</span> : null}
              {t.key === 'office_pickup' && officePickupCount?.n ? <span className="oq-tabn cashea">{fmt(officePickupCount.n)}</span> : null}
              {t.key === 'yucas_almacen' && yucasAlmCount?.n ? <span className="oq-tabn bad">{fmt(yucasAlmCount.n)}</span> : null}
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
        {delivery.data?.size && s.can('almacen', 'view') ? (
          <Link className="btn sm" href="/almacen?cat=cambio_envio" title="Pedidos sin salir a los que les cambiaron la dirección, la agencia o el embalaje">
            <Icon name="pin" size="sm" />
            Cambios de entrega <span className="tnum">{fmt(delivery.data.size)}</span>
          </Link>
        ) : null}
        <button className="btn sm" onClick={exportXlsx} disabled={exporting != null} title="Descarga en Excel todos los pedidos del filtro actual (etapa, canal, marca y búsqueda)">
          <Icon name="download" size="sm" />
          {exporting != null ? `Exportando… ${exporting ? fmt(exporting) : ''}` : 'Excel'}
        </button>
        <label className="oq-search">
          <Icon name="search" size="sm" />
          <input value={q} onChange={(e) => search(e.target.value)} placeholder={`Buscar en «${tabLabel}»: pedido, Cashea, cédula, teléfono, guía, nombre o producto`} aria-label={`Buscar pedido en «${tabLabel}»`} />
          {q ? (
            <button className="iconbtn" onClick={() => search('')} aria-label="Limpiar búsqueda">
              <Icon name="x" size="xs" />
            </button>
          ) : null}
        </label>
      </div>
      {dq && (list.loading || total > 0) ? (
        <p className="oq-note oq-scope" role="status">
          <span className={scope === 'all' ? '' : 'faint'}>{searchNote(dq, scope, tabLabel, list.loading ? null : total)}</span>
          <button type="button" className="btn xs" onClick={() => setScope(scope === 'all' ? 'tab' : 'all')}>
            {searchToggleLabel(scope, tabLabel)}
          </button>
        </p>
      ) : null}
      {!dq && stage === 'yucas_draft' ? <p className="faint oq-note">{STAGE_HINT.yucas_draft}</p> : null}
      {!dq && stage === 'yucas' ? <p className="faint oq-note">{STAGE_HINT.yucas}</p> : null}
      {!dq && stage === 'office_pickup' ? (
        <p className="faint oq-note oq-scope">
          <span>{STAGE_HINT.office_pickup}</span>
          {officePickupCount?.cashea_delivered ? (
            <span className="pill cashea-done">
              {fmt(officePickupCount.cashea_delivered)} ya entregado{officePickupCount.cashea_delivered === 1 ? '' : 's'} en Cashea · falta actualizar en Odoo
            </span>
          ) : null}
        </p>
      ) : null}
      {!dq && stage === 'yucas_almacen' ? <p className="faint oq-note">{STAGE_HINT.yucas_almacen}</p> : null}
      {!dq && stage === 'stale' ? <p className="faint oq-note">{STAGE_HINT.stale}</p> : null}

      {showProducts ? (
        <OrderProductsPanel
          country={s.country}
          filters={{ stage: listStage, brand, channel: channel || null, q: dq }}
          label={searchingAll ? 'búsqueda en todas las etapas' : dq ? `búsqueda en ${tabLabel}` : tabLabel}
          onSelectProduct={(p) => setProductModal(p)}
        />
      ) : null}
      {list.error ? <ErrorState error={`No se pudo cargar la cola: ${list.error}`} onRetry={list.reload} /> : null}
      {list.loading && !rows.length ? <Loading /> : null}
      {!list.loading && !list.error && !rows.length ? (
        dq ? (
          <Empty
            icon="search"
            title={searchEmpty(dq, searchingAll ? 'all' : 'tab', tabLabel).title}
            action={
              searchingAll ? null : (
                <button type="button" className="btn sm pri" onClick={() => setScope('all')}>
                  <Icon name="search" size="sm" />
                  {searchToggleLabel('tab', tabLabel)}
                </button>
              )
            }
          >
            {searchEmpty(dq, searchingAll ? 'all' : 'tab', tabLabel).body}
          </Empty>
        ) : (
          <Empty icon="truck" title="No hay pedidos en esta etapa" />
        )
      ) : null}
      {rows.length ? (
        <div className={`card oq-table ${list.loading ? 'busy' : ''}`} aria-busy={list.loading} ref={tableRef}>
          <table className="t">
            <thead>
              <tr>
                <SortTh k="order" label="Pedido" sort={sort} onSort={onSort} />
                <SortTh k="customer" label="Cliente" sort={sort} onSort={onSort} />
                <SortTh k="channel" label="Canal" sort={sort} onSort={onSort} />
                <SortTh k="stage" label="Etapa" sort={sort} onSort={onSort} />
                <SortTh k="dispatch" label="Despacho" sort={sort} onSort={onSort} />
                <SortTh k="amount" label="Monto" sort={sort} onSort={onSort} right />
                <SortTh k="lead" label="Lead" sort={sort} onSort={onSort} />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const m = minutesSince(r.stage_since, now);
                const pending = PENDING.includes(r.stage) && stage !== 'stale';
                const closed = isClosedInSearch(r.stage, searchingAll ? 'all' : 'tab');
                const casheaDeliveredPendingOdoo = stage === 'office_pickup' && !searchingAll && r.cashea_delivery === 'DELIVERED';
                return (
                  <tr
                    key={r.key}
                    className={[
                      open?.key === r.key ? 'on' : '',
                      closed ? 'oq-closed' : '',
                      casheaDeliveredPendingOdoo ? 'oq-cashea-delivered' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    onClick={() => setOpen(r)}
                    tabIndex={0}
                    onKeyDown={(e) => e.key === 'Enter' && setOpen(r)}
                  >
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
                      {r.match_products ? (
                        <div className="oq-match" title={`Este pedido incluye: ${r.match_products}`}>
                          <Icon name="bag" size="xs" />
                          <span>{r.match_products}</span>
                        </div>
                      ) : null}
                    </td>
                    <td>
                      <div className="row" style={{ gap: 6 }}>
                        <BrandTag brand={r.brand} />
                        <span>{CHANNEL_LABEL[r.channel] ?? r.channel}</span>
                      </div>
                      {r.shop_financial_status ? <div className="faint oq-small">{FIN_LABEL[r.shop_financial_status] ?? r.shop_financial_status}</div> : null}
                    </td>
                    <td>
                      <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                        <span className={`pill ${STAGE_PILL[r.stage]}`} title={closed ? 'Ya no está pendiente: no cuenta en ninguna pestaña de pendientes' : undefined}>
                          {closed ? <Icon name="x" size="xs" /> : null}
                          {STAGE_LABEL[r.stage]}
                        </span>
                        {r.stock_blocked ? (
                          <span className="pill bad" title={`Atascado: sin stock reservado en Odoo (${r.stock_avail ?? 'Sin reserva'})`}>
                            Atascado{r.stock_avail && r.stock_avail !== 'Disponible' ? ` · ${r.stock_avail}` : ''}
                          </span>
                        ) : null}
                        {isDraftYuca(r) ? (
                          <span className="pill bad" title="Sin confirmar y sin inventario suficiente en Odoo (0114) ONLINE">
                            {r.stock_avail}
                          </span>
                        ) : null}
                        {casheaDeliveredPendingOdoo ? (
                          <span className="pill cashea-done" title="En Cashea ya aparece como Entregado (DELIVERED), pero en Odoo el despacho sigue pendiente. Solo falta actualizar en Odoo.">
                            Entregado en Cashea · actualizar Odoo
                          </span>
                        ) : null}
                      </div>
                      <div className={`oq-small oq-age ${pending ? ageClass(m) : ''}`}>{pending ? `hace ${waitTxt(m)}` : dateTime(r.stage_since)}</div>
                    </td>
                    <td>
                      <DeliveryChangePill req={r.odoo_id && PENDING.includes(r.stage) ? delivery.data?.get(r.odoo_id) : undefined} />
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
                      ) : canResolve && r.stage === 'missing' && r.key.startsWith('c:') && r.cashea_order_id ? (
                        <button type="button" className="btn xs" onClick={() => setResolving(r)} title="Ya está en Odoo con otro número, o la orden se canceló">
                          <Icon name="check" size="xs" />
                          Resolver
                        </button>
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
        </div>
      ) : null}
      {total ? (
        <Pager page={shownPage} pageSize={pageSize} total={total} onPage={setPage} onPageSize={setPageSize} sizes={PAGE_SIZES} noun="pedidos" loading={list.loading} />
      ) : null}
      {!dq && stage === 'missing' ? (
        <ResolvedMissingPanel
          country={s.country}
          brand={brand}
          version={resolvedVersion}
          onChanged={() => {
            list.reload();
            summary.reload();
          }}
        />
      ) : null}
      {productModal ? (
        <ProductOrdersModal
          country={s.country}
          brand={brand}
          channel={channel || null}
          product={productModal}
          onClose={() => setProductModal(null)}
          onFilterInTable={(sku) => search(sku)}
          onPickOrder={(hit) => {
            const match = rows.find((x) => x.key === hit.key);
            setProductModal(null);
            if (match) setOpen(match);
            else search(hit.client_ref ?? hit.odoo_name ?? String(hit.cashea_order_id ?? ''), 'all');
          }}
        />
      ) : null}
      {open ? <OrderDrawer row={open} onClose={() => setOpen(null)} /> : null}
      {resolving ? (
        <ResolveMissingModal
          country={s.country}
          row={resolving}
          onClose={() => setResolving(null)}
          onDone={() => {
            setResolving(null);
            if (open?.key === resolving.key) setOpen(null);
            setResolvedVersion((v) => v + 1);
            list.reload();
            summary.reload();
          }}
        />
      ) : null}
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

function KpiInfo({ id, openId, setOpenId }: { id: KpiCardId; openId: KpiCardId | null; setOpenId: (v: KpiCardId | null) => void }) {
  const info = KPI_INFO[id];
  const open = openId === id;
  return (
    <span className="oq-info-wrap" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <button
        type="button"
        className={`oq-info-btn ${open ? 'on' : ''}`}
        aria-label={`Información sobre ${info.title}`}
        aria-expanded={open}
        title="Ver origen y regla de este número"
        onClick={(e) => {
          e.stopPropagation();
          setOpenId(open ? null : id);
        }}
      >
        <Icon name="info" size="xs" />
      </button>
      {open ? (
        <div className={`oq-info-pop ${info.align === 'right' ? 'right' : ''}`} role="dialog" aria-label={`Detalle de ${info.title}`}>
          <div className="oq-info-h">
            <b>{info.title}</b>
            <button type="button" className="iconbtn" onClick={() => setOpenId(null)} aria-label="Cerrar información">
              <Icon name="x" size="xs" />
            </button>
          </div>
          <p>
            <b>De dónde viene:</b> {info.origin}
          </p>
          <p>
            <b>Qué cuenta:</b> {info.rule}
          </p>
          {info.note ? <p className="faint">{info.note}</p> : null}
        </div>
      ) : null}
    </span>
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
                  ['Inventario (Odoo)', row.stock_blocked ? `Atascado · sin stock reservado en ONLINE${row.stock_avail ? ` (${row.stock_avail})` : ''}` : isDraftYuca(row) ? `Sin confirmar · ${row.stock_avail}` : null],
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
                      ['Agencia', x.agency || x.label_agency || x.category ? <AgencyValue agency={x.agency} labelAgency={x.label_agency} suffix={x.category} /> : null],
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
                o.pickings.every((p) => p.state === 'cancel') && (o.invoice.status === 'facturado' || o.invoice.invoices.length > 0) ? (
                  <p className="faint">
                    Sin despacho en logística. Pedido facturado por caja (PdV): Odoo cerró la transferencia original ({o.pickings.map((p) => p.picking).join(', ')}) al descontar el inventario por caja.
                  </p>
                ) : (
                  <p className="faint">
                    Sin despacho en logística. Transferencia de almacén:{' '}
                    {o.pickings
                      .map((p) => {
                        const st =
                          p.state === 'assigned'
                            ? 'stock reservado'
                            : p.state === 'confirmed' || p.state === 'waiting'
                              ? 'sin stock reservado'
                              : p.state === 'done'
                                ? 'completada'
                                : p.state === 'cancel'
                                  ? 'cerrada'
                                  : p.state === 'draft'
                                    ? 'borrador'
                                    : p.state;
                        return `${p.picking} (${st})`;
                      })
                      .join(', ')}
                    .
                  </p>
                )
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
/** The address or agency changed after the order was confirmed: seen in the list, with what changed on hover (PEN-15835). */
function DeliveryChangePill({ req }: { req: WarehouseRequest | undefined }) {
  if (!req) return null;
  const what = warehouseOpsChanges(req)
    .map((c) => `${c.label}: ${c.before ? `${c.before} → ` : ''}${c.after || '—'}`)
    .join('\n');
  const reviewed = req.status === 'verified';
  return (
    <div>
      <span className={`pill ${reviewed ? 'info' : 'warn'}`} title={what || req.detail || req.title}>
        <Icon name={reviewed ? 'check' : 'pin'} size="xs" />
        {reviewed ? 'Cambio de entrega verificado' : 'Cambió la entrega'}
      </span>
    </div>
  );
}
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
    'Pedido Odoo', 'Ref. tienda', 'Cashea', 'Marca', 'Canal', 'Etapa', 'Atascado (sin stock)', 'Entrega en Cashea', 'En la etapa desde', 'Fecha del pedido', 'Cliente', 'Cédula', 'Teléfono', 'Correo',
    'Monto', 'Moneda', 'Pago (tienda)', 'Pagado', 'Despacho', 'Agencia', 'Guía', 'Estado del envío', 'Urgente', 'Dirección', 'Conversación', 'Estado conversación',
    'Asesor', 'Aviso MRW', 'Aviso enviado', 'Guía del aviso', 'Respondió el aviso',
  ];
  const body: Cell[][] = rows.map((r) => [
    r.odoo_name, r.client_ref, r.cashea_order_id != null ? String(r.cashea_order_id) : null, r.brand, CHANNEL_LABEL[r.channel] ?? r.channel, STAGE_LABEL[r.stage] ?? r.stage,
    r.stock_blocked ? (r.stock_avail ? `Sí (${r.stock_avail})` : 'Sí') : isDraftYuca(r) ? `Por confirmar (${r.stock_avail})` : null,
    r.cashea_delivery === 'DELIVERED' ? 'Entregado (actualizar Odoo)' : r.cashea_delivery,
    xdate(r.stage_since), xdate(r.ordered_at), r.customer_name, r.customer_vat, r.phone, r.email,
    r.amount != null ? Number(r.amount) : null, r.currency, r.shop_financial_status ? (FIN_LABEL[r.shop_financial_status] ?? r.shop_financial_status) : null,
    r.paid == null ? null : r.paid ? 'Sí' : 'No', r.dispatch_name, r.agency, r.tracking_code, r.tracking_status, r.urgent ? 'Sí' : null, r.delivery_address,
    r.conversation_number != null ? `#${r.conversation_number}` : null, r.conversation_status, r.assignee_name,
    r.notice_status ? (NOTICE_TXT[r.notice_status] ?? r.notice_status) : null, xdate(r.notice_at), r.notice_guide, r.notice_replied == null ? null : r.notice_replied ? 'Sí' : 'No',
  ]);
  return { name: 'Pedidos', rows: [head, ...body], widths: [12, 12, 12, 8, 14, 15, 18, 22, 16, 16, 26, 12, 15, 24, 10, 8, 14, 8, 12, 12, 18, 16, 8, 40, 12, 14, 18, 18, 16, 18, 10] };
}
const NOTICE_TXT: Record<string, string> = { pending: 'Esperando guía', sent: 'Enviado', delivered: 'Entregado', read: 'Leído', failed: 'Falló', skipped: 'No enviado' };
