'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../Icon';
import { BrandTag, Empty, ErrorState, Loading, Vert, useToast } from '../ui';
import { useSession } from '@/lib/session';
import { useAsync } from '@/lib/hooks';
import { useNames } from '@/lib/data/profiles';
import {
  assetUrl,
  createKbSection,
  deleteKbAsset,
  deleteKbSection,
  fetchKbDocument,
  fetchSectionVersions,
  swapSections,
  updateKbDocument,
  updateKbSection,
  uploadKbAsset,
  type SectionPatch,
} from '@/lib/data/kb';
import { Markdown } from '@/lib/markdown';
import { diffLines } from '@/lib/diff';
import { dateTime, errMsg, fmt } from '@/lib/format';
import { KB_TOPIC_LABEL } from '@/lib/labels';
import { KB_TOPICS, type KbAsset, type KbAudience, type KbDocument, type KbSection, type KbSectionStatus, type KbSectionVersion, type KbStatus, type KbTopic } from '@/lib/types';
import { AUDIENCE_LABEL, KB_STATUS_LABEL, KB_STATUS_PILL, SECTION_STATUS_LABEL, useBeforeUnload } from './shared';

interface Props {
  docId: string;
  sectionId: string | null;
  editable: boolean;
  onSelectSection: (id: string) => void;
  onChanged: () => void;
}

