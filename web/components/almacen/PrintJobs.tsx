'use client';
// Almacén → «Impresión» (0521, Gabriel 9-dic): orders with the printing service (personalization / sublimation) and, for
// each product, what to print: the text, font and preview the client chose in Shopify, or the note of an Odoo order.
// PEN-15832: each order says whether its products were handed to the labeling area and whether they are already labeled.
import { useEffect, useMemo, useState } from 'react';
import { Icon } from '../Icon';
import { BrandTag, Empty, ErrorState, Loading, useToast } from '../ui';
import { useSession } from '@/lib/session';
import { useNames } from '@/lib/data/profiles';
import { useAsync, useDebounced } from '@/lib/hooks';
import { dateTime, errMsg, fmt, norm } from '@/lib/format';
import { fetchPrintJobs, LABEL_STATUS, setLabelStatus, type LabelStatus, type PrintJob } from '@/lib/data/print_jobs';
import type { OrderStage } from '@/lib/data/orders';
import { STAGE_LABEL, STAGE_PILL } from '../pedidos/PedidosView';

const matches = (j: PrintJob, q: string) =>
  !q ||
  norm([j.order_name, j.client_ref, j.customer_name, j.note, ...j.items.flatMap((i) => [i.product, i.sku, ...i.attrs.map((a) => a.value)])].filter(Boolean).join(' ')).includes(norm(q));

const LABEL_KEYS = Object.keys(LABEL_STATUS) as LabelStatus[];
/** What the person does next with the products of an order, and how to go back one step. */
const NEXT: Record<LabelStatus, { to: LabelStatus; label: string; icon: 'send' | 'check' } | null> = {
  pending: { to: 'in_labeling', label: 'Entregar a rotulación', icon: 'send' },
  in_labeling: { to: 'labeled', label: 'Marcar rotulado', icon: 'check' },
  labeled: null,
};
const BACK: Record<LabelStatus, LabelStatus | null> = { pending: null, in_labeling: 'pending', labeled: 'in_labeling' };

