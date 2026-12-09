'use client';
import { useMemo, useState } from 'react';
import { Icon } from '../Icon';
import { BrandTag, Empty, ErrorState, Modal, SkeletonRows, Toggle, useToast } from '../ui';
import { useSession } from '@/lib/session';
import { useAsync } from '@/lib/hooks';
import { useNames } from '@/lib/data/profiles';
import {
  KIND_LABEL,
  STATUS_LABEL,
  createAnnouncement,
  deleteAnnouncement,
  fetchAnnouncements,
  rangeLabel,
  statusOf,
  todayYmd,
  updateAnnouncement,
  type Announcement,
  type AnnouncementDraft,
  type AnnouncementKind,
  type AnnouncementStatus,
} from '@/lib/data/announcements';
import { dateTime, errMsg } from '@/lib/format';

/** Who writes Novedades (same as the RLS policy in 0441). */

const GROUPS: { key: AnnouncementStatus[]; title: string; hint: string }[] = [
  { key: ['vigente'], title: 'Vigentes', hint: 'Nova las usa al responder.' },
  { key: ['proxima'], title: 'Próximas', hint: 'Nova sabe que vienen y desde cuándo; todavía no las ofrece.' },
  { key: ['terminada', 'apagada'], title: 'Terminadas o apagadas', hint: 'Nova sabe que existieron y que ya no aplican (hasta 45 días después).' },
];
const KIND_ICON: Record<AnnouncementKind, 'tag' | 'cal' | 'alert'> = { promocion: 'tag', evento: 'cal', situacion: 'alert' };

