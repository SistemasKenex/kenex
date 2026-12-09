'use client';
import { useMemo, useState } from 'react';
import { Icon } from '../Icon';
import { BrandTag, Empty, ErrorState, LoadMore, Modal, SkeletonRows, Toggle, useToast } from '../ui';
import { useSession } from '@/lib/session';
import { useAsync, useKeyset } from '@/lib/hooks';
import { createChatLink, fetchChatLinks, fetchInboxes, setChatLinkActive, type LinkCursor } from '@/lib/data/admin';
import { dateLabel, errMsg, norm } from '@/lib/format';
import type { ChatLink, Inbox, Json } from '@/lib/types';

function linkUrl(slug: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return `${origin}/c/${slug}`;
}
function utmText(utm: Json): string {
  if (!utm || typeof utm !== 'object' || Array.isArray(utm)) return '';
  return Object.entries(utm as Record<string, unknown>)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k.replace(/^utm_/, '')}=${String(v)}`)
    .join(' · ');
}

export function ChatLinksView() {
  const s = useSession();
  const toast = useToast();
  const editable = s.can('chat_links', 'edit');
  const creatable = s.can('chat_links', 'create');
  const inboxes = useAsync(() => fetchInboxes(s.country), [s.country], []);
  const links = useKeyset<ChatLink, LinkCursor>((cur) => fetchChatLinks(s.country, s.brand, cur), [s.country, s.brand]);
  const [creating, setCreating] = useState(false);
  const inboxName = useMemo(() => new Map((inboxes.data ?? []).map((i) => [i.id, i.name])), [inboxes.data]);

  const copy = async (slug: string) => {
    try {
      await navigator.clipboard.writeText(linkUrl(slug));
      toast('Enlace copiado');
    } catch {
      toast('No se pudo copiar: copia el enlace manualmente', 'err');
    }
  };
  const toggle = async (l: ChatLink, active: boolean) => {
    links.setItems((xs) => xs.map((x) => (x.id === l.id ? { ...x, active } : x)));
    try {
      await setChatLinkActive(l.id, active);
      toast(active ? 'Link activado' : 'Link desactivado: quien lo abra verá que no está disponible');
    } catch (e) {
      links.setItems((xs) => xs.map((x) => (x.id === l.id ? { ...x, active: !active } : x)));
      toast(`No se pudo cambiar: ${errMsg(e)}`, 'err');
    }
  };

  return (
    <div className="page">
      <div className="ph-title">
        <div>
          <h2>Chat links</h2>
          <p>Enlaces públicos /c/… para campañas, bio de Instagram o QR. Cada link entra por su bandeja y queda medido con sus UTM.</p>
        </div>
        {creatable ? (
          <button className="btn pri" onClick={() => setCreating(true)} disabled={!inboxes.data?.length}>
            <Icon name="plus" size="sm" />
            Nuevo link
          </button>
        ) : null}
      </div>
      <section className="card">
        {links.error ? <ErrorState error={`No se pudieron cargar los links: ${links.error}`} onRetry={links.reload} /> : null}
        {links.loading ? <SkeletonRows n={4} /> : null}
        {!links.loading && !links.error && !links.items.length ? (
          <Empty icon="link" title="Aún no hay chat links" action={creatable ? <button className="btn sm" onClick={() => setCreating(true)}>Crear el primero</button> : undefined}>
            Crea uno por campaña o canal para saber de dónde llega cada conversación.
          </Empty>
        ) : null}
        {links.items.length ? (
          <div className="tbl-wrap">
            <table className="t mcards">
              <thead>
                <tr>
                  <th>Link</th>
                  <th>Bandeja</th>
                  <th>Bienvenida</th>
                  <th>Origen / UTM</th>
                  <th>Creado</th>
                  <th>Activo</th>
                  <th aria-label="Acciones" />
                </tr>
              </thead>
              <tbody>
                {links.items.map((l) => (
                  <tr key={l.id}>
                    <td>
                      <div className="row" style={{ gap: 6 }}>
                        <BrandTag brand={l.brand} />
                        <b>{l.title || l.slug}</b>
                      </div>
                      <code style={{ fontSize: 12 }}>/c/{l.slug}</code>
                    </td>
                    <td data-label="Bandeja">{inboxName.get(l.inbox_id) ?? '—'}</td>
                    <td data-label="Bienvenida" style={{ maxWidth: 280, minWidth: 180, whiteSpace: 'normal', padding: '6px 10px' }}>
                      <span className="faint" style={{ fontSize: 12.5 }}>
                        {l.welcome_text ? (l.welcome_text.length > 90 ? `${l.welcome_text.slice(0, 90)}…` : l.welcome_text) : 'La del agente'}
                      </span>
                    </td>
                    <td data-label="Origen / UTM" style={{ fontSize: 12.5, maxWidth: 220, whiteSpace: 'normal', overflowWrap: 'anywhere', padding: '6px 10px' }}>
                      {l.source ? <span className="tag">{l.source}</span> : null} <span className="faint">{utmText(l.utm)}</span>
                    </td>
                    <td data-label="Creado" className="faint" style={{ fontSize: 12.5 }}>
                      {dateLabel(l.created_at)}
                    </td>
                    <td data-label="Activo">
                      <Toggle checked={l.active} onChange={(v) => toggle(l, v)} label={`Activar ${l.slug}`} disabled={!editable} />
                    </td>
                    <td data-m="acts">
                      <div className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
                        <button className="btn xs" onClick={() => copy(l.slug)}>
                          <Icon name="copy" size="xs" />
                          Copiar
                        </button>
                        <a className="btn xs" href={`/c/${l.slug}`} target="_blank" rel="noreferrer">
                          <Icon name="ext" size="xs" />
                          Abrir
                        </a>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <LoadMore hasMore={links.hasMore} loading={links.loadingMore} onMore={links.loadMore} />
      </section>
      {creating ? (
        <NewLinkModal
          inboxes={(inboxes.data ?? []).filter((i) => i.active)}
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            links.reload();
          }}
        />
      ) : null}
    </div>
  );
}

function NewLinkModal({ inboxes, onClose, onCreated }: { inboxes: Inbox[]; onClose: () => void; onCreated: () => void }) {
  const s = useSession();
  const toast = useToast();
  const webInboxes = inboxes; // any inbox can receive a link; web chat inboxes first
  const [inboxId, setInboxId] = useState(webInboxes[0]?.id ?? '');
  const inbox = webInboxes.find((i) => i.id === inboxId);
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [welcome, setWelcome] = useState('');
  const [source, setSource] = useState('');
  const [utm, setUtm] = useState({ utm_source: '', utm_medium: '', utm_campaign: '' });
  const [busy, setBusy] = useState(false);
  const auto = useMemo(
    () =>
      norm(`${inbox?.brand ?? ''} ${s.country} ${title}`)
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48),
    [inbox?.brand, s.country, title],
  );
  const finalSlug = slugTouched ? slug : auto;
  const slugOk = /^[a-z0-9][a-z0-9-]{2,47}$/.test(finalSlug);

  const save = async () => {
    if (!inbox || !slugOk) return;
    setBusy(true);
    try {
      await createChatLink({
        inbox_id: inbox.id,
        country: s.country,
        brand: inbox.brand,
        slug: finalSlug,
        title: title.trim() || finalSlug,
        welcome_text: welcome.trim(),
        source: source.trim(),
        utm: Object.fromEntries(Object.entries(utm).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.trim()])),
        prechat: { ask_name: true, ask_phone: true, optional: true },
        active: true,
        created_by: s.userId,
      });
      toast(`Link /c/${finalSlug} creado`);
      onCreated();
    } catch (e) {
      const m = errMsg(e);
      toast(/duplicate|unique/i.test(m) ? 'Ese identificador ya existe: elige otro' : `No se pudo crear: ${m}`, 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Nuevo chat link" onClose={onClose} width={560}>
      <div className="form-grid">
        <div className="fld full">
          <label htmlFor="cl-i">Bandeja</label>
          <select id="cl-i" className="sel" value={inboxId} onChange={(e) => setInboxId(e.target.value)}>
            {webInboxes.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </select>
        </div>
        <div className="fld full">
          <label htmlFor="cl-t">Nombre interno</label>
          <input id="cl-t" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Ej.: Bio de Instagram, Black Friday" maxLength={80} autoFocus />
        </div>
        <div className="fld full">
          <label htmlFor="cl-s">Identificador del enlace</label>
          <input
            id="cl-s"
            value={finalSlug}
            onChange={(e) => {
              setSlugTouched(true);
              setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-'));
            }}
            aria-invalid={!slugOk}
          />
          <div className="hint" style={{ color: slugOk ? undefined : 'var(--bad)' }}>
            {slugOk ? linkUrl(finalSlug) : 'De 3 a 48 caracteres: minúsculas, números y guiones.'}
          </div>
        </div>
        <div className="fld full">
          <label htmlFor="cl-w">Texto de bienvenida (opcional)</label>
          <textarea id="cl-w" rows={2} value={welcome} onChange={(e) => setWelcome(e.target.value)} placeholder="Si lo dejas vacío, saluda el agente" maxLength={400} />
        </div>
        <div className="fld">
          <label htmlFor="cl-o">Origen</label>
          <input id="cl-o" value={source} onChange={(e) => setSource(e.target.value)} placeholder="instagram, qr-tienda…" maxLength={40} />
        </div>
        <div className="fld">
          <label htmlFor="cl-us">utm_source</label>
          <input id="cl-us" value={utm.utm_source} onChange={(e) => setUtm({ ...utm, utm_source: e.target.value })} maxLength={60} />
        </div>
        <div className="fld">
          <label htmlFor="cl-um">utm_medium</label>
          <input id="cl-um" value={utm.utm_medium} onChange={(e) => setUtm({ ...utm, utm_medium: e.target.value })} maxLength={60} />
        </div>
        <div className="fld">
          <label htmlFor="cl-uc">utm_campaign</label>
          <input id="cl-uc" value={utm.utm_campaign} onChange={(e) => setUtm({ ...utm, utm_campaign: e.target.value })} maxLength={60} />
        </div>
      </div>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn" onClick={onClose}>
          Cancelar
        </button>
        <button className="btn pri" disabled={!inbox || !slugOk || busy} onClick={save}>
          {busy ? 'Creando…' : 'Crear link'}
        </button>
      </div>
    </Modal>
  );
}
