'use client';
// Configuración → Conexiones (Gabriel, 9-dic-2026): the WhatsApp numbers and every platform Kenex is connected to, with
// their state. The overview is local data (integrations_overview); «Probar conexiones» asks each platform live
// (integrations-check). Read only and admins only. Data: lib/data/integrations.ts (0476).
import { useMemo, type ReactNode } from 'react';
import { Icon } from '../Icon';
import { BrandTag, Chan, ErrorState, Loading } from '../ui';
import { useSession } from '@/lib/session';
import { useAsync, useNow } from '@/lib/hooks';
import { dateTime, fmt, minutesSince, usd, waitTxt } from '@/lib/format';
import { fetchIntegrations, runLiveChecks, type ChannelConn, type CommerceConn, type IntegrationsOverview, type LiveCheck } from '@/lib/data/integrations';

type Health = 'ok' | 'warn' | 'bad' | 'off';
const HEALTH_PILL: Record<Health, string> = { ok: 'ok', warn: 'warn', bad: 'bad', off: 'line' };
const AI_MODE: Record<string, string> = { auto: 'Responde Nova', shadow: 'Observación: Nova solo sugiere', off: 'Nova apagada' };
const QUALITY: Record<string, [string, Health]> = { GREEN: ['Alta (verde)', 'ok'], YELLOW: ['Media (amarilla)', 'warn'], RED: ['Baja (roja)', 'bad'], UNKNOWN: ['Sin datos', 'off'] };
const NAME_STATUS: Record<string, [string, Health]> = {
  APPROVED: ['Aprobado', 'ok'],
  AVAILABLE_WITHOUT_REVIEW: ['Disponible', 'ok'],
  PENDING_REVIEW: ['En revisión', 'warn'],
  DECLINED: ['Rechazado: corregir en el Business Manager', 'warn'],
  EXPIRED: ['Vencido', 'warn'],
  NONE: ['Sin nombre', 'warn'],
};
const TIER: Record<string, string> = { TIER_50: '50 al día', TIER_250: '250 al día', TIER_1K: '1.000 al día', TIER_10K: '10.000 al día', TIER_100K: '100.000 al día', TIER_UNLIMITED: 'Sin límite' };

const ago = (iso: string | null | undefined, now: number | undefined) => {
  if (!iso) return '—';
  const m = minutesSince(iso, now);
  return m < 1 ? 'hace un momento' : `hace ${waitTxt(m)}`;
};
const stale = (iso: string | null | undefined, minutes: number, now: number | undefined): boolean => !iso || minutesSince(iso, now) > minutes;

function KV({ rows }: { rows: Array<[string, React.ReactNode]> }) {
  const shown = rows.filter(([, v]) => v !== null && v !== undefined && v !== '' && v !== false);
  return (
    <div className="cx-kv">
      {shown.map(([k, v]) => (
        <div key={k} style={{ display: 'contents' }}>
          <span className="faint">{k}</span>
          <span>{v}</span>
        </div>
      ))}
    </div>
  );
}

function LivePill({ check, running }: { check: LiveCheck | undefined; running: boolean }) {
  if (!check) return running ? <span className="pill line">Probando…</span> : null;
  return (
    <span className={`pill ${check.ok ? 'ok' : 'bad'}`} title={check.ok ? `Respondió en ${fmt(check.ms)} ms` : check.error}>
      <Icon name={check.ok ? 'check' : 'alert'} size="xs" /> {check.ok ? `Responde · ${fmt(check.ms)} ms` : 'No responde'}
    </span>
  );
}

