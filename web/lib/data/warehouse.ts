'use client';
// Solicitudes de almacén (0506): manual ones from the conversation and automatic ones from Odoo (what the listed Odoo
// users did on orders and dispatches, with «before → after» against our last snapshot). RLS decides who sees what;
// status and comments go through RPCs that check the «almacen» permission.
import { supabase } from '../supabase/client';

export type WarehouseStatus = 'pending' | 'verified' | 'executed' | 'rejected';
export interface WarehouseChange {
  field: string;
  label: string;
  before: string | null;
  after: string;
}
export interface WarehouseRequest {
  id: string;
  number: number;
  country: string;
  brand: string | null;
  source: 'manual' | 'odoo';
  /** 0517: to_almacen (advisors and Odoo → almacén) | to_ventas (almacén → advisors, from the order) */
  direction?: 'to_almacen' | 'to_ventas';
  kind: string;
  status: WarehouseStatus;
  title: string;
  detail: string | null;
  order_ref: string | null;
  odoo_order_id: number | null;
  odoo_model: string | null;
  odoo_res_id: number | null;
  odoo_author: string | null;
  changes: WarehouseChange[];
  notes: { at: string | null; author: string; text: string }[];
  conversation_id: string | null;
  created_by: string | null;
  status_by: string | null;
  status_at: string | null;
  created_at: string;
  updated_at: string;
}
export interface WarehouseEvent {
  id: string;
  request_id: string;
  kind: 'created' | 'status' | 'comment' | 'odoo';
  from_status: string | null;
  to_status: string | null;
  body: string | null;
  author_id: string | null;
  created_at: string;
}

export const WH_STATUS_LABEL: Record<WarehouseStatus, string> = { pending: 'Pendiente', verified: 'Verificada', executed: 'Ejecutada', rejected: 'Rechazada' };
export const WH_STATUS_PILL: Record<WarehouseStatus, string> = { pending: 'warn', verified: 'info', executed: 'ok', rejected: 'bad' };
export const WH_KINDS: { key: string; label: string }[] = [
  { key: 'cambio_producto', label: 'Cambio de producto o color' },
  { key: 'cambio_direccion', label: 'Cambio de dirección o agencia' },
  { key: 'cancelacion', label: 'Cancelación' },
  { key: 'urgente', label: 'Despacho urgente' },
  { key: 'inventario', label: 'Verificar inventario' },
  { key: 'devolucion', label: 'Devolución o garantía' },
  { key: 'otro', label: 'Otra solicitud' },
];
export const WH_KIND_LABEL: Record<string, string> = {
  ...Object.fromEntries(WH_KINDS.map((k) => [k.key, k.label])),
  cambio_envio: 'Direcciones y Agencias',
  embalaje_urgente: 'Direcciones y Agencias',
  odoo_creado: 'Creado en Odoo',
  odoo_cambio: 'Cambio en Odoo',
};

export interface WarehouseFilters {
  status: WarehouseStatus | 'open' | 'all';
  source: 'all' | 'manual' | 'odoo';
  direction?: 'to_almacen' | 'to_ventas';
  brand: string | null;
  q: string;
  kinds?: string[];
}
/** Every open request fits: with 300, a pile of cancellations pushed older address changes out of the list (PEN-15835). */
const LIMIT = 1000;

const COLS =
  'id, number, country, brand, source, direction, kind, status, title, detail, order_ref, odoo_order_id, odoo_model, odoo_res_id, odoo_author, changes, notes, conversation_id, created_by, status_by, status_at, created_at, updated_at';

export async function fetchWarehouseRequests(country: string, f: WarehouseFilters): Promise<WarehouseRequest[]> {
  let q = supabase().from('warehouse_requests').select(COLS).eq('country', country).order('created_at', { ascending: false }).limit(f.status === 'open' ? LIMIT : 300);
  if (f.kinds) q = q.in('kind', f.kinds);
  if (f.status === 'open') q = q.in('status', ['pending', 'verified']);
  else if (f.status !== 'all') q = q.eq('status', f.status);
  if (f.source !== 'all') q = q.eq('source', f.source);
  if (f.direction) q = q.eq('direction', f.direction);
  if (f.brand) q = q.or(`brand.eq.${f.brand},brand.is.null`);
  const t = f.q.trim().replace(/[%,()]/g, ' ');
  if (t) q = /^\d+$/.test(t) ? q.or(`number.eq.${t},order_ref.ilike.%${t}%,title.ilike.%${t}%`) : q.or(`order_ref.ilike.%${t}%,title.ilike.%${t}%,odoo_author.ilike.%${t}%`);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as unknown as WarehouseRequest[];
}