export function PrintJobsPanel({ country, onChanged }: { country: string; onChanged?: () => void }) {
  const s = useSession();
  const toast = useToast();
  const canEdit = s.can('almacen', 'edit');
  const [label, setLabel] = useState<LabelStatus | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [pending, setPending] = useState(true);
  const [q, setQ] = useState('');
  const dq = useDebounced(q, 250);
  const list = useAsync(() => fetchPrintJobs(country, pending), [country, pending], []);
  useEffect(() => {
    const t = setInterval(() => !document.hidden && list.reload(), 60000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stable reload handle
  }, []);
  const found = useMemo(() => (list.data ?? []).filter((j) => matches(j, dq)), [list.data, dq]);
  const rows = label ? found.filter((j) => j.label_status === label) : found;
  const names = useNames((list.data ?? []).map((j) => j.label_status_by), country);
  const move = async (j: PrintJob, to: LabelStatus) => {
    setBusyId(j.odoo_id);
    try {
      await setLabelStatus(j.odoo_id, to);
      toast(`${j.order_name ?? 'Pedido'}: ${LABEL_STATUS[to].label}`);
      list.reload();
      onChanged?.();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
        <div className="seg" role="group" aria-label="Cuáles">
          <button aria-pressed={pending} onClick={() => setPending(true)}>
            Por hacer
          </button>
          <button aria-pressed={!pending} onClick={() => setPending(false)}>
            Todas (45 días)
          </button>
        </div>
        <div className="seg" role="group" aria-label="Rotulación">
          <button aria-pressed={label === null} onClick={() => setLabel(null)}>
            Rotulación: todas
          </button>
          {LABEL_KEYS.map((k) => (
            <button key={k} aria-pressed={label === k} onClick={() => setLabel(k)}>
              {LABEL_STATUS[k].label} <span className="tnum faint">{fmt(found.filter((j) => j.label_status === k).length)}</span>
            </button>
          ))}
        </div>
        <label className="input-icon" style={{ flex: 1, minWidth: 220 }}>
          <Icon name="search" size="sm" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Pedido, cliente, producto, texto…" aria-label="Buscar" />
        </label>
        <span className="faint" style={{ fontSize: 12 }}>
          {fmt(rows.length)} pedido{rows.length === 1 ? '' : 's'} · se actualiza cada 10 min desde Shopify y Odoo
        </span>
      </div>
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.reload} />
      ) : list.loading && !list.data?.length ? (
        <Loading />
      ) : !rows.length ? (
        <Empty icon="edit" title="Sin impresiones">
          {label || dq
            ? 'Ningún pedido coincide con este filtro.'
            : pending ? 'No hay pedidos con servicio de impresión por hacer.' : 'No hay pedidos con impresión en los últimos 45 días.'}
        </Empty>
      ) : (
        <div className="print-jobs" style={{ display: 'grid', gap: 10 }}>
          {rows.map((j) => (
            <div key={j.odoo_id} className="card" style={{ padding: '10px 14px' }}>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
                <b>{j.order_name ?? '—'}</b>
                {j.client_ref && j.client_ref !== j.order_name ? <span className="faint">{j.client_ref}</span> : null}
                <BrandTag brand={j.brand} />
                {j.stage ? <span className={`pill ${STAGE_PILL[j.stage as OrderStage] ?? ''}`}>{STAGE_LABEL[j.stage as OrderStage] ?? j.stage}</span> : null}
                {j.wms_state ? <span className="pill line">WMS: {j.wms_state}</span> : null}
                <span style={{ flex: 1 }} />
                {j.customer_name ? <span>{j.customer_name}</span> : null}
                <span className="faint" style={{ fontSize: 12 }}>{j.ordered_at ? dateTime(j.ordered_at) : ''}</span>
              </div>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 8 }} data-testid={`label-${j.odoo_id}`}>
                <span className={`pill ${LABEL_STATUS[j.label_status].pill}`}>{LABEL_STATUS[j.label_status].label}</span>
                {j.label_status_at ? (
                  <span className="faint" style={{ fontSize: 12 }}>
                    {[names(j.label_status_by), dateTime(j.label_status_at)].filter(Boolean).join(' · ')}
                  </span>
                ) : null}
                {canEdit ? (
                  <>
                    <span style={{ flex: 1 }} />
                    {BACK[j.label_status] ? (
                      <button type="button" className="btn sm ghost" disabled={busyId === j.odoo_id} onClick={() => move(j, BACK[j.label_status]!)} title={`Volver a «${LABEL_STATUS[BACK[j.label_status]!].label}»`}>
                        <Icon name="undo" size="xs" />
                        Deshacer
                      </button>
                    ) : null}
                    {NEXT[j.label_status] ? (
                      <button type="button" className="btn sm pri" disabled={busyId === j.odoo_id} onClick={() => move(j, NEXT[j.label_status]!.to)}>
                        <Icon name={NEXT[j.label_status]!.icon} size="xs" />
                        {busyId === j.odoo_id ? 'Guardando…' : NEXT[j.label_status]!.label}
                      </button>
                    ) : null}
                  </>
                ) : null}
              </div>
              {j.items.length ? (
                <table className="t">
                  <thead>
                    <tr>
                      <th>Producto</th>
                      <th style={{ textAlign: 'right' }}>Cant.</th>
                      <th>Qué imprimir</th>
                      <th>Vista previa</th>
                    </tr>
                  </thead>
                  <tbody>
                    {j.items.map((i, k) => (
                      <tr key={k}>
                        <td>
                          {i.product}
                          {i.sku ? <div className="faint" style={{ fontSize: 11.5 }}>{i.sku}</div> : null}
                        </td>
                        <td className="tnum" style={{ textAlign: 'right' }}>{fmt(i.qty)}</td>
                        <td>
                          {i.attrs.length ? (
                            i.attrs.map((a) => (
                              <div key={a.key}>
                                <span className="faint">{a.key}:</span> <b>{a.value}</b>
                              </div>
                            ))
                          ) : (
                            <span className="faint">—</span>
                          )}
                        </td>
                        <td>
                          {i.preview ? (
                            <a href={i.preview} target="_blank" rel="noreferrer" title="Abrir la vista previa">
                              {/* eslint-disable-next-line @next/next/no-img-element -- Shopify CDN preview */}
                              <img src={i.preview} alt={`Vista previa de ${i.product}`} style={{ height: 64, borderRadius: 6, border: '1px solid var(--line)' }} />
                            </a>
                          ) : (
                            <span className="faint">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : null}
              {j.note ? (
                <div style={{ marginTop: 6, whiteSpace: 'pre-wrap', fontSize: 13 }}>
                  <span className="faint">Indicaciones del pedido: </span>
                  {j.note}
                </div>
              ) : null}
              {!j.items.some((i) => i.attrs.length || i.preview) && !j.note ? (
                <div className="faint" style={{ marginTop: 6, fontSize: 12.5 }}>
                  El pedido no dice qué imprimir: pídeselo al asesor desde Pedidos («Pedir a ventas»).
                </div>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