export function KbDocEditor({ docId, sectionId, editable, onSelectSection, onChanged }: Props) {
  const s = useSession();
  const toast = useToast();
  const doc = useAsync(() => fetchKbDocument(docId), [docId]);
  const sections = useMemo(() => [...(doc.data?.sections ?? [])].sort((a, b) => a.position - b.position), [doc.data]);
  const current = sections.find((x) => x.id === sectionId) ?? sections[0] ?? null;
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);

  const guard = () => !dirty || window.confirm('Tienes cambios sin guardar en esta sección. ¿Descartarlos?');
  const select = (id: string) => {
    if (id === current?.id || !guard()) return;
    setDirty(false);
    onSelectSection(id);
  };
  const replaceSection = (row: KbSection) => doc.setData((d) => (d ? { ...d, sections: d.sections.map((x) => (x.id === row.id ? row : x)) } : d));

  const addSection = async () => {
    if (!doc.data || !guard()) return;
    setBusy(true);
    try {
      const pos = (sections[sections.length - 1]?.position ?? 0) + 1;
      const row = await createKbSection(docId, pos, s.userId);
      doc.setData((d) => (d ? { ...d, sections: [...d.sections, row] } : d));
      setDirty(false);
      onSelectSection(row.id);
      toast('Sección creada como borrador');
    } catch (e) {
      toast(`No se pudo crear la sección: ${errMsg(e)}`, 'err');
    } finally {
      setBusy(false);
    }
  };
  const move = async (sec: KbSection, dir: -1 | 1) => {
    const i = sections.findIndex((x) => x.id === sec.id);
    const other = sections[i + dir];
    if (!other) return;
    setBusy(true);
    try {
      await swapSections(sec, other, s.userId);
      doc.setData((d) => (d ? { ...d, sections: d.sections.map((x) => (x.id === sec.id ? { ...x, position: other.position } : x.id === other.id ? { ...x, position: sec.position } : x)) } : d));
    } catch (e) {
      toast(`No se pudo reordenar: ${errMsg(e)}`, 'err');
      doc.reload();
    } finally {
      setBusy(false);
    }
  };
  const remove = async (sec: KbSection) => {
    if (sec.key) return;
    if (!window.confirm(`¿Eliminar la sección «${sec.heading ?? 'sin título'}»? Su historial también se borra.`)) return;
    setBusy(true);
    try {
      await deleteKbSection(sec.id);
      doc.setData((d) => (d ? { ...d, sections: d.sections.filter((x) => x.id !== sec.id) } : d));
      setDirty(false);
      toast('Sección eliminada');
    } catch (e) {
      toast(`No se pudo eliminar: ${errMsg(e)}`, 'err');
    } finally {
      setBusy(false);
    }
  };
  const setDocStatus = async (status: KbStatus) => {
    if (!doc.data) return;
    try {
      await updateKbDocument(docId, { status }, s.userId);
      doc.setData((d) => (d ? { ...d, doc: { ...d.doc, status } } : d));
      onChanged();
      toast(status === 'published' ? 'Documento publicado: el agente ya puede usarlo' : `Documento en ${KB_STATUS_LABEL[status].toLowerCase()}`);
    } catch (e) {
      toast(`No se pudo cambiar el estado: ${errMsg(e)}`, 'err');
    }
  };

  if (doc.error) return <div style={{ padding: 20 }}><ErrorState error={`No se pudo abrir el documento: ${doc.error}`} onRetry={doc.reload} /></div>;
  if (!doc.data) return <div style={{ padding: 24 }}><Loading label="Cargando documento…" /></div>;
  const d = doc.data.doc;

  return (
    <>
      <DocHeader doc={d} editable={editable} onStatus={setDocStatus} sections={sections} />
      <div className="kb-body">
        <nav className="kb-secs card" aria-label="Secciones" style={{ padding: 6 }}>
          <div className="between" style={{ padding: '4px 6px 8px' }}>
            <b style={{ fontSize: 12, color: 'var(--text-2)' }}>Secciones · {sections.length}</b>
            {editable ? (
              <button className="btn xs" onClick={addSection} disabled={busy}>
                <Icon name="plus" size="xs" />
                Sección
              </button>
            ) : null}
          </div>
          {!sections.length ? <p className="faint" style={{ fontSize: 12, padding: '0 8px 8px' }}>Sin secciones todavía.</p> : null}
          {sections.map((sec, i) => (
            <div key={sec.id} className={`kb-sec ${sec.id === current?.id ? 'on' : ''}`} role="button" tabIndex={0} onClick={() => select(sec.id)} onKeyDown={(e) => e.key === 'Enter' && select(sec.id)}>
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {sec.status === 'draft' ? <span className="pill warn" style={{ marginRight: 4, fontSize: 10 }}>B</span> : null}
                {sec.audience === 'interno' ? <span className="pill info" style={{ marginRight: 4, fontSize: 10 }}>Int</span> : null}
                {sec.heading || 'Sin título'}
              </span>
              {editable ? (
                <span className="acts" onClick={(e) => e.stopPropagation()}>
                  <button className="iconbtn" title="Subir" aria-label="Subir" disabled={busy || i === 0} onClick={() => move(sec, -1)}>
                    <Icon name="up" size="xs" />
                  </button>
                  <button className="iconbtn" title="Bajar" aria-label="Bajar" disabled={busy || i === sections.length - 1} onClick={() => move(sec, 1)}>
                    <Icon name="down" size="xs" />
                  </button>
                  {!sec.key && s.can('conocimiento', 'delete') ? (
                    <button className="iconbtn" title="Eliminar" aria-label="Eliminar" disabled={busy} onClick={() => remove(sec)}>
                      <Icon name="trash" size="xs" />
                    </button>
                  ) : null}
                </span>
              ) : null}
            </div>
          ))}
        </nav>
        <div style={{ display: 'grid', gap: 16, minWidth: 0 }}>
          {current ? (
            <SectionEditor
              key={`${current.id}:${current.version}`}
              doc={d}
              section={current}
              editable={editable}
              onDirty={setDirty}
              onSaved={(row) => {
                replaceSection(row);
                setDirty(false);
                onChanged();
              }}
            />
          ) : (
            <div className="card">
              <Empty icon="note" title="Este documento no tiene secciones">
                {editable ? 'Crea la primera con «+ Sección».' : 'Pide a un supervisor que lo complete.'}
              </Empty>
            </div>
          )}
          <Assets doc={d} assets={doc.data.assets} sectionId={current?.id ?? null} editable={editable} onAdded={(a) => doc.setData((x) => (x ? { ...x, assets: [...x.assets, a] } : x))}
            onRemoved={(id) => doc.setData((x) => (x ? { ...x, assets: x.assets.filter((y) => y.id !== id) } : x))}
          />
        </div>
      </div>
    </>
  );
}