const DELIVERY_KINDS = ['cambio_envio', 'embalaje_urgente', 'cambio_direccion', 'urgente'];
/** Open changes of address, agency or packaging by Odoo order, the most recent of each one (PEN-15835). */
export async function fetchOpenDeliveryChanges(country: string, brand: string | null): Promise<Map<number, WarehouseRequest>> {
  const rows = await fetchWarehouseRequests(country, { status: 'open', source: 'all', direction: 'to_almacen', brand, q: '', kinds: DELIVERY_KINDS });
  const out = new Map<number, WarehouseRequest>();
  for (const r of rows) if (r.odoo_order_id && !out.has(r.odoo_order_id) && warehouseOpsCategory(r) === 'cambio_envio') out.set(r.odoo_order_id, r);
  return out;
}

export async function fetchWarehouseCounts(country: string, direction?: 'to_almacen' | 'to_ventas'): Promise<Record<string, number>> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- p_direction is newer than database.types.ts
  const { data, error } = await (supabase().rpc as any)('warehouse_request_counts', { p_country: country, p_direction: direction ?? null });
  if (error) throw error;
  return (data ?? {}) as Record<string, number>;
}

export async function fetchConversationWarehouse(conversationId: string): Promise<WarehouseRequest[]> {
  const { data, error } = await supabase().from('warehouse_requests').select(COLS).eq('conversation_id', conversationId).order('created_at', { ascending: false }).limit(20);
  if (error) throw error;
  return (data ?? []) as unknown as WarehouseRequest[];
}

export async function fetchWarehouseEvents(requestId: string): Promise<WarehouseEvent[]> {
  const { data, error } = await supabase().from('warehouse_request_events').select('*').eq('request_id', requestId).order('created_at');
  if (error) throw error;
  return (data ?? []) as unknown as WarehouseEvent[];
}

export async function createWarehouseRequest(a: { conversationId: string; kind: string; detail: string; orderRef?: string | null }): Promise<WarehouseRequest> {
  const { data, error } = await supabase().rpc('warehouse_request_create', {
    p_conversation_id: a.conversationId,
    p_kind: a.kind,
    p_detail: a.detail,
    p_order_ref: a.orderRef || undefined,
  });
  if (error) throw error;
  return data as unknown as WarehouseRequest;
}

export async function setWarehouseStatus(id: string, status: WarehouseStatus, comment?: string): Promise<void> {
  const { error } = await supabase().rpc('warehouse_request_set_status', { p_id: id, p_status: status, p_comment: comment || undefined });
  if (error) throw error;
}

export async function commentWarehouse(id: string, body: string): Promise<void> {
  const { error } = await supabase().rpc('warehouse_request_comment', { p_id: id, p_body: body });
  if (error) throw error;
}

/** Filter by what changed (Gabriel, 9-dic): estado, dirección/envío, productos, monto. Computed from the request's kind and,
 *  for Odoo changes, from the fields whose value really changed (a first touch has no «antes» to compare). */
export type WarehouseOpsCat = 'cancelacion' | 'cambio_producto' | 'cambio_envio' | 'asesor' | 'administrativo';

export interface WarehouseCatMeta {
  key: WarehouseOpsCat;
  label: string;
  short: string;
  tone: 'red' | 'orange' | 'blue' | 'purple' | 'teal' | 'slate';
  priority: number;
  hint: string;
  shows: string;
  excludes: string;
}

export const WH_ALL_SCOPE = {
  label: 'Acción en bodega',
  shows: 'Todos los cambios operativos abiertos que afectan el empaque o despacho: Cancelación + Productos + Direcciones y Agencias + Solicitudes de asesores.',
  excludes: 'Cotizaciones sin confirmar, pedidos sin Estado en WMS, pedidos ya despachados (en Productos y Direcciones/Agencias), bolsas Cubitt solas (CTBAG / BOLSAGS) y ruido administrativo (solo monto, guía, pago o vendedor).',
};

export const WH_VENTAS_SCOPE = {
  label: 'Para ventas',
  shows: 'Consultas creadas por almacén desde el detalle de un pedido hacia los asesores (producto agotado, ofrecer reemplazo, confirmar datos, dirección o pago).',
  excludes: 'Cambios automáticos de Odoo y solicitudes dirigidas hacia bodega.',
};

