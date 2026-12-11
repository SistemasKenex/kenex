'use client';
import { AgencyValue } from '../AgencyValue';
import { Icon } from '../Icon';
import { useRef, useState } from 'react';
import { Chan, ErrorState, Loading, useToast } from '../ui';
import { CartBlock } from './CartBlock';
import { gotoCase } from './Thread';
import { OrderLinker } from './OrderLinker';
import { TemplateVarsTab } from './TemplateVarsTab';
import { WarehouseBlock } from '../almacen/WarehouseBlock';
import { OrderDrawer } from '../pedidos/PedidosView';
import { ContactCard, ConversationLabelsEditor, ConversationMetaEditor, MemoryBlock, removeProduct } from './ContactCard';
import { LabelChip, useLabelDefs } from '../LabelChip';
import { useSession } from '@/lib/session';
import { useAsync } from '@/lib/hooks';
import { fetchContactCases, fetchContactPanel, fetchOrders, unlinkOdooOrder } from '@/lib/data/conversations';
import { fetchProductsByRefs } from '@/lib/data/admin';
import { errMsg, shortTime, usd } from '@/lib/format';
import { STATUS_LABEL, caseMotive } from '@/lib/labels';
import type { CommerceOrder, ConversationListItem } from '@/lib/types';

const MATCHED_BY: Record<string, string> = {
  telefono: 'teléfono',
  correo: 'correo',
  cedula: 'cédula',
  numero_de_orden: 'número de orden',
};
/** Who tied the order to the conversation (0456): an advisor, the automatic detection after a purchase link, or the customer asking about it. */
function linkedLabel(l: NonNullable<CommerceOrder['linked']>): string {
  // 0563: an order of another recent conversation of the same customer says which case it comes from
  const from = l.case_number ? ` en el caso #${l.case_number}` : '';
  if (l.source === 'auto') return `Detectada sola${from}${l.matched_by && MATCHED_BY[l.matched_by] ? ` (por ${MATCHED_BY[l.matched_by]})` : ''}`;
  if (l.source === 'consulta') return 'La consultó el cliente';
  return `Asignada${l.by ? ` por ${l.by}` : ''}${from}`;
}

