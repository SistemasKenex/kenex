'use client';
// «Plantillas de WhatsApp» (0487–0488): las plantillas de los números de Cubitt y Casio sincronizadas con Meta (incluye las
// que se crearon en Mercately), vista previa, prueba a un número, creación con validación local y envío a revisión de Meta.
import { useMemo, useState } from 'react';
import { Icon } from '../Icon';
import { BrandTag, Empty, ErrorState, Modal, SkeletonRows, useToast } from '../ui';
import { useSession } from '@/lib/session';
import { useAsync } from '@/lib/hooks';
import {
  CATEGORY_LABEL,
  TPL_STATUS,
  deleteTemplate,
  exampleVars,
  fetchTemplates,
  fetchWaAccounts,
  placeholders,
  renderTpl,
  submitTemplate,
  syncTemplates,
  testTemplate,
  type WaAccount,
  type WaButton,
  type WaTemplate,
} from '@/lib/data/campaigns';
import { dateTime, errMsg, fmt, norm } from '@/lib/format';

export function PlantillasView() {
  const s = useSession();
  const toast = useToast();
  const list = useAsync(() => fetchTemplates(s.country), [s.country], [], s.status === 'ready');
  const accounts = useAsync(() => fetchWaAccounts(s.country), [s.country], [], s.status === 'ready');
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<'all' | 'marketing' | 'utility'>('all');
  const [open, setOpen] = useState<WaTemplate | null>(null);
  const [creating, setCreating] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const rows = useMemo(() => {
    const n = norm(q);
    return (list.data ?? []).filter(
      (t) => (s.brand === 'all' || t.brand === s.brand) && (cat === 'all' || t.category === cat) && (!n || norm(`${t.name} ${t.body_text} ${t.header_text ?? ''}`).includes(n)),
    );
  }, [list.data, q, cat, s.brand]);
  const pending = (list.data ?? []).filter((t) => t.status === 'pending').length;

  const sync = async () => {
    setSyncing(true);
    try {
      await syncTemplates(s.country);
      list.reload();
      toast('Plantillas actualizadas desde Meta');
    } catch (e) {
      toast(`No se pudo sincronizar: ${errMsg(e)}`, 'err');
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="page">
      <div className="ph-title">
        <div>
          <h2>Plantillas de WhatsApp</h2>
          <p>
            Mensajes aprobados por Meta. Son lo único que se puede enviar fuera de la ventana de 24 h: en campañas o desde el Inbox. Las de marketing se
            cobran por mensaje entregado.
          </p>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <button className="btn" onClick={sync} disabled={syncing}>
            <Icon name="refresh" size="sm" />
            {syncing ? 'Sincronizando…' : 'Sincronizar con Meta'}
          </button>
          {s.can('plantillas', 'create') ? (
            <button className="btn pri" onClick={() => setCreating(true)}>
              <Icon name="plus" size="sm" />
              Nueva plantilla
            </button>
          ) : null}
        </div>
      </div>
      <section className="card">
        <div className="row" style={{ padding: '10px 12px', gap: 10, flexWrap: 'wrap' }}>
          <input className="inp" type="search" placeholder="Buscar por nombre o texto…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar plantillas" style={{ maxWidth: 320 }} />
          <div className="seg" role="group" aria-label="Categoría">
            {(['all', 'marketing', 'utility'] as const).map((c) => (
              <button key={c} aria-pressed={cat === c} onClick={() => setCat(c)}>
                {c === 'all' ? 'Todas' : CATEGORY_LABEL[c]}
              </button>
            ))}
          </div>
          <span className="faint" style={{ fontSize: 12.5 }}>
            {fmt(rows.length)} {rows.length === 1 ? 'plantilla' : 'plantillas'}
            {pending ? ` · ${pending} en revisión de Meta` : ''}
          </span>
        </div>
        {list.error ? <ErrorState error={`No se pudieron cargar: ${list.error}`} onRetry={list.reload} /> : null}
        {list.loading ? <SkeletonRows n={5} /> : null}
        {!list.loading && !list.error && !rows.length ? (
          <Empty icon="msg" title={q ? `Sin resultados para «${q}»` : 'No hay plantillas'}>
            Pulsa «Sincronizar con Meta» para traer las plantillas de los números.
          </Empty>
        ) : null}
        {rows.length ? (
          <div className="tbl-wrap">
            <table className="t mcards">
              <thead>
                <tr>
                  <th>Plantilla</th>
                  <th>Marca</th>
                  <th>Categoría</th>
                  <th>Estado</th>
                  <th>Campañas</th>
                  <th aria-label="Acciones" />
                </tr>
              </thead>
              <tbody>
                {rows.map((t) => (
                  <tr key={t.id} onClick={() => setOpen(t)} style={{ cursor: 'pointer' }}>
                    <td data-label="Plantilla" style={{ maxWidth: 480, minWidth: 220, whiteSpace: 'normal', padding: '6px 10px' }}>
                      <code>{t.name}</code>
                      <div className="faint" style={{ fontSize: 12.5 }}>
                        {t.body_text.length > 130 ? `${t.body_text.slice(0, 130)}…` : t.body_text}
                      </div>
                    </td>
                    <td data-label="Marca">
                      <BrandTag brand={t.brand} />
                    </td>
                    <td data-label="Categoría">
                      <span className={`pill ${t.category === 'marketing' ? 'pri' : 'info'}`}>{CATEGORY_LABEL[t.category_current ?? t.category] ?? t.category}</span>
                    </td>
                    <td data-label="Estado">
                      <span className={`pill ${TPL_STATUS[t.status]?.cls ?? ''}`} title={t.rejected_reason ?? undefined}>
                        {TPL_STATUS[t.status]?.label ?? t.status}
                      </span>
                      {t.quality_rating && t.quality_rating !== 'unknown' && t.quality_rating !== 'green' ? (
                        <span className={`pill ${t.quality_rating === 'red' ? 'bad' : 'warn'}`} style={{ marginLeft: 4 }}>
                          Calidad {t.quality_rating === 'red' ? 'baja' : 'media'}
                        </span>
                      ) : null}
                    </td>
                    <td data-label="Campañas" className="tnum faint">
                      {fmt(t.campaigns)}
                    </td>
                    <td data-m="acts">
                      <button className="btn xs" onClick={(e) => (e.stopPropagation(), setOpen(t))}>
                        <Icon name="eye" size="xs" />
                        Ver
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>
      {open ? (
        <TemplateModal
          t={open}
          onClose={() => setOpen(null)}
          onDeleted={() => {
            setOpen(null);
            list.reload();
          }}
        />
      ) : null}
      {creating ? (
        <NewTemplateModal
          accounts={(accounts.data ?? []).filter((a) => !s.allowedBrands || (a.brand && s.allowedBrands.includes(a.brand)))}
          existing={list.data ?? []}
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false);
            list.reload();
          }}
        />
      ) : null}
    </div>
  );
}

/** WhatsApp bubble with header, body, footer and buttons. */
export function WaPreview({ header, body, footer, buttons }: { header?: string | null; body: string; footer?: string | null; buttons?: WaButton[] }) {
  return (
    <div className="wa-prev" aria-label="Vista previa en WhatsApp">
      <div className="wa-bub">
        {header ? <div className="wa-h">{header}</div> : null}
        <div className="wa-b">{waFormat(body)}</div>
        {footer ? <div className="wa-f">{footer}</div> : null}
        <div className="wa-t">12:00</div>
      </div>
      {buttons?.length ? (
        <div className="wa-btns">
          {buttons.map((b, i) => (
            <div key={i} className="wa-btn">
              <Icon name={b.type === 'url' ? 'ext' : b.type === 'phone_number' ? 'phone' : 'undo'} size="xs" />
              {b.text}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
/** *bold*, _italic_ and ~strike~ of WhatsApp. */
function waFormat(text: string) {
  const parts = text.split(/(\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~)/g);
  return parts.map((p, i) =>
    /^\*[^*]+\*$/.test(p) ? <b key={i}>{p.slice(1, -1)}</b> : /^_[^_]+_$/.test(p) ? <i key={i}>{p.slice(1, -1)}</i> : /^~[^~]+~$/.test(p) ? <s key={i}>{p.slice(1, -1)}</s> : p,
  );
}

function TemplateModal({ t, onClose, onDeleted }: { t: WaTemplate; onClose: () => void; onDeleted: () => void }) {
  const s = useSession();
  const toast = useToast();
  const keys = placeholders(t.body_text);
  const [vars, setVars] = useState<Record<string, string>>(() => exampleVars(t));
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const canTest = t.status === 'approved' && (s.can('plantillas', 'create') || s.can('campanas', 'create'));

  const test = async () => {
    setBusy(true);
    try {
      await testTemplate(t.id, phone, vars);
      toast('Prueba enviada: revisa WhatsApp en ese número');
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!confirmDel) return setConfirmDel(true);
    setBusy(true);
    try {
      await deleteTemplate(t.id);
      toast('Plantilla eliminada en Meta');
      onDeleted();
    } catch (e) {
      toast(errMsg(e), 'err');
      setBusy(false);
    }
  };

  return (
    <Modal title={t.name} onClose={onClose} width={760}>
      <div className="tpl-grid">
        <div>
          <dl className="kv" style={{ marginBottom: 12 }}>
            <dt>Número</dt>
            <dd>{t.account_name}</dd>
            <dt>Categoría</dt>
            <dd>{CATEGORY_LABEL[t.category_current ?? t.category] ?? t.category}</dd>
            <dt>Idioma</dt>
            <dd>{t.language}</dd>
            <dt>Estado en Meta</dt>
            <dd>{TPL_STATUS[t.status]?.label ?? t.status}</dd>
            {t.rejected_reason ? (
              <>
                <dt>Motivo</dt>
                <dd>{t.rejected_reason}</dd>
              </>
            ) : null}
            <dt>Sincronizada</dt>
            <dd>{dateTime(t.last_synced_at)}</dd>
          </dl>
          {keys.length ? (
            <div className="form-grid" style={{ marginBottom: 10 }}>
              {keys.map((k) => (
                <div className="fld" key={k}>
                  <label htmlFor={`tv-${k}`}>Variable {`{{${k}}}`}</label>
                  <input id={`tv-${k}`} value={vars[k] ?? ''} onChange={(e) => setVars({ ...vars, [k]: e.target.value })} />
                </div>
              ))}
            </div>
          ) : null}
          {canTest ? (
            <div className="fld">
              <label htmlFor="tpl-ph">Enviar una prueba a</label>
              <div className="row" style={{ gap: 6 }}>
                <input id="tpl-ph" className="inp" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+58 412 1234567" inputMode="tel" />
                <button className="btn" onClick={test} disabled={busy || phone.replace(/\D/g, '').length < 8}>
                  <Icon name="send" size="sm" />
                  Probar
                </button>
              </div>
              <div className="hint">Llega como un mensaje real de {t.account_name}. {t.category === 'marketing' ? 'Meta lo cobra como marketing.' : ''}</div>
            </div>
          ) : null}
        </div>
        <WaPreview header={t.header_text} body={renderTpl(t.body_text, vars)} footer={t.footer_text} buttons={t.buttons} />
      </div>
      <div className="modal-f">
        {s.can('plantillas', 'delete') ? (
          <button className="btn danger" onClick={remove} disabled={busy} style={{ marginRight: 'auto' }}>
            <Icon name="trash" size="sm" />
            {confirmDel ? '¿Eliminar en Meta? Pulsa otra vez' : 'Eliminar'}
          </button>
        ) : null}
        <button className="btn" onClick={onClose}>
          Cerrar
        </button>
      </div>
    </Modal>
  );
}

const NAME_RE = /^[a-z0-9_]{1,512}$/;
const OPT_OUT = 'No quiero promociones';

function NewTemplateModal({ accounts, existing, onClose, onSaved }: { accounts: WaAccount[]; existing: WaTemplate[]; onClose: () => void; onSaved: () => void }) {
  const s = useSession();
  const toast = useToast();
  const [acc, setAcc] = useState(accounts.length === 1 ? accounts[0].id : (accounts.find((a) => s.brand !== 'all' && a.brand === s.brand)?.id ?? ''));
  const [name, setName] = useState('');
  const [category, setCategory] = useState<'marketing' | 'utility'>('marketing');
  const [header, setHeader] = useState('');
  const [body, setBody] = useState('');
  const [footer, setFooter] = useState('');
  const [examples, setExamples] = useState<string[]>([]);
  const [optOut, setOptOut] = useState(true);
  const [btns, setBtns] = useState<WaButton[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const keys = placeholders(body);
  const buttons: WaButton[] = [...btns, ...(category === 'marketing' && optOut ? [{ type: 'quick_reply', text: OPT_OUT }] : [])];

  const problems: string[] = [];
  if (!acc) problems.push('Elige el número.');
  if (name && !NAME_RE.test(name)) problems.push('Nombre: solo minúsculas, números y guion bajo.');
  if (existing.some((t) => t.channel_account_id === acc && t.name === name)) problems.push('Ya hay una plantilla con ese nombre en ese número.');
  if (keys.some((k) => !/^\d+$/.test(k))) problems.push('Las variables se escriben {{1}}, {{2}}…');
  else if (keys.some((k, i) => Number(k) !== i + 1)) problems.push('Las variables van en orden y sin saltos: {{1}}, {{2}}…');
  if (/^\s*\{\{|\}\}[\s.!]*$/.test(body)) problems.push('Meta rechaza un texto que empieza o termina con una variable.');
  if (keys.length && body.replace(/\{\{\d+\}\}/g, '').trim().split(/\s+/).length < keys.length * 3) problems.push('Hay demasiadas variables para tan poco texto (Meta lo rechaza).');
  if (keys.some((_, i) => !examples[i]?.trim())) problems.push('Pon un ejemplo de cada variable (Meta lo pide para revisar).');
  if (body.length > 1024) problems.push('El texto pasa de 1.024 caracteres.');
  if (/\n{3,}/.test(body)) problems.push('No dejes más de una línea en blanco seguida.');
  if (btns.some((b) => !b.text.trim() || (b.type === 'url' && !/^https:\/\//.test(b.url ?? '')))) problems.push('Completa los botones (los enlaces empiezan por https://).');
  const ok = !!acc && NAME_RE.test(name) && body.trim().length > 0 && !problems.length;

  const send = async () => {
    if (!confirm) return setConfirm(true);
    setBusy(true);
    try {
      await submitTemplate(s.country, acc, {
        name,
        category,
        language: 'es_ES',
        header_text: header.trim() || null,
        body_text: body.trim(),
        footer_text: footer.trim() || null,
        body_examples: examples.slice(0, keys.length),
        buttons,
      });
      toast('Enviada a Meta: la revisión suele tardar de minutos a 24 h');
      onSaved();
    } catch (e) {
      toast(errMsg(e), 'err');
      setConfirm(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Nueva plantilla de WhatsApp" onClose={onClose} width={860}>
      <div className="tpl-grid">
        <div className="form-grid">
          <div className="fld">
            <label htmlFor="nt-acc">Número</label>
            <select id="nt-acc" className="sel" value={acc} onChange={(e) => setAcc(e.target.value)}>
              <option value="">Elige…</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
          <div className="fld">
            <label htmlFor="nt-cat">Categoría</label>
            <select id="nt-cat" className="sel" value={category} onChange={(e) => setCategory(e.target.value as 'marketing' | 'utility')}>
              <option value="marketing">Marketing (promociones, novedades)</option>
              <option value="utility">Servicio (pedido, envío, cuenta)</option>
            </select>
          </div>
          <div className="fld full">
            <label htmlFor="nt-name">Nombre interno</label>
            <input id="nt-name" value={name} onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'))} placeholder="promo_navidad_2026" maxLength={60} />
          </div>
          <div className="fld full">
            <label htmlFor="nt-h">Encabezado (opcional)</label>
            <input id="nt-h" value={header} onChange={(e) => setHeader(e.target.value.replace(/\{\{.*?\}\}/g, ''))} maxLength={60} placeholder="¡Llegó la Navidad a Cubitt!" />
          </div>
          <div className="fld full">
            <div className="between row" style={{ justifyContent: 'space-between' }}>
              <label htmlFor="nt-b">Texto</label>
              <button type="button" className="btn xs" onClick={() => setBody((b) => `${b}${b && !/\s$/.test(b) ? ' ' : ''}{{${keys.length + 1}}}`)}>
                <Icon name="plus" size="xs" />
                Variable
              </button>
            </div>
            <textarea id="nt-b" rows={6} value={body} onChange={(e) => setBody(e.target.value)} maxLength={1024} placeholder="Hola {{1}}, esta semana tenemos…" />
            <div className="hint">
              {body.length}/1024 · *negrita*, _cursiva_. {'{{1}}'} suele ser el nombre del cliente.
            </div>
          </div>
          {keys.map((k, i) => (
            <div className="fld" key={k}>
              <label htmlFor={`nt-ex-${i}`}>Ejemplo de {`{{${k}}}`}</label>
              <input id={`nt-ex-${i}`} value={examples[i] ?? ''} onChange={(e) => setExamples((xs) => Object.assign([...xs], { [i]: e.target.value }))} placeholder={i === 0 ? 'María' : 'ejemplo'} />
            </div>
          ))}
          <div className="fld full">
            <label htmlFor="nt-f">Pie (opcional)</label>
            <input id="nt-f" value={footer} onChange={(e) => setFooter(e.target.value)} maxLength={60} placeholder="Nombre de la marca" />
          </div>
          <div className="fld full">
            <label>Botones</label>
            {btns.map((b, i) => (
              <div className="row" key={i} style={{ gap: 6, marginBottom: 6 }}>
                <select className="sel" style={{ width: 150 }} value={b.type} onChange={(e) => setBtns((xs) => xs.map((x, j) => (j === i ? { ...x, type: e.target.value } : x)))}>
                  <option value="quick_reply">Respuesta</option>
                  <option value="url">Enlace</option>
                </select>
                <input className="inp" value={b.text} maxLength={25} placeholder="Texto del botón" onChange={(e) => setBtns((xs) => xs.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />
                {b.type === 'url' ? (
                  <input className="inp" value={b.url ?? ''} placeholder="https://…" onChange={(e) => setBtns((xs) => xs.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)))} />
                ) : null}
                <button className="btn xs ghost" aria-label="Quitar botón" onClick={() => setBtns((xs) => xs.filter((_, j) => j !== i))}>
                  <Icon name="x" size="xs" />
                </button>
              </div>
            ))}
            {btns.length < 2 ? (
              <button type="button" className="btn xs" onClick={() => setBtns((xs) => [...xs, { type: 'quick_reply', text: '' }])}>
                <Icon name="plus" size="xs" />
                Agregar botón
              </button>
            ) : null}
            {category === 'marketing' ? (
              <label className="row" style={{ gap: 6, marginTop: 8, fontWeight: 500 }}>
                <input type="checkbox" checked={optOut} onChange={(e) => setOptOut(e.target.checked)} />
                Botón «{OPT_OUT}» (recomendado: quien lo pulsa queda dado de baja)
              </label>
            ) : null}
          </div>
        </div>
        <div>
          <WaPreview header={header} body={renderTpl(body || 'Escribe el texto…', Object.fromEntries(keys.map((k, i) => [k, examples[i] ?? ''])))} footer={footer} buttons={buttons} />
          {problems.length ? (
            <ul className="tpl-problems">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          ) : body ? (
            <p className="hint" style={{ marginTop: 8, color: 'var(--ok)' }}>
              Lista para enviar a revisión.
            </p>
          ) : null}
        </div>
      </div>
      <div className="modal-f">
        <button className="btn" onClick={onClose}>
          Cancelar
        </button>
        <button className="btn pri" onClick={send} disabled={!ok || busy}>
          <Icon name="send" size="sm" />
          {busy ? 'Enviando…' : confirm ? 'Confirmar: enviar a Meta' : 'Enviar a revisión de Meta'}
        </button>
      </div>
    </Modal>
  );
}