export function ConexionesView({ tabs }: { tabs?: ReactNode } = {}) {
  const s = useSession();
  const now = useNow(30_000) || undefined; // 0 until mounted
  const ov = useAsync<IntegrationsOverview>(() => fetchIntegrations(s.country), [s.country], null);
  const live = useAsync(() => runLiveChecks(s.country), [s.country], null);
  const checks = useMemo(() => new Map((live.data?.checks ?? []).map((c) => [c.id, c])), [live.data]);
  const running = live.loading;
  const checkErr = live.error;
  const checkedAt = live.data?.at ?? null;
  const test = live.reload;

  const d = ov.data;
  const wa = (d?.channels ?? []).filter((c) => c.kind === 'whatsapp');
  const others = (d?.channels ?? []).filter((c) => c.kind !== 'whatsapp');

  return (
    <div className="page cx">
      <div className="ph-title">
        <div>
          <h2>{tabs ? 'Configuración' : 'Conexiones'}</h2>
          <p>
            Los canales por donde escriben los clientes y las plataformas de las que Kenex lee datos. Kenex solo lee de Odoo, Shopify y Cashea; en
            WhatsApp e Instagram recibe y envía mensajes. Los tokens viven en los secretos del servidor y no se muestran aquí.
          </p>
        </div>
        <div className="row" style={{ gap: 8, alignItems: 'center' }}>
          {checkedAt ? <span className="faint" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>Probado {ago(checkedAt, now)}</span> : null}
          <button
            className="btn sm"
            onClick={() => {
              ov.reload();
              test();
            }}
            disabled={running}
          >
            <Icon name="refresh" size="xs" /> {running ? 'Probando…' : 'Probar conexiones'}
          </button>
        </div>
      </div>
      {tabs}
      {ov.error ? <ErrorState error={ov.error} onRetry={ov.reload} /> : null}
      {checkErr ? <ErrorState compact error={`No se pudo hacer la prueba en vivo: ${checkErr}`} onRetry={test} /> : null}
      {ov.loading && !d ? <Loading /> : null}

      {d ? (
        <>
          <h3 className="cx-sec">
            <Chan kind="whatsapp" title={false} /> WhatsApp
          </h3>
          {!wa.length ? <p className="faint">Este país no tiene números de WhatsApp conectados.</p> : null}
          <div className="cx-grid">
            {wa.map((c) => (
              <WhatsAppCard key={c.id} c={c} check={checks.get(`wa:${c.id}`)} running={running} now={now} />
            ))}
          </div>

          <h3 className="cx-sec">
            <Icon name="msg" size="sm" /> Otros canales
          </h3>
          <div className="card cx-list">
            {others.map((c) => (
              <ChannelRow key={c.id} c={c} now={now} />
            ))}
            {d.webhook ? (
              <div className="cx-row">
                <div className="cx-name">
                  <Icon name="bolt" size="sm" />
                  <div>
                    <b>Webhook de Meta</b>
                    <div className="faint">Por aquí llegan los mensajes de WhatsApp e Instagram</div>
                  </div>
                </div>
                <span className={`pill ${d.webhook.errors_24h ? 'warn' : d.webhook.pending > 5 ? 'warn' : 'ok'}`}>
                  {d.webhook.errors_24h ? `${fmt(d.webhook.errors_24h)} con error en 24 h` : 'Sin errores'}
                </span>
                <span className="faint cx-meta">
                  {fmt(d.webhook.n_24h)} eventos en 24 h · último {ago(d.webhook.last_at, now)}
                  {d.webhook.pending ? ` · ${fmt(d.webhook.pending)} por procesar` : ''}
                  {d.webhook.last_error ? ` · ${d.webhook.last_error}` : ''}
                </span>
              </div>
            ) : null}
          </div>

          <h3 className="cx-sec">
            <Icon name="db" size="sm" /> Plataformas
          </h3>
          <div className="card cx-list">
            {d.commerce.map((cc) => (
              <CommerceRow key={cc.id} cc={cc} check={checks.get(`cc:${cc.id}`)} running={running} now={now} />
            ))}
            {d.cashea.map((x) => {
              const ck = checks.get(`cashea:${x.brand}`);
              const h: Health = ck && !ck.ok ? 'bad' : stale(x.last_sync, 20, now) ? 'warn' : 'ok';
              return (
                <div className="cx-row" key={`cashea-${x.brand}`}>
                  <div className="cx-name">
                    <Icon name="receipt" size="sm" />
                    <div>
                      <b>Cashea</b> <BrandTag brand={x.brand} />
                      <div className="faint">Pedidos financiados: estado, entrega y anulaciones (solo lectura)</div>
                    </div>
                  </div>
                  <span className={`pill ${HEALTH_PILL[h]}`}>{h === 'ok' ? 'Al día' : h === 'warn' ? 'Copia atrasada' : 'Con error'}</span>
                  <span className="faint cx-meta">
                    Copia actualizada {ago(x.last_sync, now)} · {fmt(x.orders_24h)} pedidos en 24 h · {fmt(x.orders_15d)} en 15 días
                  </span>
                  <LivePill check={ck} running={running} />
                </div>
              );
            })}
            {d.orders_queue ? (
              <div className="cx-row">
                <div className="cx-name">
                  <Icon name="truck" size="sm" />
                  <div>
                    <b>Cola de pedidos</b>
                    <div className="faint">Odoo + Cashea + Shopify, cada minuto</div>
                  </div>
                </div>
                <span className={`pill ${d.orders_queue.last_error ? 'bad' : stale(d.orders_queue.synced_at, 10, now) ? 'warn' : 'ok'}`}>
                  {d.orders_queue.last_error ? 'Con error' : stale(d.orders_queue.synced_at, 10, now) ? 'Atrasada' : 'Al día'}
                </span>
                <span className="faint cx-meta">
                  Sincronizada {ago(d.orders_queue.synced_at, now)} · {fmt(d.orders_queue.rows)} pedidos
                  {d.orders_queue.last_error ? ` · ${d.orders_queue.last_error}` : ''}
                </span>
              </div>
            ) : null}
            {d.product_stock ? (() => {
              const ps = d.product_stock;
              const lastSync = ps.stock_checked_at && (!ps.updated_at || ps.stock_checked_at > ps.updated_at) ? ps.stock_checked_at : ps.updated_at;
              const isStale = stale(lastSync, 10, now);
              return (
                <div className="cx-row">
                  <div className="cx-name">
                    <Icon name="grid" size="sm" />
                    <div>
                      <b>Inventario Odoo (0114 ONLINE)</b>
                      <div className="faint">Stock de productos en pedidos y disponibilidad (pedidos atascados), cada minuto · solo lectura (no escribe en Shopify)</div>
                    </div>
                  </div>
                  <span className={`pill ${isStale ? 'warn' : 'ok'}`}>{isStale ? 'Atrasado' : 'Al día'}</span>
                  <span className="faint cx-meta">
                    Actualizado {ago(lastSync, now)} · {fmt(ps.products)} productos · {fmt(ps.online_available)} disponibles ONLINE · {fmt(ps.online_zero)} en cero ONLINE
                    {ps.yucas_orders ? ` · ${fmt(ps.yucas_orders)} pedidos atascados` : ''}
                  </span>
                </div>
              );
            })() : null}
            {d.fx ? (
              <div className="cx-row">
                <div className="cx-name">
                  <Icon name="chart" size="sm" />
                  <div>
                    <b>Tasa BCV</b>
                    <div className="faint">Referencia en bolívares de los precios</div>
                  </div>
                </div>
                <span className={`pill ${minutesSince(d.fx.valid_on + 'T12:00:00-04:00', now) > 4 * 1440 ? 'warn' : 'ok'}`}>Bs {fmt(d.fx.rate, 2)}</span>
                <span className="faint cx-meta">
                  Vigente el {d.fx.valid_on.split('-').reverse().join('/')} · consultada {dateTime(d.fx.fetched_at)}
                </span>
              </div>
            ) : null}
            {d.ai ? (
              <div className="cx-row">
                <div className="cx-name">
                  <Icon name="spark" size="sm" />
                  <div>
                    <b>IA · Anthropic</b>
                    <div className="faint">Modelo de Nova: {(d.ai.models ?? []).join(', ') || '—'}</div>
                  </div>
                </div>
                <span className={`pill ${d.ai.enabled === false ? 'bad' : 'ok'}`}>{d.ai.enabled === false ? 'Apagada' : 'Activa'}</span>
                <span className="faint cx-meta">
                  Hoy: {fmt(d.ai.runs_today)} respuestas · {usd(Number(d.ai.cost_today))}
                  {d.ai.budget != null ? ` de ${usd(Number(d.ai.budget))} de tope diario` : ''}
                  {d.ai.errors_today ? ` · ${fmt(d.ai.errors_today)} con error` : ''} · última {ago(d.ai.last_at, now)}
                </span>
              </div>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}

function WhatsAppCard({ c, check, running, now }: { c: ChannelConn; check: LiveCheck | undefined; running: boolean; now: number | undefined }) {
  const m = (check?.data ?? {}) as { verified_name?: string; status?: string; quality?: string; name_status?: string; tier?: string; throughput?: string; apps?: string[] };
  const q = m.quality ? (QUALITY[m.quality] ?? [m.quality, 'off']) : null;
  const ns = m.name_status ? (NAME_STATUS[m.name_status] ?? [m.name_status, 'off']) : null;
  const others = (m.apps ?? []).filter((a) => !/kenex/i.test(a));
  const kenexSubscribed = (m.apps ?? []).some((a) => /kenex/i.test(a));
  const live = c.status === 'active' && c.inbox?.active;
  return (
    <section className="card cx-card">
      <div className="cx-h">
        <Chan kind="whatsapp" title={false} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <b>{c.phone ?? c.name}</b> <BrandTag brand={c.brand} />
          <div className="faint ell">{m.verified_name ?? c.name}</div>
        </div>
        <span className={`pill ${live ? 'ok' : 'warn'}`}>{live ? 'Activo' : c.status === 'active' ? 'Bandeja oculta' : 'En configuración'}</span>
      </div>
      <div className="cx-live">
        <LivePill check={check} running={running} />
        {check?.ok && m.status ? <span className={`pill ${m.status === 'CONNECTED' ? 'ok' : 'bad'}`}>{m.status === 'CONNECTED' ? 'Conectado a Meta' : m.status}</span> : null}
        {check && !check.ok ? <span className="faint">{check.error}</span> : null}
      </div>
      <KV
        rows={[
          ['Atención', c.inbox ? (c.inbox.active ? (AI_MODE[c.inbox.ai_mode] ?? c.inbox.ai_mode) : 'Bandeja oculta: los mensajes no entran') : 'Sin bandeja'],
          ['Calidad', q ? <span className={`pill ${HEALTH_PILL[q[1]]}`}>{q[0]}</span> : null],
          ['Nombre visible', ns ? <span className={`pill ${HEALTH_PILL[ns[1]]}`}>{ns[0]}</span> : null],
          ['Límite de envíos', m.tier ? (TIER[m.tier] ?? m.tier) : null],
          [
            'Recibe eventos',
            check?.ok ? (
              <span>
                {kenexSubscribed ? 'Kenex' : <span className="bad">Kenex no está suscrito</span>}
                {others.length ? (
                  <span className="pill warn" style={{ marginLeft: 6 }} title="Otra plataforma también recibe los mensajes de este número">
                    También {others.join(', ')}
                  </span>
                ) : null}
              </span>
            ) : null,
          ],
          [
            'Últimas 24 h',
            c.stats
              ? `${fmt(c.stats.in_24h)} recibidos · ${fmt(c.stats.out_24h)} enviados (${fmt(c.stats.ai_24h)} de Nova)${c.stats.failed_24h ? ` · ${fmt(c.stats.failed_24h)} fallidos` : ''}`
              : null,
          ],
          ['Último mensaje', c.stats?.last_in ? `recibido ${ago(c.stats.last_in, now)}` : 'sin mensajes en 24 h'],
          ['Conversaciones abiertas', fmt(c.open)],
          ['Envíos con error', c.outbox?.failed_24h ? <span className="bad">{`${fmt(c.outbox.failed_24h)} en 24 h · ${c.outbox.last_error ?? ''}`}</span> : null],
          ['Token', c.token ? 'Configurado en los secretos' : <span className="bad">Falta</span>],
          [
            'Ids de Meta',
            <span className="mono faint" key="ids">
              número {c.external_id ?? '—'} · WABA {c.waba_id ?? '—'}
            </span>,
          ],
        ]}
      />
    </section>
  );
}

function ChannelRow({ c, now }: { c: ChannelConn; now: number | undefined }) {
  const pendingIg = c.kind === 'instagram' && c.status !== 'active';
  const live = c.status === 'active' && c.inbox?.active;
  return (
    <div className="cx-row">
      <div className="cx-name">
        <Chan kind={c.kind} title={false} />
        <div>
          <b>{c.name}</b> <BrandTag brand={c.brand} />
          <div className="faint">{pendingIg ? 'Espera la revisión de la app en Meta (App Review): los mensajes directos aún no llegan' : c.inbox ? (AI_MODE[c.inbox.ai_mode] ?? c.inbox.ai_mode) : 'Sin bandeja'}</div>
        </div>
      </div>
      <span className={`pill ${live ? 'ok' : 'warn'}`}>{live ? 'Activo' : pendingIg ? 'Pendiente' : 'Inactivo'}</span>
      <span className="faint cx-meta">
        {c.stats && (c.stats.in_24h || c.stats.out_24h)
          ? `${fmt(c.stats.in_24h)} recibidos y ${fmt(c.stats.out_24h)} enviados en 24 h · último ${ago(c.stats.last_in, now)} · ${fmt(c.open)} abiertas`
          : 'Sin mensajes en 24 h'}
      </span>
    </div>
  );
}

function CommerceRow({ cc, check, running, now }: { cc: CommerceConn; check: LiveCheck | undefined; running: boolean; now: number | undefined }) {
  const odoo = cc.kind === 'odoo';
  const h: Health = check && !check.ok ? 'bad' : !odoo && stale(cc.last_sync_at, 70, now) ? 'warn' : cc.status === 'active' ? 'ok' : 'off';
  return (
    <div className="cx-row">
      <div className="cx-name">
        <Icon name={odoo ? 'db' : 'bag'} size="sm" />
        <div>
          <b>{cc.name}</b> {cc.brand ? <BrandTag brand={cc.brand} /> : null}
          <div className="faint">
            {odoo ? 'Pedidos, clientes, facturas y despachos' : 'Catálogo, precios, inventario y pedidos web'} · {cc.read_only ? 'solo lectura' : 'lectura y escritura'}
          </div>
        </div>
      </div>
      <span className={`pill ${HEALTH_PILL[h]}`}>{h === 'ok' ? 'Al día' : h === 'warn' ? 'Catálogo atrasado' : h === 'bad' ? 'Con error' : 'Inactiva'}</span>
      <span className="faint cx-meta">
        {odoo
          ? [cc.base_url?.replace(/^https?:\/\//, ''), cc.version ? `versión ${cc.version}` : null, check?.ok ? check.detail : null].filter(Boolean).join(' · ')
          : `${fmt(cc.products)} productos · ${fmt(cc.variants_available)} variantes disponibles · catálogo actualizado ${ago(cc.last_sync_at, now)} · ${(cc.store_url ?? cc.base_url ?? '').replace(/^https?:\/\//, '')}`}
        {check && !check.ok ? ` · ${check.error}` : ''}
      </span>
      <LivePill check={check} running={running} />
    </div>
  );
}