export function NovedadesView() {
  const s = useSession();
  const toast = useToast();
  const editable = s.can('novedades', 'edit');
  const creatable = s.can('novedades', 'create');
  const deletable = s.can('novedades', 'delete');
  const list = useAsync(() => fetchAnnouncements(s.country), [s.country], []);
  const [editing, setEditing] = useState<Announcement | 'new' | null>(null);
  const [removing, setRemoving] = useState<Announcement | null>(null);
  const [kindF, setKindF] = useState<AnnouncementKind | 'all'>('all');
  const today = todayYmd();
  const items = useMemo(
    () =>
      (list.data ?? [])
        .filter((a) => s.brand === 'all' || !a.brand || a.brand === s.brand)
        .filter((a) => kindF === 'all' || a.kind === kindF)
        .map((a) => ({ ...a, status: statusOf(a, today) })),
    [list.data, s.brand, kindF, today],
  );
  const names = useNames(items.map((a) => a.updated_by ?? a.created_by), s.country);

  const toggle = async (a: Announcement, active: boolean) => {
    list.setData((xs) => (xs ?? []).map((x) => (x.id === a.id ? { ...x, active } : x)));
    try {
      await updateAnnouncement(a.id, { active });
      toast(active ? 'Activada: Nova la tiene en cuenta según sus fechas' : 'Apagada: Nova sabrá que ya no aplica');
      list.reload();
    } catch (e) {
      toast(`No se pudo cambiar: ${errMsg(e)}`, 'err');
      list.reload();
    }
  };

  return (
    <div className="page">
      <div className="ph-title">
        <div>
          <h2>Novedades</h2>
          <p>Promociones, eventos y situaciones que Nova debe conocer. Ponles fechas y un interruptor: lo vigente lo usa al responder, lo próximo lo anuncia y lo apagado o terminado sabe que ya no aplica.</p>
        </div>
        {creatable ? (
          <button className="btn pri" onClick={() => setEditing('new')}>
            <Icon name="plus" size="sm" />
            Nueva novedad
          </button>
        ) : null}
      </div>
      <div className="row wrap" style={{ gap: 10, marginBottom: 14 }}>
        <div className="seg" role="group" aria-label="Tipo">
          {(['all', 'promocion', 'evento', 'situacion'] as const).map((k) => (
            <button key={k} aria-pressed={kindF === k} onClick={() => setKindF(k)}>
              {k === 'all' ? 'Todas' : KIND_LABEL[k]}
            </button>
          ))}
        </div>
      </div>
      {list.error ? <ErrorState error={`No se pudieron cargar las novedades: ${list.error}`} onRetry={list.reload} /> : null}
      {list.loading ? (
        <section className="card">
          <SkeletonRows n={4} />
        </section>
      ) : null}
      {!list.loading && !list.error && !items.length ? (
        <section className="card">
          <Empty icon="bell" title="Aún no hay novedades" action={creatable ? <button className="btn sm" onClick={() => setEditing('new')}>Crear la primera</button> : undefined}>
            Por ejemplo: «20% en relojes del 10 al 15 de diciembre», «Carrera 10K el domingo 14» o «Feriado: las tiendas abren de 10 a 2».
          </Empty>
        </section>
      ) : null}
      {GROUPS.map((g) => {
        const rows = items.filter((a) => g.key.includes(a.status));
        if (!rows.length) return null;
        return (
          <section key={g.title} className="card nov-group" aria-label={g.title}>
            <div className="nov-gh">
              <b>{g.title}</b>
              <span className="faint">
                {rows.length} · {g.hint}
              </span>
            </div>
            <ul className="nov-list">
              {rows.map((a) => (
                <li key={a.id} className={`nov ${a.status}`}>
                  <span className={`nov-ico k-${a.kind}`} aria-hidden="true">
                    <Icon name={KIND_ICON[a.kind]} size="sm" />
                  </span>
                  <div className="nov-main">
                    <div className="nov-l1">
                      <b>{a.title}</b>
                      <span className={`pill nov-st ${a.status}`}>{STATUS_LABEL[a.status]}</span>
                      <span className="tag">{KIND_LABEL[a.kind]}</span>
                      {a.brand ? <BrandTag brand={a.brand} /> : <span className="faint" style={{ fontSize: 12 }}>Cubitt y Casio</span>}
                    </div>
                    <div className="nov-dates">
                      <Icon name="cal" size="xs" /> {rangeLabel(a)}
                    </div>
                    <p className="nov-det">{a.details}</p>
                    <div className="nov-meta faint">
                      Editado {dateTime(a.updated_at)}
                      {names(a.updated_by ?? a.created_by) ? ` por ${names(a.updated_by ?? a.created_by)}` : ''}
                    </div>
                  </div>
                  <div className="nov-acts">
                    <Toggle checked={a.active} onChange={(v) => toggle(a, v)} label={`${a.active ? 'Apagar' : 'Activar'} ${a.title}`} disabled={!editable} />
                    {editable ? (
                      <>
                        <button className="btn xs" onClick={() => setEditing(a)}>
                          <Icon name="edit" size="xs" />
                          Editar
                        </button>
                        {deletable ? (
                          <button className="btn xs ghost" onClick={() => setRemoving(a)} aria-label={`Eliminar ${a.title}`}>
                            <Icon name="trash" size="xs" />
                          </button>
                        ) : null}
                      </>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {editing ? (
        <EditModal
          initial={editing === 'new' ? null : editing}
          defaultBrand={s.brand === 'all' ? null : s.brand}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            list.reload();
          }}
        />
      ) : null}
      {removing ? (
        <Modal title="Eliminar novedad" onClose={() => setRemoving(null)} width={460}>
          <p style={{ margin: '0 0 14px', lineHeight: 1.6 }}>
            ¿Eliminar <b>{removing.title}</b>? Nova dejará de conocerla por completo. Si solo terminó, mejor apágala: así sabe que ya no aplica.
          </p>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn" onClick={() => setRemoving(null)}>
              Cancelar
            </button>
            <button
              className="btn danger"
              onClick={async () => {
                try {
                  await deleteAnnouncement(removing.id);
                  toast('Novedad eliminada');
                  setRemoving(null);
                  list.reload();
                } catch (e) {
                  toast(`No se pudo eliminar: ${errMsg(e)}`, 'err');
                }
              }}
            >
              <Icon name="trash" size="sm" />
              Eliminar
            </button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

function EditModal({ initial, defaultBrand, onClose, onSaved }: { initial: Announcement | null; defaultBrand: 'cubitt' | 'casio' | null; onClose: () => void; onSaved: () => void }) {
  const s = useSession();
  const toast = useToast();
  const [d, setD] = useState<AnnouncementDraft>(
    initial
      ? { brand: initial.brand, kind: initial.kind, title: initial.title, details: initial.details, starts_on: initial.starts_on, ends_on: initial.ends_on, active: initial.active }
      : { brand: defaultBrand, kind: 'promocion', title: '', details: '', starts_on: todayYmd(), ends_on: null, active: true },
  );
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof AnnouncementDraft>(k: K, v: AnnouncementDraft[K]) => setD((x) => ({ ...x, [k]: v }));
  const titleOk = d.title.trim().length >= 3;
  const detailsOk = d.details.trim().length >= 3;
  const datesOk = !!d.starts_on && (!d.ends_on || d.ends_on >= d.starts_on);
  const ok = titleOk && detailsOk && datesOk;
  const status = statusOf(d);

  const save = async () => {
    if (!ok) return;
    setBusy(true);
    const draft = { ...d, title: d.title.trim(), details: d.details.trim(), ends_on: d.ends_on || null };
    try {
      if (initial) await updateAnnouncement(initial.id, draft);
      else await createAnnouncement(s.country, draft);
      toast(initial ? 'Novedad guardada' : 'Novedad creada: Nova la tiene en cuenta desde su próximo mensaje');
      onSaved();
    } catch (e) {
      toast(`No se pudo guardar: ${errMsg(e)}`, 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={initial ? 'Editar novedad' : 'Nueva novedad'} onClose={onClose} width={600}>
      <div className="form-grid">
        <div className="fld full">
          <label>Tipo</label>
          <div className="seg" role="group" aria-label="Tipo de novedad">
            {(['promocion', 'evento', 'situacion'] as const).map((k) => (
              <button key={k} type="button" aria-pressed={d.kind === k} onClick={() => set('kind', k)}>
                <Icon name={KIND_ICON[k]} size="sm" />
                {KIND_LABEL[k]}
              </button>
            ))}
          </div>
        </div>
        <div className="fld full">
          <label htmlFor="nv-t">Título</label>
          <input
            id="nv-t"
            value={d.title}
            onChange={(e) => set('title', e.target.value)}
            maxLength={120}
            autoFocus
            placeholder={d.kind === 'promocion' ? 'Ej.: 20% en relojes VIVA' : d.kind === 'evento' ? 'Ej.: Carrera Cubitt 10K Caracas' : 'Ej.: Feriado de Navidad'}
          />
        </div>
        <div className="fld full">
          <label htmlFor="nv-d">Detalle para Nova</label>
          <textarea
            id="nv-d"
            rows={5}
            value={d.details}
            onChange={(e) => set('details', e.target.value)}
            maxLength={2000}
            placeholder={
              d.kind === 'promocion'
                ? 'Qué incluye, en qué productos, condiciones, si aplica en tienda o web, código si lo hay…'
                : d.kind === 'evento'
                  ? 'Dónde, a qué hora, cómo inscribirse, qué se gana, link de la publicación…'
                  : 'Qué está pasando, a qué afecta (envíos, tiendas, horarios) y qué debe decir Nova…'
            }
          />
          <div className="hint">Escríbelo como se lo explicarías a un asesor nuevo: Nova responde con esto y no inventa lo que no esté aquí. {d.details.length}/2000</div>
        </div>
        <div className="fld">
          <label htmlFor="nv-b">Marca</label>
          <select id="nv-b" className="sel" value={d.brand ?? ''} onChange={(e) => set('brand', (e.target.value || null) as AnnouncementDraft['brand'])}>
            <option value="">Cubitt y Casio</option>
            <option value="cubitt">Solo Cubitt</option>
            <option value="casio">Solo Casio</option>
          </select>
        </div>
        <div className="fld">
          <label>Activa</label>
          <div className="row" style={{ gap: 8, height: 34 }}>
            <Toggle checked={d.active} onChange={(v) => set('active', v)} label="Activa" />
            <span className="faint" style={{ fontSize: 12.5 }}>{d.active ? 'Nova la usa según sus fechas' : 'Apagada: Nova sabe que ya no aplica'}</span>
          </div>
        </div>
        <div className="fld">
          <label htmlFor="nv-s">Desde</label>
          <input id="nv-s" type="date" value={d.starts_on} onChange={(e) => set('starts_on', e.target.value)} />
        </div>
        <div className="fld">
          <label htmlFor="nv-e">Hasta (opcional)</label>
          <input id="nv-e" type="date" value={d.ends_on ?? ''} min={d.starts_on} onChange={(e) => set('ends_on', e.target.value || null)} aria-invalid={!datesOk} />
          <div className="hint" style={{ color: datesOk ? undefined : 'var(--bad)' }}>{datesOk ? 'Vacío = sin fecha de fin' : 'Debe ser igual o posterior a «Desde»'}</div>
        </div>
      </div>
      <div className="between" style={{ marginTop: 4 }}>
        <span className={`pill nov-st ${status}`}>Quedará: {STATUS_LABEL[status]}</span>
        <div className="row">
          <button className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button className="btn pri" disabled={!ok || busy} onClick={save}>
            {busy ? 'Guardando…' : initial ? 'Guardar' : 'Crear novedad'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