/** 0535 / 0577 (Gabriel, 15-dic): tipologías operativas inherentes al despacho con alcance explícito (qué muestra / qué no muestra). */
export const WH_OPS_CATS: WarehouseCatMeta[] = [
  {
    key: 'cancelacion',
    label: 'Parar · Cancelado',
    short: 'Cancelación',
    tone: 'red',
    priority: 1,
    hint: 'Cancelaciones de pedidos confirmados desde Odoo, Cashea o Shopify (o despachos anulados). Acción: detener empaque o salida.',
    shows: 'Pedidos que ya estaban confirmados y se cancelaron en Odoo, en Cashea (CANCELLED) o en Shopify (cancelado/anulado/reembolsado) mientras aún no han salido despachados, despachos anulados y cancelaciones manuales de asesores.',
    excludes: 'Cotizaciones en borrador canceladas antes de confirmarse y pedidos que ya salieron despachados.',
  },
  {
    key: 'cambio_producto',
    label: 'Cambio de producto',
    short: 'Productos',
    tone: 'orange',
    priority: 2,
    hint: 'Solo modificaciones de producto/color/cantidad ocurridas DESPUÉS de que el pedido ya estaba confirmado y en WMS (sin haber salido despachado).',
    shows: 'Pedidos que YA estaban confirmados en Odoo y con Estado en WMS activo (Recibido por bodega, Preparación, Revisión, Lista de empaque o Listo para Despachar) ANTES de la edición, aún NO han salido despachados y modificaron un producto real, color o cantidad (más cambios manuales de asesores).',
    excludes: 'Creación inicial o primera carga de productos al confirmar/entrar a Preparación, cotizaciones sin confirmar, pedidos sin Estado en WMS, pedidos ya enviados/entregados (se cierran automáticamente al despacharse) y cambios donde solo se agregó o quitó una bolsa (CTBAG / BOLSAGS) o línea de delivery.',
  },
  {
    key: 'cambio_envio',
    label: 'Direcciones y Agencias',
    short: 'Direcciones y Agencias',
    tone: 'blue',
    priority: 3,
    hint: 'Todo cambio de dirección, agencia, tipo de envío, destinatario, observaciones de envío, horario/prioridad, urgente o embalaje en pedidos que aún no salen.',
    shows: 'Pedidos confirmados en WMS cuyo despacho aún NO ha salido donde cambió agencia (ej. MRW a Tealca), tipo de envío (Oficina/Delivery), dirección, Google Maps, entrega local, destinatario, cédula, teléfono, observaciones de envío, horario/prioridad, urgente, instrucciones de embalaje o vuelto (más solicitudes manuales).',
    excludes: 'Despachos que ya salieron enviados, carga normal de guía/tracking, cotizaciones sin confirmar y cambios de solo monto o pago.',
  },
  {
    key: 'asesor',
    label: 'Solicitud de asesor',
    short: 'Asesores',
    tone: 'teal',
    priority: 4,
    hint: 'Solicitudes creadas manualmente por los asesores desde el chat del cliente.',
    shows: 'Solicitudes manuales enviadas por asesores desde el chat del cliente (verificar inventario, devoluciones, garantías u otras gestiones especiales).',
    excludes: 'Cambios automáticos detectados desde Odoo (esos aparecen en Cancelación, Productos o Direcciones y Agencias).',
  },
  {
    key: 'administrativo',
    label: 'Otros / histórico',
    short: 'Otros',
    tone: 'slate',
    priority: 5,
    hint: 'Registros históricos sin cambio operativo de despacho.',
    shows: 'Registros históricos o administrativos antiguos sin impacto directo en empaque o despacho.',
    excludes: 'Ocultos por defecto en la vista abierta «Acción en bodega» para no tapar los cambios operativos.',
  },
];
export const WH_CAT_MAP: Record<WarehouseOpsCat, WarehouseCatMeta> = Object.fromEntries(WH_OPS_CATS.map((c) => [c.key, c])) as Record<WarehouseOpsCat, WarehouseCatMeta>;

const SHIP_FIELDS = new Set([
  'agency', 'category', 'address', 'maps', 'location', 'local', 'trip', 'followup', 'phone', 'customer', 'vat', 'shipping',
  'urgent', 'priority', 'packaging', 'note', 'change',
]);
const ADMIN_FIELDS = new Set(['amount', 'tracking', 'shipped', 'status', 'paid', 'label_at', 'agency_check', 'seller', 'department', 'date', 'email', 'contact', 'picking', 'origin', 'brand', 'order', 'partner', 'client_ref', 'cashea']);

export function warehouseRealChanges(r: Pick<WarehouseRequest, 'changes'>): WarehouseChange[] {
  const ch = Array.isArray(r.changes) ? r.changes : [];
  return ch.filter((c) => c.before != null && String(c.before) !== String(c.after ?? ''));
}

