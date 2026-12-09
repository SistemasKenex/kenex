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
  MEDIA_ACCEPT,
  MEDIA_MAX_MB,
  TPL_STATUS,
  TYPE_LABEL,
  deleteTemplate,
  exampleVars,
  fetchTemplates,
  fetchWaAccounts,
  missingVars,
  placeholders,
  renderTpl,
  requiredVars,
  submitTemplate,
  syncTemplates,
  testTemplate,
  uploadCampaignMedia,
  type VarSpec,
  type WaAccount,
  type WaButton,
  type WaCard,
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
                      {t.template_type && t.template_type !== 'standard' ? (
                        <span className="pill line" style={{ marginLeft: 4 }}>
                          {TYPE_LABEL[t.template_type] ?? t.template_type}
                        </span>
                      ) : null}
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

/** What the preview draws: a stored template or the one being written. */
export interface PreviewTpl {
  header_format: string;
  header_text?: string | null;
  media_url?: string | null;
  body_text: string;
  footer_text?: string | null;
  buttons?: WaButton[];
  lto?: { text?: string | null; has_expiration?: boolean } | null;
  cards?: WaCard[] | null;
}
export function previewOf(t: WaTemplate): PreviewTpl {
  return { header_format: t.header_format, header_text: t.header_text, media_url: t.header_media_path, body_text: t.body_text, footer_text: t.footer_text, buttons: t.buttons, lto: t.lto, cards: t.cards };
}

