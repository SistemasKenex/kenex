'use client';
// «Nuevo lead» (9-dic): el asesor crea un lead con nombre y teléfono y le escribe por primera vez con una plantilla aprobada
// (WhatsApp solo deja que la empresa escriba primero con plantilla). Crea el contacto y la conversación de WhatsApp de la
// marca, asignada a quien la envía. Desde Pedidos llega con los datos del pedido y lo deja ligado a la conversación.
// Si ese número ya tiene una conversación abierta, la plantilla va allí (y si no tiene asesor, queda para quien la envió).
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Icon } from '../Icon';
import { FooterNote, Modal, useToast } from '../ui';
import { VarsForm, WaPreview, previewOf, sendVars } from '../admin/PlantillasView';
import { useBrandTemplates } from './SendTemplate';
import { useSession } from '@/lib/session';
import { BRAND_LABEL, VERTICAL_LABEL } from '@/lib/labels';
import { CATEGORY_LABEL, defaultVars, missingVars, sendTemplateNewLead, type WaTemplate } from '@/lib/data/campaigns';
import { normalizePhone, phoneExample } from '@/lib/data/contacts';
import { errMsg, norm } from '@/lib/format';
import { VERTICALS, type Vertical } from '@/lib/types';

export interface NewLeadPreset {
  name?: string | null;
  phone?: string | null;
  brand?: string | null;
  vertical?: Vertical;
  order?: { ref: string; odoo_order_id: number | null } | null;
}

const fmtPhone = (p: string | null | undefined, country: string) => normalizePhone(String(p ?? ''), country).e164 ?? '';

