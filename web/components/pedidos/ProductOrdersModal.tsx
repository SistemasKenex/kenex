'use client';
// Pop-up de pedidos por producto (Gabriel, 15-dic-2026): al hacer clic en cualquier producto en quiebre (StockAlert)
// o en la tabla de Productos, lista exactamente qué pedidos contienen ese SKU y cuántas unidades pide cada uno.
import { useEffect } from 'react';
import Link from 'next/link';
import { Icon } from '../Icon';
import { BrandTag, Empty, ErrorState, Loading } from '../ui';
import { useAsync, useNow } from '@/lib/hooks';
import { fmt, minutesSince, waitTxt } from '@/lib/format';
import { fetchOrdersByProduct, isDraftYuca, type OrderStageFilter, type ProductOrderHit } from '@/lib/data/orders';
import { ProductName } from './ProductName';
import { CHANNEL_LABEL, STAGE_LABEL, STAGE_PILL } from './PedidosView';

export interface SelectedProductModalInfo {
  code: string;
  name?: string | null;
  q?: number | null;
  n?: number | null;
  on_hand?: number | null;
  total?: number | null;
  left?: number | null;
  stage?: OrderStageFilter;
}

export function ProductOrdersModal({
  country,
  brand,
  channel,
  product,
  onClose,
  onPickOrder,
  onFilterInTable,
}: {
  country: string;
  brand: string | null;
  channel: string | null;
  product: SelectedProductModalInfo;
  onClose: () => void;
  onPickOrder: (hit: ProductOrderHit) => void;
  onFilterInTable: (sku: string) => void;
}) {
  const now = useNow(60_000);
  const res = useAsync(
    () => fetchOrdersByProduct(country, product.code, { stage: product.stage, brand, channel }),
    [country, product.code, product.stage, brand, channel],
    [],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const rows = res.data ?? [];
  const totalUnits = rows.reduce((acc, r) => acc + Number(r.product_qty || 0), 0);

  return (
    <div className="oq-prod-modal-bg" role="dialog" aria-modal="true" aria-label={`Pedidos con ${product.code}`} onClick={onClose}>
      <div className="oq-prod-modal card" onClick={(e) => e.stopPropagation()}>
        <div className="oq-prod-modal-h">
          <div style={{ minWidth: 0 }}>
            <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <ProductName name={product.name} code={product.code} />
            </div>
            <div className="oq-prod-stats tnum">
              <span>
                <b>{fmt(totalUnits || Number(product.q ?? 0))}</b> unid. en <b>{fmt(rows.length || Number(product.n ?? 0))}</b> pedidos
              </span>
              {product.on_hand != null ? <span>· En ONLINE: <b>{fmt(Number(product.on_hand))}</b></span> : null}
              {product.total != null ? <span>· Total empresa: <b>{fmt(Number(product.total))}</b></span> : null}
              {product.left != null ? (
                <span>
                  · Queda:{' '}
                  <b style={{ color: Number(product.left) < 0 ? 'var(--bad)' : 'var(--ok)' }}>
                    {fmt(Number(product.left))}
                  </b>
                </span>
              ) : null}
            </div>
          </div>
          <div className="row" style={{ gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              className="btn xs"
              onClick={() => {
                onFilterInTable(product.code);
                onClose();
              }}
              title="Filtrar la tabla principal de pedidos por este SKU"
            >
              <Icon name="search" size="xs" />
              Filtrar en tabla
            </button>
            <button type="button" className="iconbtn sm" onClick={onClose} aria-label="Cerrar">
              <Icon name="x" size="sm" />
            </button>
          </div>
        </div>

        <div className="oq-prod-modal-b">
          {res.error ? <ErrorState error={`No se pudieron cargar los pedidos: ${res.error}`} onRetry={res.reload} /> : null}
          {res.loading && !rows.length ? <Loading inline /> : null}
          {!res.loading && !res.error && !rows.length ? (
            <Empty icon="done" title="Sin pedidos pendientes con este producto">
              Ya no quedan pedidos abiertos en este filtro con {product.code}.
            </Empty>
          ) : null}
          {rows.length ? (
            <div className="tbl-wrap" style={{ maxHeight: '58vh', overflow: 'auto' }}>
              <table className="t">
                <thead>
                  <tr>
                    <th>Pedido</th>
                    <th>Cliente</th>
                    <th>Etapa</th>
                    <th style={{ textAlign: 'right' }}>Cant.</th>
                    <th>Tiempo</th>
                    <th>Despacho / Asesor</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const ref = r.client_ref ?? r.odoo_name ?? (r.cashea_order_id ? `Cashea ${r.cashea_order_id}` : r.key);
                    const age = minutesSince(r.stage_since, now);
                    const over72h = (r.stage === 'preparing' || r.stage === 'confirmed') && age >= 4320 && !r.stock_blocked;
                    return (
                      <tr
                        key={r.key}
                        className="oq-click-row"
                        onClick={() => onPickOrder(r)}
                        title="Clic para ver o ubicar este pedido"
                      >
                        <td>
                          <div className="row" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                            <b>{ref}</b>
                            {r.client_ref && r.odoo_name && r.client_ref !== r.odoo_name ? (
                              <span className="faint" style={{ fontSize: 11.5 }}>{r.odoo_name}</span>
                            ) : null}
                            <BrandTag brand={r.brand} />
                            {r.urgent ? <span className="pill bad">Urgente</span> : null}
                          </div>
                          <div className="faint" style={{ fontSize: 11 }}>{CHANNEL_LABEL[r.channel] ?? r.channel}</div>
                        </td>
                        <td>{r.customer_name || <span className="faint">Sin datos</span>}</td>
                        <td>
                          <div className="row" style={{ gap: 5, flexWrap: 'wrap' }}>
                            <span className={`pill ${r.stock_blocked ? 'bad' : STAGE_PILL[r.stage]}`}>
                              {STAGE_LABEL[r.stage]}
                            </span>
                            {r.stock_blocked ? <span className="pill bad">Atascado · sin stock</span> : null}
                            {isDraftYuca(r) ? <span className="pill bad">{r.stock_avail}</span> : null}
                            {over72h ? <span className="pill warn">Atascado +72 h</span> : null}
                          </div>
                        </td>
                        <td className="tnum" style={{ textAlign: 'right' }}>
                          <b style={{ fontSize: 14 }}>×{fmt(r.product_qty)}</b>
                        </td>
                        <td className="tnum">
                          <span className={age >= 2880 ? 'oq-age bad' : age >= 1440 ? 'oq-age warn' : ''}>{waitTxt(age)}</span>
                        </td>
                        <td>
                          <div>{r.agency || r.dispatch_name || <span className="faint">—</span>}</div>
                          {r.conversation_id ? (
                            <Link
                              href={`/inbox?c=${r.conversation_id}`}
                              className="lnk"
                              style={{ fontSize: 11.5 }}
                              onClick={(e) => e.stopPropagation()}
                            >
                              {r.assignee_name ? `${r.assignee_name} · ` : ''}#{r.conversation_number}
                            </Link>
                          ) : r.assignee_name ? (
                            <span className="faint" style={{ fontSize: 11.5 }}>{r.assignee_name}</span>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