/** WhatsApp bubble: header (text, image, video, document, location), offer banner, body, footer, buttons and carousel cards. */
export function WaPreview({ t, vars = {} }: { t: PreviewTpl; vars?: Record<string, string> }) {
  const media = vars.header_media || t.media_url;
  return (
    <div className="wa-prev" aria-label="Vista previa en WhatsApp">
      <div className="wa-bub">
        <WaMedia kind={t.header_format} url={media} name={vars.location_name} address={vars.location_address} />
        {t.header_format === 'text' && t.header_text ? <div className="wa-h">{renderTpl(t.header_text, { 1: vars.header_1 ?? '' })}</div> : null}
        {t.lto ? (
          <div className="wa-lto">
            <Icon name="clock" size="sm" />
            <div>
              <b>{t.lto.text || 'Oferta'}</b>
              {t.lto.has_expiration ? <small>Termina {vars.lto_expires ? dateTime(new Date(vars.lto_expires).toISOString()) : 'en …'}</small> : null}
            </div>
          </div>
        ) : null}
        <div className="wa-b">{waFormat(renderTpl(t.body_text, vars) || 'Escribe el texto…')}</div>
        {t.footer_text ? <div className="wa-f">{t.footer_text}</div> : null}
        <div className="wa-t">12:00</div>
      </div>
      <WaButtons buttons={t.buttons ?? []} coupon={vars.coupon} />
      {t.cards?.length ? (
        <div className="wa-cards">
          {t.cards.map((c, i) => (
            <div className="wa-card" key={i}>
              <WaMedia kind={c.header_format} url={vars[`card${i}_media`] || c.media_url} />
              {c.body_text ? (
                <div className="wa-b">{waFormat(renderTpl(c.body_text, Object.fromEntries(placeholders(c.body_text).map((k) => [k, vars[`card${i}_${k}`] ?? '']))))}</div>
              ) : null}
              <WaButtons buttons={c.buttons ?? []} inCard />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
function WaMedia({ kind, url, name, address }: { kind: string; url?: string | null; name?: string; address?: string }) {
  if (kind === 'image')
    return url ? (
      // eslint-disable-next-line @next/next/no-img-element -- preview of an arbitrary link
      <img className="wa-media" src={url} alt="" />
    ) : (
      <div className="wa-media ph">
        <Icon name="image" />
      </div>
    );
  if (kind === 'video')
    return url ? (
      <video className="wa-media" src={url} muted />
    ) : (
      <div className="wa-media ph">
        <Icon name="video" />
      </div>
    );
  if (kind === 'document')
    return (
      <div className="wa-doc">
        <Icon name="file" />
        <span>{url ? decodeURIComponent(url.split('/').pop()?.split('?')[0] ?? 'documento.pdf') : 'documento.pdf'}</span>
      </div>
    );
  if (kind === 'location')
    return (
      <div className="wa-doc">
        <Icon name="pin" />
        <span>
          {name || 'Ubicación'}
          {address ? <small> · {address}</small> : null}
        </span>
      </div>
    );
  return null;
}
function WaButtons({ buttons, coupon, inCard }: { buttons: WaButton[]; coupon?: string; inCard?: boolean }) {
  if (!buttons.length) return null;
  return (
    <div className={`wa-btns${inCard ? ' in' : ''}`}>
      {buttons.map((b, i) => (
        <div key={i} className="wa-btn">
          <Icon name={b.type === 'url' ? 'ext' : b.type === 'phone_number' ? 'phone' : b.type === 'copy_code' ? 'copy' : 'undo'} size="xs" />
          {b.type === 'copy_code' ? `Copiar código${coupon ? ` ${coupon}` : ''}` : b.text}
        </div>
      ))}
    </div>
  );
}
/** *bold*, _italic_ and ~strike~ of WhatsApp. */
function waFormat(text: string) {
  const parts = text.replace(/\r\n/g, '\n').split(/(\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~)/g);
  return parts.map((p, i) =>
    /^\*[^*]+\*$/.test(p) ? <b key={i}>{p.slice(1, -1)}</b> : /^_[^_]+_$/.test(p) ? <i key={i}>{p.slice(1, -1)}</i> : /^~[^~]+~$/.test(p) ? <s key={i}>{p.slice(1, -1)}</s> : p,
  );
}

/** Media picker: upload to campaign-media (public link) or paste a link. */
export function MediaInput({ id, kind, value, onChange }: { id: string; kind: 'image' | 'video' | 'document'; value: string; onChange: (url: string) => void }) {
  const s = useSession();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const pick = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > MEDIA_MAX_MB[kind] * 1024 * 1024) return toast(`Máximo ${MEDIA_MAX_MB[kind]} MB`, 'err');
    setBusy(true);
    try {
      onChange(await uploadCampaignMedia(s.country, f));
    } catch (e) {
      toast(`No se pudo subir: ${errMsg(e)}`, 'err');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="row" style={{ gap: 6 }}>
      <input id={id} className="inp" value={value} onChange={(e) => onChange(e.target.value)} placeholder="https://…" />
      <label className={`btn${busy ? ' disabled' : ''}`} style={{ whiteSpace: 'nowrap' }}>
        <Icon name="clip" size="sm" />
        {busy ? 'Subiendo…' : 'Subir'}
        <input type="file" accept={MEDIA_ACCEPT[kind]} hidden disabled={busy} onChange={(e) => pick(e.target.files?.[0])} />
      </label>
    </div>
  );
}

/** Inputs for every value a template needs (test, Inbox and fixed values of a campaign). */
export function VarsForm({ t, vars, onChange, only }: { t: WaTemplate; vars: Record<string, string>; onChange: (v: Record<string, string>) => void; only?: (v: VarSpec) => boolean }) {
  const specs = requiredVars(t).filter((v) => !only || only(v));
  if (!specs.length) return null;
  return (
    <div className="form-grid">
      {specs.map((v) => (
        <div className={`fld ${v.kind === 'media' ? 'full' : ''}`} key={v.key}>
          <label htmlFor={`vf-${v.key}`}>
            {v.label}
            {v.optional ? <span className="faint"> (opcional: usa la de la plantilla)</span> : null}
          </label>
          {v.kind === 'media' ? (
            <MediaInput id={`vf-${v.key}`} kind={v.media ?? 'image'} value={vars[v.key] ?? ''} onChange={(url) => onChange({ ...vars, [v.key]: url })} />
          ) : (
            <input
              id={`vf-${v.key}`}
              type={v.kind === 'datetime' ? 'datetime-local' : v.kind === 'number' ? 'number' : 'text'}
              step={v.kind === 'number' ? 'any' : undefined}
              maxLength={v.kind === 'coupon' ? 20 : undefined}
              value={vars[v.key] ?? ''}
              onChange={(e) => onChange({ ...vars, [v.key]: v.kind === 'coupon' ? e.target.value.toUpperCase().replace(/\s/g, '') : e.target.value })}
            />
          )}
        </div>
      ))}
    </div>
  );
}

function TemplateModal({ t, onClose, onDeleted }: { t: WaTemplate; onClose: () => void; onDeleted: () => void }) {
  const s = useSession();
  const toast = useToast();
  const [vars, setVars] = useState<Record<string, string>>(() => exampleVars(t));
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const canTest = t.status === 'approved' && (s.can('plantillas', 'create') || s.can('campanas', 'create'));
  const missing = missingVars(t, vars);

  const test = async () => {
    setBusy(true);
    try {
      await testTemplate(t.id, phone, sendVars(vars));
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
    <Modal title={t.name} onClose={onClose} width={820}>
      <div className="tpl-grid">
        <div>
          <dl className="kv" style={{ marginBottom: 12 }}>
            <dt>Número</dt>
            <dd>{t.account_name}</dd>
            <dt>Tipo</dt>
            <dd>
              {CATEGORY_LABEL[t.category_current ?? t.category] ?? t.category}
              {t.template_type && t.template_type !== 'standard' ? ` · ${TYPE_LABEL[t.template_type] ?? t.template_type}` : ''}
            </dd>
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
          <VarsForm t={t} vars={vars} onChange={setVars} />
          {canTest ? (
            <div className="fld" style={{ marginTop: 10 }}>
              <label htmlFor="tpl-ph">Enviar una prueba a</label>
              <div className="row" style={{ gap: 6 }}>
                <input id="tpl-ph" className="inp" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+58 412 1234567" inputMode="tel" />
                <button className="btn" onClick={test} disabled={busy || phone.replace(/\D/g, '').length < 8 || missing.length > 0} title={missing.length ? `Falta: ${missing.join(', ')}` : undefined}>
                  <Icon name="send" size="sm" />
                  Probar
                </button>
              </div>
              <div className="hint">Llega como un mensaje real de {t.account_name}. {t.category === 'marketing' ? 'Meta lo cobra como marketing.' : ''}</div>
            </div>
          ) : null}
        </div>
        <WaPreview t={previewOf(t)} vars={vars} />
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
/** datetime-local → ISO (the offer end travels as a date). */
export function sendVars(v: Record<string, string>): Record<string, string> {
  return v.lto_expires && !/Z|[+-]\d\d:?\d\d$/.test(v.lto_expires) ? { ...v, lto_expires: new Date(v.lto_expires).toISOString() } : v;
}

const NAME_RE = /^[a-z0-9_]{1,512}$/;
const OPT_OUT = 'No quiero promociones';
type Kind = 'standard' | 'media_carousel' | 'lto';
type HeaderKind = 'none' | 'text' | 'image' | 'video' | 'document' | 'location';
interface CardDraft {
  media_url: string;
  body_text: string;
  examples: string[];
}

function NewTemplateModal({ accounts, existing, onClose, onSaved }: { accounts: WaAccount[]; existing: WaTemplate[]; onClose: () => void; onSaved: () => void }) {
  const s = useSession();
  const toast = useToast();
  const [acc, setAcc] = useState(accounts.length === 1 ? accounts[0].id : (accounts.find((a) => s.brand !== 'all' && a.brand === s.brand)?.id ?? ''));
  const [kind, setKind] = useState<Kind>('standard');
  const [name, setName] = useState('');
  const [category, setCategory] = useState<'marketing' | 'utility'>('marketing');
  const [hf, setHf] = useState<HeaderKind>('none');
  const [header, setHeader] = useState('');
  const [headerMedia, setHeaderMedia] = useState('');
  const [body, setBody] = useState('');
  const [footer, setFooter] = useState('');
  const [examples, setExamples] = useState<string[]>([]);
  const [optOut, setOptOut] = useState(true);
  const [btns, setBtns] = useState<WaButton[]>([]);
  const [ltoText, setLtoText] = useState('');
  const [ltoExp, setLtoExp] = useState(true);
  const [coupon, setCoupon] = useState('');
  const [ltoUrl, setLtoUrl] = useState({ text: 'Comprar ahora', url: '' });
  const [cardFmt, setCardFmt] = useState<'image' | 'video'>('image');
  const [cardHasBody, setCardHasBody] = useState(true);
  const [cardBtns, setCardBtns] = useState<WaButton[]>([{ type: 'url', text: 'Ver producto', url: '' }]);
  const [cards, setCards] = useState<CardDraft[]>([
    { media_url: '', body_text: '', examples: [] },
    { media_url: '', body_text: '', examples: [] },
  ]);
  const [cardUrls, setCardUrls] = useState<string[][]>([[], []]);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const keys = placeholders(body);
  const marketing = kind !== 'standard' || category === 'marketing';
  const isMedia = hf === 'image' || hf === 'video' || hf === 'document';

  // buttons that go to Meta, per type
  const buttons: WaButton[] =
    kind === 'lto'
      ? [...(coupon ? [{ type: 'copy_code', text: 'Copiar código', example: coupon }] : []), { type: 'url', text: ltoUrl.text, url: ltoUrl.url }]
      : kind === 'media_carousel'
        ? []
        : [...btns, ...(marketing && optOut && btns.length < 10 ? [{ type: 'quick_reply', text: OPT_OUT }] : [])];
  const cardsOut: WaCard[] = cards.map((c, i) => ({
    header_format: cardFmt,
    media_url: c.media_url || null,
    body_text: cardHasBody ? c.body_text : null,
    buttons: cardBtns.map((b, j) => (b.type === 'url' ? { ...b, url: cardUrls[i]?.[j] || b.url } : b)),
  }));

  const problems: string[] = [];
  if (!acc) problems.push('Elige el número.');
  if (name && !NAME_RE.test(name)) problems.push('Nombre: solo minúsculas, números y guion bajo.');
  if (existing.some((t) => t.channel_account_id === acc && t.name === name)) problems.push('Ya hay una plantilla con ese nombre en ese número.');
  if (keys.some((k) => !/^\d+$/.test(k))) problems.push('Las variables se escriben {{1}}, {{2}}…');
  else if (keys.some((k, i) => Number(k) !== i + 1)) problems.push('Las variables van en orden y sin saltos: {{1}}, {{2}}…');
  if (/^\s*\{\{|\}\}[\s.!]*$/.test(body)) problems.push('Meta rechaza un texto que empieza o termina con una variable.');
  if (keys.length && body.replace(/\{\{\d+\}\}/g, '').trim().split(/\s+/).length < keys.length * 3) problems.push('Hay demasiadas variables para tan poco texto (Meta lo rechaza).');
  if (keys.some((_, i) => !examples[i]?.trim())) problems.push('Pon un ejemplo de cada variable (Meta lo pide para revisar).');
  if (body.length > (kind === 'lto' ? 600 : 1024)) problems.push(`El texto pasa de ${kind === 'lto' ? 600 : 1024} caracteres.`);
  if (/\n{3,}/.test(body)) problems.push('No dejes más de una línea en blanco seguida.');
  if (hf === 'text' && !header.trim()) problems.push('Escribe el encabezado.');
  if (isMedia && !headerMedia) problems.push('Sube el archivo de ejemplo del encabezado.');
  if (
    kind === 'standard' &&
    btns.some(
      (b) =>
        (b.type !== 'copy_code' && !b.text.trim()) ||
        (b.type === 'url' && !/^https:\/\//.test(b.url ?? '')) ||
        (b.type === 'phone_number' && !/^\+[1-9]\d{7,14}$/.test(b.phone_number ?? '')) ||
        (b.type === 'copy_code' && !String(b.example ?? '').trim()),
    )
  )
    problems.push('Completa los botones (enlaces con https://, teléfono con +58…, cupón de ejemplo).');
  if (kind === 'standard' && btns.filter((b) => b.type === 'copy_code').length > 1) problems.push('Solo un botón de cupón.');
  if (kind === 'lto') {
    if (!ltoText.trim()) problems.push('Escribe el texto de la oferta.');
    if (!/^https:\/\//.test(ltoUrl.url) || !ltoUrl.text.trim()) problems.push('La oferta necesita el botón de enlace (https://).');
    if (coupon.length > 15) problems.push('El cupón de la oferta llega hasta 15 caracteres.');
  }
  if (kind === 'media_carousel') {
    if (cards.some((c) => !c.media_url)) problems.push('Sube la imagen de cada tarjeta.');
    if (cardHasBody && cards.some((c) => !c.body_text.trim() || c.body_text.length > 160)) problems.push('Cada tarjeta lleva texto de hasta 160 caracteres.');
    if (cardBtns.some((b) => !b.text.trim()) || cards.some((_, i) => cardBtns.some((b, j) => b.type === 'url' && !/^https:\/\//.test(cardUrls[i]?.[j] || b.url || ''))))
      problems.push('Completa los botones de las tarjetas (enlaces con https://).');
    if (cardHasBody && cards.some((c) => placeholders(c.body_text).some((_, i) => !c.examples[i]?.trim()))) problems.push('Pon ejemplo de las variables de las tarjetas.');
  }
  const ok = !!acc && NAME_RE.test(name) && body.trim().length > 0 && !problems.length;

  const send = async () => {
    if (!confirm) return setConfirm(true);
    setBusy(true);
    try {
      await submitTemplate(s.country, acc, {
        name,
        category: marketing ? 'marketing' : 'utility',
        template_type: kind,
        language: 'es_ES',
        header_format: kind === 'media_carousel' ? 'none' : hf,
        header_text: hf === 'text' ? header.trim() : null,
        header_media_url: isMedia ? headerMedia : null,
        body_text: body.trim(),
        footer_text: kind === 'lto' ? null : footer.trim() || null,
        body_examples: examples.slice(0, keys.length),
        buttons,
        lto: kind === 'lto' ? { text: ltoText.trim(), has_expiration: ltoExp } : null,
        cards:
          kind === 'media_carousel'
            ? cardsOut.map((c, i) => ({ ...c, body_text: c.body_text?.trim() || null, body_examples: cards[i].examples.slice(0, placeholders(c.body_text).length) }))
            : null,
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
  const setBtn = (i: number, p: Partial<WaButton>) => setBtns((xs) => xs.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const previewVars: Record<string, string> = { ...Object.fromEntries(keys.map((k, i) => [k, examples[i] ?? ''])), coupon };
  cards.forEach((c, i) => placeholders(c.body_text).forEach((k, j) => (previewVars[`card${i}_${k}`] = c.examples[j] ?? '')));
  const pickKind = (k: Kind) => {
    setKind(k);
    if (k === 'media_carousel') setHf('none');
    else if (k === 'lto' && !['none', 'image', 'video'].includes(hf)) setHf('none');
  };
  const setCard = (i: number, p: Partial<CardDraft>) => setCards((xs) => xs.map((x, k) => (k === i ? { ...x, ...p } : x)));
  const setCardUrl = (i: number, j: number, v: string) => setCardUrls((xs) => xs.map((x, n) => (n === i ? Object.assign([...x], { [j]: v }) : x)));
  const setCardBtn = (j: number, p: Partial<WaButton>) => setCardBtns((xs) => xs.map((x, k) => (k === j ? { ...x, ...p } : x)));

  return (
    <Modal title="Nueva plantilla de WhatsApp" onClose={onClose} width={920}>
      <div className="seg" role="group" aria-label="Tipo de plantilla" style={{ marginBottom: 14 }}>
        {(
          [
            ['standard', 'Estándar'],
            ['media_carousel', 'Carrusel'],
            ['lto', 'Oferta por tiempo limitado'],
          ] as const
        ).map(([k, l]) => (
          <button key={k} aria-pressed={kind === k} onClick={() => pickKind(k)}>
            {l}
          </button>
        ))}
      </div>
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
            {kind === 'standard' ? (
              <select id="nt-cat" className="sel" value={category} onChange={(e) => setCategory(e.target.value as 'marketing' | 'utility')}>
                <option value="marketing">Marketing (promociones, novedades)</option>
                <option value="utility">Servicio (pedido, envío, cuenta)</option>
              </select>
            ) : (
              <input id="nt-cat" value="Marketing" disabled />
            )}
          </div>
          <div className="fld full">
            <label htmlFor="nt-name">Nombre interno</label>
            <input id="nt-name" value={name} onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'))} placeholder="promo_navidad_2026" maxLength={60} />
          </div>

          {kind !== 'media_carousel' ? (
            <div className="fld full">
              <label htmlFor="nt-hf">Encabezado</label>
              <div className="row" style={{ gap: 6 }}>
                <select id="nt-hf" className="sel" style={{ width: 170 }} value={hf} onChange={(e) => setHf(e.target.value as HeaderKind)}>
                  <option value="none">Sin encabezado</option>
                  {kind === 'standard' ? <option value="text">Texto</option> : null}
                  <option value="image">Imagen</option>
                  <option value="video">Video</option>
                  {kind === 'standard' ? <option value="document">Documento (PDF)</option> : null}
                  {kind === 'standard' ? <option value="location">Ubicación</option> : null}
                </select>
                {hf === 'text' ? <input className="inp" value={header} onChange={(e) => setHeader(e.target.value.replace(/\{\{.*?\}\}/g, ''))} maxLength={60} placeholder="¡Llegó la Navidad!" /> : null}
              </div>
              {isMedia ? (
                <div style={{ marginTop: 6 }}>
                  <MediaInput id="nt-hm" kind={hf as 'image' | 'video' | 'document'} value={headerMedia} onChange={setHeaderMedia} />
                  <div className="hint">Es el ejemplo para la revisión de Meta y el archivo por defecto al enviar; en cada campaña se puede cambiar.</div>
                </div>
              ) : hf === 'location' ? (
                <div className="hint">El lugar (coordenadas, nombre y dirección) se elige al enviar.</div>
              ) : null}
            </div>
          ) : null}

          {kind === 'lto' ? (
            <>
              <div className="fld">
                <label htmlFor="nt-lto">Texto de la oferta</label>
                <input id="nt-lto" value={ltoText} onChange={(e) => setLtoText(e.target.value)} maxLength={16} placeholder="¡Solo hoy!" />
              </div>
              <div className="fld">
                <label htmlFor="nt-cp">Cupón de ejemplo (opcional)</label>
                <input id="nt-cp" value={coupon} onChange={(e) => setCoupon(e.target.value.toUpperCase().replace(/\s/g, ''))} maxLength={15} placeholder="NAVIDAD20" />
              </div>
              <label className="row full" style={{ gap: 6, fontWeight: 500 }}>
                <input type="checkbox" checked={ltoExp} onChange={(e) => setLtoExp(e.target.checked)} />
                Mostrar cuenta regresiva (la fecha de vencimiento se pone en cada campaña)
              </label>
            </>
          ) : null}

          <div className="fld full">
            <div className="between row" style={{ justifyContent: 'space-between' }}>
              <label htmlFor="nt-b">{kind === 'media_carousel' ? 'Texto antes de las tarjetas' : 'Texto'}</label>
              <button type="button" className="btn xs" onClick={() => setBody((b) => `${b}${b && !/\s$/.test(b) ? ' ' : ''}{{${keys.length + 1}}}`)}>
                <Icon name="plus" size="xs" />
                Variable
              </button>
            </div>
            <textarea id="nt-b" rows={5} value={body} onChange={(e) => setBody(e.target.value)} maxLength={kind === 'lto' ? 600 : 1024} placeholder="Hola {{1}}, esta semana tenemos…" />
            <div className="hint">
              {body.length}/{kind === 'lto' ? 600 : 1024} · *negrita*, _cursiva_. {'{{1}}'} suele ser el nombre del cliente.
            </div>
          </div>
          {keys.map((k, i) => (
            <div className="fld" key={k}>
              <label htmlFor={`nt-ex-${i}`}>Ejemplo de {`{{${k}}}`}</label>
              <input id={`nt-ex-${i}`} value={examples[i] ?? ''} onChange={(e) => setExamples((xs) => Object.assign([...xs], { [i]: e.target.value }))} placeholder={i === 0 ? 'María' : 'ejemplo'} />
            </div>
          ))}
          {kind !== 'lto' ? (
            <div className="fld full">
              <label htmlFor="nt-f">Pie (opcional)</label>
              <input id="nt-f" value={footer} onChange={(e) => setFooter(e.target.value)} maxLength={60} placeholder="Nombre de la marca" />
            </div>
          ) : (
            <div className="fld full">
              <label>Botón de enlace</label>
              <div className="row" style={{ gap: 6 }}>
                <input className="inp" style={{ width: 170 }} value={ltoUrl.text} maxLength={25} onChange={(e) => setLtoUrl({ ...ltoUrl, text: e.target.value })} />
                <input className="inp" value={ltoUrl.url} placeholder="https://…" onChange={(e) => setLtoUrl({ ...ltoUrl, url: e.target.value })} />
              </div>
            </div>
          )}

          {kind === 'standard' ? (
            <div className="fld full">
              <label>Botones</label>
              {btns.map((b, i) => (
                <div className="row" key={i} style={{ gap: 6, marginBottom: 6 }}>
                  <select className="sel" style={{ width: 150 }} value={b.type} onChange={(e) => setBtn(i, { type: e.target.value })}>
                    <option value="quick_reply">Respuesta</option>
                    <option value="url">Enlace</option>
                    <option value="phone_number">Llamar</option>
                    <option value="copy_code">Cupón</option>
                  </select>
                  {b.type === 'copy_code' ? (
                    <input className="inp" value={String(b.example ?? '')} maxLength={20} placeholder="Código de ejemplo" onChange={(e) => setBtn(i, { example: e.target.value.toUpperCase().replace(/\s/g, ''), text: 'Copiar código' })} />
                  ) : (
                    <input className="inp" value={b.text} maxLength={25} placeholder="Texto del botón" onChange={(e) => setBtn(i, { text: e.target.value })} />
                  )}
                  {b.type === 'url' ? <input className="inp" value={b.url ?? ''} placeholder="https://… (termina en {{1}} si cambia)" onChange={(e) => setBtn(i, { url: e.target.value })} /> : null}
                  {b.type === 'phone_number' ? <input className="inp" value={b.phone_number ?? ''} placeholder="+58212…" onChange={(e) => setBtn(i, { phone_number: e.target.value })} /> : null}
                  <button className="btn xs ghost" aria-label="Quitar botón" onClick={() => setBtns((xs) => xs.filter((_, j) => j !== i))}>
                    <Icon name="x" size="xs" />
                  </button>
                </div>
              ))}
              {btns.length < 9 ? (
                <button type="button" className="btn xs" onClick={() => setBtns((xs) => [...xs, { type: 'quick_reply', text: '' }])}>
                  <Icon name="plus" size="xs" />
                  Agregar botón
                </button>
              ) : null}
              {marketing ? (
                <label className="row" style={{ gap: 6, marginTop: 8, fontWeight: 500 }}>
                  <input type="checkbox" checked={optOut} onChange={(e) => setOptOut(e.target.checked)} />
                  Botón «{OPT_OUT}» (recomendado: quien lo pulsa queda dado de baja)
                </label>
              ) : null}
            </div>
          ) : null}

          {kind === 'media_carousel' ? (
            <div className="fld full">
              <label>Tarjetas (2 a 10, todas con lo mismo)</label>
              <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
                <div className="seg" role="group" aria-label="Formato de las tarjetas">
                  <button aria-pressed={cardFmt === 'image'} onClick={() => setCardFmt('image')}>
                    Imagen
                  </button>
                  <button aria-pressed={cardFmt === 'video'} onClick={() => setCardFmt('video')}>
                    Video
                  </button>
                </div>
                <label className="row" style={{ gap: 6, fontWeight: 500 }}>
                  <input type="checkbox" checked={cardHasBody} onChange={(e) => setCardHasBody(e.target.checked)} />
                  Con texto
                </label>
              </div>
              <div className="card-btns">
                <span className="faint" style={{ fontSize: 12.5 }}>
                  Botones de cada tarjeta:
                </span>
                {cardBtns.map((b, j) => (
                  <div className="row" key={j} style={{ gap: 6 }}>
                    <select className="sel" style={{ width: 130 }} value={b.type} onChange={(e) => setCardBtn(j, { type: e.target.value })}>
                      <option value="url">Enlace</option>
                      <option value="quick_reply">Respuesta</option>
                    </select>
                    <input className="inp" value={b.text} maxLength={25} onChange={(e) => setCardBtn(j, { text: e.target.value })} />
                    <button className="btn xs ghost" aria-label="Quitar botón" onClick={() => setCardBtns((xs) => xs.filter((_, k) => k !== j))}>
                      <Icon name="x" size="xs" />
                    </button>
                  </div>
                ))}
                {cardBtns.length < 2 ? (
                  <button type="button" className="btn xs" onClick={() => setCardBtns((xs) => [...xs, { type: 'quick_reply', text: '' }])}>
                    <Icon name="plus" size="xs" />
                    Botón
                  </button>
                ) : null}
              </div>
              {cards.map((c, i) => (
                <div className="card-ed" key={i}>
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <b>Tarjeta {i + 1}</b>
                    {cards.length > 2 ? (
                      <button
                        className="btn xs ghost"
                        onClick={() => {
                          setCards((xs) => xs.filter((_, k) => k !== i));
                          setCardUrls((xs) => xs.filter((_, k) => k !== i));
                        }}
                      >
                        Quitar
                      </button>
                    ) : null}
                  </div>
                  <MediaInput id={`nt-c${i}`} kind={cardFmt} value={c.media_url} onChange={(url) => setCard(i, { media_url: url })} />
                  {cardHasBody ? <input className="inp" value={c.body_text} maxLength={160} placeholder="Reloj Cubitt Aura · $49" onChange={(e) => setCard(i, { body_text: e.target.value })} /> : null}
                  {cardHasBody
                    ? placeholders(c.body_text).map((k, j) => (
                        <input
                          key={k}
                          className="inp"
                          value={c.examples[j] ?? ''}
                          placeholder={`Ejemplo de {{${k}}}`}
                          onChange={(e) => setCard(i, { examples: Object.assign([...c.examples], { [j]: e.target.value }) })}
                        />
                      ))
                    : null}
                  {cardBtns.map((b, j) =>
                    b.type === 'url' ? (
                      <input key={j} className="inp" value={cardUrls[i]?.[j] ?? ''} placeholder={`Enlace de «${b.text || 'botón'}» (https://…)`} onChange={(e) => setCardUrl(i, j, e.target.value)} />
                    ) : null,
                  )}
                </div>
              ))}
              {cards.length < 10 ? (
                <button
                  type="button"
                  className="btn xs"
                  onClick={() => {
                    setCards((xs) => [...xs, { media_url: '', body_text: '', examples: [] }]);
                    setCardUrls((xs) => [...xs, []]);
                  }}
                >
                  <Icon name="plus" size="xs" />
                  Agregar tarjeta
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
        <div>
          <WaPreview
            t={{
              header_format: kind === 'media_carousel' ? 'none' : hf,
              header_text: header,
              media_url: headerMedia,
              body_text: body,
              footer_text: kind === 'lto' ? null : footer,
              buttons,
              lto: kind === 'lto' ? { text: ltoText, has_expiration: ltoExp } : null,
              cards: kind === 'media_carousel' ? cardsOut : null,
            }}
            vars={previewVars}
          />
          {kind === 'lto' || kind === 'media_carousel' ? (
            <p className="hint" style={{ marginTop: 6 }}>
              No se ve en WhatsApp Web ni de escritorio, solo en el teléfono.
            </p>
          ) : null}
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