export function NewLeadModal({ preset, onClose }: { preset?: NewLeadPreset; onClose: () => void }) {
  const s = useSession();
  const toast = useToast();
  const router = useRouter();
  const brands = s.allowedBrands ?? Object.keys(BRAND_LABEL);
  const [brand, setBrand] = useState<string>(preset?.brand ?? (s.brand !== 'all' ? s.brand : brands.length === 1 ? brands[0] : ''));
  const [name, setName] = useState(preset?.name ?? '');
  const [phone, setPhone] = useState(fmtPhone(preset?.phone, s.country));
  const [vertical, setVertical] = useState<Vertical>(preset?.vertical ?? 'ventas');
  const { tpls: all, loading } = useBrandTemplates({ country: s.country, brand: brand || null }, !!brand);
  const [q, setQ] = useState('');
  const [id, setId] = useState('');
  const [edited, setEdited] = useState<Record<string, Record<string, string>>>({});
  const [busy, setBusy] = useState(false);
  const tpls = useMemo(() => all.filter((t) => !q || norm(`${t.name} ${t.body_text}`).includes(norm(q))), [all, q]);
  const t: WaTemplate | null = all.find((x) => x.id === id) ?? null;
  const vars = t ? (edited[t.id] ?? defaultVars(t, name)) : {};
  const setVars = (v: Record<string, string>) => t && setEdited((e) => ({ ...e, [t.id]: v }));
  const missing = t ? missingVars(t, vars) : [];
  const digits = fmtPhone(phone, s.country).replace(/\D/g, '');
  const phoneOk = digits.length >= 10 && digits.length <= 15;
  const blocker = !brand
    ? 'Elige la marca'
    : name.trim().length < 2
      ? 'Falta el nombre'
      : !digits
        ? 'Falta el teléfono'
        : !phoneOk
          ? 'El teléfono no es válido: escríbelo con código de país'
          : !t
            ? 'Elige una plantilla'
            : missing.length
              ? `Falta: ${missing.join(', ')}`
              : null;
  const ready = !blocker;

  const send = async () => {
    if (!t || !ready) return;
    setBusy(true);
    try {
      const r = await sendTemplateNewLead({ id: t.id, phone: `+${digits}`, name: name.trim(), vertical, variables: sendVars(vars), order: preset?.order ?? null });
      toast(
        r.created
          ? 'Lead creado y plantilla enviada'
          : r.other_assignee
            ? 'Ese número ya tenía una conversación abierta con otro asesor: la plantilla fue allí'
            : 'Ese número ya tenía una conversación abierta: la plantilla fue allí y quedó asignada a ti',
      );
      onClose();
      router.push(`/inbox?c=${r.conversation_id}`);
    } catch (e) {
      toast(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={preset?.order ? `Escribir al cliente del pedido ${preset.order.ref}` : 'Nuevo lead'} onClose={onClose} width={860}>
      <div className="tpl-grid">
        <div>
          <div className="fld">
            <label htmlFor="nl-name">Nombre</label>
            <input id="nl-name" className="inp" value={name} onChange={(e) => setName(e.target.value)} placeholder="Nombre y apellido" autoFocus={!preset?.name} />
          </div>
          <div className="fld" style={{ marginTop: 8 }}>
            <label htmlFor="nl-ph">Teléfono (WhatsApp)</label>
            <input id="nl-ph" className="inp" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder={phoneExample(s.country)} inputMode="tel" />
            {phone && !phoneOk ? <div className="hint">Escribe el número con código de país.</div> : null}
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <div className="fld" style={{ flex: 1 }}>
              <label htmlFor="nl-brand">Marca</label>
              <select id="nl-brand" className="inp" value={brand} onChange={(e) => (setBrand(e.target.value), setId(''))} disabled={brands.length === 1}>
                {!brand ? <option value="">Elige la marca…</option> : null}
                {brands.map((b) => (
                  <option key={b} value={b}>
                    {BRAND_LABEL[b] ?? b}
                  </option>
                ))}
              </select>
            </div>
            <div className="fld" style={{ flex: 1 }}>
              <label htmlFor="nl-vert">Embudo</label>
              <select id="nl-vert" className="inp" value={vertical} onChange={(e) => setVertical(e.target.value as Vertical)}>
                {VERTICALS.map((v) => (
                  <option key={v} value={v}>
                    {VERTICAL_LABEL[v]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="fld" style={{ marginTop: 10 }}>
            <label htmlFor="nl-q">Plantilla aprobada</label>
            <input id="nl-q" className="inp" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar plantilla…" style={{ marginBottom: 8 }} />
          </div>
          <div className="tpl-pick">
            {!brand ? <p className="faint">Elige la marca para ver sus plantillas.</p> : null}
            {brand && loading ? <p className="faint">Cargando…</p> : null}
            {brand && !loading && !tpls.length ? <p className="faint">No hay plantillas aprobadas de esta marca.</p> : null}
            {tpls.map((x) => (
              <button key={x.id} type="button" className={x.id === id ? 'on' : ''} onClick={() => setId(x.id)}>
                <code>{x.name}</code>
                <span className={`pill ${x.category === 'marketing' ? 'pri' : 'info'}`}>{CATEGORY_LABEL[x.category]}</span>
                <small>{x.body_text.slice(0, 90)}</small>
              </button>
            ))}
          </div>
          {t ? (
            <div style={{ marginTop: 10 }}>
              <VarsForm t={t} vars={vars} onChange={setVars} />
            </div>
          ) : null}
          <p className="hint" style={{ marginTop: 10 }}>
            La conversación queda asignada a ti{preset?.order ? ` y con el pedido ${preset.order.ref} ligado` : ''}. Cuando el cliente responda, se abre la ventana de 24 h
            para escribirle libremente.
          </p>
        </div>
        {t ? <WaPreview t={previewOf(t)} vars={vars} /> : <div className="wa-prev empty">Elige una plantilla.</div>}
      </div>
      <div className="modal-f">
        <FooterNote blocker={blocker}>{t?.category === 'marketing' ? 'Meta la cobra como marketing.' : null}</FooterNote>
        <button className="btn" onClick={onClose}>
          Cancelar
        </button>
        <button className="btn pri" onClick={send} disabled={!ready || busy}>
          <Icon name="send" size="sm" />
          {busy ? 'Enviando…' : 'Crear y enviar'}
        </button>
      </div>
    </Modal>
  );
}