export function warehouseOpsCategory(r: Pick<WarehouseRequest, 'source' | 'kind' | 'changes'>): WarehouseOpsCat {
  if (r.source === 'manual') {
    if (r.kind === 'cancelacion') return 'cancelacion';
    if (r.kind === 'cambio_producto') return 'cambio_producto';
    if (r.kind === 'cambio_direccion' || r.kind === 'cambio_envio' || r.kind === 'urgente' || r.kind === 'embalaje_urgente') return 'cambio_envio';
    return 'asesor';
  }
  const real = warehouseRealChanges(r);
  if (
    r.kind === 'cancelacion' ||
    real.some(
      (c) =>
        (c.field === 'state' && /cancel/i.test(c.after) && /confirmad|sale|bloquead|done/i.test(String(c.before ?? ''))) ||
        (c.field === 'archived' && c.after === 'Sí'),
    )
  ) {
    return 'cancelacion';
  }
  if (real.some((c) => c.field === 'lines')) return 'cambio_producto';
  // Si el despacho solo cambió por salida normal (shipped = Sí + guía/estatus), no es operativo
  const shippedNow = real.some((c) => c.field === 'shipped' && c.after === 'Sí');
  const opsFields = real.filter((c) => !ADMIN_FIELDS.has(c.field));
  if (!shippedNow && opsFields.some((c) => SHIP_FIELDS.has(c.field))) return 'cambio_envio';
  return 'administrativo';
}

export function warehouseOpsChanges(r: Pick<WarehouseRequest, 'changes'>): WarehouseChange[] {
  const real = warehouseRealChanges(r);
  const ops = real.filter((c) => !ADMIN_FIELDS.has(c.field) || (c.field === 'state' && /cancel/i.test(c.after)));
  return ops.length ? ops : real;
}

export const WH_TYPES: { key: string; label: string }[] = [
  { key: 'nuevo', label: 'Pedido nuevo' },
  { key: 'estado', label: 'Estado' },
  { key: 'direccion', label: 'Dirección / envío' },
  { key: 'productos', label: 'Productos' },
  { key: 'monto', label: 'Monto' },
  { key: 'pago', label: 'Pago registrado' },
  { key: 'otros', label: 'Otros' },
  { key: 'sin_antes', label: 'Sin el antes' },
];
const FIELD_TYPE: Record<string, string> = {
  state: 'estado', status: 'estado', shipped: 'estado', paid: 'estado',
  address: 'direccion', shipping: 'direccion', agency: 'direccion', category: 'direccion', phone: 'direccion', local: 'direccion', trip: 'direccion', tracking: 'direccion',
  lines: 'productos',
  amount: 'monto',
};
const MANUAL_TYPE: Record<string, string> = { cambio_producto: 'productos', cambio_direccion: 'direccion', cancelacion: 'estado' };
export function warehouseTypes(r: Pick<WarehouseRequest, 'source' | 'kind' | 'changes' | 'notes'>): Set<string> {
  const out = new Set<string>();
  if (r.source !== 'odoo') {
    out.add(MANUAL_TYPE[r.kind] ?? 'otros');
    return out;
  }
  if (r.kind === 'odoo_creado') out.add('nuevo');
  if (r.kind === 'cancelacion') out.add('estado');
  const ch = Array.isArray(r.changes) ? (r.changes as { field?: string; before?: unknown; after?: unknown }[]) : [];
  const real = ch.filter((c) => c.before != null && String(c.before) !== String(c.after ?? ''));
  for (const c of real) out.add(FIELD_TYPE[c.field ?? ''] ?? 'otros');
  // the payment notes Odoo users leave («precio total en bs…, proveedor bancario…, referencia…»)
  const notes = Array.isArray(r.notes) ? (r.notes as { text?: string }[]) : [];
  if (notes.some((n) => /proveedor bancario|tasa bcv|referencia(_c)?\s*:/i.test(n.text ?? ''))) out.add('pago');
  if (r.kind === 'odoo_cambio' && !real.length && !out.size) out.add('sin_antes');
  return out;
}

/** 0517: almacén → ventas, from the order detail (product out of stock, offer another one, customer data…). */
export const WH_SALES_KINDS: { key: string; label: string }[] = [
  { key: 'sin_stock', label: 'Producto agotado (no va a haber)' },
  { key: 'ofrecer_otro', label: 'Ofrecer otro producto o color' },
  { key: 'datos_cliente', label: 'Faltan o están mal los datos del cliente' },
  { key: 'direccion', label: 'Confirmar dirección o agencia' },
  { key: 'pago', label: 'Problema con el pago' },
  { key: 'otro', label: 'Otra solicitud' },
];
for (const k of WH_SALES_KINDS) WH_KIND_LABEL[k.key] ??= k.label;
export async function createSalesRequest(orderKey: string, kind: string, detail: string): Promise<WarehouseRequest> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- function newer than database.types.ts
  const { data, error } = await (supabase().rpc as any)('warehouse_request_to_sales', { p_order_key: orderKey, p_kind: kind, p_detail: detail });
  if (error) throw error;
  return data as WarehouseRequest;
}
export async function fetchOrderWarehouse(odooOrderId: number): Promise<WarehouseRequest[]> {
  const { data, error } = await supabase().from('warehouse_requests').select(COLS).eq('odoo_order_id', odooOrderId).order('created_at', { ascending: false }).limit(20);
  if (error) throw error;
  return (data ?? []) as unknown as WarehouseRequest[];
}