function DocHeader({ doc, editable, onStatus, sections }: { doc: KbDocument; editable: boolean; onStatus: (s: KbStatus) => void; sections: KbSection[] }) {
  const published = sections.filter((x) => x.status === 'published').length;
  return (
    <div className="kb-doc-h">
      <div style={{ flex: 1, minWidth: 0 }}>
        <h2>{doc.title}</h2>
        <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
          <span className={`pill ${KB_STATUS_PILL[doc.status]}`}>{KB_STATUS_LABEL[doc.status]}</span>
          {doc.vertical && (KB_TOPICS as readonly string[]).includes(doc.vertical) ? <Vert v={doc.vertical as KbTopic} label={KB_TOPIC_LABEL[doc.vertical as KbTopic]} /> : null}
          {doc.brand ? <BrandTag brand={doc.brand} /> : <span className="tag">Ambas marcas</span>}
          <span className="tag">{doc.country ?? 'Todos los países'}</span>
          <span className="faint" style={{ fontSize: 12 }}>
            {fmt(published)} de {fmt(sections.length)} secciones publicadas · actualizado {dateTime(doc.updated_at)}
          </span>
        </div>
        {doc.source_file ? (
          <p className="faint" style={{ fontSize: 12, margin: '6px 0 0' }}>
            Origen: <code>{doc.source_file}</code>
          </p>
        ) : null}
        {doc.status !== 'published' ? (
          <p style={{ fontSize: 12, margin: '6px 0 0', color: 'var(--warn-ink, var(--text-2))' }}>El agente solo usa documentos publicados con secciones publicadas.</p>
        ) : null}
      </div>
      {editable ? (
        <div className="seg" role="group" aria-label="Estado del documento">
          {(['draft', 'published', 'archived'] as KbStatus[]).map((st) => (
            <button key={st} aria-pressed={doc.status === st} onClick={() => doc.status !== st && onStatus(st)}>
              {KB_STATUS_LABEL[st]}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

// ======================= Section editor =======================
function SectionEditor({ doc, section, editable, onDirty, onSaved }: { doc: KbDocument; section: KbSection; editable: boolean; onDirty: (d: boolean) => void; onSaved: (row: KbSection) => void }) {
  const s = useSession();
  const toast = useToast();
  const [heading, setHeading] = useState(section.heading ?? '');
  const [body, setBody] = useState(section.body_md ?? '');
  const [tags, setTags] = useState<string[]>(section.tags ?? []);
  const [audience, setAudience] = useState<KbAudience>(section.audience);
  const [status, setStatus] = useState<KbSectionStatus>(section.status);
  const [verify, setVerify] = useState(false);
  const [note, setNote] = useState('');
  const [mode, setMode] = useState<'split' | 'edit' | 'preview'>(editable ? 'split' : 'preview');
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState(false);
  const names = useNames([section.verified_by, section.updated_by], doc.country ?? s.country);

  const dirty =
    heading !== (section.heading ?? '') ||
    body !== (section.body_md ?? '') ||
    tags.join('\u0001') !== (section.tags ?? []).join('\u0001') ||
    audience !== section.audience ||
    status !== section.status ||
    verify;
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  useBeforeUnload(dirty);

  const save = async (patchOverride?: SectionPatch, okMsg?: string) => {
    setSaving(true);
    try {
      const patch: SectionPatch = patchOverride ?? {
        heading: heading.trim() || null,
        body_md: body,
        tags,
        audience,
        status,
        change_note: note.trim() || null,
        ...(verify ? { verified_by: s.userId, verified_at: new Date().toISOString() } : {}),
      };
      const row = await updateKbSection(section.id, patch, s.userId);
      toast(okMsg ?? `Guardado · versión ${row.version}${row.status === 'published' && doc.status === 'published' ? ' · el agente ya usa este texto' : ''}`);
      onSaved(row);
    } catch (e) {
      toast(`No se pudo guardar: ${errMsg(e)}`, 'err');
    } finally {
      setSaving(false);
    }
  };
  const discard = () => {
    setHeading(section.heading ?? '');
    setBody(section.body_md ?? '');
    setTags(section.tags ?? []);
    setAudience(section.audience);
    setStatus(section.status);
    setVerify(false);
    setNote('');
  };

  return (
    <section className="card kb-editor" aria-label="Editor de sección">
      <div className="card-h">
        <h3 style={{ flex: 1, minWidth: 0 }}>{editable ? 'Editar sección' : section.heading || 'Sección'}</h3>
        <span className="faint" style={{ fontSize: 12 }}>
          v{section.version} · {dateTime(section.updated_at)}
          {section.updated_by && names(section.updated_by) ? ` · ${names(section.updated_by)}` : ''}
        </span>
        <button className="btn xs" onClick={() => setHistory(true)}>
          <Icon name="history" size="xs" />
          Historial
        </button>
        {editable ? (
          <div className="seg" role="group" aria-label="Vista del editor">
            <button aria-pressed={mode === 'edit'} onClick={() => setMode('edit')}>Editar</button>
            <button aria-pressed={mode === 'split'} onClick={() => setMode('split')}>Dividido</button>
            <button aria-pressed={mode === 'preview'} onClick={() => setMode('preview')}>Vista previa</button>
          </div>
        ) : null}
      </div>
      {section.key && editable ? (
        <div className="st-error compact" style={{ margin: '10px 16px 0', background: 'var(--sunk)', color: 'var(--text-2)', borderColor: 'var(--line)' }}>
          <Icon name="info" size="sm" />
          <span>
            Esta sección viene de <code>{doc.source_file ?? 'kb/…md'}</code> (clave <code>{section.key}</code>). Al editarla aquí, la recarga desde archivo deja de tocarla. Para retirarla,
            pásala a borrador.
          </span>
        </div>
      ) : null}
      {editable ? (
        <div className="kb-fields">
          <div className="fld" style={{ gridColumn: '1 / -1' }}>
            <label htmlFor="ks-h">Título de la sección</label>
            <input id="ks-h" value={heading} onChange={(e) => setHeading(e.target.value)} maxLength={160} />
          </div>
          <div className="fld">
            <label>Etiquetas</label>
            <TagsInput value={tags} onChange={setTags} />
          </div>
          <div className="fld">
            <label htmlFor="ks-a">Audiencia</label>
            <select id="ks-a" className="sel" value={audience} onChange={(e) => setAudience(e.target.value as KbAudience)}>
              <option value="cliente">Cliente</option>
              <option value="interno">Interno</option>
            </select>
          </div>
          <div className="fld">
            <label htmlFor="ks-s">Estado</label>
            <select id="ks-s" className="sel" value={status} onChange={(e) => setStatus(e.target.value as KbSectionStatus)}>
              <option value="draft">Borrador</option>
              <option value="published">Publicada</option>
            </select>
          </div>
        </div>
      ) : (
        <div className="row wrap" style={{ gap: 6, padding: '10px 16px 0' }}>
          <span className={`pill ${section.status === 'published' ? 'ok' : 'warn'}`}>{SECTION_STATUS_LABEL[section.status]}</span>
          <span className={`pill ${section.audience === 'interno' ? 'info' : ''}`}>{AUDIENCE_LABEL[section.audience]}</span>
          {(section.tags ?? []).map((t) => (
            <span key={t} className="tag">
              {t}
            </span>
          ))}
        </div>
      )}
      {audience === 'interno' ? (
        <p className="faint" style={{ fontSize: 12, margin: '8px 16px 0' }}>
          Interno: el agente lo usa para razonar, pero nunca lo cita al cliente.
        </p>
      ) : null}
      <div className={`kb-split ${mode !== 'split' ? 'single' : ''}`}>
        {editable && mode !== 'preview' ? (
          <textarea value={body} onChange={(e) => setBody(e.target.value)} aria-label="Contenido en Markdown" spellCheck placeholder="Escribe en Markdown: ## títulos, - listas, **negritas**, | tablas |…" />
        ) : null}
        {mode !== 'edit' ? (
          <div className="kb-preview">{body.trim() ? <Markdown source={body} /> : <p className="faint">Sin contenido.</p>}</div>
        ) : null}
      </div>
      <div className="kb-foot">
        <span className="faint" style={{ fontSize: 12 }}>
          {section.verified_at ? (
            <>
              <Icon name="check" size="xs" /> Verificado por {names(section.verified_by) ?? 'alguien del equipo'} el {dateTime(section.verified_at)}
            </>
          ) : (
            'Sin verificar'
          )}
        </span>
        <span className="sp" />
        {editable ? (
          <>
            <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
              <input type="checkbox" checked={verify} onChange={(e) => setVerify(e.target.checked)} />
              Marcar como verificado por mí
            </label>
            <input className="inp" style={{ width: 220, height: 32, fontSize: 12.5 }} placeholder="Nota del cambio (opcional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />
            <button className="btn sm" disabled={!dirty || saving} onClick={discard}>
              Descartar
            </button>
            <button className="btn sm pri" disabled={!dirty || saving} onClick={() => save()}>
              <Icon name="check" size="xs" />
              {saving ? 'Guardando…' : 'Guardar'}
            </button>
          </>
        ) : null}
      </div>
      {history ? (
        <HistoryDrawer
          section={section}
          editable={editable}
          country={doc.country ?? s.country}
          onClose={() => setHistory(false)}
          onRestore={(v) => {
            setHistory(false);
            save(
              { heading: v.heading, body_md: v.body_md ?? '', tags: v.tags ?? section.tags ?? [], audience: v.audience ?? section.audience, change_note: `Restaurada la versión ${v.version}` },
              `Versión ${v.version} restaurada (queda como una versión nueva)`,
            );
          }}
        />
      ) : null}
    </section>
  );
}

function TagsInput({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState('');
  const add = (raw: string) => {
    const t = raw.trim().toLowerCase().replace(/\s+/g, ' ');
    if (t && !value.includes(t) && t.length <= 40) onChange([...value, t]);
    setText('');
  };
  return (
    <div className="tagsinp">
      {value.map((t) => (
        <span key={t} className="tag">
          {t}
          <button type="button" aria-label={`Quitar ${t}`} onClick={() => onChange(value.filter((x) => x !== t))}>
            <Icon name="x" size="xs" />
          </button>
        </span>
      ))}
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            add(text);
          } else if (e.key === 'Backspace' && !text && value.length) onChange(value.slice(0, -1));
        }}
        onBlur={() => text && add(text)}
        placeholder={value.length ? '' : 'garantía, cashea…'}
        aria-label="Agregar etiqueta"
      />
    </div>
  );
}

// ======================= History =======================
function HistoryDrawer({ section, editable, country, onClose, onRestore }: { section: KbSection; editable: boolean; country: string; onClose: () => void; onRestore: (v: KbSectionVersion) => void }) {
  const versions = useAsync(() => fetchSectionVersions(section.id), [section.id], []);
  const [sel, setSel] = useState<string | null>(null);
  const list = versions.data ?? [];
  const chosen = list.find((v) => v.id === sel) ?? list[0] ?? null;
  const names = useNames(list.map((v) => v.edited_by), country);
  const diff = useMemo(() => (chosen ? diffLines(`${chosen.heading ?? ''}\n\n${chosen.body_md ?? ''}`, `${section.heading ?? ''}\n\n${section.body_md ?? ''}`) : []), [chosen, section]);
  const changes = diff.filter((l) => l.t !== 'same').length;

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-label="Historial de la sección">
        <div className="dh">
          <Icon name="history" />
          <h3>Historial · {section.heading || 'Sección'}</h3>
          <button className="iconbtn" onClick={onClose} aria-label="Cerrar">
            <Icon name="x" />
          </button>
        </div>
        <div className="db" style={{ display: 'grid', gridTemplateColumns: '220px minmax(0,1fr)', gap: 14, alignItems: 'start' }}>
          <div>
            <div className="ver on" style={{ cursor: 'default' }}>
              <b>v{section.version} · actual</b>
              <div className="faint" style={{ fontSize: 11.5 }}>{dateTime(section.updated_at)}</div>
            </div>
            {versions.loading ? <Loading inline label="Cargando versiones…" /> : null}
            {versions.error ? <ErrorState compact error={versions.error} onRetry={versions.reload} /> : null}
            {!versions.loading && !versions.error && !list.length ? <p className="faint" style={{ fontSize: 12 }}>Aún no hay versiones anteriores: se crean al guardar.</p> : null}
            {list.map((v) => (
              <button key={v.id} className={`ver ${chosen?.id === v.id ? 'on' : ''}`} onClick={() => setSel(v.id)} style={{ width: '100%', textAlign: 'left' }}>
                <b>v{v.version}</b>
                <div className="faint" style={{ fontSize: 11.5 }}>
                  {dateTime(v.edited_at)}
                  {v.edited_by && names(v.edited_by) ? ` · ${names(v.edited_by)}` : v.edited_by ? '' : ' · carga desde archivo'}
                </div>
                {v.change_note ? <div style={{ fontSize: 11.5, marginTop: 2 }}>{v.change_note}</div> : null}
              </button>
            ))}
          </div>
          <div style={{ minWidth: 0 }}>
            {chosen ? (
              <>
                <div className="between" style={{ marginBottom: 8 }}>
                  <span style={{ fontSize: 12.5 }}>
                    Comparando <b>v{chosen.version}</b> → <b>v{section.version} (actual)</b> · {changes ? `${fmt(changes)} líneas distintas` : 'sin diferencias de texto'}
                  </span>
                  {editable ? (
                    <button className="btn sm pri" onClick={() => window.confirm(`¿Restaurar la versión ${chosen.version}? La actual queda en el historial.`) && onRestore(chosen)}>
                      <Icon name="restore" size="xs" />
                      Restaurar v{chosen.version}
                    </button>
                  ) : null}
                </div>
                <div className="diff" aria-label="Diferencias">
                  {diff.map((l, i) => (
                    <div key={i} className={l.t === 'add' ? 'add' : l.t === 'del' ? 'del' : ''}>
                      {l.t === 'add' ? '+ ' : l.t === 'del' ? '− ' : '  '}
                      {l.s || ' '}
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <Empty icon="history" title="Sin versiones para comparar" />
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}

// ======================= Assets =======================
// Storage kb-assets (0018): admin/supervisor write under <COUNTRY>/…; all/… (documents for every country) only platform admin.

function Assets({
  doc,
  assets,
  sectionId,
  editable,
  onAdded,
  onRemoved,
}: {
  doc: KbDocument;
  assets: KbAsset[];
  sectionId: string | null;
  editable: boolean;
  onAdded: (a: KbAsset) => void;
  onRemoved: (id: string) => void;
}) {
  const toast = useToast();
  const s = useSession();
  const canUpload = editable && (doc.country ? true : Boolean(s.profile?.is_platform_admin));
  const prefix = `${doc.country ?? 'all'}/`;
  const remove = async (a: KbAsset) => {
    if (!window.confirm(`¿Eliminar «${a.title || a.storage_path.split('/').pop()}»? El agente deja de poder enviarlo.`)) return;
    try {
      await deleteKbAsset(a);
      onRemoved(a.id);
      toast('Archivo eliminado');
    } catch (e) {
      toast(`No se pudo eliminar: ${errMsg(e)}`, 'err');
    }
  };
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const open = async (a: KbAsset) => {
    const url = await assetUrl(a.storage_path);
    if (url) window.open(url, '_blank', 'noopener');
    else toast('No se pudo generar el enlace del archivo', 'err');
  };
  const upload = async (f: File) => {
    if (f.size > 50 * 1024 * 1024) return toast('El archivo supera 50 MB', 'err');
    setBusy(true);
    try {
      const a = await uploadKbAsset(doc, f, sectionId, f.name.replace(/\.[^.]+$/, ''));
      onAdded(a);
      toast('Archivo subido');
    } catch (e) {
      toast(`No se pudo subir: ${errMsg(e)}`, 'err');
    } finally {
      setBusy(false);
      if (file.current) file.current.value = '';
    }
  };
  return (
    <section className="card" aria-label="Archivos del documento">
      <div className="card-h">
        <h3 style={{ flex: 1 }}>Videos, imágenes y PDF · {assets.length}</h3>
        {canUpload ? (
          <>
            <input ref={file} type="file" accept="video/*,image/*,application/pdf" hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
            <button className="btn xs" disabled={busy} onClick={() => file.current?.click()}>
              <Icon name="plus" size="xs" />
              {busy ? 'Subiendo…' : 'Subir'}
            </button>
          </>
        ) : editable ? (
          <span className="faint" style={{ fontSize: 11.5 }}>
            Documento para todos los países: solo el admin de plataforma sube archivos
          </span>
        ) : null}
      </div>
      {!assets.length ? (
        <p className="faint" style={{ fontSize: 12.5, padding: '4px 16px 14px', margin: 0 }}>
          Sin archivos. El agente puede enviar los videos de aquí (p. ej., cómo vincular el reloj).
        </p>
      ) : (
        <div style={{ padding: '0 8px 8px' }}>
          {assets.map((a) => (
            <div key={a.id} className="kb-sec" role="button" tabIndex={0} onClick={() => open(a)} onKeyDown={(e) => e.key === 'Enter' && open(a)} style={{ gridTemplateColumns: 'auto minmax(0,1fr) auto auto', gap: 8 }}>
              <Icon name={a.kind === 'video' ? 'video' : a.kind === 'image' ? 'image' : 'file'} size="sm" />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.title || a.storage_path.split('/').pop()}</span>
              <span className="faint" style={{ fontSize: 11.5 }}>
                {a.bytes ? `${fmt(a.bytes / 1048576, 1)} MB` : ''}
              </span>
              {canUpload && a.storage_path.startsWith(prefix) ? (
                <span className="acts" onClick={(e) => e.stopPropagation()}>
                  <button className="iconbtn" aria-label={`Eliminar ${a.title ?? 'archivo'}`} title="Eliminar" onClick={() => remove(a)}>
                    <Icon name="trash" size="xs" />
                  </button>
                </span>
              ) : (
                <span />
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
