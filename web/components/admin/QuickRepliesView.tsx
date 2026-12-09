'use client';
// «Respuestas rápidas» (0471): admin y supervisor crean los textos que los asesores insertan con «/atajo».
import { useMemo, useState } from 'react';
import { Icon } from '../Icon';
import { BrandTag, Empty, ErrorState, Modal, SkeletonRows, Toggle, useToast } from '../ui';
import { useSession } from '@/lib/session';
import { useAsync } from '@/lib/hooks';
import { deleteQuickReply, fetchQuickReplies, saveQuickReply, type QuickReply, type QuickReplyInput } from '@/lib/data/quickReplies';
import { QR_SAMPLE, QR_VARIABLES, fillQuickReply } from '@/lib/quickReplies';
import { dateLabel, errMsg, fmt, norm } from '@/lib/format';
import { BRAND_LABEL } from '@/lib/labels';

export function QuickRepliesView() {
  const s = useSession();
  const toast = useToast();
  const editable = s.can('respuestas', 'edit');
  // 0510: advisors edit the replies they wrote
  const canEdit = (r: { created_by?: string | null }) => editable || (!!r.created_by && r.created_by === s.userId);
  const creatable = s.can('respuestas', 'create');
  const list = useAsync(() => fetchQuickReplies(s.country), [s.country], [], s.status === 'ready');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<QuickReply | 'new' | null>(null);
  const rows = useMemo(() => {
    const n = norm(q);
    return (list.data ?? []).filter(
      (r) => (s.brand === 'all' || !r.brand || r.brand === s.brand) && (!n || norm(`${r.shortcut} ${r.title} ${r.body}`).includes(n)),
    );
  }, [list.data, q, s.brand]);

  const toggle = async (r: QuickReply, active: boolean) => {
    list.setData((xs) => (xs ?? []).map((x) => (x.id === r.id ? { ...x, active } : x)));
    try {
      await saveQuickReply(s.country, { brand: r.brand, title: r.title, shortcut: r.shortcut, body: r.body, active }, r.id);
    } catch (e) {
      list.setData((xs) => (xs ?? []).map((x) => (x.id === r.id ? { ...x, active: !active } : x)));
      toast(`No se pudo cambiar: ${errMsg(e)}`, 'err');
    }
  };

  return (
    <div className="page">
      <div className="ph-title">
        <div>
          <h2>Respuestas rápidas</h2>
          <p>
            Textos que el equipo inserta en el chat escribiendo <kbd>/</kbd> y el atajo, o con el botón <Icon name="slash" size="xs" /> del compositor. Las
            variables entre llaves se completan con los datos de la conversación.
          </p>
        </div>
        {creatable ? (
          <button className="btn pri" onClick={() => setEditing('new')}>
            <Icon name="plus" size="sm" />
            Nueva respuesta
          </button>
        ) : null}
      </div>
      <section className="card">
        <div className="row" style={{ padding: '10px 12px', gap: 8 }}>
          <input className="inp" type="search" placeholder="Buscar por atajo, título o texto…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar respuestas" style={{ maxWidth: 360 }} />
          <span className="faint" style={{ fontSize: 12.5 }}>
            {fmt(rows.length)} {rows.length === 1 ? 'respuesta' : 'respuestas'}
          </span>
        </div>
        {list.error ? <ErrorState error={`No se pudieron cargar: ${list.error}`} onRetry={list.reload} /> : null}
        {list.loading ? <SkeletonRows n={4} /> : null}
        {!list.loading && !list.error && !rows.length ? (
          <Empty icon="bolt" title={q ? `Sin resultados para «${q}»` : 'Aún no hay respuestas rápidas'} action={creatable && !q ? <button className="btn sm" onClick={() => setEditing('new')}>Crear la primera</button> : undefined}>
            Por ejemplo, el saludo, la guía de envío o el cierre de la conversación.
          </Empty>
        ) : null}
        {rows.length ? (
          <div className="tbl-wrap">
            <table className="t mcards">
              <thead>
                <tr>
                  <th>Atajo</th>
                  <th>Respuesta</th>
                  <th>Marca</th>
                  <th>Usos</th>
                  <th>Activa</th>
                  <th aria-label="Acciones" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <code>/{r.shortcut}</code>
                    </td>
                    <td data-label="Respuesta" style={{ maxWidth: 460, minWidth: 220, whiteSpace: 'normal', padding: '6px 10px' }}>
                      <b>{r.title}</b>
                      <div className="faint" style={{ fontSize: 12.5 }}>
                        {r.body.length > 140 ? `${r.body.slice(0, 140)}…` : r.body}
                      </div>
                    </td>
                    <td data-label="Marca">{r.brand ? <BrandTag brand={r.brand} /> : <span className="faint">Ambas</span>}</td>
                    <td data-label="Usos" className="tnum faint" title={r.last_used_at ? `Último uso: ${dateLabel(r.last_used_at)}` : undefined}>
                      {fmt(r.uses)}
                    </td>
                    <td data-label="Activa">
                      <Toggle checked={r.active} onChange={(v) => toggle(r, v)} label={`Activar /${r.shortcut}`} disabled={!canEdit(r)} />
                    </td>
                    <td data-m="acts">
                      {canEdit(r) ? (
                        <button className="btn xs" onClick={() => setEditing(r)}>
                          <Icon name="edit" size="xs" />
                          Editar
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>
      {editing ? (
        <EditModal
          reply={editing === 'new' ? null : editing}
          brands={s.allowedBrands}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            list.reload();
          }}
        />
      ) : null}
    </div>
  );
}

const SHORTCUT_RE = /^[a-z0-9][a-z0-9_-]{1,29}$/;

function EditModal({ reply, brands, onClose, onSaved }: { reply: QuickReply | null; brands: string[] | null; onClose: () => void; onSaved: () => void }) {
  const s = useSession();
  const toast = useToast();
  const [f, setF] = useState<QuickReplyInput>(() => ({
    brand: reply?.brand ?? (brands && brands.length === 1 ? brands[0] : null),
    title: reply?.title ?? '',
    shortcut: reply?.shortcut ?? '',
    body: reply?.body ?? '',
    active: reply?.active ?? true,
  }));
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const scOk = SHORTCUT_RE.test(f.shortcut);
  const ok = scOk && f.title.trim().length >= 2 && f.body.trim().length >= 1 && f.body.length <= 4000;
  const preview = fillQuickReply(f.body, QR_SAMPLE).text;
  const brandOpts = brands ?? Object.keys(BRAND_LABEL);

  const save = async () => {
    setBusy(true);
    try {
      await saveQuickReply(s.country, f, reply?.id);
      toast(reply ? 'Respuesta actualizada' : 'Respuesta creada');
      onSaved();
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!reply) return;
    if (!confirmDel) return setConfirmDel(true);
    setBusy(true);
    try {
      await deleteQuickReply(reply.id);
      toast('Respuesta eliminada');
      onSaved();
    } catch (e) {
      toast(errMsg(e), 'err');
      setBusy(false);
    }
  };
  const addVar = (k: string) => setF((x) => ({ ...x, body: `${x.body}${x.body && !/\s$/.test(x.body) ? ' ' : ''}{${k}}` }));

  return (
    <Modal title={reply ? 'Editar respuesta rápida' : 'Nueva respuesta rápida'} onClose={onClose} width={600}>
      <div className="form-grid">
        <div className="fld">
          <label htmlFor="qr-t">Título</label>
          <input id="qr-t" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Ej.: Guía de envío" maxLength={80} autoFocus />
        </div>
        <div className="fld">
          <label htmlFor="qr-s">Atajo</label>
          <input
            id="qr-s"
            value={f.shortcut}
            onChange={(e) => setF({ ...f, shortcut: e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '') })}
            placeholder="guia"
            maxLength={30}
            aria-invalid={!!f.shortcut && !scOk}
          />
          <div className="hint" style={{ color: f.shortcut && !scOk ? 'var(--bad)' : undefined }}>
            {f.shortcut && !scOk ? 'De 2 a 30 caracteres: minúsculas, números, guion o guion bajo.' : `Se usa escribiendo /${f.shortcut || 'atajo'}`}
          </div>
        </div>
        <div className="fld full">
          <label htmlFor="qr-m">Marca</label>
          <select id="qr-m" className="sel" value={f.brand ?? ''} onChange={(e) => setF({ ...f, brand: e.target.value || null })}>
            {!brands ? <option value="">Ambas marcas</option> : null}
            {brandOpts.map((b) => (
              <option key={b} value={b}>
                {BRAND_LABEL[b] ?? b}
              </option>
            ))}
          </select>
        </div>
        <div className="fld full">
          <label htmlFor="qr-b">Texto</label>
          <textarea id="qr-b" rows={5} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} maxLength={4000} placeholder="Hola {nombre}, tu pedido {pedido} salió por MRW. Tu guía es {guia}." />
          <div className="qr-vars">
            {QR_VARIABLES.map((v) => (
              <button key={v.key} type="button" className="chip" onClick={() => addVar(v.key)} title={v.label}>
                {`{${v.key}}`}
              </button>
            ))}
          </div>
          <div className="hint">Si la conversación no tiene el dato, la variable queda marcada para que el asesor la escriba.</div>
        </div>
        {f.body.trim() ? (
          <div className="fld full">
            <span className="lbl">Vista previa</span>
            <div className="qr-prev">{preview}</div>
          </div>
        ) : null}
        <div className="fld full">
          <div className="row" style={{ gap: 10, alignItems: 'center' }}>
            <Toggle checked={f.active} onChange={(v) => setF({ ...f, active: v })} label="Activa" />
            <span>{f.active ? 'Activa: aparece en el compositor' : 'Inactiva: no aparece en el compositor'}</span>
          </div>
        </div>
      </div>
      <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
        {reply && (s.can('respuestas', 'delete') || (!!reply.created_by && reply.created_by === s.userId)) ? (
          <button className={`btn ${confirmDel ? 'danger' : 'ghost'}`} style={{ marginRight: 'auto' }} onClick={remove} onBlur={() => setConfirmDel(false)} disabled={busy}>
            <Icon name="trash" size="sm" />
            {confirmDel ? '¿Seguro? Eliminar' : 'Eliminar'}
          </button>
        ) : null}
        <button className="btn" onClick={onClose}>
          Cancelar
        </button>
        <button className="btn pri" disabled={!ok || busy} onClick={save}>
          {busy ? 'Guardando…' : reply ? 'Guardar' : 'Crear respuesta'}
        </button>
      </div>
    </Modal>
  );
}
