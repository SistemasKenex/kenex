'use client';
// Editable contact card (side panel of the inbox). Writes only through RPCs (0202): update_contact, request_contact_merge,
// update_conversation_meta. Who can edit is decided by the server (contact_private.can_edit).
import { useEffect, useState, type ReactNode } from 'react';
import { LabelChip, useLabelDefs } from '../LabelChip';
import { Icon } from '../Icon';
import { Avatar, useToast } from '../ui';
import { useAsync } from '@/lib/hooks';
import { errMsg, dateTime, shortTime } from '@/lib/format';
import {
  fetchContactPrivate,
  maskDoc,
  normalizeDoc,
  normalizePhone,
  requestContactMerge,
  searchCatalogTitles,
  updateContact,
  updateConversationMeta,
  VE_STATES,
  type ContactDetail,
  type ContactPatch,
} from '@/lib/data/contacts';
import type { Contact, ContactMemory, ConversationListItem, Json } from '@/lib/types';

type Attrs = { customer_type?: 'lead' | 'cliente'; city?: string; state?: string; notes?: string; tags?: string[]; verified?: { by?: string; by_name?: string | null; at?: string } };
const attrsOf = (c: Contact | null | undefined): Attrs => (c?.attrs && typeof c.attrs === 'object' && !Array.isArray(c.attrs) ? (c.attrs as Attrs) : {});

