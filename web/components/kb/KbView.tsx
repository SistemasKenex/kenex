'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMemo, useState } from 'react';
import { Icon } from '../Icon';
import { BrandTag, Empty, ErrorState, LoadMore, Modal, SkeletonRows, Vert, useToast } from '../ui';
import { useSession } from '@/lib/session';
import { useDebounced, useKeyset } from '@/lib/hooks';
import { createKbDocument, fetchKbDocuments, type DocCursor } from '@/lib/data/kb';
import { errMsg, norm } from '@/lib/format';
import { KB_TOPIC_LABEL } from '@/lib/labels';
import { KB_TOPICS, type KbDocument, type KbStatus, type KbTopic } from '@/lib/types';
import { KbDocEditor } from './KbDocEditor';
import { KbProbe } from './KbProbe';
import { KB_STATUS_LABEL, KB_STATUS_PILL } from './shared';


export function KbView() {
  const s = useSession();
  const router = useRouter();
  const params = useSearchParams();
  const docId = params.get('doc');
  const secId = params.get('sec');
  const editable = s.can('conocimiento', 'edit');
  const creatable = s.can('conocimiento', 'create');
  const [q, setQ] = useState('');
  const dq = useDebounced(q, 250);
  const [vertical, setVertical] = useState<KbTopic | ''>('');
  const [status, setStatus] = useState<KbStatus | ''>('');
  const [creating, setCreating] = useState(false);
  const [probe, setProbe] = useState(false);

  const docs = useKeyset<KbDocument, DocCursor>(
    (cur) => fetchKbDocuments({ country: s.country, brand: s.brand, vertical: vertical || null, status: status || null, q: dq }, cur),
    [s.country, s.brand, vertical, status, dq],
  );

  const open = (id: string | null, sec?: string | null) => {
    const sp = new URLSearchParams();
    if (id) sp.set('doc', id);
    if (sec) sp.set('sec', sec);
    router.replace(`/conocimiento${sp.size ? `?${sp}` : ''}`, { scroll: false });
  };

  return (
    <div className={`kb ${docId || probe ? 'm-doc' : ''}`}>
      <aside className="kb-list" aria-label="Documentos">
        <div className="kb-h">
          <div className="between">
            <b style={{ fontSize: 14 }}>Documentos</b>
            <div className="row" style={{ gap: 4 }}>
              <button className={`btn xs ${probe ? 'pri' : ''}`} onClick={() => setProbe((p) => !p)} title="¿Qué encontraría el agente?">
                <Icon name="search" size="xs" />
                Probar
              </button>
              {creatable ? (
                <button className="btn xs" onClick={() => setCreating(true)}>
                  <Icon name="plus" size="xs" />
                  Nuevo
                </button>
              ) : null}
            </div>
          </div>
          <input className="inp" placeholder="Buscar por título…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar documentos" />
          <div className="row" style={{ gap: 6 }}>
            <select className="sel" style={{ height: 32, fontSize: 12.5, flex: 1, minWidth: 0, width: 'auto' }} value={vertical} onChange={(e) => setVertical(e.target.value as KbTopic | '')} aria-label="Vertical">
              <option value="">Todas las verticales</option>
              {KB_TOPICS.map((v) => (
                <option key={v} value={v}>
                  {KB_TOPIC_LABEL[v]}
                </option>
              ))}
            </select>
            <select className="sel" style={{ height: 32, fontSize: 12.5, flex: 1, minWidth: 0, width: 'auto' }} value={status} onChange={(e) => setStatus(e.target.value as KbStatus | '')} aria-label="Estado">
              <option value="">Todos los estados</option>
              {(Object.keys(KB_STATUS_LABEL) as KbStatus[]).map((k) => (
                <option key={k} value={k}>
                  {KB_STATUS_LABEL[k]}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="kb-docs">
          {docs.error ? <ErrorState compact error={`No se pudieron cargar los documentos: ${docs.error}`} onRetry={docs.reload} /> : null}
          {docs.loading ? <SkeletonRows n={7} h={58} /> : null}
          {!docs.loading && !docs.error && !docs.items.length ? (
            <Empty icon="book" title={dq || vertical || status ? 'Sin documentos con esos filtros' : 'La base de conocimiento está vacía'}>
              {dq || vertical || status ? 'Quita filtros o cambia la búsqueda.' : 'Los manuales se cargan desde kb/ o se crean aquí.'}
            </Empty>
          ) : null}
          {docs.items.map((d) => (
            <button key={d.id} className={`kb-doc ${d.id === docId ? 'on' : ''}`} onClick={() => open(d.id)}>
              <b>{d.title}</b>
              <div className="meta row wrap" style={{ gap: 4 }}>
                <span className={`pill ${KB_STATUS_PILL[d.status]}`}>{KB_STATUS_LABEL[d.status]}</span>
                {d.vertical && (KB_TOPICS as readonly string[]).includes(d.vertical) ? <Vert v={d.vertical as KbTopic} label={KB_TOPIC_LABEL[d.vertical as KbTopic]} /> : null}
                {d.brand ? <BrandTag brand={d.brand} /> : <span className="tag">Ambas marcas</span>}
                <span className="tag">{d.country ?? 'Todos los países'}</span>
              </div>
            </button>
          ))}
          <LoadMore hasMore={docs.hasMore} loading={docs.loadingMore} onMore={docs.loadMore} />
        </div>
      </aside>
      <main className="kb-main">
        {docId || probe ? (
          <button
            type="button"
            className="btn sm ghost kb-back"
            onClick={() => {
              setProbe(false);
              open(null);
            }}
          >
            <Icon name="arrow" size="sm" className="flip-x" />
            Documentos
          </button>
        ) : null}
        {probe ? <KbProbe onClose={() => setProbe(false)} onOpen={(d, sec) => open(d, sec)} /> : null}
        {docId ? (
          <KbDocEditor key={docId} docId={docId} sectionId={secId} editable={editable} onSelectSection={(sec) => open(docId, sec)} onChanged={docs.reload} />
        ) : !probe ? (
          <div style={{ padding: 24 }}>
            <div className="card">
              <Empty icon="book" title="Elige un documento">
                Aquí se editan los manuales que usa el agente. Cada guardado queda en el historial y se puede restaurar. Usa «Probar» para ver qué encontraría el agente ante una
                pregunta.
              </Empty>
            </div>
          </div>
        ) : null}
      </main>
      {creating ? (
        <NewDocModal
          onClose={() => setCreating(false)}
          onCreated={(d) => {
            setCreating(false);
            docs.reload();
            open(d.id);
          }}
        />
      ) : null}
    </div>
  );
}

function slugify(t: string): string {
  return norm(t)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function NewDocModal({ onClose, onCreated }: { onClose: () => void; onCreated: (d: KbDocument) => void }) {
  const s = useSession();
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [vertical, setVertical] = useState<KbTopic>('info');
  const [brand, setBrand] = useState<string>(s.brand === 'all' ? '' : s.brand);
  const [scope, setScope] = useState<'country' | 'all'>('country');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const slug = useMemo(() => slugify(title), [title]);
  const valid = title.trim().length >= 3 && slug.length >= 3;

  const save = async () => {
    if (!valid) return;
    setBusy(true);
    try {
      const d = await createKbDocument(
        { title: title.trim(), slug, vertical, brand: brand || null, country: scope === 'country' ? s.country : null, description: description.trim() || null },
        s.userId,
      );
      toast('Documento creado como borrador');
      onCreated(d);
    } catch (e) {
      toast(`No se pudo crear: ${errMsg(e)}`, 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Nuevo documento" onClose={onClose} width={520}>
      <div>
        <div className="fld">
          <label htmlFor="nd-t">Título</label>
          <input id="nd-t" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Ej.: Garantía Casio" maxLength={120} autoFocus />
          <div className="hint">Identificador: {slug || '—'}</div>
        </div>
        <div className="form-grid">
          <div className="fld">
            <label htmlFor="nd-v">Vertical</label>
            <select id="nd-v" className="sel" value={vertical} onChange={(e) => setVertical(e.target.value as KbTopic)}>
              {KB_TOPICS.map((v) => (
                <option key={v} value={v}>
                  {KB_TOPIC_LABEL[v]}
                </option>
              ))}
            </select>
          </div>
          <div className="fld">
            <label htmlFor="nd-b">Marca</label>
            <select id="nd-b" className="sel" value={brand} onChange={(e) => setBrand(e.target.value)}>
              <option value="">Ambas marcas</option>
              <option value="cubitt">Cubitt</option>
              <option value="casio">Casio</option>
            </select>
          </div>
          <div className="fld full">
            <label htmlFor="nd-s">Aplica a</label>
            <select id="nd-s" className="sel" value={scope} onChange={(e) => setScope(e.target.value as 'country' | 'all')}>
              <option value="country">Solo {s.country}</option>
              <option value="all">Todos los países</option>
            </select>
          </div>
          <div className="fld full">
            <label htmlFor="nd-d">Descripción (opcional)</label>
            <textarea id="nd-d" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
        </div>
      </div>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn" onClick={onClose}>
          Cancelar
        </button>
        <button className="btn pri" disabled={!valid || busy} onClick={save}>
          {busy ? 'Creando…' : 'Crear borrador'}
        </button>
      </div>
    </Modal>
  );
}
