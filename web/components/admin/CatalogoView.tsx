'use client';
import { useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { Icon } from '../Icon';
import { BrandTag, Empty, ErrorState, LoadMore, Loading, Toggle, useToast } from '../ui';
import { useSession } from '@/lib/session';
import { useAsync, useDebounced, useKeyset } from '@/lib/hooks';
import { fetchProducts, fetchShopifyConnections, resyncCatalog, type ProductCursor } from '@/lib/data/admin';
import { dateTime, errMsg, fmt, usd } from '@/lib/format';
import { canEdit } from '@/lib/nav';
import type { CatalogProductWithVariants } from '@/lib/types';

export function CatalogoView() {
  const s = useSession();
  const toast = useToast();
  const params = useSearchParams();
  const conns = useAsync(() => fetchShopifyConnections(s.country), [s.country], []);
  const visible = useMemo(() => (conns.data ?? []).filter((c) => s.brand === 'all' || c.brand === s.brand), [conns.data, s.brand]);
  const [connId, setConnId] = useState<string | null>(null);
  const conn = visible.find((c) => c.id === connId) ?? visible[0] ?? null;
  const [q, setQ] = useState(params.get('q') ?? '');
  const dq = useDebounced(q, 300);
  const [onlyAvail, setOnlyAvail] = useState(false);
  const [syncing, setSyncing] = useState(false);
  useEffect(() => {
    const p = params.get('q');
    // eslint-disable-next-line react-hooks/set-state-in-effect -- deep link from ⌘K
    if (p) setQ(p);
  }, [params]);

  const products = useKeyset<CatalogProductWithVariants, ProductCursor>((cur) => fetchProducts(conn!, dq, onlyAvail, cur), [conn?.id, dq, onlyAvail], Boolean(conn));

  const resync = async () => {
    if (!conn) return;
    setSyncing(true);
    try {
      await resyncCatalog(conn.id);
      toast('Resincronización pedida: el catálogo se actualiza en unos minutos');
      conns.reload();
    } catch (e) {
      const m = errMsg(e);
      toast(/not found|404|Failed to send/i.test(m) ? 'La función catalog-sync aún no está desplegada' : `No se pudo resincronizar: ${m}`, 'err');
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="page" style={{ maxWidth: 'none' }}>
      <div className="ph-title">
        <div>
          <h2>Catálogo</h2>
          <p>Espejo de solo lectura de Shopify: lo mismo que el agente consulta para precios, fotos y disponibilidad.</p>
        </div>
        {canEdit(s.role) && conn ? (
          <button className="btn" onClick={resync} disabled={syncing}>
            <Icon name="refresh" size="sm" />
            {syncing ? 'Pidiendo…' : 'Resincronizar'}
          </button>
        ) : null}
      </div>
      {conns.error ? <ErrorState error={`No se pudieron cargar las tiendas: ${conns.error}`} onRetry={conns.reload} /> : null}
      {conns.loading ? <Loading label="Cargando tiendas…" /> : null}
      {!conns.loading && !conns.error && !visible.length ? (
        <div className="card">
          <Empty icon="bag" title="Sin tiendas Shopify para este país y marca" />
        </div>
      ) : null}
      {conn ? (
        <>
          <div className="row wrap" style={{ gap: 10, marginBottom: 14 }}>
            {visible.length > 1 ? (
              <div className="seg" role="group" aria-label="Tienda">
                {visible.map((c) => (
                  <button key={c.id} aria-pressed={c.id === conn.id} onClick={() => setConnId(c.id)}>
                    {c.name}
                  </button>
                ))}
              </div>
            ) : (
              <b>{conn.name}</b>
            )}
            <input className="inp" style={{ width: 320 }} placeholder="Modelo, código (GA-2100), SKU…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar producto" />
            <label className="row" style={{ gap: 6, fontSize: 13 }}>
              <Toggle checked={onlyAvail} onChange={setOnlyAvail} label="Solo disponibles" />
              Solo disponibles
            </label>
            <span className="faint" style={{ marginLeft: 'auto', fontSize: 12 }}>
              {conn.last_sync_at ? `Última sincronización: ${dateTime(conn.last_sync_at)}` : 'Aún no sincronizado'}
            </span>
          </div>
          {products.error ? <ErrorState error={`No se pudo cargar el catálogo: ${products.error}`} onRetry={products.reload} /> : null}
          {products.loading ? <Loading label="Cargando productos…" /> : null}
          {!products.loading && !products.error && !products.items.length ? (
            <div className="card">
              <Empty icon="bag" title={dq ? `Sin productos para «${dq}»` : 'El catálogo está vacío'}>
                {dq ? 'Prueba con el código del modelo sin guiones o con otra palabra.' : 'Pulsa «Resincronizar» cuando la función catalog-sync esté desplegada.'}
              </Empty>
            </div>
          ) : null}
          <div className="pgrid">
            {products.items.map((p) => (
              <ProductTile key={p.id} p={p} />
            ))}
          </div>
          <LoadMore hasMore={products.hasMore} loading={products.loadingMore} onMore={products.loadMore} />
        </>
      ) : null}
    </div>
  );
}

function ProductTile({ p }: { p: CatalogProductWithVariants }) {
  const vs = p.variants ?? [];
  const avail = vs.filter((v) => v.available);
  const prices = vs.map((v) => v.price_usd).filter((x): x is number => x != null);
  const min = prices.length ? Math.min(...prices) : null;
  const max = prices.length ? Math.max(...prices) : null;
  const img = p.image_url ?? vs.find((v) => v.image_url)?.image_url ?? null;
  return (
    <article className="pcard card" style={{ overflow: 'hidden' }}>
      <div className="img" style={{ aspectRatio: '1 / 1', display: 'grid', placeItems: 'center', background: 'var(--sunk)' }}>
        {img ? (
          // eslint-disable-next-line @next/next/no-img-element -- Shopify CDN images
          <img src={img} alt={p.title} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
        ) : (
          <Icon name="bag" size="lg" className="noimg" />
        )}
      </div>
      <div style={{ padding: '10px 12px 12px' }}>
        <div className="row" style={{ gap: 6, marginBottom: 4 }}>
          <BrandTag brand={p.brand} />
          {p.family_code ? <code style={{ fontSize: 11 }}>{p.family_code}</code> : null}
        </div>
        <b style={{ fontSize: 13, display: 'block', lineHeight: 1.3 }}>{p.title}</b>
        <div style={{ fontWeight: 700, marginTop: 4 }}>{min == null ? '—' : min === max ? usd(min) : `${usd(min)} – ${usd(max)}`}</div>
        <div className="row" style={{ gap: 6, marginTop: 4, fontSize: 12 }}>
          <span className={`pill ${avail.length ? 'ok' : 'bad'}`}>{avail.length ? `${fmt(avail.length)} de ${fmt(vs.length)} disponibles` : 'Agotado'}</span>
          {vs.some((v) => v.low_stock && v.available) ? <span className="pill warn">Pocas unidades</span> : null}
        </div>
        {p.url ? (
          <a href={p.url} target="_blank" rel="noreferrer" className="btn xs ghost" style={{ marginTop: 8 }}>
            <Icon name="ext" size="xs" />
            Ver en la tienda
          </a>
        ) : null}
      </div>
    </article>
  );
}