export function SidePanel({ conv, onChanged, onDeleteLead }: { conv: ConversationListItem; onChanged?: () => void; onDeleteLead?: () => void }) {
  const s = useSession();
  const toast = useToast();
  const [canEditContact, setCanEditContact] = useState(false);
  // 8-dic (Gabriel): clicking an order opens the same detail as /pedidos (Odoo, Shopify and Cashea live)
  const [openOrder, setOpenOrder] = useState<{ conv: string; o: CommerceOrder } | null>(null);
  const [meta, setMeta] = useState<{
    id: string;
    products: string[];
    labels: string[];
  } | null>(null);
  const canEditConv = s.can('conversaciones', 'edit') && (s.canSupervise || (conv.assignee_user_id === s.userId && conv.status !== 'resolved'));
  const labelDefs = useLabelDefs();
  const view = meta && meta.id === conv.id ? { ...conv, products: meta.products, labels: meta.labels } : conv;
  const onMeta = (v: { products: string[]; labels: string[] }) => {
    setMeta({ id: conv.id, ...v });
    onChanged?.();
  };
  const contactId = conv.contact_id;
  const forceOrders = useRef(false);
  const panel = useAsync(() => fetchContactPanel(contactId!), [contactId, conv.id], null, !!contactId);
  const orders = useAsync(
    () => {
      const force = forceOrders.current;
      forceOrders.current = false;
      return fetchOrders(contactId!, conv.id, { force });
    },
    [contactId, conv.id],
    [],
    !!contactId,
  );
  // current case first, then the others (newest first); clicking one scrolls the thread there (PEN-15679)
  const cases = useAsync(() => fetchContactCases(contactId!), [contactId, conv.id], [], !!contactId);
  const caseList = [...(cases.data ?? []).filter((x) => x.id === conv.id), ...(cases.data ?? []).filter((x) => x.id !== conv.id)];
  const reloadOrders = () => {
    forceOrders.current = true;
    orders.reload();
  };
  const refs = view.products ?? [];
  const products = useAsync(() => fetchProductsByRefs(conv.country, refs), [conv.country, refs.join(',')], [], refs.length > 0);
  // Pedidos tab first when the conversation is about an order or the contact has orders; the choice resets per conversation
  const [tabSel, setTabSel] = useState<{
    id: string;
    tab: 'pedidos' | 'info' | 'vars';
  } | null>(null);
  const tab = tabSel?.id === conv.id ? tabSel.tab : conv.vertical === 'pedidos' || (orders.data?.length ?? 0) > 0 ? 'pedidos' : 'info';
  const setTab = (t: 'pedidos' | 'info' | 'vars') => setTabSel({ id: conv.id, tab: t });

  if (!contactId) return <div className="sb faint">Conversación sin contacto asociado.</div>;
  const c = panel.data?.contact;
  return (
    <>
      {panel.loading && !panel.data ? <Loading inline label="Cargando contacto…" /> : null}
      {panel.error ? <ErrorState compact error={panel.error} onRetry={panel.reload} /> : null}
      <ContactCard
        conv={conv}
        contact={c ?? null}
        loading={panel.loading}
        onCanEdit={setCanEditContact}
        onDelete={onDeleteLead}
        onSaved={() => {
          panel.reload();
          onChanged?.();
        }}
      />

      {/* 8-dic (Gabriel): the card splits in two tabs, everything about orders and everything else */}
      <div className="seg sb-tabs" role="group" aria-label="Ficha del lead">
        <button aria-pressed={tab === 'pedidos'} onClick={() => setTab('pedidos')}>
          <Icon name="bag" size="sm" />
          Pedidos{orders.data?.length ? ` (${orders.data.length})` : ''}
        </button>
        <button aria-pressed={tab === 'info'} onClick={() => setTab('info')}>
          <Icon name="user" size="sm" />
          Info
        </button>
        <button aria-pressed={tab === 'vars'} onClick={() => setTab('vars')}>
          <Icon name="key" size="sm" />
          Variables
        </button>
      </div>

      {tab === 'vars' ? <TemplateVarsTab conv={conv} /> : null}

      {tab === 'pedidos' ? (
        <>
          <div className="sb">
            <div className="sb-h">
              <span className="eyebrow">Pedidos · Odoo y Shopify</span>
              <span className="pill" title="Conectores de solo lectura">
                <Icon name="eye" size="xs" />
                Solo lectura
              </span>
            </div>
            {orders.loading ? <Loading inline label="Consultando pedidos…" /> : null}
            {orders.error ? <ErrorState compact error={`No se pudieron consultar: ${orders.error}`} onRetry={reloadOrders} /> : null}
            {!orders.loading && !orders.error && !orders.data?.length ? (
              <div className="faint" style={{ fontSize: 12.5 }}>
                Sin pedidos asociados a este contacto.
              </div>
            ) : null}
            {orders.data?.map((o) => (
              <div
                className="ord click"
                key={`${o.source}-${o.ref}`}
                role="button"
                tabIndex={0}
                title="Ver el detalle del pedido"
                aria-label={`Ver el detalle del pedido ${o.ref}`}
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest('button, a')) return;
                  setOpenOrder({ conv: conv.id, o });
                }}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
                  e.preventDefault();
                  setOpenOrder({ conv: conv.id, o });
                }}
              >
                {o.linked ? (
                  <div className="olinked">
                    <Icon name="link" size="xs" />
                    <span className="ell">
                      {linkedLabel(o.linked)} · {shortTime(o.linked.at)}
                    </span>
                    {canEditConv && !o.linked.case_number ? (
                      <button
                        type="button"
                        className="iconbtn"
                        aria-label={`Quitar la orden ${o.ref} de esta conversación`}
                        title="Quitar de esta conversación"
                        onClick={() =>
                          unlinkOdooOrder(conv.id, o.linked!.ref)
                            .then(() => {
                              toast(`Orden ${o.ref} quitada de la conversación`);
                              reloadOrders();
                            })
                            .catch((e) => toast(`No se pudo quitar: ${errMsg(e)}`))
                        }
                      >
                        <Icon name="x" size="xs" />
                      </button>
                    ) : null}
                  </div>
                ) : null}
                <div className="oh">
                  <b>{o.ref}</b>
                  {o.status ? <span className="pill pri">{o.status}</span> : null}
                  {o.total != null ? (
                    <span style={{ marginLeft: 'auto' }} className="tnum">
                      {o.currency && o.currency !== 'USD' ? `${o.currency} ${o.total.toLocaleString('es-VE')}` : usd(o.total)}
                    </span>
                  ) : null}
                  <Icon name="right" size="xs" className="ord-go" />
                </div>
                {o.items?.length || o.date ? <div className="ol">{[o.items?.join(', '), o.date].filter(Boolean).join(' · ')}</div> : null}
                {o.dispatch ? (
                  <dl className="disp">
                    <dt>Agencia</dt>
                    <dd>
                      <AgencyValue agency={o.dispatch.agency} labelAgency={o.dispatch.label_agency} />
                    </dd>
                    <dt>Guía</dt>
                    <dd className="mono">{o.dispatch.tracking ?? '—'}</dd>
                    <dt>Estado</dt>
                    <dd>
                      {o.dispatch.status ?? '—'}
                      {o.dispatch.date ? <span className="faint"> {o.dispatch.date}</span> : null}
                    </dd>
                  </dl>
                ) : null}
                {o.cashea ? (
                  <div className={`ocashea ${o.cashea.mismatch ? 'bad' : ''}`} data-testid="order-cashea">
                    <div className="ocashea-h">
                      <b>Cashea {o.cashea.order}</b>
                      {o.cashea.found ? (
                        <span className={`pill ${o.cashea.status === 'cancelada' ? 'bad' : 'ok'}`}>
                          {[o.cashea.status, o.cashea.delivery].filter(Boolean).join(' · ')}
                        </span>
                      ) : (
                        <span className="faint">no está en nuestra copia de Cashea</span>
                      )}
                    </div>
                    {o.cashea.found ? (
                      <div className="faint">
                        {[
                          o.cashea.cancelled_who ? `la anuló ${o.cashea.cancelled_who}` : null,
                          o.cashea.channel,
                          o.cashea.synced_min != null ? `dato de hace ${minTxt(o.cashea.synced_min)}` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                    ) : null}
                    {o.cashea.mismatch ? (
                      <div className="ocashea-warn">
                        <Icon name="alert" size="xs" /> {o.cashea.mismatch}
                      </div>
                    ) : null}
                  </div>
                ) : null}
                <div className="srcrow">
                  <Icon name="db" size="xs" />
                  {o.source === 'odoo' ? 'Odoo' : 'Shopify'}
                  {o.invoice_status ? ` · ${o.invoice_status}` : ''}
                </div>
              </div>
            ))}
            {canEditConv && conv.country === 'VE' ? (
              <OrderLinker
                conversationId={conv.id}
                linkedRefs={(orders.data ?? []).filter((o) => o.linked && o.linked.source !== 'consulta' && !o.linked.case_number).map((o) => o.ref.toUpperCase())}
                onLinked={reloadOrders}
              />
            ) : null}
          </div>
          <WarehouseBlock conversationId={conv.id} orderRefs={[...new Set((orders.data ?? []).map((o) => o.ref.toUpperCase()))]} />
        </>
      ) : tab === 'info' ? (
        <>
          <div className="sb">
            <div className="sb-h">
              <span className="eyebrow">Identidades</span>
            </div>
            {panel.data?.identities.length ? (
              panel.data.identities.map((i) => (
                <div className="idn" key={i.id}>
                  {i.channel ? <Chan kind={i.channel.kind} /> : null}
                  <span className="ell" style={{ flex: 1 }}>
                    {i.external_id}
                  </span>
                  <span className={`v pill ${i.verified_level >= 1 ? 'ok' : ''}`}>Nivel {i.verified_level}</span>
                </div>
              ))
            ) : (
              <div className="faint" style={{ fontSize: 12.5 }}>
                Sin identidades registradas.
              </div>
            )}
            <div className="idn faint" style={{ fontSize: 11.5 }}>
              <Icon name="shield" size="xs" />
              Nivel de identidad en esta conversación:{' '}
              <b style={{ color: 'var(--text)' }}>{conv.identity_level ? `Nivel ${conv.identity_level}` : 'Sin verificar'}</b>
            </div>
          </div>

          {view.labels?.length || canEditConv ? (
            <div className="sb">
              <div className="sb-h">
                <span className="eyebrow">Etiquetas de la conversación</span>
              </div>
              {canEditConv ? (
                <ConversationLabelsEditor conv={view} onSaved={onMeta} />
              ) : (
                <div className="row wrap" style={{ gap: 5 }}>
                  {(view.labels ?? []).map((l) =>
                    labelDefs.byKey.get(l) ? (
                      <LabelChip key={l} def={labelDefs.byKey.get(l)} />
                    ) : (
                      <span className="tag" key={l}>
                        <Icon name="tag" size="xs" />
                        {l}
                      </span>
                    ),
                  )}
                </div>
              )}
            </div>
          ) : null}

          <MemoryBlock contact={c ?? null} memory={panel.data?.memory ?? null} canEdit={canEditContact} onSaved={panel.reload} />

          <CartBlock conv={conv} />

          {refs.length || canEditConv ? (
            <div className="sb">
              <div className="sb-h">
                <span className="eyebrow">Productos de interés</span>
              </div>
              {products.loading ? <Loading inline /> : null}
              <div className="pv-grid">
                {products.data?.map((p) => {
                  const v = p.variants?.[0];
                  const img = p.image_url ?? v?.image_url;
                  return (
                    <div className="pv-it" key={p.id}>
                      <a
                        href={p.url ?? '#'}
                        target="_blank"
                        rel="noreferrer"
                        style={{
                          color: 'inherit',
                          textDecoration: 'none',
                          display: 'contents',
                        }}
                      >
                        {img ? (
                          // eslint-disable-next-line @next/next/no-img-element -- Shopify CDN thumbnail
                          <img
                            src={img}
                            alt=""
                            style={{
                              width: 54,
                              height: 54,
                              objectFit: 'contain',
                            }}
                            loading="lazy"
                          />
                        ) : (
                          <Icon name="bag" size="lg" />
                        )}
                        <b className="ell">{p.title}</b>
                        <span>{usd(v?.price_usd ?? null, 0)}</span>
                      </a>
                      {canEditConv ? (
                        <button
                          type="button"
                          className="pv-x"
                          aria-label={`Quitar ${p.title} de productos de interés`}
                          onClick={() =>
                            removeProduct(view, p.title)
                              .then(onMeta)
                              .catch((e) => toast(`No se pudo quitar: ${errMsg(e)}`, 'err'))
                          }
                        >
                          <Icon name="x" size="xs" />
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
              {!products.loading && !products.data?.length ? (
                <div className="faint" style={{ fontSize: 12.5 }}>
                  Sin productos del catálogo todavía.
                </div>
              ) : null}
              <ConversationMetaEditor conv={view} canEdit={canEditConv} kind="products" onSaved={onMeta} />
            </div>
          ) : null}

          <div className="sb">
            <div className="sb-h">
              <span className="eyebrow">Casos de este cliente</span>
            </div>
            {caseList.length > 1 || (caseList.length === 1 && caseList[0].id !== conv.id) ? (
              caseList.map((p) => {
                const isCur = p.id === conv.id;
                const st = isCur ? conv.status : p.status;
                return (
                  <div className={`case-row${isCur ? ' cur' : ''}`} key={p.id}>
                    <button type="button" className="idn case-go" onClick={() => gotoCase(p.id)} aria-current={isCur ? 'true' : undefined} title={isCur ? 'Ir al caso actual' : 'Ver este caso en el chat'}>
                      <Chan kind={p.channel_kind} />
                      <span className="case-main">
                        <span className="ell">
                          {isCur ? 'Caso actual' : 'Caso'} #{p.number} · {caseMotive(isCur ? { ...p, intent: conv.intent, summary: conv.summary } : p)}
                        </span>
                        <span className="faint case-sub">
                          {shortTime(p.created_at)} · {STATUS_LABEL[st] ?? st}
                        </span>
                      </span>
                    </button>
                    {!isCur && p.status !== 'resolved' ? (
                      <a className="case-open" href={`/inbox?c=${p.id}`} title="Abrir este caso para atenderlo (asignar, cerrar...)">
                        Abrir este caso
                      </a>
                    ) : null}
                  </div>
                );
              })
            ) : (
              <div className="faint" style={{ fontSize: 12.5 }}>
                Es su primer caso.
              </div>
            )}
          </div>
        </>
      ) : null}
      {openOrder?.conv === conv.id ? (
        <OrderDrawer
          lookup={{ ref: openOrder.o.ref, conversationId: conv.id, cashea: openOrder.o.cashea?.order ?? null }}
          inConversation
          onClose={() => setOpenOrder(null)}
        />
      ) : null}
    </>
  );
}

/** «12 min», «3 h», «2 días» for the age of the Cashea copy. */
function minTxt(m: number): string {
  if (m < 60) return `${Math.max(1, m)} min`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h`;
  return `${Math.round(m / 1440)} días`;
}