export function factsList(facts: Json | undefined): string[] {
  if (!facts) return [];
  if (Array.isArray(facts)) return facts.map((f) => (typeof f === 'string' ? f : f && typeof f === 'object' && 'fact' in f ? String((f as { fact: unknown }).fact) : JSON.stringify(f)));
  if (typeof facts === 'object') return Object.entries(facts).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`);
  return [String(facts)];
}

/** Chips with an input: Enter or comma adds, × removes. */
function ChipsInput({ value, onChange, placeholder, label, max = 20 }: { value: string[]; onChange: (v: string[]) => void; placeholder: string; label: string; max?: number }) {
  const [t, setT] = useState('');
  const add = () => {
    const v = t.trim().replace(/,$/, '');
    if (v && !value.some((x) => x.toLowerCase() === v.toLowerCase()) && value.length < max) onChange([...value, v]);
    setT('');
  };
  return (
    <div className="chips-in">
      {value.map((v) => (
        <span className="tag" key={v}>
          {v}
          <button type="button" onClick={() => onChange(value.filter((x) => x !== v))} aria-label={`Quitar ${v}`}>
            <Icon name="x" size="xs" />
          </button>
        </span>
      ))}
      <input
        aria-label={label}
        value={t}
        placeholder={value.length ? '' : placeholder}
        onChange={(e) => setT(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            add();
          } else if (e.key === 'Backspace' && !t && value.length) onChange(value.slice(0, -1));
        }}
        onBlur={add}
        maxLength={40}
      />
    </div>
  );
}

function Field({ label, htmlFor, children, error, hint }: { label: string; htmlFor: string; children: ReactNode; error?: string | null; hint?: string }) {
  return (
    <div className={`fld cf ${error ? 'bad' : ''}`}>
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {error ? (
        <div className="err" role="alert">
          {error}
        </div>
      ) : hint ? (
        <div className="hint">{hint}</div>
      ) : null}
    </div>
  );
}

interface Draft {
  name: string;
  phone: string;
  email: string;
  doc: string;
  customer_type: '' | 'lead' | 'cliente';
  city: string;
  state: string;
  notes: string;
  tags: string[];
  verified: boolean;
}

const DETAIL_LABEL: Record<ContactDetail['kind'], [string, string]> = {
  phone: ['Otro teléfono', 'Otros teléfonos'],
  email: ['Otro correo', 'Otros correos'],
  doc: ['Otra cédula', 'Otras cédulas'],
  name: ['Nombre en el chat', 'Nombres en el chat'],
  address: ['Dirección', 'Direcciones'],
};
const DETAIL_SOURCE: Record<ContactDetail['source'], string> = { chat: 'del chat', order: 'de un pedido', advisor: 'del asesor' };

/** 0563 (Gabriel, 11-dic): what the customer wrote in the chat or came on an order and does not fit the main fields. A lead
 *  can have several phones and emails (the main phone is the one they write from); another person's data is shown apart,
 *  grouped by that person, as shipping data. */
function ContactExtras({ details }: { details: ContactDetail[] }) {
  const own = details.filter((x) => !x.third_party);
  const kinds = (['phone', 'email', 'doc', 'name', 'address'] as const).filter((k) => own.some((x) => x.kind === k));
  const people = new Map<string, ContactDetail[]>();
  for (const x of details.filter((y) => y.third_party)) {
    const key = x.person?.trim() || 'Otra persona';
    people.set(key, [...(people.get(key) ?? []), x]);
  }
  const show = (x: ContactDetail) => (x.kind === 'address' ? [x.value, x.city, x.state].filter(Boolean).filter((v, i, arr) => arr.indexOf(v) === i).join(', ') : x.value);
  return (
    <div style={{ marginTop: 10 }} data-testid="contact-extras">
      {kinds.length ? (
        <dl className="kv" style={{ margin: 0 }}>
          {kinds.map((k) => {
            const list = own.filter((x) => x.kind === k);
            return (
              <div key={k} style={{ display: 'contents' }}>
                <dt>{DETAIL_LABEL[k][list.length > 1 ? 1 : 0]}</dt>
                <dd className={k === 'phone' || k === 'doc' ? 'tnum' : undefined}>
                  {list.map((x) => (
                    <div key={x.value} className="ell" title={`${show(x)} · ${DETAIL_SOURCE[x.source]}`}>
                      {show(x)}
                    </div>
                  ))}
                </dd>
              </div>
            );
          })}
        </dl>
      ) : null}
      {[...people.entries()].map(([person, list]) => (
        <div key={person} style={{ marginTop: 8, fontSize: 12.5 }}>
          <div className="faint" style={{ fontSize: 11.5 }}>
            Datos de envío · {person}
          </div>
          {list
            .filter((x) => x.kind !== 'name')
            .map((x) => (
              <div key={`${x.kind}-${x.value}`} className="ell" title={DETAIL_SOURCE[x.source]}>
                {x.kind === 'doc' ? 'C.I. ' : ''}
                {show(x)}
              </div>
            ))}
        </div>
      ))}
    </div>
  );
}

export function ContactCard({ conv, contact, loading, onSaved, onCanEdit, onDelete }: { conv: ConversationListItem; contact: Contact | null; loading: boolean; onSaved: () => void; onCanEdit?: (v: boolean) => void; onDelete?: () => void }) {
  const toast = useToast();
  const priv = useAsync(() => fetchContactPrivate(contact!.id), [contact?.id, contact?.updated_at], null, !!contact);
  const canEdit = !!priv.data?.can_edit;
  useEffect(() => {
    onCanEdit?.(canEdit);
  }, [canEdit, onCanEdit]);
  const a = attrsOf(contact);
  const name = contact?.name || conv.contact?.name || contact?.phone_e164 || (conv.channel_kind === 'webchat' ? 'Visitante web' : 'Contacto sin nombre');
  const type = a.customer_type ?? (contact?.odoo_partner_id || contact?.shopify_customer_id ? 'cliente' : 'lead');
  const [edit, setEdit] = useState(false);
  const [d, setD] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState<{ id: string; name: string | null; phone_e164: string | null } | null>(null);

  const open = () => {
    setD({
      name: contact?.name ?? '',
      phone: contact?.phone_e164 ?? '',
      email: contact?.email ?? '',
      doc: priv.data?.doc_number ?? '',
      customer_type: a.customer_type ?? '',
      city: a.city ?? '',
      state: a.state ?? '',
      notes: a.notes ?? '',
      tags: a.tags ?? [],
      verified: !!a.verified,
    });
    setConflict(null);
    setEdit(true);
  };
  const phoneCheck = d ? normalizePhone(d.phone, conv.country) : null;
  const docCheck = d ? normalizeDoc(d.doc, conv.country) : null;
  const emailBad = d && d.email.trim() && !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(d.email.trim()) ? 'Correo inválido' : null;
  const invalid = !!(phoneCheck?.error || docCheck?.error || emailBad);

  const buildPatch = (): ContactPatch => {
    if (!d || !contact) return {};
    const p: ContactPatch = {};
    const norm = (s: string) => s.trim() || null;
    if (norm(d.name) !== (contact.name ?? null)) p.name = norm(d.name);
    if ((phoneCheck?.e164 ?? null) !== (contact.phone_e164 ?? null)) p.phone = norm(d.phone);
    if ((norm(d.email)?.toLowerCase() ?? null) !== (contact.email ?? null)) p.email = norm(d.email);
    if (canEdit && (docCheck?.doc ?? null) !== (priv.data?.doc_number ?? null)) p.doc_number = docCheck?.doc ?? null;
    if ((d.customer_type || null) !== (a.customer_type ?? null)) p.customer_type = d.customer_type || null;
    if (norm(d.city) !== (a.city ?? null)) p.city = norm(d.city);
    if (norm(d.state) !== (a.state ?? null)) p.state = norm(d.state);
    if (norm(d.notes) !== (a.notes ?? null)) p.notes = norm(d.notes);
    if (JSON.stringify(d.tags) !== JSON.stringify(a.tags ?? [])) p.tags = d.tags;
    if (d.verified !== !!a.verified) {
      p.verified = d.verified;
      if (d.verified) p.verify_conversation_id = conv.id;
    }
    return p;
  };

  const save = async (extra?: Partial<ContactPatch>, skipPhone = false) => {
    if (!contact || !d) return;
    const patch = { ...buildPatch(), ...extra };
    if (skipPhone) delete patch.phone;
    if (!Object.keys(patch).filter((k) => k !== 'allow_duplicate_phone').length) {
      setEdit(false);
      return;
    }
    setSaving(true);
    try {
      const r = await updateContact(contact.id, patch);
      if (!r.ok) {
        setConflict(r.conflict);
        return;
      }
      toast(r.changed.includes('identity_level') ? 'Ficha guardada · identidad verificada (nivel 2)' : 'Ficha guardada');
      setEdit(false);
      setConflict(null);
      onSaved();
      priv.reload();
    } catch (e) {
      toast(`No se pudo guardar: ${errMsg(e)}`, 'err');
    } finally {
      setSaving(false);
    }
  };
  const askMerge = async () => {
    if (!contact || !conflict) return;
    try {
      await requestContactMerge(contact.id, conflict.id, `Teléfono ${conflict.phone_e164 ?? ''} repetido al editar la ficha`);
      toast('Fusión pedida a un supervisor');
      await save(undefined, true); // save the rest of the changes, keep the phone as it was
    } catch (e) {
      toast(`No se pudo pedir la fusión: ${errMsg(e)}`, 'err');
    }
  };

  return (
    <div className="sb" data-testid="contact-card">
      <div className="contact">
        <Avatar name={name} size="lg" />
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="nm">{name}</div>
          <div className="sub">
            {type === 'cliente' ? 'Cliente' : 'Lead'}
            {a.verified ? (
              <span className="pill ok" style={{ marginLeft: 6, height: 18 }} title={`Verificado por ${a.verified.by_name ?? 'el equipo'} · ${dateTime(a.verified.at)}`}>
                <Icon name="check" size="xs" />
                Verificado
              </span>
            ) : null}
          </div>
          {conv.sentiment ? (
            <div className="row" style={{ marginTop: 4, gap: 4 }}>
              <span className={`pill ${conv.sentiment.startsWith('neg') ? 'bad' : conv.sentiment.startsWith('pos') ? 'ok' : ''}`}>
                <Icon name={conv.sentiment.startsWith('neg') ? 'frown' : conv.sentiment.startsWith('pos') ? 'smile' : 'meh'} size="xs" />
                {conv.sentiment.startsWith('neg') ? 'Molesto' : conv.sentiment.startsWith('pos') ? 'Positivo' : 'Neutro'}
              </span>
            </div>
          ) : null}
        </div>
        {canEdit && !edit ? (
          <button type="button" className="btn sm ghost" onClick={open} aria-label="Editar ficha del contacto" disabled={loading || priv.loading}>
            <Icon name="edit" size="sm" />
            Editar
          </button>
        ) : null}
        {onDelete && !edit ? (
          <button type="button" className="btn sm ghost danger" onClick={onDelete} aria-label="Eliminar lead con todas sus conversaciones" title="Eliminar lead">
            <Icon name="trash" size="sm" />
          </button>
        ) : null}
      </div>

      {!edit || !d ? (
        <>
          <dl className="kv" style={{ margin: '12px 0 0' }}>
            <dt>Teléfono</dt>
            <dd className="tnum">{contact?.phone_e164 ?? '—'}</dd>
            <dt>Correo</dt>
            <dd className="ell">{contact?.email ?? '—'}</dd>
            <dt>Cédula</dt>
            <dd className="tnum">{priv.data?.doc_number ?? maskDoc(contact?.doc_last4)}</dd>
            <dt>Ubicación</dt>
            <dd className="ell">{[a.city, a.state].filter(Boolean).join(', ') || '—'}</dd>
            <dt>Cliente desde</dt>
            <dd>{contact ? shortTime(contact.created_at) : '—'}</dd>
          </dl>
          {priv.data?.details.length ? <ContactExtras details={priv.data.details} /> : null}
          {a.tags?.length ? (
            <div className="row wrap" style={{ gap: 5, marginTop: 10 }}>
              {a.tags.map((t) => (
                <span className="tag" key={t}>
                  <Icon name="tag" size="xs" />
                  {t}
                </span>
              ))}
            </div>
          ) : null}
          {a.notes ? <div className="cnotes">{a.notes}</div> : null}
          {contact && !canEdit && priv.data ? (
            <div className="faint" style={{ fontSize: 11.5, marginTop: 8 }}>
              Solo lectura: edita el asesor asignado a una conversación abierta, un supervisor o un admin.
            </div>
          ) : null}
        </>
      ) : (
        <form
          className="cedit"
          onSubmit={(e) => {
            e.preventDefault();
            if (!invalid) save();
          }}
        >
          <Field label="Nombre" htmlFor="ce-name">
            <input id="ce-name" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} maxLength={120} autoComplete="off" />
          </Field>
          <Field label="Teléfono" htmlFor="ce-phone" error={phoneCheck?.error} hint={phoneCheck?.e164 && phoneCheck.e164 !== d.phone ? `Se guarda como ${phoneCheck.e164}` : conv.country === 'PA' ? 'Ej.: 6123-4567' : 'Ej.: 0414-1234567'}>
            <input id="ce-phone" value={d.phone} onChange={(e) => setD({ ...d, phone: e.target.value })} inputMode="tel" maxLength={24} />
          </Field>
          <Field label="Correo" htmlFor="ce-email" error={emailBad}>
            <input id="ce-email" type="email" value={d.email} onChange={(e) => setD({ ...d, email: e.target.value })} maxLength={160} />
          </Field>
          <Field label={conv.country === 'PA' ? 'Cédula, RUC o pasaporte' : 'Cédula o RIF'} htmlFor="ce-doc" error={docCheck?.error} hint="Se muestra completa solo a quien puede editar; al resto, los últimos 4 dígitos.">
            <input id="ce-doc" value={d.doc} onChange={(e) => setD({ ...d, doc: e.target.value })} maxLength={20} placeholder={conv.country === 'PA' ? '8-123-4567' : 'V12345678'} />
          </Field>
          <fieldset className="fld cf">
            <legend>Tipo</legend>
            <div className="seg" role="group" aria-label="Tipo de contacto">
              {(
                [
                  ['', 'Automático'],
                  ['lead', 'Lead'],
                  ['cliente', 'Cliente'],
                ] as const
              ).map(([k, l]) => (
                <button type="button" key={k} aria-pressed={d.customer_type === k} onClick={() => setD({ ...d, customer_type: k })}>
                  {l}
                </button>
              ))}
            </div>
          </fieldset>
          <div className="cf-2">
            <Field label="Ciudad" htmlFor="ce-city">
              <input id="ce-city" value={d.city} onChange={(e) => setD({ ...d, city: e.target.value })} maxLength={80} />
            </Field>
            <Field label={conv.country === 'PA' ? 'Provincia' : 'Estado'} htmlFor="ce-state">
              {conv.country === 'VE' ? (
                <select id="ce-state" className="sel" value={d.state} onChange={(e) => setD({ ...d, state: e.target.value })}>
                  <option value="">—</option>
                  {VE_STATES.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              ) : (
                <input id="ce-state" value={d.state} onChange={(e) => setD({ ...d, state: e.target.value })} maxLength={80} />
              )}
            </Field>
          </div>
          <div className="fld cf">
            <label>Etiquetas del contacto</label>
            <ChipsInput label="Agregar etiqueta del contacto" value={d.tags} onChange={(tags) => setD({ ...d, tags })} placeholder="vip, mayorista… (Enter para agregar)" />
          </div>
          <Field label="Notas del contacto" htmlFor="ce-notes">
            <textarea id="ce-notes" value={d.notes} onChange={(e) => setD({ ...d, notes: e.target.value })} maxLength={2000} rows={3} />
          </Field>
          <label className="cf-check">
            <input type="checkbox" checked={d.verified} onChange={(e) => setD({ ...d, verified: e.target.checked })} />
            <span>
              Datos verificados por el asesor
              <small>
                {a.verified
                  ? `Marcado por ${a.verified.by_name ?? 'el equipo'} · ${dateTime(a.verified.at)}`
                  : 'Registra quién y cuándo. Sube la identidad de esta conversación a nivel 2.'}
              </small>
            </span>
          </label>
          {conflict ? (
            <div className="cf-conflict" role="alertdialog" aria-label="Teléfono repetido">
              <b>Ese teléfono ya es de otro contacto</b>
              <p>
                {conflict.name ?? 'Contacto sin nombre'} · {conflict.phone_e164}. ¿Qué hacemos?
              </p>
              <div className="row wrap" style={{ gap: 6 }}>
                <button type="button" className="btn sm" onClick={askMerge} disabled={saving}>
                  Pedir fusión a un supervisor
                </button>
                <button type="button" className="btn sm ghost" onClick={() => save({ allow_duplicate_phone: true })} disabled={saving}>
                  Guardar de todos modos
                </button>
                <button type="button" className="btn sm ghost" onClick={() => setConflict(null)}>
                  Cancelar
                </button>
              </div>
            </div>
          ) : null}
          <div className="row" style={{ gap: 6, marginTop: 6 }}>
            <button type="submit" className="btn pri sm" disabled={saving || invalid}>
              {saving ? 'Guardando…' : 'Guardar'}
            </button>
            <button type="button" className="btn sm ghost" onClick={() => setEdit(false)} disabled={saving}>
              Cancelar
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

/** "Memoria del cliente": the AI's durable facts, editable (edit/delete/add) and its summary. */
export function MemoryBlock({ contact, memory, canEdit, onSaved }: { contact: Contact | null; memory: ContactMemory | null; canEdit: boolean; onSaved: () => void }) {
  const toast = useToast();
  const [edit, setEdit] = useState(false);
  const [facts, setFacts] = useState<string[]>([]);
  const [summary, setSummary] = useState('');
  const [saving, setSaving] = useState(false);
  const list = factsList(memory?.facts);
  const save = async () => {
    if (!contact) return;
    setSaving(true);
    try {
      await updateContact(contact.id, { memory_facts: facts.map((f) => f.trim()).filter(Boolean), memory_summary: summary.trim() || null });
      toast('Memoria actualizada');
      setEdit(false);
      onSaved();
    } catch (e) {
      toast(`No se pudo guardar la memoria: ${errMsg(e)}`, 'err');
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="sb">
      <div className="sb-h">
        <span className="eyebrow">Memoria del cliente</span>
        <span className="row" style={{ gap: 6 }}>
          <span className="pill ai" title="Hechos durables extraídos por la IA">
            <Icon name="spark" size="xs" />
            IA
          </span>
          {canEdit && !edit ? (
            <button
              type="button"
              className="iconbtn sm"
              aria-label="Editar memoria del cliente"
              onClick={() => {
                setFacts(list.length ? list : ['']);
                setSummary(memory?.summary ?? '');
                setEdit(true);
              }}
            >
              <Icon name="edit" size="sm" />
            </button>
          ) : null}
        </span>
      </div>
      {!edit ? (
        <>
          {memory?.summary ? <div className="mem" style={{ display: 'block' }}>{memory.summary}</div> : null}
          {list.map((f, i) => (
            <div className="mem" key={i}>
              <span className="mi">
                <Icon name="spark" size="xs" />
              </span>
              <span>{f}</span>
            </div>
          ))}
          {!memory?.summary && !list.length ? (
            <div className="faint" style={{ fontSize: 12.5 }}>
              Sin hechos durables todavía. Se extraen al cerrar conversaciones.
            </div>
          ) : null}
        </>
      ) : (
        <div className="cedit">
          <div className="fld cf">
            <label htmlFor="mem-sum">Resumen</label>
            <textarea id="mem-sum" rows={2} value={summary} onChange={(e) => setSummary(e.target.value)} maxLength={1000} />
          </div>
          <div className="fld cf">
            <label>Hechos</label>
            {facts.map((f, i) => (
              <div className="mem-ed" key={i}>
                <input aria-label={`Hecho ${i + 1}`} value={f} maxLength={300} onChange={(e) => setFacts(facts.map((x, j) => (j === i ? e.target.value : x)))} />
                <button type="button" className="iconbtn sm" aria-label={`Borrar hecho ${i + 1}`} onClick={() => setFacts(facts.filter((_, j) => j !== i))}>
                  <Icon name="trash" size="sm" />
                </button>
              </div>
            ))}
            <button type="button" className="btn sm ghost" onClick={() => setFacts([...facts, ''])} disabled={facts.length >= 40}>
              <Icon name="plus" size="sm" />
              Agregar hecho
            </button>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <button type="button" className="btn pri sm" onClick={save} disabled={saving}>
              {saving ? 'Guardando…' : 'Guardar memoria'}
            </button>
            <button type="button" className="btn sm ghost" onClick={() => setEdit(false)} disabled={saving}>
              Cancelar
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Conversation labels and products of interest (catalog titles only), editable by whoever can edit the conversation. */
export function ConversationMetaEditor({
  conv,
  canEdit,
  kind,
  onSaved,
}: {
  conv: ConversationListItem;
  canEdit: boolean;
  kind: 'labels' | 'products';
  onSaved: (v: { products: string[]; labels: string[] }) => void;
}) {
  const toast = useToast();
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [sugg, setSugg] = useState<{ title: string; image_url: string | null }[]>([]);
  const current = kind === 'labels' ? conv.labels ?? [] : conv.products ?? [];
  useEffect(() => {
    if (kind !== 'products' || q.trim().length < 2) return;
    let live = true;
    const t = setTimeout(() => {
      searchCatalogTitles(conv.country, conv.brand ?? null, q)
        .then((r) => live && setSugg(r))
        .catch(() => live && setSugg([]));
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, kind, conv.country, conv.brand]);
  const commit = async (next: string[]) => {
    setBusy(true);
    try {
      const r = await updateConversationMeta(conv.id, kind === 'labels' ? { labels: next } : { products: next });
      onSaved(r);
      setQ('');
      setSugg([]);
    } catch (e) {
      toast(`No se pudo guardar: ${errMsg(e)}`, 'err');
    } finally {
      setBusy(false);
    }
  };
  if (!canEdit) return null;
  if (kind === 'labels') return <ChipsInput label="Agregar etiqueta de la conversación" value={current} onChange={commit} placeholder="Agregar etiqueta…" />;
  return (
    <div className="pi-add">
      <input aria-label="Agregar producto de interés" placeholder="Agregar producto del catálogo…" value={q} onChange={(e) => setQ(e.target.value)} disabled={busy} />
      {q.trim().length >= 2 && sugg.length ? (
        <ul className="pi-sugg" role="listbox" aria-label="Productos del catálogo">
          {sugg
            .filter((s) => !current.includes(s.title))
            .map((s) => (
              <li key={s.title}>
                <button type="button" role="option" aria-selected={false} onClick={() => commit([...current, s.title])}>
                  {s.title}
                </button>
              </li>
            ))}
        </ul>
      ) : null}
    </div>
  );
}
/** Colored labels of the country (0477) as on/off chips, plus free labels. Labels split a funnel (Postventa: Cashea,
 *  Web / WhatsApp, Al mayor) and limit what advisors with a label scope see. */
export function ConversationLabelsEditor({ conv, onSaved }: { conv: ConversationListItem; onSaved: (v: { products: string[]; labels: string[] }) => void }) {
  const toast = useToast();
  const { defs } = useLabelDefs();
  const [busy, setBusy] = useState(false);
  const current = conv.labels ?? [];
  const active = defs.filter((d) => d.active);
  const keys = new Set(defs.map((d) => d.key));
  const commit = async (next: string[]) => {
    setBusy(true);
    try {
      onSaved(await updateConversationMeta(conv.id, { labels: next }));
    } catch (e) {
      toast(`No se pudo guardar: ${errMsg(e)}`, 'err');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {active.length ? (
        <div className="scope-chips" role="group" aria-label="Etiquetas de color" style={{ marginBottom: 8 }}>
          {active.map((d) => {
            const on = current.includes(d.key);
            return (
              <button key={d.key} type="button" aria-pressed={on} disabled={busy} title={d.description ?? undefined} onClick={() => commit(on ? current.filter((x) => x !== d.key) : [...current, d.key])}>
                <LabelChip def={d} />
              </button>
            );
          })}
        </div>
      ) : null}
      <ChipsInput label="Otras etiquetas" value={current.filter((l) => !keys.has(l))} onChange={(v) => commit([...current.filter((l) => keys.has(l)), ...v])} placeholder="Otra etiqueta…" />
    </>
  );
}
export async function removeProduct(conv: ConversationListItem, title: string) {
  return updateConversationMeta(conv.id, { products: (conv.products ?? []).filter((p) => p !== title) });
}
