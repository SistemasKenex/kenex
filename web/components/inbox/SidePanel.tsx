'use client';
import { Icon } from '../Icon';
import { Avatar, Chan, ErrorState, Loading } from '../ui';
import { useAsync } from '@/lib/hooks';
import { fetchContactPanel, fetchOrders } from '@/lib/data/conversations';
import { fetchProductsByRefs } from '@/lib/data/admin';
import { shortTime, usd } from '@/lib/format';
import { STATUS_LABEL } from '@/lib/labels';
import type { ConversationListItem, Json } from '@/lib/types';

function factsList(facts: Json | undefined): string[] {
  if (!facts) return [];
  if (Array.isArray(facts)) return facts.map((f) => (typeof f === 'string' ? f : f && typeof f === 'object' && 'fact' in f ? String((f as { fact: unknown }).fact) : JSON.stringify(f)));
  if (typeof facts === 'object') return Object.entries(facts).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`);
  return [String(facts)];
}

export function SidePanel({ conv }: { conv: ConversationListItem }) {
  const contactId = conv.contact_id;
  const panel = useAsync(() => fetchContactPanel(contactId!, conv.id), [contactId, conv.id], null, !!contactId);
  const orders = useAsync(() => fetchOrders(contactId!, conv.id), [contactId, conv.id], [], !!contactId);
  const refs = conv.products ?? [];
  const products = useAsync(() => fetchProductsByRefs(conv.country, refs), [conv.country, refs.join(',')], [], refs.length > 0);

  if (!contactId) return <div className="sb faint">Conversación sin contacto asociado.</div>;
  const c = panel.data?.contact;
  const name = c?.name || conv.contact?.name || c?.phone_e164 || 'Contacto';
  return (
    <>
      <div className="sb">
        {panel.loading ? <Loading inline label="Cargando contacto…" /> : null}
        {panel.error ? <ErrorState compact error={panel.error} onRetry={panel.reload} /> : null}
        <div className="contact">
          <Avatar name={name} size="lg" />
          <div style={{ minWidth: 0 }}>
            <div className="nm">{name}</div>
            <div className="sub">{c?.odoo_partner_id || c?.shopify_customer_id ? 'Cliente' : 'Lead'}</div>
            {conv.sentiment ? (
              <div className="row" style={{ marginTop: 4, gap: 4 }}>
                <span className={`pill ${conv.sentiment === 'negative' || conv.sentiment === 'neg' ? 'bad' : conv.sentiment === 'positive' || conv.sentiment === 'pos' ? 'ok' : ''}`}>
                  <Icon name={conv.sentiment.startsWith('neg') ? 'frown' : conv.sentiment.startsWith('pos') ? 'smile' : 'meh'} size="xs" />
                  {conv.sentiment.startsWith('neg') ? 'Molesto' : conv.sentiment.startsWith('pos') ? 'Positivo' : 'Neutro'}
                </span>
              </div>
            ) : null}
          </div>
        </div>
        <dl className="kv" style={{ margin: '12px 0 0' }}>
          <dt>Teléfono</dt>
          <dd className="tnum">{c?.phone_e164 ?? '—'}</dd>
          <dt>Correo</dt>
          <dd className="ell">{c?.email ?? '—'}</dd>
          <dt>Cédula</dt>
          <dd>{c?.doc_last4 ? `•••• ${c.doc_last4}` : '—'}</dd>
          <dt>Cliente desde</dt>
          <dd>{c ? shortTime(c.created_at) : '—'}</dd>
        </dl>
      </div>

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
          Nivel de identidad en esta conversación: <b style={{ color: 'var(--text)' }}>{conv.identity_level ? `Nivel ${conv.identity_level}` : 'Sin verificar'}</b>
        </div>
      </div>

      {conv.labels?.length ? (
        <div className="sb">
          <div className="sb-h">
            <span className="eyebrow">Etiquetas</span>
          </div>
          <div className="row wrap" style={{ gap: 5 }}>
            {conv.labels.map((l) => (
              <span className="tag" key={l}>
                <Icon name="tag" size="xs" />
                {l}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      <div className="sb">
        <div className="sb-h">
          <span className="eyebrow">Memoria del cliente</span>
          <span className="pill ai" title="Hechos durables extraídos por la IA">
            <Icon name="spark" size="xs" />
            IA
          </span>
        </div>
        {panel.data?.memory?.summary ? <div className="mem" style={{ display: 'block' }}>{panel.data.memory.summary}</div> : null}
        {factsList(panel.data?.memory?.facts).map((f, i) => (
          <div className="mem" key={i}>
            <span className="mi">
              <Icon name="spark" size="xs" />
            </span>
            <span>{f}</span>
          </div>
        ))}
        {!panel.data?.memory ? (
          <div className="faint" style={{ fontSize: 12.5 }}>
            Sin hechos durables todavía. Se extraen al cerrar conversaciones.
          </div>
        ) : null}
      </div>

      <div className="sb">
        <div className="sb-h">
          <span className="eyebrow">Pedidos · Odoo y Shopify</span>
          <span className="pill" title="Conectores de solo lectura">
            <Icon name="eye" size="xs" />
            Solo lectura
          </span>
        </div>
        {orders.loading ? <Loading inline label="Consultando pedidos…" /> : null}
        {orders.error ? <ErrorState compact error={`No se pudieron consultar: ${orders.error}`} onRetry={orders.reload} /> : null}
        {!orders.loading && !orders.error && !orders.data?.length ? (
          <div className="faint" style={{ fontSize: 12.5 }}>
            Sin pedidos asociados a este contacto.
          </div>
        ) : null}
        {orders.data?.map((o) => (
          <div className="ord" key={`${o.source}-${o.ref}`}>
            <div className="oh">
              <b>{o.ref}</b>
              {o.status ? <span className="pill pri">{o.status}</span> : null}
              {o.total != null ? (
                <span style={{ marginLeft: 'auto' }} className="tnum">
                  {o.currency && o.currency !== 'USD' ? `${o.currency} ${o.total.toLocaleString('es-VE')}` : usd(o.total)}
                </span>
              ) : null}
            </div>
            {o.items?.length || o.date ? (
              <div className="ol">
                {[o.items?.join(', '), o.date].filter(Boolean).join(' · ')}
              </div>
            ) : null}
            {o.dispatch ? (
              <dl className="disp">
                <dt>Agencia</dt>
                <dd>{o.dispatch.agency ?? '—'}</dd>
                <dt>Guía</dt>
                <dd className="mono">{o.dispatch.tracking ?? '—'}</dd>
                <dt>Estado</dt>
                <dd>
                  {o.dispatch.status ?? '—'}
                  {o.dispatch.date ? <span className="faint"> {o.dispatch.date}</span> : null}
                </dd>
              </dl>
            ) : null}
            <div className="srcrow">
              <Icon name="db" size="xs" />
              {o.source === 'odoo' ? 'Odoo' : 'Shopify'}
              {o.invoice_status ? ` · ${o.invoice_status}` : ''}
            </div>
          </div>
        ))}
      </div>

      {refs.length ? (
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
                <a className="pv-it" key={p.id} href={p.url ?? '#'} target="_blank" rel="noreferrer" style={{ color: 'inherit', textDecoration: 'none' }}>
                  {img ? (
                    // eslint-disable-next-line @next/next/no-img-element -- Shopify CDN thumbnail
                    <img src={img} alt="" style={{ width: 54, height: 54, objectFit: 'contain' }} loading="lazy" />
                  ) : (
                    <Icon name="bag" size="lg" />
                  )}
                  <b className="ell">{p.title}</b>
                  <span>{usd(v?.price_usd ?? null, 0)}</span>
                </a>
              );
            })}
          </div>
          {!products.loading && !products.data?.length ? (
            <div className="faint" style={{ fontSize: 12.5 }}>
              {refs.join(', ')}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="sb">
        <div className="sb-h">
          <span className="eyebrow">Conversaciones anteriores</span>
        </div>
        {panel.data?.previous.length ? (
          panel.data.previous.map((p) => (
            <a className="idn" key={p.id} href={`/inbox?c=${p.id}`} style={{ color: 'inherit', textDecoration: 'none' }}>
              <Chan kind={p.channel_kind} />
              <span className="ell" style={{ flex: 1 }}>
                #{p.number} · {p.intent ?? p.summary ?? STATUS_LABEL[p.status]}
              </span>
              <span className="faint" style={{ fontSize: 11.5 }}>
                {shortTime(p.last_message_at)}
              </span>
            </a>
          ))
        ) : (
          <div className="faint" style={{ fontSize: 12.5 }}>
            Es su primera conversación.
          </div>
        )}
      </div>
    </>
  );
}
